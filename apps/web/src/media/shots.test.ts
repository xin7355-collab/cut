import { describe, expect, it } from "vitest";
import type { EditCommand } from "@cut/editor-core";
import type { BadPart } from "./badTakes";
import { transcriptOf } from "./director";
import type { Footage } from "./footageScan";
import type { Look } from "./looks";
import { chooseShots, partsOf, phrasesIn, SHORTEST, STEP, timeShots, worthOf, type Clues, type Shot, type Worth } from "./shots";
import { edit, movie, viewOf } from "./testing";

const GOOD: Look = { sharp: 0.6, light: 120, bright: 220 };

/** 假的紀錄：10 格一秒；still 是畫面裡沒有東西在動，lively 說哪幾秒很熱鬧。 */
function footage(seconds: number, { look = () => GOOD, lively = () => false }: { look?: (time: number) => Look; lively?: (time: number) => boolean } = {}): Footage {
  const times = Float64Array.from({ length: seconds * 10 }, (_, index) => index / 10);
  const zeros = new Float64Array(times.length);
  return {
    camera: { times, x: zeros, y: zeros, angle: zeros, cuts: [], ratio: 1 },
    looks: { times, looks: Array.from(times, look) },
    action: { times, values: Float32Array.from(times, (time) => (lively(time) ? 15 : 1)) },
  };
}

/** 字幕：[第幾秒, 到第幾秒]。 */
const say = (...times: ReadonlyArray<readonly [number, number]>) => times.map(([start, end], index): EditCommand => ({ type: "add_caption", caption: { id: `line-${index + 1}`, start, duration: end - start, text: `第 ${index + 1} 句話` } }));

function scene(seconds: readonly number[], { seen = seconds.map((value) => (value < 0 ? null : footage(value))), said = [], ...options }: Partial<Clues> & { seen?: ReadonlyArray<Footage | null>; said?: ReadonlyArray<readonly [number, number]> } = {}) {
  const view = viewOf(edit(movie(seconds), ...say(...said)));
  const clips = view.tracks[0]!.clips;
  const clues: Clues = {
    findings: {
      footage: new Map(clips.flatMap((clip, index) => (seen[index] ? [[clip.id, seen[index]] as const] : []))),
      photos: new Map(clips.flatMap((clip, index) => (seconds[index]! < 0 ? [[clip.id, GOOD] as const] : []))),
      portraits: [],
    },
    bad: [], levels: null, fixed: new Set(), lines: transcriptOf(view), ...options,
  };
  return { view, clips, worths: worthOf(view, clips, clues) };
}

const total = (shots: readonly Shot[]) => shots.reduce((sum, { from, to }) => sum + to - from, 0);
const inOrder = (shots: readonly Shot[]) => [...shots].sort((a, b) => a.clipId.localeCompare(b.clipId) || a.from - b.from);
const bad = (clipId: string, from: number, to: number, whole = false): BadPart => ({ clipId, from, to, whole, reasons: ["blurry"], spoken: false });
const wish = { target: 10, length: 2, take: 0, used: [] };
const usedOf = (shots: readonly Shot[]) => shots.map(({ clipId, from, to }) => ({ assetId: clipId.replace("clip", "asset"), from, to }));

describe("每一刻有多值得留", () => {
  it("拍壞的是 0；有東西在動的比較高；錄影的頭尾打折", () => {
    const { worths: [worth] } = scene([10], { seen: [footage(10, { lively: (time) => time >= 6 && time < 8 })], bad: [bad("clip-1", 2, 3)] });
    const at = (time: number) => worth!.values[Math.round(time / STEP)]!;
    expect([at(2.1), at(2.8)]).toEqual([0, 0]);
    expect(at(7)).toBeGreaterThan(at(4) * 1.3);
    expect(at(0.1)).toBeLessThan(at(1) * 0.7);
    expect(at(9.8)).toBeLessThan(at(9) * 0.7);
  });

  it("鏡頭快速甩過去的瞬間打折；慢慢掃過風景、手震都不打折", () => {
    const moving = (speed: (time: number, index: number) => number) => {
      const seen = footage(10);
      const { times } = seen.camera;
      return { ...seen, camera: { ...seen.camera, x: Float64Array.from(times, (time, index) => speed(time, index) / 10) } };
    };
    const { worths } = scene([10, 10, 10], { seen: [moving((time) => (time > 4 && time < 6 ? 1.5 : 0)), moving(() => 0.3), moving((_time, index) => (index % 2 ? 1 : -1))] });
    expect(worths[0]!.values[50]).toBeLessThan(worths[0]!.values[20]! * 0.6);
    expect(worths[1]!.values[50]).toBeCloseTo(worths[0]!.values[20]!, 6);
    expect(worths[2]!.values[50]).toBeCloseTo(worths[0]!.values[20]!, 6);
  });

  it("短短幾秒的精彩也拉得開：不會因為整支都很安靜就被忽略", () => {
    const { worths: [worth] } = scene([60], { seen: [footage(60, { lively: (time) => time >= 30 && time < 32 })] });
    expect(worth!.values[310]).toBeGreaterThan(worth!.values[200]! * 1.5);
  });

  it("使用者自己剪過頭尾的片段不打折", () => {
    const view = viewOf(movie([10]));
    const trimmed = { ...view.tracks[0]!.clips[0]!, sourceStart: 3, duration: 4, sourceDuration: 4 };
    const [worth] = worthOf(view, [trimmed], { findings: { footage: new Map([["clip-1", footage(10)]]), photos: new Map(), portraits: [] }, bad: [], levels: null, fixed: new Set(), lines: [] });
    expect(new Set(worth!.values).size).toBe(1);
  });

  it("大聲的地方比較高；整支都差不多大聲就不看", () => {
    const peaks = (loud: number) => Float32Array.from({ length: 301 }, (_, index) => (index >= 150 && index < 210 ? loud : 0.1));
    const score = (loud: number) => scene([10], { levels: { fps: 30, peaks: peaks(loud), unmeasured: new Map() } }).worths[0]!.values;
    expect(score(0.6)[60]).toBeGreaterThan(score(0.6)[20]! * 1.1);
    expect(score(0.12)[60]).toBeCloseTo(score(0.12)[20]!, 6);
  });

  it("沒看過（解不開）的片段不能用；照片每一刻都一樣", () => {
    const { worths } = scene([5, -3], { seen: [null, null] });
    expect(Math.max(...worths[0]!.values)).toBe(0);
    expect(worths[1]!.still).toBe(true);
    expect(Math.min(...worths[1]!.values)).toBeGreaterThan(0);
  });
});

describe("挑畫面", () => {
  it("挑到夠長為止；熱鬧的地方一定挑到，拍壞的地方一定沒有", () => {
    const { worths } = scene([20, 20, 20], { seen: [footage(20), footage(20, { lively: (time) => time >= 12 && time < 14 }), footage(20)], bad: [bad("clip-1", 5, 9)] });
    const shots = chooseShots(worths, wish);
    expect(total(shots)).toBeGreaterThanOrEqual(10 - SHORTEST);
    expect(total(shots)).toBeLessThan(12);
    expect(shots[0]!.clipId).toBe("clip-2");
    expect(shots[0]!.from).toBeGreaterThan(11);
    expect(shots[0]!.to).toBeLessThan(15);
    for (const { clipId, from, to } of shots) if (clipId === "clip-1") expect(to <= 5 + 1e-6 || from >= 9 - 1e-6).toBe(true);
  });

  it("每一段都有機會：不會全部來自同一段", () => {
    const { worths } = scene([20, 20, 20, 20, 20], { seen: [footage(20, { lively: () => true }), footage(20), footage(20), footage(20), footage(20)] });
    expect(new Set(chooseShots(worths, wish).map(({ clipId }) => clipId)).size).toBeGreaterThanOrEqual(3);
  });

  it("一支長影片：分散在整支裡，畫面彼此不會靠太近", () => {
    const { worths } = scene([120]);
    const shots = inOrder(chooseShots(worths, { ...wish, target: 20 }));
    expect(shots.length).toBe(10);
    shots.slice(1).forEach((shot, index) => expect(shot.from - shots[index]!.to).toBeGreaterThanOrEqual(1 - 1e-6));
    expect(shots.at(-1)!.to - shots[0]!.from).toBeGreaterThan(60);
  });

  it("換一版：和前一版大多不一樣，而且每次算都一樣", () => {
    const { worths } = scene([60, 60]);
    const first = chooseShots(worths, wish);
    const second = chooseShots(worths, { ...wish, take: 1, used: usedOf(first) });
    const same = second.filter((shot) => first.some((old) => old.clipId === shot.clipId && Math.min(old.to, shot.to) - Math.max(old.from, shot.from) > 0.5));
    expect(same.length).toBeLessThan(second.length / 3);
    expect(chooseShots(worths, { ...wish, take: 1, used: usedOf(first) })).toEqual(second);
  });

  it("不能剪的片段整段留著，時間照算；沒有能用的畫面是空的", () => {
    const { worths } = scene([4, 20], { fixed: new Set(["clip-1"]) });
    const shots = chooseShots(worths, wish);
    expect(shots[0]).toEqual({ clipId: "clip-1", from: 0, to: 4 });
    expect(total(shots)).toBeLessThan(12);
    expect(chooseShots(scene([5], { seen: [null] }).worths, wish)).toEqual([]);
  });

  it("有人在講話的地方：整句留或整句不留，前後多留一點；剩下的時間放不下的句子就不挑", () => {
    const { worths, view } = scene([30], { said: [[3, 5], [5.2, 8], [12, 20], [24, 25.5]] });
    const phrases = phrasesIn(transcriptOf(view), view.tracks[0]!.clips[0]!);
    const near = ([from, to]: readonly [number, number], index: number) => {
      expect(phrases[index]!.from).toBeCloseTo(from, 6);
      expect(phrases[index]!.to).toBeCloseTo(to, 6);
    };
    // 前兩句只隔 0.2 秒：照比例分，不會重疊。
    ([[2.85, 5 + 0.4 / 3], [5.2 - 0.2 / 3, 8.3], [11.85, 20.3], [23.85, 25.8]] as const).forEach(near);
    const shots = chooseShots(worths, { ...wish, target: 7 });
    for (const shot of shots) {
      const touched = phrases.filter(({ from, to }) => from < shot.to - 1e-6 && shot.from < to - 1e-6);
      expect(touched.length).toBeLessThanOrEqual(1);
      if (shot.firm) expect(touched[0]).toMatchObject({ from: shot.from, to: shot.to });
      else expect(touched).toEqual([]);
    }
    expect(shots.some((shot) => shot.firm && shot.to - shot.from > 7)).toBe(false);
  });

  it("剪好的一版用了素材的哪裡", () => {
    expect(partsOf(viewOf(edit(movie([10]), { type: "trim_clip_start", clipId: "clip-1", seconds: 4 })))).toEqual([{ assetId: "asset-1", from: 4, to: 10 }]);
  });

  it("照片一張一個畫面，不會重複挑", () => {
    const { worths } = scene([-3, -3, -3]);
    expect(chooseShots(worths, wish).map(({ clipId }) => clipId).sort()).toEqual(["clip-1", "clip-2", "clip-3"]);
  });
});

describe("每個畫面放多久", () => {
  const time = (worths: readonly Worth[], target: number, beats: readonly number[] = [], length = 2) => timeShots(inOrder(chooseShots(worths, { target, length, take: 0, used: [] })), worths, { target, fps: 30, length, beats });

  it("加起來剛好是想要的長度，都落在整數格", () => {
    const shots = time(scene([20, 20, 20]).worths, 15);
    expect(total(shots)).toBeCloseTo(15, 6);
    for (const { from, to } of shots) expect([from * 30, to * 30].every((frame) => Math.abs(frame - Math.round(frame)) < 1e-6)).toBe(true);
  });

  it("有音樂：每次換畫面都在拍子上，總長還是一樣", () => {
    const beats = Array.from({ length: 60 }, (_, index) => 0.23 + index * 0.51);
    const shots = time(scene([20, 20, 20]).worths, 15, beats);
    let now = 0;
    for (const shot of shots.slice(0, -1)) {
      now += shot.to - shot.from;
      expect(Math.min(...beats.map((beat) => Math.abs(beat - now)))).toBeLessThan(1 / 30);
    }
    expect(total(shots)).toBeCloseTo(15, 6);
  });

  it("影片不夠長：把畫面拉長，但不碰拍壞的地方；還是不夠就短一點", () => {
    const { worths } = scene([10], { bad: [bad("clip-1", 4, 5)] });
    const shots = time(worths, 8);
    expect(total(shots)).toBeCloseTo(8, 6);
    for (const { from, to } of shots) expect(to <= 4 + 1e-6 || from >= 5 - 1e-6).toBe(true);
    expect(total(time(worths, 30))).toBeLessThanOrEqual(9 + 1e-6);
  });

  it("同一段裡只隔一點點的兩個畫面直接連著放，不會抽一下", () => {
    const shots = time(scene([11]).worths, 10);
    shots.slice(1).forEach((shot, index) => {
      const gap = shot.from - shots[index]!.to;
      expect(gap < 1e-6 || gap >= 0.6 - 1e-6).toBe(true);
    });
  });

  it("把最精彩的搬到最前面：同一段的其他畫面不會用到它的地方", () => {
    const { worths } = scene([20], { seen: [footage(20, { lively: (time) => time >= 12 && time < 14 })] });
    const chosen = chooseShots(worths, wish);
    const shots = timeShots([chosen[0]!, ...inOrder(chosen.slice(1))], worths, { target: 10, fps: 30, length: 2, beats: [] });
    expect(shots[0]!.from).toBeGreaterThan(11);
    expect(total(shots)).toBeCloseTo(10, 6);
    const sorted = inOrder(shots);
    sorted.slice(1).forEach((shot, index) => expect(shot.from).toBeGreaterThanOrEqual(sorted[index]!.to - 1e-6));
  });

  it("整句話不會被縮短，其他畫面讓出時間；延伸時不會碰到沒挑中的句子", () => {
    const { worths } = scene([30], { said: [[6, 10], [14, 15], [20, 21]] });
    const phrase = worths[0]!.phrases[0]!;
    const shots = timeShots([{ clipId: "clip-1", from: 2, to: 4 }, { clipId: "clip-1", from: phrase.from, to: phrase.to, firm: true }, { clipId: "clip-1", from: 16, to: 18 }], worths, { target: 12, fps: 30, length: 2, beats: [] });
    expect(shots[1]!.from).toBeCloseTo(phrase.from, 1);
    expect(shots[1]!.to).toBeCloseTo(phrase.to, 1);
    expect(shots[0]!.to).toBeLessThanOrEqual(phrase.from + 1 / 30);
    expect(shots[2]!.from).toBeGreaterThanOrEqual(worths[0]!.phrases[1]!.to - 1 / 30);
    expect(shots[2]!.to).toBeLessThanOrEqual(worths[0]!.phrases[2]!.from + 1 / 30);
    expect(total(shots)).toBeCloseTo(12, 1);
  });

  it("連著講的兩句話中間不剪；中間夾著一句沒挑中的就要剪", () => {
    const join = (said: ReadonlyArray<readonly [number, number]>, chosen: readonly number[]) => {
      const { worths } = scene([30], { said });
      const { phrases } = worths[0]!;
      return timeShots(chosen.map((index) => ({ clipId: "clip-1", from: phrases[index]!.from, to: phrases[index]!.to, firm: true })), worths, { target: 30, fps: 30, length: 2, beats: [] });
    };
    const together = join([[3, 5], [5.9, 8]], [0, 1]);
    expect(together[1]!.from).toBe(together[0]!.to);
    const apart = join([[3, 5], [5.1, 5.4], [5.5, 8]], [0, 2]);
    expect(apart[1]!.from).toBeGreaterThan(apart[0]!.to + 0.2);
  });

  it("照片從頭開始放，最多放到它原本的長度", () => {
    const { worths } = scene([-3, 20]);
    const photo = time(worths, 10).find(({ clipId }) => clipId === "clip-1")!;
    expect(photo.from).toBe(0);
    expect(photo.to).toBeLessThanOrEqual(3);
  });
});

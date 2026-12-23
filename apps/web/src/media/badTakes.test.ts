import type { ClipView } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { alike, repeats, type Portrait } from "./alike";
import { badParts, planBadTakes, surelyBad, type BadPart, type Findings } from "./badTakes";
import { thumbnailOf } from "./follow";
import { lookOf, type Look } from "./looks";
import { pyramidOf, type Grey } from "./motion";
import type { CameraTrack } from "./steady";
import { edit, fakeShot, movie, viewOf, type FakeShot } from "./testing";

/** 方塊拼成的圖：到處都有硬邊。blur 是模糊幾次（每次和左右、上下的鄰居平均）。 */
function tiles(blur = 0, width = 320, height = 180): Grey {
  let pixels = Float64Array.from({ length: width * height }, (_, index) => (Math.imul(Math.floor((index % width) / 7) * 31 + Math.floor(index / width / 7) * 17 + 5, 2654435761) >>> 24));
  for (let pass = 0; pass < blur; pass += 1) {
    for (const step of [1, width]) pixels = pixels.map((value, index) => (value * 2 + (pixels[index - step] ?? value) + (pixels[index + step] ?? value)) / 4);
  }
  return { width, height, pixels: Uint8Array.from(pixels, Math.round) };
}

describe("一格畫面看起來怎麼樣", () => {
  it("越模糊分數越低；清楚的 0.5 以上，明顯模糊的 0.25 以下", () => {
    const [crisp, soft, blurry] = [0, 3, 14].map((blur) => lookOf(tiles(blur)).sharp) as [number, number, number];
    expect(crisp).toBeGreaterThan(0.5);
    expect(soft).toBeLessThan(crisp);
    expect(blurry).toBeLessThan(0.25);
  });

  it("主角清楚、背景模糊：算清楚", () => {
    const [sharp, soft] = [tiles(0), tiles(14)];
    // 中間四成的寬度是清楚的。
    const mixed = sharp.pixels.map((value, index) => (Math.abs((index % 320) - 160) < 64 ? value : soft.pixels[index]!));
    expect(lookOf({ ...sharp, pixels: mixed }).sharp).toBeGreaterThan(0.5);
  });

  it("沒有紋路的看不出來；亮度分得出夜景和口袋", () => {
    const plain = { width: 320, height: 180, pixels: new Uint8Array(320 * 180).fill(120) };
    expect(lookOf(plain)).toEqual({ sharp: NaN, light: 120, bright: 120 });
    const night = plain.pixels.map((_, index) => (index % 10 === 0 ? 200 : 8));
    expect(lookOf({ ...plain, pixels: night }).bright).toBe(200);
    expect(lookOf({ ...plain, pixels: plain.pixels.map(() => 9) }).bright).toBe(9);
  });
});

const GOOD: Look = { sharp: 0.7, light: 120, bright: 220 };

/** 假的紀錄：10 格一秒的樣子、30 格一秒的鏡頭。at 給第幾秒長什麼樣，swing 給鏡頭在哪裡（畫面寬度的幾倍）。 */
function seen(seconds: number, at: (time: number) => Partial<Look> = () => ({}), swing: (time: number) => number = () => 0, cuts: number[] = []) {
  const times = Float64Array.from({ length: seconds * 30 }, (_, index) => index / 30);
  const camera: CameraTrack = { times, x: Float64Array.from(times, (time, index) => (index ? swing(time) - swing(times[index - 1]!) : 0)), y: new Float64Array(times.length), angle: new Float64Array(times.length), cuts: cuts.map((time) => Math.round(time * 30)), ratio: 9 / 16 };
  const moments = Float64Array.from({ length: seconds * 10 }, (_, index) => index / 10);
  return { camera, looks: { times: moments, looks: Array.from(moments, (time) => ({ ...GOOD, ...at(time) })) } };
}

const clipsOf = (doc: ReturnType<typeof movie>) => viewOf(doc).tracks.find((track) => track.id === "video-main")!.clips;
const findings = (footage: Findings["footage"], more: Partial<Findings> = {}): Findings => ({ footage, photos: new Map(), portraits: [], ...more });
const partsOf = (doc: ReturnType<typeof movie>, found: Findings) => badParts(viewOf(doc), clipsOf(doc), found).map(({ clipId, from, to, whole, reasons, like }) => [clipId, Math.round(from * 10) / 10, Math.round(to * 10) / 10, reasons.join("+") + (whole ? "（整段）" : "") + (like ? `像${like}` : "")]);

describe("哪裡拍壞了", () => {
  const doc = movie([10]);
  const find = (footage: ReturnType<typeof seen>, project = doc) => partsOf(project, findings(new Map(clipsOf(project).map((clip) => [clip.id, footage]))));

  it("太暗、模糊、來回猛晃都找得到，時間對；好的影片什麼都不列", () => {
    expect(find(seen(10))).toEqual([]);
    expect(find(seen(10, (time) => (time >= 4 && time < 6 ? { bright: 12, sharp: NaN } : {})))).toEqual([["clip-1", 4, 6, "dark"]]);
    expect(find(seen(10, (time) => (time >= 7 && time < 9 ? { sharp: 0.2 } : {})))).toEqual([["clip-1", 7, 9, "blurry"]]);
    const [[, from, to, why]] = find(seen(10, undefined, (time) => (time > 4 && time < 6 ? 0.1 * Math.sin(2 * Math.PI * 2 * (time - 4)) : 0))) as [[string, number, number, string]];
    expect(why).toBe("shaky");
    expect(Math.abs(from - 4) + Math.abs(to - 6)).toBeLessThan(0.8);
  });

  it("不誤判：平常的手震、故意快速轉一次鏡頭、一格糊掉、不到半秒的模糊", () => {
    expect(find(seen(10, undefined, (time) => 0.01 * Math.sin(2 * Math.PI * 2 * time)))).toEqual([]);
    expect(find(seen(10, undefined, (time) => Math.min(1, Math.max(0, (time - 5) * 3))))).toEqual([]);
    expect(find(seen(10, (time) => (time === 5 ? { sharp: 0.1 } : {})))).toEqual([]);
    expect(find(seen(10, (time) => (time >= 5 && time < 5.4 ? { sharp: 0.1 } : {})))).toEqual([]);
  });

  it("特別清楚的影片突然變差也算模糊；本來就比較柔的影片不會整支都被列", () => {
    expect(find(seen(10, (time) => ({ sharp: time >= 3 && time < 5 ? 0.45 : 1.2 })))).toEqual([["clip-1", 3, 5, "blurry"]]);
    expect(find(seen(10, () => ({ sharp: 0.35 })))).toEqual([]);
    expect(find(seen(10, () => ({ sharp: 0.2 })))).toEqual([["clip-1", 0, 10, "blurry（整段）"]]);
    // 剪好的影片，下一個鏡頭本來就比較柔：和它自己的場景比。
    const softer = (time: number) => ({ sharp: time >= 6 ? 0.4 : 1.2 });
    expect(find(seen(10, softer))).toEqual([["clip-1", 6, 10, "blurry"]]);
    expect(find(seen(10, softer, undefined, [6]))).toEqual([]);
  });

  it("同一處有兩種原因：佔多的先說；全黑的不用再說它模糊", () => {
    const fades = (time: number) => (time >= 4 && time < 5 ? { bright: 5, sharp: 0.1 } : time >= 5 && time < 7 ? { sharp: 0.1 } : {});
    expect(find(seen(10, fades))).toEqual([["clip-1", 4, 7, "blurry+dark"]]);
    expect(find(seen(10, (time) => (time >= 4 && time < 6 ? { bright: 5, sharp: 0.1 } : {})))).toEqual([["clip-1", 4, 6, "dark"]]);
  });

  it("中間好的不到半秒連在一起；剩下的零頭一起列進去", () => {
    const bad = (from: number, to: number) => (time: number) => time >= from - 1e-6 && time < to - 1e-6;
    const [one, two] = [bad(2, 3), bad(3.4, 5)];
    expect(find(seen(10, (time) => (one(time) || two(time) ? { bright: 5 } : {})))).toEqual([["clip-1", 2, 5, "dark"]]);
    expect(find(seen(10, (time) => (bad(0.5, 2)(time) || bad(9, 9.7)(time) ? { bright: 5 } : {})))).toEqual([["clip-1", 0, 2, "dark"], ["clip-1", 9, 10, "dark"]]);
  });

  it("變速、倒轉的片段：列的是片段裡的時間", () => {
    const late = seen(10, (time) => (time >= 8 ? { bright: 5 } : {}));
    const fast = edit(doc, { type: "set_clip_speed", clipId: "clip-1", speed: { rate: 2 } });
    expect(find(late, fast)).toEqual([["clip-1", 4, 5, "dark"]]);
    const back = edit(doc, { type: "set_clip_speed", clipId: "clip-1", speed: { rate: 1, reverse: true } });
    expect(find(late, back)).toEqual([["clip-1", 0, 2, "dark"]]);
  });

  it("照片只看模糊和太暗；有字幕的地方先不勾", () => {
    const photos = movie([-3, -3, -3]);
    const looks = new Map([["clip-1", GOOD], ["clip-2", { ...GOOD, sharp: 0.2 }], ["clip-3", { sharp: NaN, light: 5, bright: 9 }]]);
    expect(partsOf(photos, findings(new Map(), { photos: looks }))).toEqual([["clip-2", 0, 3, "blurry（整段）"], ["clip-3", 0, 3, "dark（整段）"]]);
    const talking = edit(doc, { type: "add_caption", caption: { id: "cap", text: "你好", start: 4.5, duration: 1 } });
    const [part] = badParts(viewOf(talking), clipsOf(talking), findings(new Map([["clip-1", seen(10, (time) => (time >= 4 && time < 6 ? { bright: 5 } : {}))]])));
    expect([part!.spoken, surelyBad(part!), surelyBad({ ...part!, spoken: false })]).toEqual([true, false, true]);
  });
});

/** 一段影片的三張代表畫面。 */
const portrait = (clip: ClipView, ...shots: FakeShot[]): Portrait => ({
  clip,
  pictures: shots.map((shot) => {
    const grey = fakeShot(shot);
    const rgba = Uint8ClampedArray.from({ length: grey.pixels.length * 4 }, (_, index) => grey.pixels[index >> 2]!);
    return { pyramid: pyramidOf(grey), thumb: thumbnailOf({ pixels: rgba, width: grey.width, height: grey.height }, grey.width) };
  }),
});

describe("拍重複", () => {
  const doc = movie([4, 6, 5, 4]);
  const [one, two, three, four] = clipsOf(doc) as [ClipView, ClipView, ClipView, ClipView];
  const still = (shot: FakeShot) => [shot, shot, shot];

  it("同一個地方差一點點角度、亮度算重複；不同的地方不算", () => {
    const first = portrait(one, ...still({}));
    expect(alike(first, portrait(two, ...still({ x: 14, y: -6, zoom: 1.03, gain: 0.85 })))).toBe(true);
    expect(alike(first, portrait(two, ...still({ place: 1 })))).toBe(false);
    // 只有開頭一樣，後面轉到別的地方去了。
    expect(alike(first, portrait(two, {}, { place: 1 }, { place: 2 }))).toBe(false);
  });

  it("同一支影片剪開的兩段不算；同一段放了兩次才算", () => {
    const split = edit(doc, { type: "split_clip", clipId: "clip-1", at: 2, newClipId: "right" });
    const [left, right] = clipsOf(split) as [ClipView, ClipView];
    expect(alike(portrait(left, ...still({})), portrait(right, ...still({})))).toBe(false);
    expect(alike(portrait(left, ...still({})), portrait({ ...left, id: "copy" }, ...still({})))).toBe(true);
  });

  it("一群很像的只留最好的一段，其他都說像那一段", () => {
    const portraits = [portrait(one, ...still({})), portrait(two, ...still({ x: 5 })), portrait(three, ...still({ place: 1 })), portrait(four, ...still({ x: -5 }))];
    expect([...repeats(portraits, () => true, (a, b) => a.duration > b.duration)]).toEqual([["clip-1", "clip-2"], ["clip-4", "clip-2"]]);
  });

  it("留清楚的；差不多清楚就留能用得比較長的；講的話不一樣不算重複；已經整段拍壞的不用再說一次", () => {
    const portraits = [portrait(one, ...still({})), portrait(two, ...still({ x: 5 }))];
    const footage = (first: ReturnType<typeof seen>, second: ReturnType<typeof seen>) => new Map([["clip-1", first], ["clip-2", second]]);
    const pair = movie([4, 6]);
    expect(partsOf(pair, findings(footage(seen(4), seen(6)), { portraits }))).toEqual([["clip-1", 0, 4, "same（整段）像clip-2"]]);
    expect(partsOf(pair, findings(footage(seen(4), seen(6, () => ({ sharp: 0.4 }))), { portraits }))).toEqual([["clip-2", 0, 6, "same（整段）像clip-1"]]);
    expect(partsOf(pair, findings(footage(seen(4), seen(6, () => ({ bright: 3 }))), { portraits }))).toEqual([["clip-2", 0, 6, "dark（整段）"]]);
    const talk = edit(pair, ...["第一段", "第二段"].map((text, index) => ({ type: "add_caption", caption: { id: `cap-${index}`, text, start: index * 4 + 1, duration: 2 } }) as const));
    expect(partsOf(talk, findings(footage(seen(4), seen(6)), { portraits }))).toEqual([]);
  });
});

describe("剪掉勾選的", () => {
  const part = (clipId: string, from: number, to: number, whole = false): BadPart => ({ clipId, from, to, whole, reasons: ["dark"], spoken: false });
  const cut = (doc: ReturnType<typeof movie>, ...parts: BadPart[]) => {
    const plan = planBadTakes(viewOf(doc), parts, () => "new");
    return { ...plan, after: plan.command ? clipsOf(edit(doc, plan.command)).map(({ assetId, start, duration, sourceStart }) => [assetId, start, duration, sourceStart]) : null };
  };

  it("中間的剪掉、整段的刪掉，後面往前補；時間對到格子", () => {
    const { after, ranges, seconds } = cut(movie([4, 6, 5]), part("clip-1", 1.01, 2.02), part("clip-2", 0, 6, true));
    expect(ranges).toEqual([{ start: 1, end: 61 / 30 }, { start: 4, end: 10 }]);
    expect(seconds).toBeCloseTo(6 + 31 / 30, 9);
    expect(after).toEqual([["asset-1", 0, 1, 0], ["asset-1", 1, expect.closeTo(59 / 30, 5), expect.closeTo(61 / 30, 5)], ["asset-3", expect.closeTo(89 / 30, 5), 5, 0]]);
  });

  it("整段刪掉時，它的字幕一起刪，別段的字幕跟著往前移", () => {
    const doc = edit(movie([4, 6]), ...([["a", 1], ["b", 5]] as const).map(([id, start]) => ({ type: "add_caption", caption: { id, text: `第 ${id} 句`, start, duration: 2 } }) as const));
    const after = viewOf(edit(doc, planBadTakes(viewOf(doc), [part("clip-1", 0, 4, true)]).command!));
    expect(after.captions.map(({ id, start, end }) => [id, start, end])).toEqual([["b", 1, 3]]);
  });

  it("同一段又重複又有拍壞的地方都勾了：只剪一次；全部都勾的話不給剪", () => {
    expect(cut(movie([4, 6]), part("clip-1", 0, 4, true), part("clip-1", 1, 2)).ranges).toEqual([{ start: 0, end: 4 }]);
    expect(cut(movie([4]), part("clip-1", 0, 4, true))).toMatchObject({ command: null, nothingLeft: true });
    expect(cut(movie([4]))).toMatchObject({ command: null, nothingLeft: false, ranges: [] });
  });
});

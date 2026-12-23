import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipView } from "@cut/project-adapter";
import { nearest } from "./badTakes";
import type { OpenFootage, WatchJob } from "./footage";
import { secondsToWatch, skimFootage } from "./footageScan";
import type { LinkedMedia } from "./library";
import { planSkim, stitch, type SkimPlan } from "./skim";
import { swayOf } from "./steady";
import { edit, footage, linkedAssets, movie, viewOf } from "./testing";

const GREY = new Uint8ClampedArray(320 * 180 * 4).fill(120);
/** 假的「打開影片」：每一塊花多久、哪一支解不開都自己定，看手機快慢不同時各看了多少。 */
const phone = vi.hoisted(() => ({ clock: 0, perBlock: 0, opened: [] as string[], closed: 0, unreadable: new Set<string>(), watched: [] as Array<{ name: string; from: number; to: number }> }));
vi.mock("./footage", async (original) => ({
  ...(await original<typeof import("./footage")>()),
  openFootage: async ({ file: { name } }: LinkedMedia): Promise<OpenFootage | null> => {
    phone.opened.push(name);
    if (phone.unreadable.has(name)) return null;
    return {
      async watch({ from, to, watcher }: WatchJob, { signal, onSeconds }) {
        phone.watched.push({ name, from, to });
        // 每兩秒一格就好：這裡測的是看哪幾塊，不是看到什麼。
        for (let time = 2 * Math.ceil(from / 2 - 1e-6); time < to - 1e-6; time += 2) {
          signal.throwIfAborted();
          if (watcher.wants(time)) watcher.look(time, { width: 320, height: 180, pixels: GREY });
        }
        phone.clock += phone.perBlock;
        onSeconds(to - from);
      },
      close: () => {
        phone.closed += 1;
      },
    };
  },
}));

const clipsOf = (view: ReturnType<typeof viewOf>): ClipView[] => [...view.tracks[0]!.clips];
const plan = (seconds: readonly number[], options: { seconds?: number; take?: number } = {}, loud: (time: number) => number = () => 0): SkimPlan => {
  const view = viewOf(movie(seconds));
  const levels = { fps: 30, peaks: Float32Array.from({ length: Math.ceil(view.duration * 30) + 1 }, (_, frame) => loud(frame / 30)), unmeasured: new Map() };
  return planSkim(view, clipsOf(view), levels, { seconds: 30, take: 0, ...options });
};
const byTime = (blocks: SkimPlan["blocks"]) => [...blocks].sort((a, b) => a.clip.start - b.clip.start || a.from - b.from);

describe("影片很長：先看哪裡", () => {
  it("切成小塊，全部看完剛好是整支：不重疊、不漏掉", () => {
    const { blocks, enough, patience } = plan([1200]);
    const sorted = byTime(blocks);
    expect(sorted[0]!.from).toBe(0);
    expect(sorted.at(-1)!.to).toBeCloseTo(1200, 6);
    for (const [index, block] of sorted.slice(1).entries()) expect(block.from).toBeCloseTo(sorted[index]!.to, 6);
    expect(enough).toBe(90);
    expect(patience).toBeGreaterThan(0);
  });

  it("不管看到哪裡停，看過的都平均分散在整支影片", () => {
    const { blocks } = plan([1200], { seconds: 60 });
    for (const count of [8, 16, 32, 45, 90]) {
      const places = blocks.slice(0, count).map(({ from }) => from).sort((a, b) => a - b);
      const gaps = [...places, 1200].map((place, index) => place - (places[index - 1] ?? 0));
      expect(Math.max(...gaps), `看了 ${count} 塊`).toBeLessThan((2.6 * 1200) / count);
    }
  });

  it("同一帶先看最大聲的；整支一樣大聲就看中間", () => {
    const first = (blocks: SkimPlan["blocks"]) => blocks.slice(0, 23).some(({ from, to }) => from <= 502 && 502 < to);
    expect(first(plan([1200], {}, (time) => (time >= 500 && time < 504 ? 0.9 : 0.1)).blocks)).toBe(true);
    expect(first(plan([1200], {}, (time) => (time >= 480 && time < 484 ? 0.9 : 0.1)).blocks)).toBe(false);
    const [opening] = plan([1200]).blocks;
    expect(opening!.from, "第一帶大約 52 秒長，先看中間").toBeGreaterThan(15);
    expect(opening!.to).toBeLessThan(37);
  });

  it("很多段的時候，第一輪每一段都看得到；照片不用看", () => {
    const { blocks } = plan([...Array.from({ length: 40 }, () => 30), -5]);
    expect(new Set(blocks.slice(0, 40).map(({ clip }) => clip.id)).size).toBe(40);
    expect(blocks.some(({ clip }) => clip.id === "clip-41")).toBe(false);
  });

  it("定格、很短的片段也看得到那一格，不會跑到影片外面", () => {
    const doc = edit(movie([10, 0.1]), { type: "set_clip_speed", clipId: "clip-1", speed: null });
    const view = viewOf(doc);
    const [long, short] = clipsOf(view) as [ClipView, ClipView];
    const still: ClipView = { ...long, sourceStart: 9.98, sourceDuration: 0, timing: { source: 0, rate: 0, curve: null, reverse: false, sound: "mute" } as ClipView["timing"] };
    const { blocks } = planSkim(view, [still, short], null, { seconds: 15, take: 0 });
    expect(blocks).toHaveLength(2);
    expect(blocks[0]!.from).toBeLessThanOrEqual(9.98);
    expect(blocks.map(({ from, to }) => to - from).every((length) => length >= 0.5 - 1e-9)).toBe(true);
    expect(blocks.every(({ from }) => from >= 0)).toBe(true);
  });

  it("倒著播、加快的片段：大聲的地方對得到素材的那幾秒", () => {
    const view = viewOf(edit(movie([400]), { type: "set_clip_speed", clipId: "clip-1", speed: { rate: 2, reverse: true, sound: "keep" } }));
    // 時間軸第 50～52 秒＝素材第 296～300 秒（倒著、兩倍速）。
    const levels = { fps: 30, peaks: Float32Array.from({ length: 6001 }, (_, frame) => (frame >= 1500 && frame < 1560 ? 0.9 : 0.1)), unmeasured: new Map() };
    const { blocks } = planSkim(view, clipsOf(view), levels, { seconds: 30, take: 0 });
    expect(blocks.slice(0, 23).some(({ from, to }) => from <= 298 && 298 < to)).toBe(true);
  });

  it("之後的版本：先用看過的，不夠挑才再看", () => {
    expect(plan([1200], { seconds: 60 })).toMatchObject({ enough: 180 });
    expect(plan([1200], { seconds: 60, take: 1 })).toMatchObject({ enough: 360, patience: 0 });
  });
});

describe("看過的幾塊接成一份", () => {
  const seen = footage(100, undefined, undefined, (time) => (time > 50 ? 0.001 : 0));

  it("沒看的地方是空的；每一塊的開頭算換了鏡頭，不會被當成鏡頭突然飛走", () => {
    const whole = stitch([{ footage: seen, from: 10, to: 14 }, { footage: seen, from: 40, to: 44 }]);
    expect(whole.camera.times).toHaveLength(80);
    expect(whole.camera.cuts).toEqual([40]);
    expect(whole.looks.looks).toHaveLength(whole.looks.times.length);
    expect(whole.action.values).toHaveLength(whole.action.times.length);
    expect(nearest(whole.looks.times, 12)).toBe(20);
    expect(nearest(whole.looks.times, 30)).toBe(-1);
    expect(Math.max(...swayOf(whole.camera))).toBeLessThan(0.001);
    expect([...whole.camera.times].every((time, index, all) => index === 0 || time > all[index - 1]!)).toBe(true);
  });

  it("本來就有換鏡頭的地方照樣對；一塊都沒有的是空的", () => {
    const cut = { ...seen, camera: { ...seen.camera, cuts: [420] } };
    expect(stitch([{ footage: cut, from: 10, to: 14 }, { footage: cut, from: 40, to: 44 }]).camera.cuts).toEqual([40, 60]);
    // 沒看到畫面的那一塊不佔位子。
    expect(stitch([{ footage: seen, from: 200, to: 204 }, { footage: seen, from: 40, to: 44 }]).camera.cuts).toEqual([]);
    expect(stitch([]).camera.times).toHaveLength(0);
  });
});

describe("一塊一塊看，看夠了就停", () => {
  beforeEach(() => {
    Object.assign(phone, { clock: 0, perBlock: 0, opened: [], closed: 0, unreadable: new Set(), watched: [] });
    vi.spyOn(performance, "now").mockImplementation(() => phone.clock);
  });
  afterEach(() => vi.restoreAllMocks());

  const film = (seconds: readonly number[]) => {
    const doc = movie(seconds);
    return { view: viewOf(doc), media: linkedAssets(doc) };
  };
  const look = async ({ view, media }: ReturnType<typeof film>, options: { seconds?: number; take?: number; signal?: AbortSignal } = {}) => {
    const progress: number[] = [];
    const result = await skimFootage(planSkim(view, clipsOf(view), null, { seconds: 30, take: 0, ...options }), media, { signal: options.signal ?? new AbortController().signal, onProgress: (value) => progress.push(value) });
    expect(progress, "進度只會往前").toEqual([...progress].sort((a, b) => a - b));
    expect(progress.every((value) => value > 0 && value <= 1)).toBe(true);
    return { ...result, progress };
  };

  it("手機快：等得到就全部看完；手機慢：看夠了就停，等多久都有上限", async () => {
    phone.perBlock = 100;
    const fast = await look(film([1200]));
    expect(fast.partly).toBeNull();
    expect(fast.progress.at(-1)).toBeCloseTo(1, 6);

    phone.perBlock = 1000;
    phone.clock = 0;
    const usual = await look(film([1200]));
    expect(phone.clock).toBe(60_000);
    expect(usual.partly).toMatchObject({ seconds: 240, total: 1200 });
    expect(usual.progress.at(-1)).toBeCloseTo(1, 6);

    phone.perBlock = 5000;
    phone.clock = 0;
    const slow = await look(film([1200]));
    expect(slow.partly!.seconds, "至少看成品的三倍").toBeGreaterThanOrEqual(90);
    expect(slow.partly!.seconds).toBeLessThan(95);
    expect(slow.footage.get("clip-1")!.camera.times).toHaveLength(slow.partly!.seconds / 2);
  });

  it("換一版：看過的不用重看；找過拍壞的也算看過", async () => {
    const film1 = film([1200]);
    phone.perBlock = 1000;
    const first = await look(film1);
    const count = phone.watched.length;
    const second = await look(film1, { take: 1 });
    expect(phone.watched).toHaveLength(count);
    expect(second.partly).toEqual(first.partly);
    // 換個長度從頭剪：上次看的就夠挑了，不用再等一分鐘。
    expect((await look(film1, { seconds: 60 })).partly).toEqual(first.partly);
    expect(phone.watched).toHaveLength(count);
    // 看過的不夠挑：再看一點。進度只算這次要看的，不會一開始就跳到一半（「約剩幾分鐘」才準）。
    const more = await look(film1, { take: 3 });
    expect(more.progress[0]).toBeLessThan(0.1);
    expect(more.progress.at(-1)).toBeCloseTo(1, 6);
    expect(phone.watched.length).toBeGreaterThan(count);
    expect(phone.watched.length).toBeLessThan(count + 40);
    expect(new Set(phone.watched.map(({ from }) => from)).size, "每一塊只看一次").toBe(phone.watched.length);
    expect(secondsToWatch(clipsOf(film1.view), film1.media), "防手震要每一格都看，這樣還不算看完").toBe(1200);
  });

  it("很多支影片：一支一支開、看完就關；解不開的不算、沒輪到的分開說", async () => {
    phone.perBlock = 10_000;
    phone.unreadable.add("1.mov");
    const { footage: seen, partly } = await look(film(Array.from({ length: 60 }, () => 20)));
    expect(phone.opened[0]).toBe("1.mov");
    expect(phone.closed).toBe(phone.opened.length - 1);
    expect(seen.has("clip-1")).toBe(false);
    expect(partly!.missed.has("clip-1"), "解不開的不是沒輪到").toBe(false);
    expect(partly!.missed.size).toBeGreaterThan(0);
    expect(seen.size + partly!.missed.size).toBe(59);
    expect(partly!.total).toBe(59 * 20);
  });

  it("取消：馬上停，已經看過的留著，下次接著看", async () => {
    const task = new AbortController();
    const long = film([1200]);
    phone.perBlock = 1000;
    const { view, media } = long;
    const watching = skimFootage(planSkim(view, clipsOf(view), null, { seconds: 30, take: 0 }), media, { signal: task.signal, onProgress: () => (phone.watched.length === 5 ? task.abort() : undefined) });
    await expect(watching).rejects.toThrow();
    expect(phone.closed).toBe(1);
    phone.watched = [];
    phone.clock = 0;
    const again = await look(long);
    expect(phone.watched).toHaveLength(60);
    expect(again.partly!.seconds).toBe(260);
  });
});

import { describe, expect, it } from "vitest";
import type { ClipTiming } from "@cut/project-adapter";
import { barHeight, keyIsEnough, nextBatch, SlotCache, stripMarks, TILE, tileTime, type StripClip } from "./filmstrip";

const FPS = 30;
const clip = (patch: Partial<StripClip> = {}): StripClip => ({ sourceStart: 0, duration: 10, timing: null, ...patch });
const timing = (patch: Partial<ClipTiming>): ClipTiming => ({ source: 10, rate: 1, curve: null, reverse: false, sound: "keep", ...patch });
const marks = (value: StripClip, pps: number, from = 0, to = Infinity) => stripMarks(value, { pitch: TILE, pps, fps: FPS, from, to });
const times = (value: StripClip, pps: number) => marks(value, pps).map((mark) => Number(tileTime(mark, value, FPS).toFixed(3)));

describe("縮圖排在哪、看第幾秒", () => {
  it("原速：一格蓋住 40 像素，對齊素材的時間", () => {
    expect(marks(clip(), 16)).toEqual([0, 1, 2, 3].map((index) => ({ left: index * 40, from: index * 2.5, to: (index + 1) * 2.5 })));
    // 從第 3 秒開始用：第一格被切掉一部分，看的是片段的第一格畫面，不是已經剪掉的第 2.5 秒。
    const cut = clip({ sourceStart: 3, duration: 5 });
    expect(marks(cut, 16).map((mark) => mark.left)).toEqual([-8, 32, 72]);
    expect(times(cut, 16)).toEqual([3, 5, 7.5]);
  });

  it("拉片段的頭，畫面留在原地：同一刻的位置只差片段開頭移動的距離", () => {
    const before = marks(clip({ sourceStart: 3, duration: 5 }), 16);
    const after = marks(clip({ sourceStart: 3.5, duration: 4.5 }), 16);
    const place = (list: typeof before, time: number) => list.find((mark) => mark.from === time)!.left;
    expect(place(before, 5) - place(after, 5)).toBeCloseTo(0.5 * 16, 9);
  });

  it("放大一倍，一半的格子和剛才是同一張", () => {
    const small = times(clip({ duration: 60 }), 8);
    const large = new Set(times(clip({ duration: 60 }), 16));
    expect(small.every((time) => large.has(time))).toBe(true);
  });

  it("只算看得到的那一段；超出片段的不算", () => {
    expect(marks(clip({ duration: 100 }), 40, 400, 520).map((mark) => mark.left)).toEqual([400, 440, 480]);
    expect(marks(clip(), 16, 200, 300)).toEqual([]);
    expect(marks(clip({ duration: 0 }), 16)).toEqual([]);
    // 右邊只露出一點點也要畫。
    expect(marks(clip({ duration: 2.6 }), 16)).toHaveLength(2);
  });

  it("加快兩倍：一格蓋住兩倍的素材，最後一格不超出用到的範圍", () => {
    const fast = clip({ sourceStart: 1, duration: 5, timing: timing({ source: 10, rate: 2 }) });
    expect(times(fast, 16)).toEqual([1, 5, 10]);
    const short = clip({ sourceStart: 0, duration: 2.51, timing: null });
    expect(times(short, 16)).toEqual([0, 2.477]);
    // 每秒走兩倍的素材，最後一格就要多退一倍：看的是片段裡真的有的那一格，不是剪掉的下一格。
    expect(times(clip({ duration: 5.01, timing: timing({ source: 10.02, rate: 2 }) }), 16)).toEqual([0, 5, 9.953]);
  });

  it("倒轉、曲線從片段開頭排；定格整段同一張", () => {
    const back = clip({ sourceStart: 2, timing: timing({ reverse: true }) });
    const list = marks(back, 16);
    expect(list.map((mark) => mark.left)).toEqual([0, 40, 80, 120]);
    expect(list[0]!.from).toBeCloseTo(12 - 1 / 30, 3);
    expect(list[0]!.to).toBeLessThan(list[0]!.from);
    const curve = clip({ timing: timing({ curve: [[0, 0.5], [1, 1.5]] }) });
    const steps = marks(curve, 16).map((mark) => mark.to - mark.from);
    expect(steps.every((step, index) => index === 0 || step > steps[index - 1]!)).toBe(true);
    expect(new Set(times(clip({ sourceStart: 4, timing: timing({ source: 0 }) }), 16))).toEqual(new Set([4]));
  });
});

describe("解哪一格", () => {
  it("離關鍵畫面近就用它；遠的才一路解過去，太貴的不解", () => {
    const hd = 1920 * 1080;
    expect(keyIsEnough(0.8, 2.5, hd)).toBe(true);
    expect(keyIsEnough(0.9, 1.25, hd)).toBe(false);
    // 4K 一秒一個關鍵畫面：解大半秒就超過了。
    expect(keyIsEnough(0.9, 1.25, 3840 * 2160)).toBe(true);
    expect(keyIsEnough(0, 0, hd)).toBe(true);
  });

  it("波形高度：底噪不畫、不會超出", () => {
    expect([0, 40, 90, 100].map(barHeight)).toEqual([0, 0, 1, 1]);
    expect(barHeight(70)).toBeCloseTo(0.556, 2);
  });
});

describe("縮圖放在哪一格", () => {
  it("剛好那一刻優先；沒有就給最接近的，差太多不給", () => {
    const cache = new SlotCache(4);
    const [a, b] = [cache.take(1, 0), cache.take(1, 5)];
    expect(a).not.toBe(b);
    expect(cache.find(1, 5, 0)).toBe(b);
    expect(cache.find(1, 4, 2)).toBe(b);
    expect(cache.find(1, 2.6, 2)).toBeNull();
    expect(cache.find(2, 5, 100)).toBeNull();
    expect(cache.has(1, 5)).toBe(true);
    expect(cache.has(1, 4)).toBe(false);
    expect(cache.take(1, 5)).toBe(b);
  });

  it("滿了就換掉最久沒用到的；格子不會重複給", () => {
    const cache = new SlotCache(3);
    const slots = [0, 1, 2].map((time) => cache.take(1, time));
    expect(new Set(slots).size).toBe(3);
    cache.find(1, 0, 0);
    expect(cache.take(2, 9)).toBe(slots[1]);
    expect(cache.has(1, 1)).toBe(false);
    expect(cache.has(1, 0)).toBe(true);
    cache.clear();
    expect(cache.find(1, 0, 100)).toBeNull();
    expect(new Set([0, 1, 2].map((time) => cache.take(3, time))).size).toBe(3);
  });
});

describe("先做哪幾格", () => {
  const want = (file: number, time: number, at = time) => ({ file, time, at });

  it("離播放頭最近的先做，一批只做同一支檔案，照時間排", () => {
    const list = [want(1, 0), want(1, 10), want(2, 3, 13), want(1, 12), want(1, 8), want(1, 8, 9)];
    expect(nextBatch(list, 11, 3).map((item) => item.time)).toEqual([8, 10, 12]);
    expect(nextBatch(list, 13.4, 3)).toEqual([want(2, 3, 13)]);
    expect(nextBatch([], 0, 3)).toEqual([]);
  });
});

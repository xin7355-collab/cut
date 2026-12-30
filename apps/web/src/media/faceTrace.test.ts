import { describe, expect, it } from "vitest";
import type { Face } from "./faces";
import { FaceTracer, pointAt, type FaceTrace } from "./faceTrace";
import { greyOf, motionBetween, pyramidOf, type Pyramid } from "./motion";
import { hung, signShot, type FakeShot, type FakeSign } from "./testing";

/** 臉用一塊牌子代替：這裡測的是「連成一條」，認不認得出臉是模型的事。 */
const [WIDTH, HEIGHT] = [240, 136];
const FPS = 15;
const FACE: FakeSign = { x: 120, y: 68, width: 30, height: 30 };

const boxOf = ({ x, y, width, height }: FakeSign, score = 0.9): Face => ({ left: (x - width / 2) / WIDTH, right: (x + width / 2) / WIDTH, top: (y - height / 2) / HEIGHT, bottom: (y + height / 2) / HEIGHT, score });

interface Moment {
  shot?: FakeShot;
  /** 畫面裡真的有的臉。 */
  faces: FakeSign[];
  /** AI 看這一格看到什麼；沒寫就是沒有看。 */
  seen?: Face[];
  cut?: boolean;
}

/** 一格一格給，回傳連好的每一條。 */
function trace(moments: readonly Moment[], end = moments.length / FPS): FaceTrace[] {
  const tracer = new FaceTracer(0);
  let before: Pyramid | null = null;
  moments.forEach(({ shot = {}, faces, seen, cut = false }, frame) => {
    const now = pyramidOf(greyOf(signShot(shot, faces, WIDTH, HEIGHT).pixels, WIDTH, HEIGHT));
    tracer.push(frame / FPS, now, before && !cut ? motionBetween(before, now) : null, cut);
    if (seen) tracer.see(seen);
    before = now;
  });
  return tracer.end(end);
}

/** AI 每 5 格看一次，看到的都對；hide 回傳 true 的那次 AI 沒看出來。 */
const clip = (count: number, faces: (frame: number) => FakeSign[], hide: (frame: number) => boolean = () => false): Moment[] =>
  Array.from({ length: count }, (_, frame) => ({ faces: faces(frame), ...(frame % 5 ? {} : { seen: hide(frame) ? [] : faces(frame).map((sign) => boxOf(sign)) }) }));

/** 每一格都蓋得到嗎：回傳這條路徑和真正的位置最多差幾倍臉寬。 */
const off = ({ points }: FaceTrace, truth: (frame: number) => FakeSign, from: number, to: number) => Math.max(...Array.from({ length: to - from + 1 }, (_, index) => {
  const point = pointAt(points, (from + index) / FPS);
  const { x, y, width } = truth(from + index);
  return point ? Math.hypot(point.x * WIDTH - x, point.y * HEIGHT - y) / width : Infinity;
}));

describe("把看到的臉連成一條", () => {
  const walk = (frame: number): FakeSign => ({ ...FACE, x: 60 + frame * 2.5 });

  it("走過去的人：中間 AI 沒看的格子也跟得準，從頭到尾一條", () => {
    const [one, ...rest] = trace(clip(40, (frame) => [walk(frame)]));
    expect(rest).toEqual([]);
    expect(one!.points[0]!.time).toBe(0);
    expect(one!.points.at(-1)!.time).toBeCloseTo(40 / FPS, 9);
    expect(off(one!, walk, 0, 39)).toBeLessThan(0.08);
    expect(one).toMatchObject({ seen: 8, score: 0.9, unsure: [] });
  });

  it("兩個人各一條；走過彼此旁邊不會接錯", () => {
    const [left, right] = [(frame: number): FakeSign => ({ ...FACE, x: 40 + frame * 3, y: 40 }), (frame: number): FakeSign => ({ ...FACE, x: 200 - frame * 3, y: 98, words: 4 })];
    const traces = trace(clip(50, (frame) => [left(frame), right(frame)]));
    expect(traces).toHaveLength(2);
    const [a, b] = traces[0]!.points[0]!.y < 0.5 ? traces : [...traces].reverse();
    expect(off(a!, left, 0, 49)).toBeLessThan(0.1);
    expect(off(b!, right, 0, 49)).toBeLessThan(0.1);
  });

  it("走近了 AI 才認得出來：往回跟，前面那一小段也遮", () => {
    const [one] = trace(clip(30, (frame) => [walk(frame)], (frame) => frame < 15));
    expect(one!.points[0]!.time).toBe(0);
    expect(off(one!, walk, 0, 29)).toBeLessThan(0.1);
  });

  it("往回最多跟一秒半", () => {
    const [one] = trace(clip(60, () => [FACE], (frame) => frame < 40));
    expect(one!.points[0]!.time).toBeGreaterThan(40 / FPS - 1.7);
    expect(one!.points[0]!.time).toBeLessThan(40 / FPS - 1.2);
  });

  it("轉過頭去 AI 看不到了：再跟三秒才放手，那一段說沒把握", () => {
    const [one] = trace(clip(90, () => [FACE], (frame) => frame > 20));
    const last = one!.points.at(-1)!.time;
    expect(last).toBeGreaterThan(20 / FPS + 2.9);
    expect(last).toBeLessThan(20 / FPS + 3.2);
    expect(one!.unsure).toEqual([[20 / FPS, last]]);
  });

  it("鏡頭在移動、臉被一塊素面的東西擋住一下子：照鏡頭移動的方向猜，露出來的時候還在臉上", () => {
    const shotAt = (frame: number): FakeShot => ({ x: frame * 2.5 });
    const inScene = { ...FACE, x: 30, y: 0 };
    const board: FakeSign = { x: 30, y: 0, width: 96, height: 96, blank: true };
    const truth = (frame: number) => hung(inScene, shotAt(frame), WIDTH, HEIGHT);
    const hidden = (frame: number) => frame > 10 && frame < 17;
    const moments = clip(26, (frame) => (hidden(frame) ? [truth(frame), hung(board, shotAt(frame), WIDTH, HEIGHT)] : [truth(frame)]), hidden)
      .map((moment, frame) => ({ ...moment, shot: shotAt(frame) }));
    const [one, ...rest] = trace(moments);
    expect(rest).toEqual([]);
    expect(off(one!, truth, 0, 25)).toBeLessThan(0.15);
    expect(one!.unsure).toEqual([]);
  });

  it("走出畫面：不會說沒把握", () => {
    const leave = (frame: number): FakeSign => ({ ...FACE, x: 170 + frame * 3 });
    const [one] = trace(clip(60, (frame) => [leave(frame)], (frame) => frame > 22));
    expect(one!.unsure).toEqual([]);
    expect(one!.points.at(-1)!.time).toBeLessThan(40 / FPS);
  });

  it("中間跟歪了、AI 再看到時差很多：位置修回來，那一段說沒把握", () => {
    // 畫面上的臉沒有動，AI 後來卻說在旁邊（例如兩張臉剛好交錯）。
    const moments = clip(20, () => [FACE]);
    moments[10]!.seen = [boxOf({ ...FACE, x: FACE.x + 12 })];
    const [one] = trace(moments.slice(0, 12));
    expect(one!.unsure).toEqual([[5 / FPS, 10 / FPS]]);
    expect(pointAt(one!.points, 10 / FPS)!.x * WIDTH).toBeCloseTo(FACE.x + 12, 5);
    expect(pointAt(one!.points, 5 / FPS)!.x * WIDTH).toBeCloseTo(FACE.x, 1);
  });

  it("換鏡頭：上一個鏡頭的停在前一刻，下一個鏡頭從第一格就遮", () => {
    const other: FakeSign = { ...FACE, x: 70, words: 8 };
    const moments = [...clip(12, () => [FACE]), ...clip(12, () => [other]).map((moment) => ({ ...moment, shot: { place: 2 } }))];
    moments[12] = { ...moments[12]!, cut: true };
    const [first, second] = trace(moments);
    expect(first!.points.at(-1)!.time).toBeCloseTo(12 / FPS - 0.001, 9);
    expect(second!.points[0]!.time).toBeLessThanOrEqual(12 / FPS);
    expect(second!.points[0]!.time).toBeGreaterThan(11 / FPS);
    expect(first!.unsure).toEqual([]);
  });
});

describe("認錯的不要", () => {
  it("只看到一次又不太確定的不算；很確定的、看到兩次的算", () => {
    const once = (score: number) => trace([{ faces: [FACE], seen: [boxOf(FACE, score)] }, { faces: [FACE] }, { faces: [FACE], seen: [] }]);
    expect(once(0.7)).toEqual([]);
    expect(once(0.85)).toHaveLength(1);
    const twice = trace([{ faces: [FACE], seen: [boxOf(FACE, 0.6)] }, { faces: [FACE], seen: [boxOf(FACE, 0.55)] }]);
    expect(twice).toMatchObject([{ seen: 2, score: 0.6 }]);
  });

  it("臉裡面又認出一張小臉（鼻子、下巴）：只留大的", () => {
    const nose = { ...FACE, width: 10, height: 10 };
    const moments = clip(20, () => [FACE]).map((moment) => (moment.seen ? { ...moment, seen: [boxOf(FACE), boxOf(nose, 0.95)] } : moment));
    const traces = trace(moments);
    expect(traces).toHaveLength(1);
    expect(traces[0]!.points[0]!.width * WIDTH).toBeCloseTo(FACE.width, 0);
  });
});

describe("細節", () => {
  it("最清楚的那一刻：又大又確定的那次", () => {
    const grow = (frame: number): FakeSign => ({ ...FACE, width: 24 + frame * 0.5, height: 24 + frame * 0.5 });
    const moments = clip(21, (frame) => [grow(frame)]);
    moments[15]!.seen = [boxOf(grow(15), 0.99)];
    moments[20]!.seen = [boxOf(grow(20), 0.5)];
    expect(trace(moments)[0]!.best).toBeCloseTo(15 / FPS, 9);
  });

  it("只有一格的影片、完全沒有臉", () => {
    const [one] = trace([{ faces: [FACE], seen: [boxOf(FACE)] }], 0.5);
    expect(one!.points.map(({ time }) => time)).toEqual([0, 0.5]);
    expect(trace(clip(6, () => []))).toEqual([]);
  });

  it("某一刻在哪裡：兩點之間走直線，前後沒有", () => {
    const at = (time: number, x: number) => ({ time, x, y: 0.5, width: 0.1, height: 0.2 });
    const points = [at(1, 0.2), at(2, 0.4), at(4, 0.4)];
    expect(pointAt(points, 1.5)!.x).toBeCloseTo(0.3, 9);
    expect(pointAt(points, 4)!.x).toBe(0.4);
    expect([pointAt(points, 0.9), pointAt(points, 4.1)]).toEqual([null, null]);
  });
});

import { DEFAULT_KEYS, type SteadyPath } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import type { LinkedMedia } from "./library";
import type { VisualSegment } from "./plan";
import { fillScale, placementOf } from "./placement";
import { framingAt, needsStage, segmentEffectAt, steadied, stillZoom, visibleBounds, type FrameSource } from "./stage";
import { containRect, NO_EFFECT, type TransitionKind } from "./transitions";

const segment = (into: TransitionKind | null, out: TransitionKind | null = null): VisualSegment => ({
  clipId: "a", assetId: "x", kind: "video", start: 0, end: 2, sourceStart: 0,
  transitions: into || out ? { in: into && { kind: into, duration: 0.5 }, out: out && { kind: out, duration: 0.5 } } : undefined,
});

describe("needsStage：什麼時候預覽要整個用畫布畫", () => {
  it("只有前後兩段同時出現、模糊、故障感才要；沒有轉場、淡入淡出、旋轉照樣用 <video>", () => {
    expect(needsStage([segment(null), segment("fade", "flash"), segment("spin", "whip")], null)).toBe(false);
    expect(needsStage([segment(null), segment("dissolve")], null)).toBe(true);
    expect(needsStage([segment(null, "blur")], null)).toBe(true);
    expect(needsStage([segment("glitch")], null)).toBe(true);
    // 前後同時出現的轉場只看入場那一邊：離場那邊自己什麼都不用變。
    expect(needsStage([segment(null, "push-left")], null)).toBe(false);
  });
});

describe("換背景、慢慢推近", () => {
  it("黑邊換成別的背景時整個用畫布畫；慢慢推近用 CSS 就好", () => {
    expect(needsStage([segment(null)], "blur")).toBe(true);
    expect(needsStage([segment(null)], "#FFFFFF")).toBe(true);
    expect(needsStage([{ ...segment(null), motion: { from: 1, to: 1.3 } }], null)).toBe(false);
  });

  it("推近的倍數乘在轉場的縮放上，沒有轉場也會動；照片要先放大到最大的那個倍數", () => {
    const moving: VisualSegment = { ...segment(null), motion: { from: 1, to: 1.44 } };
    expect([0, 1, 2].map((time) => Number(segmentEffectAt(moving, time).scale.toFixed(4)))).toEqual([1, 1.2, 1.44]);
    expect(segmentEffectAt(segment(null), 1).scale).toBe(1);
    expect(stillZoom({ ...moving, transform: { x: 0, y: 0, scale: 2, rotation: 0, opacity: 1 } })).toBeCloseTo(2.88, 6);
    expect(stillZoom(segment(null))).toBe(1);
  });
});

describe("防手震", () => {
  const PROJECT = { width: 1080, height: 1920, fps: 30 };
  const WIDE = { width: 1920, height: 1080 };
  const steady: SteadyPath = { zoom: 1.2, times: Float64Array.of(0, 0.5), x: Float32Array.of(0, 0.03), y: Float32Array.of(0, -0.01), angle: Float32Array.of(0, 0.02) };

  it("每一格移的都不一樣：整個用畫布畫；定格的畫面照放大後的大小解", () => {
    expect(needsStage([segment(null), { ...segment(null), steady }], null)).toBe(true);
    expect(stillZoom({ ...segment(null), steady })).toBeCloseTo(1.2, 9);
  });

  it("畫的時候從中心放大、照這一格移動，超出原本範圍的裁掉", () => {
    const calls: Array<[string, ...number[]]> = [];
    const ctx = new Proxy({}, { get: (_, name: string) => (...values: number[]) => calls.push([name, ...values]) }) as CanvasRenderingContext2D;
    const media = new Map([["x", { info: { startTime: 10 } } as LinkedMedia]]);
    const source: FrameSource = { width: 1920, height: 1080, moment: 10.6, draw: (_, rect) => calls.push(["draw", rect.x, rect.y, rect.width, rect.height]) };
    steadied({ ...segment(null), steady }, source, media).draw(ctx, { x: 100, y: 50, width: 400, height: 200 });
    expect(calls.map(([name, ...values]) => [name, ...values.map((value) => Math.round(value * 1000) / 1000)])).toEqual([
      ["save"], ["beginPath"], ["rect", 100, 50, 400, 200], ["clip"], ["translate", 300, 150], ["scale", 1.2, 1.2], ["translate", 12, -4], ["rotate", 0.02], ["draw", -200, -100, 400, 200], ["restore"],
    ]);
    // 沒開防手震、不知道是哪一格的（照片）：原封不動。
    expect(steadied(segment(null), source, media)).toBe(source);
    const photo = { ...source, moment: undefined };
    expect(steadied({ ...segment(null), steady }, photo, media)).toBe(photo);
  });

  it("同時跟著人走：對準放大之後的位置，每一格的小移動不影響鏡頭", () => {
    const transform = { x: 0, y: 0, scale: fillScale(WIDE, PROJECT)!, rotation: 0, opacity: 1 };
    const walking: VisualSegment = { ...segment(null), transform, follow: [[0, 0.4, 0.5]] };
    const x = (one: VisualSegment, time: number) => framingAt(one, WIDE, PROJECT, time, 1)!.x;
    expect(x({ ...walking, steady }, 0)).toBeCloseTo(1.2 * x(walking, 0), 6);
    expect(x({ ...walking, steady }, 1)).toBe(x({ ...walking, steady }, 0));
  });
});

describe("去背、畫面跟著人", () => {
  const PROJECT = { width: 1080, height: 1920, fps: 30 };
  const WIDE = { width: 1920, height: 1080 };

  it("去背要用畫布畫；只是跟著人走，用 CSS 就好", () => {
    expect(needsStage([segment(null), { ...segment(null), person: true }], null)).toBe(true);
    expect(needsStage([{ ...segment(null), chroma: DEFAULT_KEYS.green }], null)).toBe(true);
    expect(needsStage([{ ...segment(null), follow: [[0, 0.3, 0.5]] }], null)).toBe(false);
  });

  it("路徑記的是素材的時間：變速、倒轉、裁掉前面都對得到同一個畫面", () => {
    const transform = { x: 0, y: 0, scale: fillScale(WIDE, PROJECT)!, rotation: 0, opacity: 1 };
    const walking: VisualSegment = { ...segment(null), transform, follow: [[10, 0.3, 0.5], [14, 0.7, 0.5]], sourceStart: 10 };
    const x = (one: VisualSegment, time: number) => Math.round(framingAt(one, WIDE, PROJECT, time, 1)!.x);
    // 人在 0.4 的地方：畫面往右移 0.1 個畫面寬。
    const wide = 1080 * transform.scale;
    expect([x(walking, 0), x(walking, 1), x(walking, 2)]).toEqual([0.2, 0.1, 0].map((share) => Math.round(share * wide)));
    const fast: VisualSegment = { ...walking, timing: { source: 4, rate: 2, curve: null, reverse: false, sound: "keep" } };
    expect([x(fast, 0), x(fast, 1), x(fast, 2)]).toEqual([0.2, 0, -0.2].map((share) => Math.round(share * wide)));
    expect(x({ ...fast, timing: { ...fast.timing!, reverse: true } }, 0)).toBeLessThan(-0.19 * wide);
  });

  it("沒開跟著人、還不知道畫面多大：照使用者擺的", () => {
    const transform = { x: 12, y: 0, scale: 2, rotation: 0, opacity: 1 };
    expect(framingAt({ ...segment(null), transform }, WIDE, PROJECT, 1, 1)).toBe(transform);
    expect(framingAt({ ...segment(null), transform, follow: [[0, 0.3, 0.5]] }, null, PROJECT, 1, 1)).toBe(transform);
  });
});

describe("visibleBounds：套濾鏡只算看得到的範圍", () => {
  const box = { width: 720, height: 1280 };
  const wide = containRect(1920, 1080, box);

  it("原樣放進畫面：就是畫面內容的範圍，大小取 64 的倍數、不超過畫布", () => {
    const bounds = visibleBounds(wide, null, box)!;
    expect(bounds.x).toBe(0);
    expect(bounds.width).toBe(720);
    expect(bounds.y).toBe(Math.floor(wide.y));
    expect(bounds.height).toBe(448);
    expect(bounds.y + bounds.height).toBeGreaterThanOrEqual(wide.y + wide.height);
  });

  it("橫的影片填滿直的畫面：整個畫布都要算，不會算到畫布外面", () => {
    const placement = placementOf(NO_EFFECT, { x: 0, y: 0, scale: 3.1605, rotation: 0, opacity: 1 }, box, box);
    expect(visibleBounds(wide, placement, box)).toEqual({ x: 0, y: 0, width: 720, height: 1280 });
  });

  it("移到畫面外就不用畫", () => {
    const placement = placementOf(NO_EFFECT, { x: 2000, y: 0, scale: 1, rotation: 0, opacity: 1 }, box, box);
    expect(visibleBounds(wide, placement, box)).toBeNull();
  });

  it("轉 90 度：範圍跟著轉（橫的變直的）", () => {
    const placement = placementOf(NO_EFFECT, { x: 0, y: 0, scale: 1, rotation: 90, opacity: 1 }, box, box);
    const bounds = visibleBounds(wide, placement, box)!;
    expect(bounds.width).toBe(448);
    expect(bounds.height).toBe(768);
    expect(bounds.x).toBe(Math.floor((720 - 405) / 2));
  });
});

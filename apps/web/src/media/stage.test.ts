import { describe, expect, it } from "vitest";
import type { VisualSegment } from "./plan";
import { placementOf } from "./placement";
import { needsStage, segmentEffectAt, stillZoom, visibleBounds } from "./stage";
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

import { describe, expect, it } from "vitest";
import { containRect, frameEffectAt, NO_EFFECT, segmentTransitions, transitionKind, transitionLabel, TRANSITION_CHOICES, type SegmentTransitions } from "./transitions";

const both = (kind: "fade" | "zoom" | "whip" | "flash", duration = 0.5): SegmentTransitions => ({ in: { kind, duration }, out: { kind, duration } });

describe("transitionKind", () => {
  it("Editkin 0.15 社群版的 16 個樣式都認得；介面的四個選項各是一種畫法", () => {
    expect(TRANSITION_CHOICES.map((choice) => transitionKind(choice.id))).toEqual(["fade", "zoom", "whip", "flash"]);
    expect(transitionKind("exp26_clean_hold_cut")).toBe("fade");
    expect(transitionKind("exp26_editorial_page")).toBe("whip");
    // 電腦版另外裝的樣式、物件原型上的鍵：不認得，不能誤判成某種畫法。
    expect(transitionKind("cross_dissolve")).toBeNull();
    expect(transitionKind("constructor")).toBeNull();
    expect(transitionLabel("prism_flash_cut")).toBe("閃白");
    expect(transitionLabel("cross_dissolve")).toBe("cross_dissolve");
  });
});

describe("segmentTransitions", () => {
  it("沒有轉場、不認得的樣式、長度 0 或不是數字：當作沒有（輸出時直接切換）", () => {
    expect(segmentTransitions({ transitionIn: null, transitionOut: null })).toBeUndefined();
    expect(segmentTransitions({ transitionIn: { presetId: "cross_dissolve", duration: 0.5 }, transitionOut: null })).toBeUndefined();
    expect(segmentTransitions({ transitionIn: { presetId: "luma_fade", duration: 0 }, transitionOut: { presetId: "luma_fade", duration: Number.NaN } })).toBeUndefined();
    expect(segmentTransitions({ transitionIn: null, transitionOut: { presetId: "lens_blur_cut", duration: 0.35 } })).toEqual({ in: null, out: { kind: "zoom", duration: 0.35 } });
  });
});

describe("frameEffectAt（Editkin 0.15 的轉場公式）", () => {
  it("沒有轉場、或在轉場範圍外：不套效果", () => {
    expect(frameEffectAt(undefined, 1, 4)).toBe(NO_EFFECT);
    for (const kind of ["fade", "zoom", "whip", "flash"] as const) expect(frameEffectAt(both(kind), 2, 4)).toBe(NO_EFFECT);
  });

  it("淡出淡入：開頭全黑、d 秒後全亮；結尾最後 d 秒變暗", () => {
    const fade = both("fade");
    expect(frameEffectAt(fade, 0, 4).alpha).toBe(0);
    expect(frameEffectAt(fade, 0.25, 4).alpha).toBeCloseTo(0.5);
    expect(frameEffectAt(fade, 0.5, 4)).toBe(NO_EFFECT);
    expect(frameEffectAt(fade, 3.75, 4).alpha).toBeCloseTo(0.5);
    expect(frameEffectAt(fade, 4 - 1 / 30, 4).alpha).toBeCloseTo(1 / 15);
    // 片段比兩個轉場加起來短：兩邊相乘（和 Editkin 一樣）。
    expect(frameEffectAt(fade, 0.4, 0.8).alpha).toBeCloseTo(0.8 * 0.8);
  });

  it("推近：開頭放大 8%、慢慢回到原大小；結尾放大到 8%", () => {
    const zoom = both("zoom");
    expect(frameEffectAt(zoom, 0, 4).scale).toBeCloseTo(1.08);
    expect(frameEffectAt(zoom, 0.25, 4).scale).toBeCloseTo(1.04);
    expect(frameEffectAt(zoom, 3.75, 4).scale).toBeCloseTo(1.04);
    expect(frameEffectAt(zoom, 4, 4).scale).toBeCloseTo(1.08);
    expect(frameEffectAt(zoom, 0, 4).alpha).toBe(1);
  });

  it("甩鏡：入場從左邊整個畫面寬滑進來，離場往右滑出去", () => {
    const whip = both("whip");
    expect(frameEffectAt(whip, 0, 4).offsetX).toBeCloseTo(-1);
    expect(frameEffectAt(whip, 0.25, 4).offsetX).toBeCloseTo(-0.5);
    expect(frameEffectAt(whip, 3.75, 4).offsetX).toBeCloseTo(0.5);
    expect(frameEffectAt(whip, 4, 4).offsetX).toBeCloseTo(1);
  });

  it("閃白：轉場那一刻加亮 0.55，慢慢退掉；入場與離場重疊時相加但不超過 1", () => {
    const flash = both("flash");
    expect(frameEffectAt(flash, 0, 4).flash).toBeCloseTo(0.55);
    expect(frameEffectAt(flash, 0.25, 4).flash).toBeCloseTo(0.275);
    expect(frameEffectAt(flash, 3.75, 4).flash).toBeCloseTo(0.275);
    expect(frameEffectAt({ in: { kind: "flash", duration: 2 }, out: { kind: "flash", duration: 2 } }, 1, 2).flash).toBeCloseTo(0.55);
    expect(frameEffectAt({ in: { kind: "flash", duration: 0.2 }, out: { kind: "flash", duration: 0.2 } }, 0.1, 0.2).flash).toBeCloseTo(0.55);
    expect(frameEffectAt({ in: { kind: "flash", duration: 1 }, out: { kind: "flash", duration: 1 } }, 0, 0.1).flash).toBe(1);
  });

  it("入場和離場不同畫法時各自套用", () => {
    const mixed: SegmentTransitions = { in: { kind: "whip", duration: 0.5 }, out: { kind: "fade", duration: 1 } };
    expect(frameEffectAt(mixed, 0.25, 3)).toEqual({ alpha: 1, scale: 1, offsetX: -0.5, flash: 0 });
    expect(frameEffectAt(mixed, 2.5, 3)).toEqual({ alpha: 0.5, scale: 1, offsetX: 0, flash: 0 });
  });
});

describe("containRect", () => {
  it("直式影片放進橫式畫面：左右留黑邊；尺寸未知時當作佔滿", () => {
    expect(containRect(1080, 1920, { width: 1920, height: 1080 })).toEqual({ x: (1920 - 607.5) / 2, y: 0, width: 607.5, height: 1080 });
    expect(containRect(1920, 1080, { width: 1920, height: 1080 })).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    expect(containRect(0, 0, { width: 640, height: 360 })).toEqual({ x: 0, y: 0, width: 640, height: 360 });
  });
});

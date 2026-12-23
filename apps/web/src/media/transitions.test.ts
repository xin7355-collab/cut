import { describe, expect, it } from "vitest";
import {
  containRect, frameEffectAt, heldTransitionAt, isHeldKind, isOwnTransition, joints, needsPrevious, NO_EFFECT, outward, segmentTransitions, transitionKind, transitionLabel,
  TRANSITION_CHOICES, type SegmentTransitions, type TransitionKind,
} from "./transitions";

const both = (kind: TransitionKind, duration = 0.5): SegmentTransitions => ({ in: { kind, duration }, out: { kind, duration } });

describe("transitionKind", () => {
  it("Editkin 0.15 社群版的 16 個樣式都認得；介面的選項各是一種畫法，不重複", () => {
    expect(["luma_fade", "lens_blur_cut", "chromatic_whip_cut", "prism_flash_cut"].map(transitionKind)).toEqual(["fade", "zoom", "whip", "flash"]);
    expect(TRANSITION_CHOICES.map((choice) => transitionKind(choice.id))).toEqual(TRANSITION_CHOICES.map((choice) => choice.kind));
    expect(new Set(TRANSITION_CHOICES.map((choice) => choice.kind)).size).toBe(TRANSITION_CHOICES.length);
    expect(new Set(TRANSITION_CHOICES.map((choice) => choice.label)).size).toBe(TRANSITION_CHOICES.length);
    // 只有 Editkin 內建的四種電腦版畫得出來，其他要標明是掌鏡自己的。
    expect(TRANSITION_CHOICES.filter((choice) => !isOwnTransition(choice.id)).map((choice) => choice.kind).sort()).toEqual(["fade", "flash", "whip", "zoom"]);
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
    expect(frameEffectAt(mixed, 0.25, 3)).toEqual({ ...NO_EFFECT, offsetX: -0.5 });
    expect(frameEffectAt(mixed, 2.5, 3)).toEqual({ ...NO_EFFECT, alpha: 0.5 });
  });
});

describe("frameEffectAt（掌鏡自己的畫法）", () => {
  it("閃黑：接點前後各半個長度全黑，外面半個長度變暗、變亮", () => {
    const blink = both("blink", 0.4);
    expect([0, 0.1, 0.2, 0.3, 0.4].map((local) => Number(frameEffectAt(blink, local, 4).alpha.toFixed(3)))).toEqual([0, 0, 0, 0.5, 1]);
    expect([3.6, 3.7, 3.8, 3.9].map((local) => Number(frameEffectAt(blink, local, 4).alpha.toFixed(3)))).toEqual([1, 0.5, 0, 0]);
  });

  it("旋轉：離場越轉越快、轉到 90 度；入場從 −90 度轉正", () => {
    const spin = both("spin");
    expect(frameEffectAt(spin, 0, 4).rotation).toBeCloseTo(-90);
    expect(frameEffectAt(spin, 0.25, 4).rotation).toBeCloseTo(-22.5);
    expect(frameEffectAt(spin, 3.75, 4).rotation).toBeCloseTo(22.5);
    expect(frameEffectAt(spin, 4, 4).rotation).toBeCloseTo(90);
  });

  it("模糊、故障感：接點上最強，離一個轉場長度就沒有；頭尾重疊時取強的，不會超過 1", () => {
    for (const kind of ["blur", "glitch"] as const) {
      expect(frameEffectAt(both(kind), 0, 4)[kind]).toBe(1);
      expect(frameEffectAt(both(kind), 0.25, 4)[kind]).toBeCloseTo(0.5);
      expect(frameEffectAt(both(kind), 3.875, 4)[kind]).toBeCloseTo(0.75);
      expect(frameEffectAt(both(kind), 2, 4)).toBe(NO_EFFECT);
      expect(frameEffectAt(both(kind, 1), 0.5, 1)[kind]).toBeCloseTo(0.5);
    }
  });
});

describe("heldTransitionAt（前後兩段同時出現）", () => {
  const FRAME = 1 / 30;

  it("只在下一段的開頭：第一格就看得出變化、最後一格差一點完成，進度一直往前", () => {
    const dissolve = both("dissolve", 0.5);
    const progress = Array.from({ length: 15 }, (_, index) => heldTransitionAt(dissolve, index * FRAME, FRAME)!.progress);
    progress.forEach((value, index) => expect(value).toBeCloseTo((index + 1) / 16, 9));
    expect(heldTransitionAt(dissolve, 0.5, FRAME)).toBeNull();
    expect(heldTransitionAt(dissolve, 3.9, FRAME)).toBeNull();
    const push = Array.from({ length: 15 }, (_, index) => heldTransitionAt(both("push-left", 0.5), index * FRAME, FRAME)!.progress);
    push.slice(1).forEach((value, index) => expect(value).toBeGreaterThan(push[index]!));
    expect(push[7]).toBeCloseTo(0.5, 9);
  });

  it("這種轉場不改前一段的結尾、也不改自己的縮放亮度；其他畫法不會用到前一段", () => {
    for (const { kind } of TRANSITION_CHOICES) {
      const held = isHeldKind(kind);
      expect(needsPrevious(both(kind)), kind).toBe(held);
      expect(heldTransitionAt(both(kind), 0.1, FRAME) !== null, kind).toBe(held);
      if (held) for (const local of [0, 0.1, 3.9, 4]) expect(frameEffectAt(both(kind), local, 4)).toBe(NO_EFFECT);
    }
    expect(needsPrevious(undefined)).toBe(false);
    expect(needsPrevious({ in: null, out: { kind: "dissolve", duration: 0.5 } })).toBe(false);
  });
});

describe("containRect", () => {
  it("往外對齊到整數：每一邊都蓋得到原本的範圍；本來就是整數（或只差浮點誤差）的不變", () => {
    expect(outward(containRect(1280, 720, { width: 141, height: 252 }))).toEqual({ x: 0, y: 86, width: 141, height: 80 });
    expect(outward({ x: 10, y: 20, width: 30, height: 40 })).toEqual({ x: 10, y: 20, width: 30, height: 40 });
    expect(outward({ x: 9.9999999, y: 0.1 + 0.2 - 0.3, width: 30.0000002, height: 40 })).toEqual({ x: 10, y: 0, width: 30, height: 40 });
  });

  it("直式影片放進橫式畫面：左右留黑邊；尺寸未知時當作佔滿", () => {
    expect(containRect(1080, 1920, { width: 1920, height: 1080 })).toEqual({ x: (1920 - 607.5) / 2, y: 0, width: 607.5, height: 1080 });
    expect(containRect(1920, 1080, { width: 1920, height: 1080 })).toEqual({ x: 0, y: 0, width: 1920, height: 1080 });
    expect(containRect(0, 0, { width: 640, height: 360 })).toEqual({ x: 0, y: 0, width: 640, height: 360 });
  });
});

describe("joints：可以加轉場的接點", () => {
  it("照時間排好，只算緊接著的（差不到半格）；中間有空隙的不算", () => {
    const clip = (id: string, start: number, end: number) => ({ id, start, end });
    const clips = [clip("c", 4, 6), clip("a", 0, 2), clip("b", 2, 3.5), clip("d", 6.001, 7)];
    expect(joints(clips, 30).map(({ left, right }) => left.id + right.id)).toEqual(["ab", "cd"]);
    expect(joints([clip("a", 0, 1)], 30)).toEqual([]);
    expect(joints([], 30)).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import {
  coverScale, cssPlacementOf, fillScale, fitMatches, fitModeOf, fitScale, framingPatch, isNeutralTransform, normalizeDegrees, overallFitMode, placementOf, reframe,
  type FramedClip, type Placement,
} from "./placement";
import { NO_EFFECT } from "./transitions";

const PORTRAIT = { width: 1080, height: 1920 };
const neutral = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };

/** 用 canvas setTransform 的六個值算一個點會被畫到哪裡。 */
function apply(placement: Placement, x: number, y: number): [number, number] {
  return [placement.a * x + placement.c * y + placement.e, placement.b * x + placement.d * y + placement.f];
}

function close(actual: [number, number], expected: [number, number]): void {
  expect(actual[0]).toBeCloseTo(expected[0], 6);
  expect(actual[1]).toBeCloseTo(expected[1], 6);
}

describe("placementOf：照 Editkin 的順序（等比例放進畫布 → 以中心縮放、順時針旋轉 → 位移）", () => {
  it("沒有位置也沒有轉場：原樣畫（null）", () => {
    expect(placementOf(NO_EFFECT, neutral, PORTRAIT, PORTRAIT)).toBeNull();
    expect(placementOf(NO_EFFECT, undefined, PORTRAIT, PORTRAIT)).toBeNull();
    expect(isNeutralTransform({ ...neutral, opacity: 0.99 })).toBe(false);
  });

  it("以畫布中心放大；中心點不動", () => {
    const placement = placementOf(NO_EFFECT, { ...neutral, scale: 2 }, PORTRAIT, PORTRAIT)!;
    close(apply(placement, 540, 960), [540, 960]);
    close(apply(placement, 640, 960), [740, 960]);
    expect(placement.alpha).toBe(1);
  });

  it("正的角度是順時針：中心右邊的點轉 90 度到中心下面（y 軸朝下）", () => {
    const placement = placementOf(NO_EFFECT, { ...neutral, rotation: 90 }, PORTRAIT, PORTRAIT)!;
    close(apply(placement, 640, 960), [540, 1060]);
    close(apply(placement, 540, 860), [640, 960]);
  });

  it("x、y 是專案像素：輸出縮小時位移跟著等比例縮小；轉場的縮放與位移疊上去、不透明度相乘", () => {
    const half = { width: 540, height: 960 };
    const moved = placementOf(NO_EFFECT, { ...neutral, x: 100, y: -200, opacity: 0.5 }, half, PORTRAIT)!;
    close(apply(moved, 270, 480), [320, 380]);
    expect(moved.alpha).toBe(0.5);
    const effect = { ...NO_EFFECT, alpha: 0.5, scale: 1.08, offsetX: 0.25 };
    const both = placementOf(effect, { ...neutral, scale: 2, opacity: 0.5 }, half, PORTRAIT)!;
    // 中心點只受位移影響：轉場往右 1/4 畫面寬；離中心 10 像素的點被放大 2 × 1.08 倍。
    close(apply(both, 270, 480), [270 + 135, 480]);
    close(apply(both, 280, 480), [270 + 135 + 21.6, 480]);
    expect(both.alpha).toBe(0.25);
  });

  it("預覽的 CSS 用同一套公式：位移換成百分比、先縮放再旋轉再位移", () => {
    expect(cssPlacementOf(NO_EFFECT, neutral, PORTRAIT)).toEqual({ transform: "", opacity: 1 });
    expect(cssPlacementOf({ ...NO_EFFECT, alpha: 0.5, scale: 1.08, offsetX: -0.5 }, { x: 108, y: -192, scale: 2, rotation: 90, opacity: 0.8 }, PORTRAIT))
      .toEqual({ transform: "translate(-40%, -10%) rotate(90deg) scale(2.16)", opacity: 0.4 });
  });
});

describe("轉場的旋轉（整個畫面一起轉）", () => {
  it("放大到蓋滿：畫布四個角都在轉過的畫面裡；不轉就不放大", () => {
    expect(coverScale(0, PORTRAIT)).toBe(1);
    expect(coverScale(90, PORTRAIT)).toBeCloseTo(1920 / 1080, 9);
    for (const box of [PORTRAIT, { width: 1920, height: 1080 }, { width: 1000, height: 1000 }]) {
      for (const rotation of [5, 30, 45, -70, 90]) {
        const placement = placementOf({ ...NO_EFFECT, rotation }, undefined, box, box)!;
        const determinant = placement.a * placement.d - placement.b * placement.c;
        // 把畫布的角用反矩陣轉回畫面座標，要落在畫面範圍裡。
        for (const [x, y] of [[0, 0], [box.width, 0], [0, box.height], [box.width, box.height]] as const) {
          const dx = x - placement.e;
          const dy = y - placement.f;
          const u = (placement.d * dx - placement.c * dy) / determinant;
          const v = (placement.a * dy - placement.b * dx) / determinant;
          expect(u).toBeGreaterThanOrEqual(-1e-6);
          expect(u).toBeLessThanOrEqual(box.width + 1e-6);
          expect(v).toBeGreaterThanOrEqual(-1e-6);
          expect(v).toBeLessThanOrEqual(box.height + 1e-6);
        }
      }
    }
  });

  it("片段自己的位移跟著一起轉：原本往右偏的，轉 90 度後往下偏；預覽的 CSS 是同一套", () => {
    const effect = { ...NO_EFFECT, rotation: 90 };
    const cover = 1920 / 1080;
    const placement = placementOf(effect, { ...neutral, x: 100 }, PORTRAIT, PORTRAIT)!;
    close(apply(placement, 540, 960), [540, 960 + 100 * cover]);
    const css = cssPlacementOf(effect, { ...neutral, x: 100, rotation: 10 }, PORTRAIT).transform;
    const [, x, y, rotate, scale] = /^translate\((.+)%, (.+)%\) rotate\((.+)deg\) scale\((.+)\)$/.exec(css)!.map(Number);
    expect(x).toBeCloseTo(0, 9);
    expect(y).toBeCloseTo(((100 * cover) / 1920) * 100, 9);
    expect(rotate).toBe(100);
    expect(scale).toBeCloseTo(cover, 9);
  });
});

describe("填滿畫面／完整顯示的倍數", () => {
  const landscape = { width: 1920, height: 1080 };

  it("橫的影片放進直的畫布：不轉時填滿要放大約 3.16 倍；轉 90 度剛好 16:9 對 9:16", () => {
    expect(fillScale(landscape, PORTRAIT)).toBe(3.1605);
    expect(fitScale(landscape, PORTRAIT)).toBe(1);
    expect(fillScale(landscape, PORTRAIT, 90)).toBe(1.7778);
    expect(fitScale(landscape, PORTRAIT, 90)).toBe(1.7777);
    expect(fillScale(landscape, PORTRAIT, -90)).toBe(1.7778);
  });

  it("比例相同：兩種都是 1；方形畫布裡的直式影片：填滿看寬度", () => {
    expect(fillScale(PORTRAIT, PORTRAIT)).toBe(1);
    expect(fitScale(PORTRAIT, PORTRAIT)).toBe(1);
    expect(fillScale(PORTRAIT, { width: 1080, height: 1080 })).toBe(1.7778);
  });

  it("斜的角度：填滿後畫布四個角都在轉過的畫面裡，完整顯示後畫面四個角都在畫布裡", () => {
    const project = { width: 1920, height: 1080 };
    for (const rotation of [15, 30, 45, -60, 120]) {
      const angle = (rotation * Math.PI) / 180;
      const fill = fillScale(project, project, rotation)!;
      // 把畫布的角轉回畫面的座標，要落在（放大後的）畫面裡。
      for (const [x, y] of [[960, 540], [-960, 540]] as const) {
        const u = Math.abs(x * Math.cos(angle) + y * Math.sin(angle));
        const v = Math.abs(-x * Math.sin(angle) + y * Math.cos(angle));
        expect(u).toBeLessThanOrEqual(960 * fill + 1e-6);
        expect(v).toBeLessThanOrEqual(540 * fill + 1e-6);
      }
      const fit = fitScale(project, project, rotation)!;
      const halfWidth = fit * (960 * Math.abs(Math.cos(angle)) + 540 * Math.abs(Math.sin(angle)));
      const halfHeight = fit * (960 * Math.abs(Math.sin(angle)) + 540 * Math.abs(Math.cos(angle)));
      expect(halfWidth).toBeLessThanOrEqual(960 + 1e-6);
      expect(halfHeight).toBeLessThanOrEqual(540 + 1e-6);
    }
  });

  it("不知道素材大小時算不出來（null）；擺法判斷：完整顯示、填滿、其他都是自訂", () => {
    expect(fillScale(null, PORTRAIT)).toBeNull();
    expect(fitScale({ width: 0, height: 1080 }, PORTRAIT)).toBeNull();
    expect(fitModeOf(neutral, null, PORTRAIT)).toBe("fit");
    expect(fitModeOf(neutral, landscape, PORTRAIT)).toBe("fit");
    expect(fitModeOf({ ...neutral, scale: 3.1605 }, landscape, PORTRAIT)).toBe("fill");
    // 轉 90 度後比例剛好一樣：完整顯示就是填滿，兩種都成立，顯示成完整顯示（Editkin 的預設擺法）。
    expect(fitMatches({ ...neutral, scale: 1.7778, rotation: 90 }, landscape, PORTRAIT)).toEqual({ fit: true, fill: true });
    expect(fitModeOf({ ...neutral, scale: 1.7778, rotation: 90 }, landscape, PORTRAIT)).toBe("fit");
    expect(fitMatches({ ...neutral, scale: 3.1605 }, landscape, PORTRAIT)).toEqual({ fit: false, fill: true });
    expect(fitModeOf({ ...neutral, scale: 2 }, landscape, PORTRAIT)).toBe("custom");
    expect(fitModeOf({ ...neutral, scale: 3.1605, x: 10 }, landscape, PORTRAIT)).toBe("custom");
    expect(fitModeOf({ ...neutral, scale: 3.1605, opacity: 0.5 }, landscape, PORTRAIT)).toBe("fill");
  });

  it("角度換到 (−180, 180]", () => {
    expect([0, 90, 180, 270, 360, -90, -180, 450].map(normalizeDegrees)).toEqual([0, 90, 180, -90, 0, -90, 180, 90]);
  });
});

describe("換擺法、換畫面比例", () => {
  const landscape = { width: 1920, height: 1080 };
  const clipOf = (id: string, transform = neutral, source: { width: number; height: number } | null = landscape, editable = true): FramedClip => ({ id, transform, source, editable });

  it("擺法的位置修改：置中、照旋轉算倍數；不知道畫面大小時只有「不轉的完整顯示」做得到", () => {
    expect(framingPatch(clipOf("a"), PORTRAIT, "fill")).toEqual({ x: 0, y: 0, scale: 3.1605 });
    expect(framingPatch(clipOf("a", { ...neutral, rotation: 90, x: 30 }), PORTRAIT, "fill")).toEqual({ x: 0, y: 0, scale: 1.7778 });
    expect(framingPatch(clipOf("a", { ...neutral, x: 30, scale: 2 }), PORTRAIT, "fit")).toEqual({ x: 0, y: 0, scale: 1 });
    expect(framingPatch(clipOf("a", neutral, null), PORTRAIT, "fit")).toEqual({ x: 0, y: 0, scale: 1 });
    expect(framingPatch(clipOf("a", neutral, null), PORTRAIT, "fill")).toBeNull();
    expect(framingPatch(clipOf("a", { ...neutral, rotation: 90 }, null), PORTRAIT, "fit")).toBeNull();
  });

  it("整體擺法：全部完整顯示、全部填滿（比例一樣的算兩種都是）、混在一起", () => {
    const same = clipOf("same", neutral, PORTRAIT);
    expect(overallFitMode([], PORTRAIT)).toBe("fit");
    expect(overallFitMode([clipOf("a"), same], PORTRAIT)).toBe("fit");
    expect(overallFitMode([clipOf("a", { ...neutral, scale: 3.1605 }), same], PORTRAIT)).toBe("fill");
    expect(overallFitMode([clipOf("a", { ...neutral, scale: 3.1605 }), clipOf("b")], PORTRAIT)).toBe("mixed");
  });

  it("換畫面比例：填滿的照新畫布重算（還是填滿）、轉過的完整顯示也重算；自訂的、鎖住的不動", () => {
    const filled = clipOf("filled", { ...neutral, scale: 3.1605 });
    const turned = clipOf("turned", { ...neutral, rotation: 90, scale: 1.7777 });
    const plain = clipOf("plain");
    const custom = clipOf("custom", { ...neutral, scale: 2, x: 40 });
    const locked = clipOf("locked", { ...neutral, scale: 3.1605 }, landscape, false);
    expect(reframe([filled, turned, plain, custom, locked], PORTRAIT, { width: 1080, height: 1080 })).toEqual([
      ["filled", { x: 0, y: 0, scale: 1.7778 }],
      ["turned", { x: 0, y: 0, scale: 1 }],
    ]);
    // 直式改回橫式：橫的影片填滿就是原大小。
    expect(reframe([filled], PORTRAIT, landscape)).toEqual([["filled", { x: 0, y: 0, scale: 1 }]]);
  });
});

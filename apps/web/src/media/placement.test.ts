import type { TransformView } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import {
  CANVAS_FORMATS, coverScale, cssPlacementOf, fillScale, fitMatches, fitModeOf, fitScale, followed, framingPatch, hasRoom, inverseOf, isNeutralTransform, normalizeDegrees, overallFitMode,
  pictureMapping, placementOf, reframe, type FramedClip, type Placement, type Size,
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

describe("畫面跟著人", () => {
  const LANDSCAPE = { width: 1920, height: 1080 };
  const FULL = { x: 0, y: 0, width: PORTRAIT.width, height: PORTRAIT.height };
  /** 原本畫面裡的一點（0～1）在輸出畫布的哪裡。 */
  const land = (placement: Placement, x: number, y: number) => {
    const wide = PORTRAIT.width;
    const tall = (wide * 1080) / 1920;
    return apply(placement, x * wide, (PORTRAIT.height - tall) / 2 + y * tall);
  };
  /** 畫布四個角都落在畫面裡 = 沒有黑邊。 */
  const covered = (placement: Placement) => {
    const { a, b, c, d, e, f } = placement;
    const area = a * d - b * c;
    const tall = (PORTRAIT.width * 1080) / 1920;
    return [[0, 0], [FULL.width, 0], [0, FULL.height], [FULL.width, FULL.height]].every(([px, py]) => {
      const x = (d * (px! - e) - c * (py! - f)) / area;
      const y = (a * (py! - f) - b * (px! - e)) / area;
      return x >= -0.5 && x <= FULL.width + 0.5 && y >= (FULL.height - tall) / 2 - 0.5 && y <= (FULL.height + tall) / 2 + 0.5;
    });
  };
  const fill = (rotation: number) => ({ ...neutral, rotation, scale: fillScale(LANDSCAPE, PORTRAIT, rotation)! });

  it("橫的填滿直的：人移到正中間；人靠邊時移到沒有黑邊為止；上下本來就剛好，不動", () => {
    for (const x of [0.5, 0.35, 0.7]) {
      const place = followed(fill(0), { x, y: 0.2 }, LANDSCAPE, PORTRAIT);
      expect(land(placementOf(NO_EFFECT, place, PORTRAIT, PORTRAIT)!, x, 0.5)[0]).toBeCloseTo(540, 3);
      expect(Math.abs(place.y)).toBeLessThan(0.2);
    }
    for (const x of [0, 0.05, 1]) {
      const placement = placementOf(NO_EFFECT, followed(fill(0), { x, y: 0.5 }, LANDSCAPE, PORTRAIT), PORTRAIT, PORTRAIT)!;
      expect(covered(placement)).toBe(true);
      // 已經移到底了：邊剛好貼著畫布。
      expect(land(placement, x < 0.5 ? 0 : 1, 0.5)[0]).toBeCloseTo(x < 0.5 ? 0 : 1080, 0);
    }
  });

  it("轉過的畫面、慢慢推近時一樣對得準、不露黑邊", () => {
    for (const rotation of [90, -90, 180, 12, -30]) {
      for (const point of [{ x: 0.5, y: 0.5 }, { x: 0.3, y: 0.6 }, { x: 0, y: 1 }, { x: 0.9, y: 0.1 }]) {
        for (const zoom of [1, 1.2]) {
          const placement = placementOf({ ...NO_EFFECT, scale: zoom }, followed(fill(rotation), point, LANDSCAPE, PORTRAIT, zoom), PORTRAIT, PORTRAIT)!;
          expect(covered(placement), `${rotation} 度、${JSON.stringify(point)}、${zoom} 倍`).toBe(true);
        }
      }
    }
    const center = placementOf({ ...NO_EFFECT, scale: 1.5 }, followed(fill(0), { x: 0.4, y: 0.45 }, LANDSCAPE, PORTRAIT, 1.5), PORTRAIT, PORTRAIT)!;
    close(land(center, 0.4, 0.45), [540, 960]);
  });

  it("完整顯示（有黑邊）的方向不移；使用者自己移的位置照樣加上去", () => {
    expect(followed(neutral, { x: 0.1, y: 0.9 }, LANDSCAPE, PORTRAIT)).toEqual(neutral);
    expect(followed(undefined, { x: 0.1, y: 0.9 }, LANDSCAPE, PORTRAIT)).toEqual(neutral);
    const moved = followed({ ...fill(0), x: 100 }, { x: 0.5, y: 0.5 }, LANDSCAPE, PORTRAIT);
    expect(moved.x).toBeCloseTo(100, 6);
  });

  it("有沒有被裁掉的部分：填滿的橫片放直式才有；比例一樣、完整顯示都沒有；放大、轉過的照實際算", () => {
    const room = (scale: number, rotation: number, source = LANDSCAPE) => hasRoom({ scale, rotation }, source, PORTRAIT);
    expect([room(fill(0).scale, 0), room(1, 0), room(1, 0, PORTRAIT), room(1.3, 0, PORTRAIT), room(1.01, 0, PORTRAIT)]).toEqual([true, false, false, true, false]);
    // 橫的轉 90 度剛好放滿直式：沒有東西被裁掉。
    expect([room(fill(90).scale, 90), room(fill(90).scale * 1.2, 90)]).toEqual([false, true]);
  });
});

describe("從畫布換回畫面（去背的遮罩要對準）", () => {
  it("反矩陣：擺過去再換回來是同一點；縮成一個點時沒有", () => {
    const at = placementOf({ ...NO_EFFECT, scale: 1.2 }, { x: 130, y: -70, scale: 1.7, rotation: 33, opacity: 1 }, PORTRAIT, PORTRAIT)!;
    const back = inverseOf(at)!;
    for (const [x, y] of [[0, 0], [300, 1200], [1080, 1920]] as const) close(apply({ ...back, alpha: 1 }, ...apply(at, x, y)), [x, y]);
    expect(inverseOf({ a: 0, b: 0, c: 0, d: 0, e: 5, f: 5 })).toBeNull();
  });

  it("看得到的那一塊的 0～1，換成畫面內容的 0～1", () => {
    const content = { x: 0, y: 656.25, width: 1080, height: 607.5 };
    // 橫的填滿直的：左右各被裁掉三分之一多，看得到的是中間那一條，上下剛好。
    const at = placementOf(NO_EFFECT, { ...neutral, scale: 1920 / 607.5 }, PORTRAIT, PORTRAIT)!;
    const mapping = pictureMapping(at, content, { x: 0, y: 0, ...PORTRAIT });
    const land = (x: number, y: number) => apply({ ...mapping, alpha: 1 }, x, y);
    const shown = 607.5 / 1920;
    close(land(0, 0), [(1 - shown) / 2, 0]);
    close(land(1, 1), [(1 + shown) / 2, 1]);
    close(land(0.5, 0.5), [0.5, 0.5]);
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

  it("換畫面比例：填滿的照新畫布重算（還是填滿）、轉過的完整顯示也重算；鎖住的不動", () => {
    const filled = clipOf("filled", { ...neutral, scale: 3.1605 });
    const turned = clipOf("turned", { ...neutral, rotation: 90, scale: 1.7777 });
    const plain = clipOf("plain");
    const locked = clipOf("locked", { ...neutral, scale: 3.1605 }, landscape, false);
    expect(reframe([filled, turned, plain, locked], PORTRAIT, { width: 1080, height: 1080 })).toEqual([
      ["filled", { x: 0, y: 0, scale: 1.7778 }],
      ["turned", { x: 0, y: 0, scale: 1 }],
    ]);
    // 直式改回橫式：橫的影片填滿就是原大小。
    expect(reframe([filled], PORTRAIT, landscape)).toEqual([["filled", { x: 0, y: 0, scale: 1 }]]);
  });

  const SQUARE = { width: 1080, height: 1080 };
  /** 換成 to 之後的擺法（沒有要改就是原樣）。 */
  const carry = (transform: TransformView, to: Size, { source = landscape, from = PORTRAIT, wanted }: { source?: Size; from?: Size; wanted?: "fit" | "fill" } = {}): TransformView => ({
    ...transform, ...reframe([clipOf("a", transform, source)], from, to, wanted)[0]?.[1],
  });
  /** 畫布上的一點是畫面裡的哪裡（0～1；超出就是黑邊）。 */
  const seenAt = (transform: TransformView, source: Size, project: Size, x: number, y: number) => {
    const back = inverseOf(placementOf(NO_EFFECT, transform, project, project) ?? { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })!;
    const fit = Math.min(project.width / source.width, project.height / source.height);
    const [px, py] = [back.a * x + back.c * y + back.e, back.b * x + back.d * y + back.f];
    return [(px - project.width / 2) / (source.width * fit) + 0.5, (py - project.height / 2) / (source.height * fit) + 0.5] as const;
  };

  it("放大過的（包括「一大一小」）照樣放大一樣多倍，中間看到的還是同一個地方", () => {
    // 直式填滿再放大 1.15 倍、往右移：換成正方形還是「填滿的 1.15 倍」。
    const zoomed = { ...neutral, scale: 3.1605 * 1.15, x: 200 };
    const square = carry(zoomed, SQUARE);
    expect(square.scale).toBeCloseTo(1.7778 * 1.15, 3);
    expect(seenAt(square, landscape, SQUARE, 540, 540)[0]).toBeCloseTo(seenAt(zoomed, landscape, PORTRAIT, 540, 960)[0], 3);
    // 影片和畫布比例一樣：沒調過的會完整顯示，放大過的也跟著，才不會一段滿版、一段有黑邊；指定填滿就都填滿。
    const punched = { ...neutral, scale: 1.15 };
    expect(carry(punched, PORTRAIT, { from: landscape }).scale).toBeCloseTo(1.15, 6);
    expect(carry(punched, PORTRAIT, { from: landscape, wanted: "fill" }).scale).toBeCloseTo(3.1605 * 1.15, 3);
  });

  it("故意縮小、放在一邊的：大小和位置照畫布的比例；放大到一半的落在中間", () => {
    expect(carry({ ...neutral, scale: 0.5, x: 200, y: -600 }, SQUARE)).toMatchObject({ scale: 0.5, x: 200, y: -337.5 });
    expect(carry({ ...neutral, scale: 0.5, x: 200, y: -600 }, SQUARE, { wanted: "fill" }).scale).toBe(0.5);
    const half = carry({ ...neutral, scale: 2 }, SQUARE).scale;
    expect(half).toBeGreaterThan(1.3);
    expect(half).toBeLessThan(1.4);
    expect(carry({ ...neutral, scale: 2 }, SQUARE, { wanted: "fill" })).toMatchObject({ x: 0, y: 0, scale: 1.7778 });
  });

  it("原本蓋滿畫布的，換成哪一種比例、轉幾度都不會露出黑邊；換回來還是原來的樣子", () => {
    let seed = 7;
    const random = () => ((seed = Math.imul(seed, 1103515245) + 12345), ((seed >>> 8) & 0xffff) / 0x10000);
    const sizes = CANVAS_FORMATS.map(({ width, height }) => ({ width, height }));
    for (let round = 0; round < 300; round += 1) {
      const [from, to, source] = [sizes[Math.floor(random() * 5)]!, sizes[Math.floor(random() * 5)]!, sizes[Math.floor(random() * 5)]!];
      const rotation = [0, 0, 90, -90, 180, Math.floor(random() * 90) - 45][Math.floor(random() * 6)]!;
      const scale = fillScale(source, from, rotation)! * (1 + random() * 0.8);
      // 在不露黑邊的範圍裡隨便移：盯著畫面裡的一點。
      const placed = followed({ ...neutral, scale, rotation }, { x: random(), y: random() }, source, from);
      const next = carry(placed, to, { source, from, wanted: "fill" });
      for (const [x, y] of [[1, 1], [to.width - 1, 1], [1, to.height - 1], [to.width - 1, to.height - 1]] as const) {
        const [u, v] = seenAt(next, source, to, x, y);
        expect(Math.min(u, v, 1 - u, 1 - v), `${JSON.stringify({ from, to, source, placed, next })}`).toBeGreaterThan(-1e-6);
      }
      if (from === to) expect(next.scale).toBeCloseTo(placed.scale, 3);
    }
  });
});

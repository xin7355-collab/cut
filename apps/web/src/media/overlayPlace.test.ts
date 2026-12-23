import { describe, expect, it } from "vitest";
import type { TransformView } from "@cut/project-adapter";
import { anchorCentre, anchorOf, ANCHORS, clipBox, clipCentrePatch, hits, regrowTitle, snapMove, titleBox, titleSpot, type PlacedBox } from "./overlayPlace";
import { measure } from "./testing";
import type { TitleText } from "./titles";

const portrait = { width: 1080, height: 1920 };
const wide = { width: 1920, height: 1080 };
const transform = (patch: Partial<TransformView> = {}): TransformView => ({ x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ...patch });
const title = (patch: Partial<TitleText> = {}): TitleText => ({
  text: "一二三四", x: 0.25, y: 0.1, width: 0.5, fontSize: 100, fontFamily: "", fontWeight: 700, letterSpacing: 0, outlineWidth: 0, shadowDepth: 0, cornerRadius: 0,
  textColor: "#FFF", backgroundColor: "#000", accentColor: "#000", own: { align: "center", panel: false, rotation: 0 }, ...patch,
});

describe("疊加的片段在畫面上的範圍", () => {
  it("等比放進畫面再縮放、位移；圓形只算中間的正方形", () => {
    // 1920×1080 的影片放進 1080×1920：寬 1080、高 607.5。
    expect(clipBox(transform({ scale: 0.5, x: 100, y: -200 }), null, wide, portrait)).toEqual({ cx: 640, cy: 760, width: 540, height: 303.75, rotation: 0 });
    expect(clipBox(transform({ scale: 0.5 }), "circle", wide, portrait)).toMatchObject({ width: 303.75, height: 303.75 });
  });
});

describe("九宮格", () => {
  it("每一格放好之後都認得出是哪一格（直式、橫式、轉了角度都一樣）；偏一點點還算、拖開就不算", () => {
    for (const project of [portrait, wide]) {
      for (const rotation of [0, 30]) {
        for (const { id } of ANCHORS) {
          const size = { width: 300, height: 120 };
          const box: PlacedBox = { ...size, ...anchorCentre(id, size, rotation, project), rotation };
          expect(anchorOf(box, project)).toBe(id);
          expect(anchorOf({ ...box, cx: box.cx + 4 }, project)).toBe(id);
          expect(anchorOf({ ...box, cx: box.cx + 40, cy: box.cy + 40 }, project)).toBeNull();
        }
      }
    }
  });

  it("直式的上下留比較多（Reels、Shorts 的按鈕）；比安全範圍還大就置中", () => {
    const box = { width: 200, height: 100 };
    expect(anchorCentre("top-left", box, 0, portrait)).toEqual({ cx: 54 + 100, cy: 192 + 50 });
    expect(anchorCentre("bottom-right", box, 0, portrait)).toEqual({ cx: 1080 - 54 - 100, cy: 1524.4 });
    expect(anchorCentre("bottom-right", box, 0, wide).cy).toBeCloseTo(1080 * 0.93 - 50, 6);
    expect(anchorCentre("top-left", { width: 1070, height: 100 }, 0, portrait).cx).toBe(540);
  });

  it("轉 90 度後照轉過的寬高靠邊", () => {
    expect(anchorCentre("top-left", { width: 400, height: 100 }, 90, wide).cx).toBeCloseTo(96 + 50, 6);
  });
});

describe("字卡存的位置", () => {
  it("超出畫面的往回推、寬度不超過整個畫面（超出的話 Editkin 打不開檔案）", () => {
    expect(titleSpot({ width: 540, height: 192 }, 540, 960, portrait)).toEqual({ x: 0.25, y: 0.45, width: 0.5 });
    expect(titleSpot({ width: 540, height: 192 }, -500, 5000, portrait)).toEqual({ x: 0, y: 0.9, width: 0.5 });
    const huge = titleSpot({ width: 3000, height: 3000 }, 540, 960, portrait);
    expect(huge).toEqual({ x: 0, y: 0, width: 1 });
    expect(clipCentrePatch(540.123456, 960, portrait)).toEqual({ x: 0.12, y: 0 });
  });

  it("titleBox 和存檔的位置互相換得回來；存檔時量的寬度不一樣（別的字型）時照對齊的那一邊", () => {
    const box = titleBox(title(), portrait, measure);
    expect(box).toEqual({ cx: 540, cy: 192 + 62.5, width: 400, height: 125, rotation: 0 });
    expect(titleBox(title({ own: { align: "left", panel: false, rotation: 0 } }), portrait, measure).cx).toBe(270 + 200);
    expect(titleBox(title({ own: { align: "right", panel: false, rotation: 0 } }), portrait, measure).cx).toBe(270 + 540 - 200);
  });

  it("字變多時：對齊的那一邊不動；在上面的往下長、在下面的往上長、在中間的往兩邊長", () => {
    const grow = (y: number, align: "left" | "center" | "right") => {
      const before = title({ x: 0.3, y, width: 400 / 1080, own: { align, panel: false, rotation: 0 } });
      const after = { ...before, text: "一二三四五六\n第二行" };
      const spot = regrowTitle(before, after, portrait, measure);
      return { from: titleBox(before, portrait, measure), to: titleBox({ ...after, ...spot }, portrait, measure) };
    };
    const top = grow(0.1, "left");
    expect(top.to.cx - top.to.width / 2).toBeCloseTo(top.from.cx - top.from.width / 2, 1);
    expect(top.to.cy - top.to.height / 2).toBeCloseTo(top.from.cy - top.from.height / 2, 1);
    const bottom = grow(0.8, "right");
    expect(bottom.to.cx + bottom.to.width / 2).toBeCloseTo(bottom.from.cx + bottom.from.width / 2, 1);
    expect(bottom.to.cy + bottom.to.height / 2).toBeCloseTo(bottom.from.cy + bottom.from.height / 2, 1);
    const middle = grow(0.5, "center");
    expect(middle.to.cx).toBeCloseTo(middle.from.cx, 1);
    expect(middle.to.cy).toBeCloseTo(middle.from.cy, 1);
  });
});

describe("拖著移動", () => {
  const box: PlacedBox = { cx: 300, cy: 400, width: 200, height: 100, rotation: 0 };

  it("靠近正中間就吸過去，並說是哪一條線", () => {
    expect(snapMove(box, 230, 100, portrait)).toEqual({ dx: 240, dy: 100, centredX: true, centredY: false });
    expect(snapMove(box, 10, 10, portrait)).toEqual({ dx: 10, dy: 10, centredX: false, centredY: false });
  });

  it("有沒有點到：四周多算一點；轉了角度照轉過的形狀", () => {
    expect(hits(box, 395, 445, 0)).toBe(true);
    expect(hits(box, 410, 400, 0)).toBe(false);
    expect(hits(box, 410, 400, 15)).toBe(true);
    const turned = { ...box, rotation: 90 };
    expect(hits(turned, 300, 490, 0)).toBe(true);
    expect(hits(turned, 390, 400, 0)).toBe(false);
  });
});

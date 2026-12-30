import { describe, expect, it } from "vitest";
import { squareAround } from "./mosaicPictures";
import { CLOSE_UP, movedTo, pulled, startFrame, viewAt, type Frame } from "./spotFrame";

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };
const FRAME: Frame = { x: 0.5, y: 0.4, width: 0.2, height: 0.1 };
const edges = ({ x, y, width, height }: Frame) => [x - width / 2, x + width / 2, y - height / 2, y + height / 2].map((value) => Number(value.toFixed(4)));

describe("框出要遮的東西", () => {
  it("一開始是車牌的形狀，橫的直的影片裡看起來一樣大", () => {
    const pixels = (size: typeof WIDE) => {
      const { width, height } = startFrame(size);
      return [Math.round(width * size.width), Math.round(height * size.height)];
    };
    expect(pixels(WIDE)).toEqual([389, 162]);
    expect(pixels(TALL)).toEqual(pixels(WIDE));
  });

  it("移動：大小不變，中心留在畫面裡", () => {
    expect(movedTo(FRAME, 0.7, 0.2)).toEqual({ ...FRAME, x: 0.7, y: 0.2 });
    expect(movedTo(FRAME, -0.3, 1.8)).toEqual({ ...FRAME, x: 0, y: 1 });
  });

  it("拉一個角：對面的角不動，四個角都一樣", () => {
    expect(edges(pulled(FRAME, { x: 1, y: 1 }, 0.1, 0.05, WIDE))).toEqual([0.4, 0.7, 0.35, 0.5]);
    expect(edges(pulled(FRAME, { x: -1, y: -1 }, -0.1, -0.05, WIDE))).toEqual([0.3, 0.6, 0.3, 0.45]);
    expect(edges(pulled(FRAME, { x: 1, y: -1 }, -0.05, 0.02, WIDE))).toEqual([0.4, 0.55, 0.37, 0.45]);
  });

  it("往內拉過頭：縮到最小就停住，不會翻到另一邊、不會變成 0", () => {
    const [left, right, top, bottom] = edges(pulled(FRAME, { x: 1, y: 1 }, -5, -5, WIDE));
    expect([left, top]).toEqual([0.4, 0.35]);
    expect((right! - left!) * WIDE.width).toBeCloseTo(0.012 * WIDE.width, 0);
    expect((bottom! - top!) * WIDE.height).toBeCloseTo(0.012 * WIDE.width, 0);
  });

  it("往外拉過頭：最大和畫面一樣大，中心還在畫面裡", () => {
    const { x, y, width, height } = pulled(FRAME, { x: 1, y: 1 }, 5, 5, WIDE);
    expect([width, height]).toEqual([1, 1]);
    expect([x, y].every((value) => value >= 0 && value <= 1)).toBe(true);
  });
});

describe("放大看", () => {
  it("框放在中間；靠邊的時候不會看到畫面外面；沒放大就是整張", () => {
    const place = (frame: Frame, zoom: number) => Object.values(viewAt(frame, zoom)).map((value) => Number(value.toFixed(3)));
    expect(place(FRAME, CLOSE_UP)).toEqual([0.333, 0.233]);
    expect(place({ ...FRAME, x: 0.02, y: 0.99 }, CLOSE_UP)).toEqual([0, 0.667]);
    expect(place(FRAME, 1)).toEqual([0, 0]);
  });
});

describe("清單上的小圖", () => {
  it("以框為中心、比框大一圈的正方形；靠邊的往內移，不會裁到畫面外面", () => {
    const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height, angle: 0 });
    const { x, y, side } = squareAround(box(0.5, 0.5, 0.05, 0.1), WIDE);
    expect([x + side / 2, y + side / 2]).toEqual([960, 540]);
    expect(side).toBeCloseTo(1.9 * 108, 6);
    expect(squareAround(box(0.01, 0.99, 0.05, 0.1), WIDE)).toEqual({ x: 0, y: 1080 - side, side });
    // 臉佔滿整個畫面：最多就是短邊那麼大。
    expect(squareAround(box(0.5, 0.5, 0.5, 0.9), WIDE)).toEqual({ x: 420, y: 0, side: 1080 });
  });
});

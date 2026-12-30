import { describe, expect, it } from "vitest";
import type { SideLayout } from "@cut/project-adapter";
import { cellName, cellScale, chooseLayout, coverRect, cropRoom, groupSizes, labelPlaces, mismatched, photosPerGroup, sideLines, sideRects } from "./sideBySide";

const wide = { width: 1920, height: 1080 };
const tall = { width: 1080, height: 1920 };
const photo = { width: 3024, height: 4032 };
const flat = { width: 4032, height: 3024 };
const whole = { x: 0, y: 0, width: 1920, height: 1080 };

describe("並排的格子", () => {
  it("左右、上下平均分，一大兩小的方向照影片的長相", () => {
    expect(sideRects("columns", 2, wide)).toEqual([{ x: 0, y: 0, width: 0.5, height: 1 }, { x: 0.5, y: 0, width: 0.5, height: 1 }]);
    expect(sideRects("rows", 3, tall).map(({ y }) => y)).toEqual([0, 1 / 3, 2 / 3]);
    expect(sideRects("feature", 3, wide)).toEqual([
      { x: 0, y: 0, width: 0.6, height: 1 }, { x: 0.6, y: 0, width: 0.4, height: 0.5 }, { x: 0.6, y: 0.5, width: 0.4, height: 0.5 },
    ]);
    expect(sideRects("feature", 3, tall)).toEqual([
      { x: 0, y: 0, width: 1, height: 0.6 }, { x: 0, y: 0.6, width: 0.5, height: 0.4 }, { x: 0.5, y: 0.6, width: 0.5, height: 0.4 },
    ]);
    expect(sideRects("feature", 2, wide)[1]).toEqual({ x: 0.6, y: 0, width: 0.4, height: 1 });
  });

  it("每一種排法都剛好鋪滿，不重疊、不留空", () => {
    for (const canvas of [wide, tall, { width: 1080, height: 1080 }]) {
      for (const layout of ["columns", "rows", "feature"] as const) {
        for (const count of [2, 3]) {
          const rects = sideRects(layout, count, canvas);
          expect(rects.reduce((sum, rect) => sum + rect.width * rect.height, 0)).toBeCloseTo(1, 9);
          for (const rect of rects) expect(Math.max(rect.x + rect.width, rect.y + rect.height)).toBeLessThanOrEqual(1 + 1e-9);
        }
      }
    }
  });
});

describe("自動挑排法", () => {
  it("直的照片放進橫的影片：左右排；橫的放進直的：上下排", () => {
    expect(chooseLayout([photo, photo], wide)).toBe("columns");
    expect(chooseLayout([photo, photo, photo], wide)).toBe("columns");
    expect(chooseLayout([flat, flat], tall)).toBe("rows");
    expect(chooseLayout([flat, flat, flat], tall)).toBe("rows");
  });

  it("三張直的放進直的影片：上下排每張只剩一條，改成一大兩小", () => {
    expect(chooseLayout([photo, photo, photo], tall)).toBe("feature");
  });

  it("裁掉的差不多就照看慣的排；大小不知道的不算", () => {
    expect(chooseLayout([tall, tall], tall)).toBe("rows");
    expect(chooseLayout([wide, wide], wide)).toBe("columns");
    expect(chooseLayout([null, null], wide)).toBe("columns");
    expect(chooseLayout([null, undefined, null], tall)).toBe("rows");
    expect(chooseLayout([photo, null], wide)).toBe("columns");
  });
});

describe("格子裡露出哪個部分", () => {
  const cell = { x: 960, y: 0, width: 960, height: 1080 };

  it("放大到剛好蓋滿，多的照設定裁", () => {
    const middle = coverRect(photo, cell, { x: 0.5, y: 0.5, zoom: 1 });
    expect(middle).toEqual({ x: 960, y: -100, width: 960, height: 1280 });
    expect(coverRect(photo, cell, { x: 0.5, y: 0, zoom: 1 }).y).toBeCloseTo(0, 9);
    expect(coverRect(photo, cell, { x: 0.5, y: 1, zoom: 1 }).y).toBeCloseTo(-200, 9);
  });

  it("再放大：四個方向都不會露出空白", () => {
    for (const [x, y] of [[0, 0], [1, 1], [0.3, 0.8]] as const) {
      const rect = coverRect(photo, cell, { x, y, zoom: 2.5 });
      expect(rect.x).toBeLessThanOrEqual(cell.x + 1e-9);
      expect(rect.y).toBeLessThanOrEqual(cell.y + 1e-9);
      expect(rect.x + rect.width).toBeGreaterThanOrEqual(cell.x + cell.width - 1e-9);
      expect(rect.y + rect.height).toBeGreaterThanOrEqual(cell.y + cell.height - 1e-9);
    }
  });

  it("要先縮成多大：和一般片段的縮放倍數同一種記法", () => {
    const [left] = sideRects("columns", 2, wide);
    // 直的照片整張放進橫的影片是 810×1080；蓋滿半邊是 960×1280。
    expect(cellScale(photo, left!, wide, { x: 0.5, y: 0.5, zoom: 1 })).toBeCloseTo(1280 / 1080, 9);
    expect(cellScale(photo, left!, wide, { x: 0.5, y: 0.5, zoom: 2 })).toBeCloseTo((2 * 1280) / 1080, 9);
    expect(cellScale(null, left!, wide, { x: 0.5, y: 0.5, zoom: 1.5 })).toBe(1.5);
  });
});

describe("給人調的時候", () => {
  const canvas = { width: 1920, height: 1080 };
  const crop = { x: 0.5, y: 0.5, zoom: 1 };

  it("只有真的有東西沒露出來的方向才能移；放大之後兩個方向都行", () => {
    const [half] = sideRects("columns", 2, canvas);
    // 半個畫面是 960×1080：直的照片左右剛好、上下有多；橫的影片相反。
    expect(cropRoom({ width: 1080, height: 1920 }, half!, canvas, crop)).toEqual({ across: false, down: true });
    expect(cropRoom({ width: 1920, height: 1080 }, half!, canvas, crop)).toEqual({ across: true, down: false });
    expect(cropRoom({ width: 960, height: 1080 }, half!, canvas, crop)).toEqual({ across: false, down: false });
    expect(cropRoom({ width: 960, height: 1080 }, half!, canvas, { ...crop, zoom: 1.5 })).toEqual({ across: true, down: true });
    // 還沒連結、不知道多大：讓他調，不要鎖住。
    expect(cropRoom(null, half!, canvas, crop)).toEqual({ across: true, down: true });
  });

  it("每一格叫什麼", () => {
    const names = (layout: SideLayout, count: number, size = canvas) => sideRects(layout, count, size).map(cellName);
    expect(names("columns", 2)).toEqual(["左邊", "右邊"]);
    expect(names("columns", 3)).toEqual(["左邊", "中間", "右邊"]);
    expect(names("rows", 3)).toEqual(["上面", "中間", "下面"]);
    expect(names("feature", 3)).toEqual(["左邊", "右上", "右下"]);
    expect(names("feature", 3, { width: 1080, height: 1920 })).toEqual(["上面", "左下", "右下"]);
  });
});

describe("中間的線和標的字", () => {
  it("只有格子和格子中間有線，外框沒有", () => {
    expect(sideLines(sideRects("columns", 2, wide), whole, 6)).toEqual([{ x: 957, y: 0, width: 6, height: 1080 }]);
    expect(sideLines(sideRects("rows", 3, tall), { x: 0, y: 0, ...tall }, 6)).toHaveLength(2);
    const feature = sideLines(sideRects("feature", 3, wide), whole, 6);
    // 大的右邊一條（兩截接起來）、兩個小的中間一條。
    expect(feature.filter((line) => line.width === 6).reduce((sum, line) => sum + line.height, 0)).toBe(1080);
    expect(feature.filter((line) => line.height === 6)).toEqual([{ x: 1152, y: 537, width: 768, height: 6 }]);
  });

  it("標的字在每一格左上角；直的影片最上面會被 App 的按鈕蓋住，往下放", () => {
    const [first, second] = labelPlaces(sideRects("columns", 2, wide), whole);
    expect(first!.x).toBeCloseTo(43.2, 9);
    expect(second!.x).toBeCloseTo(960 + 43.2, 9);
    expect(first!.y).toBeCloseTo(43.2, 9);
    expect(first!.width).toBeCloseTo(960 - 86.4, 9);
    const stacked = labelPlaces(sideRects("rows", 2, tall), { x: 0, y: 0, ...tall });
    expect(stacked[0]!.y).toBeCloseTo(230.4, 9);
    expect(stacked[1]!.y).toBeCloseTo(960 + 43.2, 9);
  });
});

describe("照片分組", () => {
  it("不讓最後一張落單", () => {
    expect(groupSizes(0, 2)).toEqual([]);
    expect(groupSizes(1, 2)).toEqual([1]);
    expect(groupSizes(4, 2)).toEqual([2, 2]);
    expect(groupSizes(5, 2)).toEqual([2, 3]);
    expect(groupSizes(3, 2)).toEqual([3]);
    expect(groupSizes(2, 3)).toEqual([2]);
    expect(groupSizes(4, 3)).toEqual([2, 2]);
    expect(groupSizes(5, 3)).toEqual([3, 2]);
    expect(groupSizes(7, 3)).toEqual([3, 2, 2]);
    for (let total = 2; total < 40; total += 1) {
      for (const per of [2, 3] as const) {
        const groups = groupSizes(total, per);
        expect(groups.reduce((sum, size) => sum + size, 0)).toBe(total);
        expect(Math.min(...groups)).toBeGreaterThanOrEqual(2);
        expect(Math.max(...groups)).toBeLessThanOrEqual(3);
      }
    }
  });

  it("一般的直拍照片兩張一組；很瘦長的（截圖）三張一組才不會裁掉一大半", () => {
    expect(photosPerGroup([photo, photo, photo, photo], wide)).toBe(2);
    expect(photosPerGroup([tall, tall, tall, tall], wide)).toBe(3);
    expect(photosPerGroup([tall, tall], wide)).toBe(2);
    expect(photosPerGroup([null, null, null], wide)).toBe(2);
  });

  it("方向和影片相反的才需要並排", () => {
    expect(mismatched(photo, wide)).toBe(true);
    expect(mismatched(flat, tall)).toBe(true);
    expect(mismatched(flat, wide)).toBe(false);
    expect(mismatched(photo, tall)).toBe(false);
    expect(mismatched(photo, { width: 1080, height: 1080 })).toBe(false);
    expect(mismatched(null, wide)).toBe(false);
  });
});

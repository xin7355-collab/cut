import { describe, expect, it } from "vitest";
import { FACE_SIZE, facesOf, fitted, inside, isTiny, lookAreas, mergeFaces, shrunk, type Face } from "./faces";

const WHOLE = { x: 0, y: 0, width: 1, height: 1 };
const LANDSCAPE = { width: 640, height: 360 };
const face = (left: number, top: number, right: number, bottom: number, score = 0.9): Face => ({ left, top, right, bottom, score });

describe("畫面切成哪幾塊看", () => {
  it("每次都看整張和九大塊；小塊平常輪流看五個，輪一圈全部看過一次", () => {
    expect(lookAreas(null)).toHaveLength(35);
    const large = lookAreas(null).slice(0, 10);
    const seen = new Set<string>();
    for (let turn = 7; turn < 12; turn += 1) {
      const areas = lookAreas(turn);
      expect(areas.slice(0, 10)).toEqual(large);
      const small = areas.slice(10);
      // 五個散在整張畫面：每一排、每一行各一個，不會這次只看左邊。
      expect([new Set(small.map(({ x }) => x)).size, new Set(small.map(({ y }) => y)).size, small.length]).toEqual([5, 5, 5]);
      small.forEach(({ x, y }) => seen.add(`${x},${y}`));
    }
    expect(seen.size).toBe(25);
  });

  it("每一塊都在畫面裡，蓋滿整張，相鄰的有重疊", () => {
    for (const areas of [lookAreas(null).slice(1, 10), lookAreas(null).slice(10)]) {
      const starts = [...new Set(areas.map(({ x }) => x))].sort((a, b) => a - b);
      const { width } = areas[0]!;
      expect(starts[0]).toBe(0);
      expect(starts.at(-1)! + width).toBeCloseTo(1, 9);
      starts.slice(1).forEach((start, index) => expect(starts[index]! + width - start).toBeGreaterThan(0.05));
    }
  });
});

describe("縮成模型要的圖", () => {
  it("等比縮小放正中間，旁邊是黑的", () => {
    expect(fitted(WHOLE, LANDSCAPE)).toEqual({ x: 0, y: 42, width: 192, height: 108 });
    expect(fitted(WHOLE, { width: 360, height: 640 })).toEqual({ x: 42, y: 0, width: 108, height: 192 });
    const input = shrunk(new Uint8ClampedArray(640 * 360 * 4).fill(255), LANDSCAPE, WHOLE);
    const at = (x: number, y: number) => input[(y * FACE_SIZE + x) * 3];
    expect([at(96, 41), at(96, 42), at(96, 149), at(96, 150)]).toEqual([-1, 1, 1, -1]);
  });

  it("每一點是蓋到的像素的平均：細條紋變成灰的，不是雜點", () => {
    const pixels = new Uint8ClampedArray(384 * 384 * 4);
    for (let index = 0; index < 384 * 384; index += 1) pixels.fill(index % 2 ? 255 : 0, index * 4, index * 4 + 4);
    expect(shrunk(pixels, { width: 384, height: 384 }, WHOLE).every((value) => Math.abs(value) < 0.01)).toBe(true);
  });

  it("只看一塊：取的是那一塊；三個顏色分開", () => {
    const pixels = new Uint8ClampedArray(200 * 200 * 4);
    for (let y = 0; y < 200; y += 1) for (let x = 100; x < 200; x += 1) pixels.set([255, 0, 128, 255], (y * 200 + x) * 4);
    const input = shrunk(pixels, { width: 200, height: 200 }, { x: 0.5, y: 0.5, width: 0.5, height: 0.5 });
    expect(input[0]).toBeCloseTo(1, 5);
    expect(input[1]).toBeCloseTo(-1, 5);
    expect(input[2]).toBeCloseTo(0, 1);
    expect(shrunk(pixels, { width: 200, height: 200 }, { x: 0, y: 0, width: 0.5, height: 0.5 }).every((value) => value === -1)).toBe(true);
  });
});

/** 模型的輸出：在這幾個錨點看到臉（中心、大小是 192 的圖上的像素）。 */
function outputs(seen: { column: number; row: number; x: number; y: number; width: number; height: number; level: number }[]) {
  const numbers = new Float32Array(48 * 48 * 16);
  const scores = new Float32Array(48 * 48).fill(-9);
  for (const { column, row, x, y, width, height, level } of seen) {
    const index = row * 48 + column;
    numbers.set([x - (column + 0.5) * 4, y - (row + 0.5) * 4, width, height], index * 16);
    scores[index] = level;
  }
  return { numbers, scores };
}

describe("模型的輸出換成臉的位置", () => {
  it("整張看：扣掉上下的黑邊，換成佔畫面的比例；不夠確定的不算", () => {
    const { numbers, scores } = outputs([
      { column: 24, row: 24, x: 96, y: 96, width: 19.2, height: 21.6, level: 3 },
      { column: 10, row: 20, x: 40, y: 80, width: 20, height: 20, level: -0.1 },
    ]);
    const [found, ...rest] = facesOf(numbers, scores, WHOLE, LANDSCAPE);
    expect(rest).toEqual([]);
    expect(found!.left).toBeCloseTo(0.45, 5);
    expect(found!.right).toBeCloseTo(0.55, 5);
    expect(found!.top).toBeCloseTo(0.4, 5);
    expect(found!.bottom).toBeCloseTo(0.6, 5);
    expect(found!.score).toBeCloseTo(1 / (1 + Math.exp(-3)), 5);
  });

  it("只看一塊：位置換回整張；貼著裡面那條邊的不要（切到一半的臉），貼著畫面的邊照樣算", () => {
    const area = { x: 0, y: 0, width: 0.5, height: 0.5 };
    const one = (x: number) => outputs([{ column: 0, row: 24, x, y: 96, width: 20, height: 20, level: 2 }]);
    const at = (x: number) => facesOf(one(x).numbers, one(x).scores, area, { width: 400, height: 400 });
    expect(at(96)[0]!.left).toBeCloseTo((86 / 192) * 0.5, 5);
    // 右邊那條邊在畫面中間：臉多半只有一半。左邊是畫面的邊：人只有一半在畫面裡，還是要遮。
    expect(at(181)).toEqual([]);
    expect(at(9)).toHaveLength(1);
  });

  it("輸出的大小不對：說清楚，不要拿別的模型的數字來用", () => {
    expect(() => facesOf(new Float32Array(10), new Float32Array(10), WHOLE, LANDSCAPE)).toThrow("大小不對");
  });
});

describe("同一張臉合成一個", () => {
  it("重疊的照有多確定平均，分數取最高的；離得開的各算各的", () => {
    const merged = mergeFaces([face(0.1, 0.1, 0.3, 0.3, 0.6), face(0.12, 0.1, 0.32, 0.3, 0.9), face(0.7, 0.1, 0.9, 0.3, 0.7)]);
    expect(merged).toHaveLength(2);
    expect(merged[0]!.score).toBe(0.9);
    expect(merged[0]!.left).toBeCloseTo((0.1 * 0.6 + 0.12 * 0.9) / 1.5, 9);
  });

  it("大臉裡面的小框（嘴巴、下巴）不要，不管哪個比較確定；旁邊的小臉留著", () => {
    const big = face(0.2, 0.2, 0.6, 0.6, 0.6);
    const mouth = face(0.35, 0.45, 0.45, 0.55, 0.95);
    const passer = face(0.7, 0.3, 0.75, 0.35, 0.8);
    expect(mergeFaces([mouth, big, passer]).map(({ score }) => score)).toEqual([passer.score, big.score]);
    expect(inside(mouth, big)).toBeCloseTo(1, 9);
    expect(inside(passer, big)).toBe(0);
  });

  it("沒看到就是沒有", () => expect(mergeFaces([])).toEqual([]));
});

it("很小的臉：直的、橫的都照長邊算", () => {
  expect(isTiny(face(0, 0, 0.02, 0.04), LANDSCAPE)).toBe(true);
  expect(isTiny(face(0, 0, 0.03, 0.05), LANDSCAPE)).toBe(false);
  // 直的影片：寬度的 4% 是長邊的 2.25%。
  expect(isTiny(face(0, 0, 0.04, 0.02), { width: 360, height: 640 })).toBe(true);
});

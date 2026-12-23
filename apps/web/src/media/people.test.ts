import { describe, expect, it } from "vitest";
import { anchorCount, areaOf, DETECT_SIZE, detectionsOf, overlap, type DetectorFrame } from "./people";

/** 空的模型輸出（什麼都沒看到），再把指定的幾個錨點填上分數與框。 */
function frame(hits: { anchor: number; column: number; score: number; box?: [number, number, number, number] }[], width = DETECT_SIZE, height = DETECT_SIZE): DetectorFrame {
  const scores = new Float32Array(anchorCount() * 90);
  const boxes = new Float32Array(anchorCount() * 4);
  for (const { anchor, column, score, box } of hits) {
    scores[anchor * 90 + column] = score;
    if (box) boxes.set(box, anchor * 4);
  }
  return { scores, boxes, width, height };
}

/** 第 level 層（3～7）第 row 列第 column 行，那一格的第一個錨點（正方形、最小的那個）。 */
function anchorAt(level: number, row: number, column: number): number {
  let before = 0;
  for (let index = 3; index < level; index += 1) before += Math.ceil(DETECT_SIZE / 2 ** index) ** 2;
  return (before + row * Math.ceil(DETECT_SIZE / 2 ** level) + column) * 9;
}

describe("找人模型的輸出換成框", () => {
  it("錨點數量和模型一樣；大小不對就說不對，不要亂算", () => {
    expect(anchorCount()).toBe(19206);
    expect(() => detectionsOf({ ...frame([]), scores: new Float32Array(10) }, 0.5)).toThrow("大小不對");
  });

  it("框沒有偏移時就是錨點本身：第 6 層一格 64 點、錨點 192 點寬", () => {
    const [found] = detectionsOf(frame([{ anchor: anchorAt(6, 2, 2), column: 0, score: 0.9 }]), 0.5);
    expect(found).toMatchObject({ kind: "person" });
    expect([found!.left, found!.top, found!.right, found!.bottom].map((value) => value * DETECT_SIZE)).toEqual([64, 64, 256, 256]);
  });

  it("模型說往下移、變高：先上下、再左右（ty、tx、th、tw）", () => {
    const [found] = detectionsOf(frame([{ anchor: anchorAt(6, 2, 2), column: 0, score: 0.9, box: [0.1, -0.05, Math.log(1.25), Math.log(0.5)] }]), 0.5);
    const { left, top, right, bottom } = found!;
    expect(((left + right) / 2) * DETECT_SIZE).toBeCloseTo(160 - 9.6, 3);
    expect(((top + bottom) / 2) * DETECT_SIZE).toBeCloseTo(160 + 19.2, 3);
    expect([(right - left) * DETECT_SIZE, (bottom - top) * DETECT_SIZE].map(Math.round)).toEqual([96, 240]);
  });

  it("橫的畫面只佔模型輸入的上面一塊：換回畫面的比例，超出畫面的切掉", () => {
    const [found] = detectionsOf(frame([{ anchor: anchorAt(6, 1, 1), column: 0, score: 0.9 }], 320, 180), 0.5);
    expect([found!.top, found!.bottom, found!.left]).toEqual([0, 1, 0]);
    expect(found!.right).toBeCloseTo(192 / 320, 5);
  });

  it("只看人和貓狗；分數不夠的不算；同一個人被框好幾次只留分數最高的", () => {
    const near = anchorAt(6, 2, 2);
    const found = detectionsOf(frame([
      { anchor: near, column: 0, score: 0.7 }, { anchor: near + 3, column: 0, score: 0.95 },
      { anchor: anchorAt(5, 0, 9), column: 16, score: 0.6 }, { anchor: anchorAt(5, 9, 0), column: 17, score: 0.55 },
      { anchor: anchorAt(5, 5, 5), column: 2, score: 0.99 }, { anchor: anchorAt(5, 9, 9), column: 0, score: 0.3 },
    ]), 0.5);
    expect(found.map(({ kind, score }) => [kind, Math.round(score * 100)])).toEqual([["person", 95], ["pet", 60], ["pet", 55]]);
  });

  it("兩個人重疊不多就是兩個人", () => {
    const found = detectionsOf(frame([{ anchor: anchorAt(6, 2, 1), column: 0, score: 0.9 }, { anchor: anchorAt(6, 2, 3), column: 0, score: 0.8 }]), 0.5);
    expect(found).toHaveLength(2);
    expect(overlap(found[0]!, found[1]!)).toBeCloseTo(0.2, 1);
    expect(areaOf({ left: 0.5, right: 0.4, top: 0, bottom: 1 })).toBe(0);
  });
});

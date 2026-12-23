import { expect, test } from "vitest";
import { lanesOf } from "./lanes";

const at = (start: number, end: number) => ({ start, end });

test("不重疊的排同一列，重疊的往下排，空出來的列可以再用", () => {
  expect(lanesOf([], 3)).toEqual([]);
  expect(lanesOf([at(0, 2), at(2, 4), at(4, 5)], 3)).toEqual([0, 0, 0]);
  expect(lanesOf([at(0, 10), at(1, 3), at(2, 4), at(3, 5)], 3)).toEqual([0, 1, 2, 1]);
});

test("順序和傳進來的一樣，不管開始時間的先後", () => {
  expect(lanesOf([at(5, 6), at(0, 10)], 3)).toEqual([1, 0]);
});

test("超過上限就放進最早空出來的那一列", () => {
  expect(lanesOf([at(0, 10), at(0, 4), at(1, 5)], 2)).toEqual([0, 1, 1]);
});

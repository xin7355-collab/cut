import { describe, expect, it } from "vitest";
import { splitWords, wordAt, wordStarts, type Loudness } from "./captionWords";

/** 每個字的文字和份量，比較好讀。 */
function words(text: string): Array<[string, number]> {
  const solid = [...text].filter((char) => /\S/.test(char));
  return splitWords(text).map((word) => [solid.slice(word.from, word.to).join(""), Math.round(word.weight * 100) / 100]);
}

describe("把一句拆成一個一個字", () => {
  it("中文一字一個；標點跟著前面的字，左引號跟著後面的字", () => {
    expect(words("今天，去「澎湖」！")).toEqual([["今", 1], ["天，", 1], ["去", 1], ["「澎", 1], ["湖」！", 1]]);
  });

  it("英文、數字一整串算一個字，越長唸越久；縮寫一個字母一個字母唸", () => {
    expect(words("Hello world")).toEqual([["Hello", 1.7], ["world", 0.85]]);
    expect(words("don't stop")).toEqual([["don't", 0.85], ["stop", 0.85]]);
    expect(words("用AI剪2026年")).toEqual([["用", 1], ["AI", 1.7], ["剪", 1], ["2026", 4], ["年", 1]]);
    expect(words("Tiếng Việt")).toHaveLength(2);
  });

  it("換行、空白不算位置；表情符號不用唸，跟著旁邊的字", () => {
    expect(words("好吃\n 真的😋")).toEqual([["好", 1], ["吃", 1], ["真", 1], ["的😋", 1]]);
    expect(words("🎉恭喜")).toEqual([["🎉恭", 1], ["喜", 1]]);
  });

  it("整句都是符號也有一個字；空的就沒有", () => {
    expect(words("……")).toEqual([["……", 1]]);
    expect(words("「")).toEqual([["「", 1]]);
    expect(splitWords("  \n ")).toEqual([]);
  });

  it("後面接不到字的左括號，跟著最後一個字", () => {
    expect(words("好（")).toEqual([["好（", 1]]);
  });
});

describe("每個字從第幾秒開始唸", () => {
  const four = splitWords("一二三四");

  it("沒有聲音資料：照份量平均", () => {
    expect(wordStarts(four, 10, 14)).toEqual([10, 11, 12, 13, 14]);
    expect(wordStarts(splitWords("我2026"), 0, 5)).toEqual([0, 1, 5]);
  });

  it("前後安靜：從開口的那一刻開始、講完就結束", () => {
    const voice: Loudness = (time) => (time >= 1 && time < 3 ? 75 : 20);
    [1, 1.5, 2, 2.5, 3].forEach((expected, index) => expect(wordStarts(four, 0, 4, voice)[index]).toBeCloseTo(expected, 6));
  });

  it("中間停頓：停頓的時候不往下走，講話的時候才走", () => {
    // 0～1 秒講兩個字、停 2 秒、3～4 秒再講兩個字。
    const voice: Loudness = (time) => (time < 1 || time >= 3 ? 80 : 30);
    // 停頓之後從新的字開始：第三個字在 3 秒，不會在停頓中間就變色。
    [0, 0.5, 3, 3.5, 4].forEach((expected, index) => expect(wordStarts(four, 0, 4, voice)[index]).toBeCloseTo(expected, 6));
  });

  it("講了多久就分到多少字：前面短、後面長", () => {
    // 0～0.5 秒講一個字、1.5～3 秒講三個字。
    const voice: Loudness = (time) => (time < 0.5 || (time >= 1.5 && time < 3) ? 80 : 30);
    [0, 1.5, 2, 2.5, 3].forEach((expected, index) => expect(wordStarts(four, 0, 4, voice)[index]).toBeCloseTo(expected, 6));
  });

  it("很短的雜音（碰到麥克風）不算在講話；分不到字的那一口氣讓上一個字繼續亮著", () => {
    const click: Loudness = (time) => (time < 0.04 || time >= 2 ? 80 : 30);
    expect(wordStarts(four, 0, 4, click)[0]).toBeCloseTo(2, 6);
    const breaths: Loudness = (time) => (time < 0.1 || (time >= 1 && time < 1.1) || time >= 2 ? 80 : 30);
    const starts = wordStarts(splitWords("好"), 0, 4, breaths);
    expect(starts).toHaveLength(2);
    expect(starts[1]).toBeCloseTo(4, 6);
  });

  it("字和字之間很短的斷開不算停頓", () => {
    const voice: Loudness = (time) => (Math.round(time * 100) % 50 < 8 ? 30 : 80);
    const starts = wordStarts(four, 0, 4, voice);
    [0, 1, 2, 3].forEach((expected, index) => expect(starts[index]).toBeCloseTo(expected, 0));
  });

  it("整段都很小聲（沒有人聲）、或有一段還沒量到：照份量平均，不亂猜", () => {
    expect(wordStarts(four, 0, 4, () => 30)).toEqual([0, 1, 2, 3, 4]);
    expect(wordStarts(four, 0, 4, (time) => (time < 2 ? 80 : undefined))).toEqual([0, 1, 2, 3, 4]);
  });

  it("一定照順序往後，頭尾不超出這一句", () => {
    const noisy: Loudness = (time) => 50 + 40 * Math.abs(Math.sin(time * 7.3) * Math.cos(time * 3.1));
    const starts = wordStarts(splitWords("這句話有很多字 and some words 一直講下去"), 3, 7.4, noisy);
    expect(starts[0]).toBeGreaterThanOrEqual(3);
    expect(starts.at(-1)).toBeLessThanOrEqual(7.4 + 1e-9);
    for (let index = 1; index < starts.length; index += 1) expect(starts[index]!).toBeGreaterThanOrEqual(starts[index - 1]!);
  });

  it("沒有字、時間是 0 也不會壞掉", () => {
    expect(wordStarts([], 1, 2)).toEqual([1, 2]);
    expect(wordStarts(four, 2, 2)).toEqual([2, 2]);
  });
});

describe("這一刻唸到哪個字", () => {
  const starts = [1, 2, 3, 4];
  it("還沒開口是 -1；稍微提早一點變色；唸完停在最後一個字", () => {
    expect(wordAt(starts, 0.5).index).toBe(-1);
    expect(wordAt(starts, 0.97).index).toBe(0);
    expect(wordAt(starts, 1.98).index).toBe(1);
    const middle = wordAt(starts, 2.46);
    expect(middle.index).toBe(1);
    expect(middle.progress).toBeCloseTo(0.5, 6);
    expect(wordAt(starts, 9)).toEqual({ index: 2, progress: 1 });
  });

  it("沒有字時一直是 -1", () => {
    expect(wordAt([1, 2], 1.5).index).toBe(0);
    expect(wordAt([1], 5).index).toBe(-1);
  });
});

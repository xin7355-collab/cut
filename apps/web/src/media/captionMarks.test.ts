import { afterEach, describe, expect, it, vi } from "vitest";
import { chipsOf, markedSpans, toggleMark } from "./captionMarks";

const words = (text: string, marks: string[]) => markedSpans(text, marks).map(({ from, to }) => text.slice(from, to));

describe("markedSpans", () => {
  it("找出重點字在哪裡：出現幾次就亮幾次；連在一起的合成一段；對不到的不管", () => {
    expect(markedSpans("一球只要三十五塊", ["三十五塊"])).toEqual([{ from: 4, to: 8 }]);
    expect(words("好吃真的好吃", ["好吃"])).toEqual(["好吃", "好吃"]);
    expect(words("一球三十五塊錢", ["三十五", "塊錢"])).toEqual(["三十五塊錢"]);
    expect(words("一球三十五塊", ["五塊錢", "免費"])).toEqual([]);
    expect(words("一球三十五塊", [])).toEqual([]);
  });

  it("不管空白和換行：自己斷過行也對得上", () => {
    expect(words("只要三十\n五塊就好", ["三十五塊"])).toEqual(["三十\n五塊"]);
    expect(words("只要 5,990 元", ["5,990元"])).toEqual(["5,990 元"]);
  });

  it("英文、數字要整個一樣：35 不會對到 135，in 不會對到 interesting", () => {
    expect(words("總共 135 元", ["35"])).toEqual([]);
    expect(words("35 元跟 350 元", ["35"])).toEqual(["35"]);
    expect(words("an interesting film in Taipei", ["in"])).toEqual(["in"]);
    expect(words("iPhone很好用", ["iPhone"])).toEqual(["iPhone"]);
  });

  it("表情符號這種兩個單位的字，位置不會算錯", () => {
    expect(markedSpans("😀免費😀", ["免費"])).toEqual([{ from: 2, to: 4 }]);
  });
});

describe("chipsOf", () => {
  it("一個詞一格，亮著的整段一格；標點、空白照樣顯示但不能點；接起來就是原本那句", () => {
    const text = "今天去澎湖，只要三十五塊！";
    const chips = chipsOf(text, ["三十五塊"]);
    expect(chips.map((chip) => chip.text).join("")).toBe(text);
    expect(chips.filter((chip) => chip.on)).toEqual([{ from: 8, to: 12, text: "三十五塊", on: true, tappable: true }]);
    expect(chips.filter((chip) => !chip.tappable).map((chip) => chip.text)).toEqual(["，", "！"]);
    expect(chips.map((chip) => chip.text)).toContain("澎湖");
  });

  it("百分號、錢的符號跟著數字", () => {
    expect(chipsOf("打 30% 折", []).map((chip) => chip.text)).toContain("30%");
    expect(chipsOf("只要 $99 喔", []).map((chip) => chip.text)).toContain("$99");
    expect(chipsOf("今天三十%", []).map((chip) => chip.text)).toContain("%");
  });
});

describe("toggleMark", () => {
  const text = "一球只要三十五塊真的好吃";
  const chip = (marks: string[], word: string) => chipsOf(text, marks).find((item) => item.text === word)!;

  it("點沒亮的加上，點亮著的整段拿掉", () => {
    const added = toggleMark(text, ["三十五塊"], chip(["三十五塊"], "好吃"));
    expect(words(text, added)).toEqual(["三十五塊", "好吃"]);
    expect(toggleMark(text, added, chip(added, "三十五塊"))).toEqual(["好吃"]);
  });

  it("兩個詞緊接著都點了：變成一整段，再點一下一起拿掉", () => {
    const marks = ["三十", "五塊"];
    expect(chipsOf(text, marks).filter((item) => item.on).map((item) => item.text)).toEqual(["三十五塊"]);
    expect(toggleMark(text, marks, chip(marks, "三十五塊"))).toEqual([]);
  });

  it("句子改過、對不到的舊重點字，下次點的時候清掉", () => {
    expect(toggleMark(text, ["四十塊"], chip([], "好吃"))).toEqual(["好吃"]);
  });
});

describe("沒有斷詞功能的瀏覽器", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("一個字一格，英文一整個字一格", () => {
    vi.stubGlobal("Intl", { ...Intl, Segmenter: undefined });
    expect(chipsOf("好吃 App", []).map(({ text: word, tappable }) => [word, tappable])).toEqual([["好", true], ["吃", true], ["App", true]]);
  });
});

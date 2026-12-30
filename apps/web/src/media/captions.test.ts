import { describe, expect, it } from "vitest";
import { EDITKIN_DEFAULT_CAPTION_STYLE, type CaptionLook, type CaptionView } from "@cut/project-adapter";
import {
  activeCaptions, captionDrawStyle, colorAlpha, cssColor, drawCaptionLayout, fontStack, fontString, layoutCaptions, wrapText, type CaptionDrawStyle, type CaptionItem,
  type SpokenCaptions, type SpokenSpot,
} from "./captions";

/** 假的量字寬：每個字的寬度 = 字級（中英文一樣寬，方便算）。 */
const measure = (text: string, font: string) => [...text].length * Number(/([\d.]+)px/.exec(font)![1]);

function style(patch: Partial<CaptionDrawStyle> = {}): CaptionDrawStyle {
  return { ...captionDrawStyle({ captionStyle: { ...EDITKIN_DEFAULT_CAPTION_STYLE } })!, ...patch };
}

function caption(id: string, text: string, start: number, duration: number, translation: string | null = null): CaptionView {
  return { index: 0, id, text, start, duration, end: start + duration, translation: translation === null ? null : { text: translation, language: "en" }, look: null, marks: [], templateOwned: false, deletable: true };
}

/** 要排的一句。 */
const item = (text: string, translation: string | null = null, look: CaptionLook | null = null, marks: string[] = []): CaptionItem => (
  { text, translation: translation === null ? null : { text: translation, language: "en" }, look, marks }
);

describe("captionDrawStyle", () => {
  it("讀 Editkin 字幕樣式，缺的欄位用合理預設；對齊值超出 1–9 當成下方置中", () => {
    expect(captionDrawStyle({})).toBeNull();
    const full = captionDrawStyle({ captionStyle: { ...EDITKIN_DEFAULT_CAPTION_STYLE } })!;
    expect(full).toMatchObject({ fontFamily: "Noto Sans TC", fontSize: 54, alignment: 2, marginV: 72, outlineWidth: 4, bold: true, shadow: 1 });
    expect(full.translation).toEqual({ fontFamily: "Noto Sans TC", fontSize: 36, color: "#DCE8FF", bold: true, italic: false });
    const sparse = captionDrawStyle({ captionStyle: { fontSize: 60, alignment: 10 } })!;
    expect(sparse).toMatchObject({ fontSize: 60, alignment: 2, color: "#FFFFFF", outlineWidth: 0 });
    expect(sparse.translation.fontSize).toBe(40);
    expect(captionDrawStyle({ captionStyle: { fontSize: -5, alignment: 2.5 } })).toMatchObject({ fontSize: 54, alignment: 2 });
  });
});

describe("cssColor／fontString", () => {
  it("#RGB、#RRGGBB、#RRGGBBAA；看不懂用備用色", () => {
    expect(cssColor("#FFF")).toBe("rgba(255, 255, 255, 1)");
    expect(cssColor("#ff0000")).toBe("rgba(255, 0, 0, 1)");
    expect(cssColor("#00000080")).toBe("rgba(0, 0, 0, 0.502)");
    expect(cssColor("red", "#000")).toBe("#000");
    expect(colorAlpha("#00000000")).toBe(0);
    expect(colorAlpha("#000000CC")).toBeCloseTo(0.8, 2);
    expect(colorAlpha("not a color")).toBe(0);
  });

  it("字型：粗體、斜體、引號包起來、後面接手機有的中文字型；字型名稱裡的引號拿掉", () => {
    expect(fontString({ fontFamily: "Noto Sans TC", bold: true, italic: true }, 36)).toBe(
      'italic bold 36px "Noto Sans TC", "PingFang TC", "Noto Sans CJK TC", "Heiti TC", "Microsoft JhengHei", sans-serif',
    );
    expect(fontString({ fontFamily: 'Evil", serif; x', bold: false, italic: false }, 20)).toBe(
      '20px "Evil, serif; x", "PingFang TC", "Noto Sans CJK TC", "Heiti TC", "Microsoft JhengHei", sans-serif',
    );
    expect(fontString({ fontFamily: "PingFang TC", bold: false, italic: false }, 20).match(/PingFang TC/g)).toHaveLength(1);
  });

  it("字型清單：備援只放系統字型（網頁字型輸出到一半才下載完會換字型）；選的字型是空字串時只用系統字型", () => {
    expect(fontStack(' "Noto Serif TC" ')).toBe('"Noto Serif TC", "PingFang TC", "Noto Sans CJK TC", "Heiti TC", "Microsoft JhengHei", sans-serif');
    expect(fontStack("")).toBe('"PingFang TC", "Noto Sans CJK TC", "Heiti TC", "Microsoft JhengHei", sans-serif');
    expect(fontStack("Noto Sans TC")).not.toMatch(/Noto Sans TC.*Noto Sans TC/);
  });
});

describe("activeCaptions", () => {
  const list = [caption("a", "第一句", 1, 2), caption("b", "   ", 3, 1), caption("c", "第三句", 3, 1, "Third"), caption("d", "空翻譯", 5, 1, " ")];
  it("開頭算、結尾不算；空白字幕不畫；空白翻譯當沒有", () => {
    expect(activeCaptions(list, 0.99)).toEqual([]);
    expect(activeCaptions(list, 1)).toEqual([list[0]]);
    expect(activeCaptions(list, 2.999)).toEqual([list[0]]);
    expect(activeCaptions(list, 3)).toEqual([list[2]]);
    expect(activeCaptions(list, 5.5)).toEqual([list[3]]);
    expect(layoutCaptions(activeCaptions(list, 5.5), style(), { width: 1920, height: 1080 }, 1080, measure)!.lines.map((line) => line.text)).toEqual(["空翻譯"]);
  });
});

describe("wrapText", () => {
  const font = "10px x";
  it("中文逐字斷行，英文單字不拆開，自己打的換行保留", () => {
    expect(wrapText("一二三四五六七", 30, font, measure)).toEqual(["一二三", "四五六", "七"]);
    expect(wrapText("hello world", 60, font, measure)).toEqual(["hello", "world"]);
    expect(wrapText("第一行\n第二行", 100, font, measure)).toEqual(["第一行", "第二行"]);
    expect(wrapText("我愛 Taipei 101", 70, font, measure)).toEqual(["我愛", "Taipei", "101"]);
  });

  it("單一個字比整行還寬時逐字拆，不會跑出畫面；頭尾空行拿掉", () => {
    expect(wrapText("abcdefghij", 40, font, measure)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrapText("好 abcdefghij", 40, font, measure)).toEqual(["好", "abcd", "efgh", "ij"]);
    expect(wrapText("😀😀😀😀😀", 20, font, measure)).toEqual(["😀😀", "😀😀", "😀"]);
    expect(wrapText("\n\n中\n\n", 100, font, measure)).toEqual(["中"]);
    expect(wrapText("", 100, font, measure)).toEqual([]);
  });
});

describe("layoutCaptions", () => {
  const canvas = { width: 1920, height: 1080 };

  it("預設（下方置中）：最後一行貼齊 marginV、置中；有翻譯時翻譯在下面、字比較小", () => {
    const layout = layoutCaptions([item("字幕", "Sub")], style(), canvas, 1080, measure)!;
    expect(layout.lines.map((line) => [line.text, line.fontSize])).toEqual([["字幕", 54], ["Sub", 36]]);
    const last = layout.lines.at(-1)!;
    expect(last.y + last.height / 2).toBeCloseTo(1080 - 72, 6);
    for (const line of layout.lines) expect(line.x + line.width / 2).toBeCloseTo(960, 6);
    expect(layout.lines[0]).toMatchObject({ runs: [{ text: "字幕", outlineWidth: 4 }], background: null });
  });

  it("輸出成 720p 時字級、邊距、外框都等比例縮小", () => {
    const layout = layoutCaptions([item("字幕")], style(), { width: 1280, height: 720 }, 1080, measure)!;
    const line = layout.lines[0]!;
    expect(line.fontSize).toBeCloseTo(36, 6);
    expect(line.y + line.height / 2).toBeCloseTo(720 - 48, 6);
    expect(line.runs[0]!.outlineWidth).toBeCloseTo(4 * (720 / 1080), 6);
  });

  it("九宮格位置：7 左上、5 正中、3 右下", () => {
    const topLeft = layoutCaptions([item("上")], style({ alignment: 7 }), canvas, 1080, measure)!;
    expect(topLeft.lines[0]!.x).toBeCloseTo(96, 6);
    expect(topLeft.lines[0]!.y - topLeft.lines[0]!.height / 2).toBeCloseTo(72, 6);
    const middle = layoutCaptions([item("中")], style({ alignment: 5 }), canvas, 1080, measure)!;
    expect(middle.lines[0]!.y).toBeCloseTo(540, 6);
    const bottomRight = layoutCaptions([item("下")], style({ alignment: 3 }), canvas, 1080, measure)!;
    expect(bottomRight.lines[0]!.x + bottomRight.lines[0]!.width).toBeCloseTo(1920 - 96, 6);
  });

  it("長字幕自動換行、不超出左右邊界；背景色有透明度才畫底", () => {
    const long = "這是一段非常非常長的字幕，要換行才放得下，不然會超出畫面左右兩邊".repeat(2);
    const layout = layoutCaptions([item(long)], style({ backgroundColor: "#000000AA" }), canvas, 1080, measure)!;
    expect(layout.lines.length).toBeGreaterThan(1);
    for (const line of layout.lines) {
      expect(line.width).toBeLessThanOrEqual(1920 - 96 * 2);
      expect(line.background).toBe("rgba(0, 0, 0, 0.667)");
    }
  });

  it("沒有字幕、畫布大小是 0 時不畫", () => {
    expect(layoutCaptions([], style(), canvas, 1080, measure)).toBeNull();
    expect(layoutCaptions([item("x")], style(), { width: 0, height: 0 }, 1080, measure)).toBeNull();
    expect(layoutCaptions([item("\n")], style(), canvas, 1080, measure)).toBeNull();
  });
});

describe("單句自己的樣式", () => {
  const canvas = { width: 1920, height: 1080 };

  it("只蓋掉有改的欄位；翻譯照整部片的樣式", () => {
    const layout = layoutCaptions([item("重點", "Key", { color: "#FFE14D", scale: 1.5, backgroundColor: "#FF0000FF" })], style(), canvas, 1080, measure)!;
    const [main, sub] = layout.lines;
    // 字是整部片的 1.5 倍（54 → 81），外框跟著放大（4 → 6）。
    expect(main).toMatchObject({ runs: [{ fontSize: 81, color: "rgba(255, 225, 77, 1)", outlineWidth: 6 }], background: "rgba(255, 0, 0, 1)" });
    expect(sub).toMatchObject({ runs: [{ fontSize: 36, color: "rgba(220, 232, 255, 1)" }] });
  });

  it("自己指定外框粗細時照指定的，不再跟著倍數放大", () => {
    const [line] = layoutCaptions([item("細邊", null, { scale: 2, outlineWidth: 1 })], style(), canvas, 1080, measure)!.lines;
    expect(line).toMatchObject({ runs: [{ fontSize: 108, outlineWidth: 1 }] });
  });

  it("同一刻有兩句：位置一樣就疊在一起，換了位置的各排各的，不會互相推擠", () => {
    const together = layoutCaptions([item("上"), item("下")], style(), canvas, 1080, measure)!;
    expect(together.lines[1]!.y - together.lines[0]!.y).toBeCloseTo(together.lines[0]!.height, 6);
    const apart = layoutCaptions([item("中央", null, { alignment: 5 }), item("下")], style(), canvas, 1080, measure)!;
    expect(apart.lines[0]!.y).toBeCloseTo(540, 6);
    expect(apart.lines[1]!.y + apart.lines[1]!.height / 2).toBeCloseTo(1080 - 72, 6);
  });
});

describe("重點字", () => {
  const canvas = { width: 1920, height: 1080 };
  const layoutOf = (text: string, marks: string[], patch: Partial<CaptionDrawStyle> = {}, look: CaptionLook | null = null) => (
    layoutCaptions([item(text, null, look, marks)], style({ emphasis: { color: "#FF6B6B", scale: 1.5 }, ...patch }), canvas, 1080, measure)!.lines
  );

  it("只有重點字放大、變色，外框跟著變粗；寬度照兩種大小加起來，整行一樣置中", () => {
    const [line] = layoutOf("一球只要三十五塊", ["三十五塊"]);
    expect(line!.runs.map(({ at, text, fontSize, color, outlineWidth, x, width }) => ({ at, text, fontSize, color, outlineWidth, x, width }))).toEqual([
      { at: 0, text: "一球只要", fontSize: 54, color: "rgba(255, 255, 255, 1)", outlineWidth: 4, x: 0, width: 216 },
      { at: 4, text: "三十五塊", fontSize: 81, color: "rgba(255, 107, 107, 1)", outlineWidth: 6, x: 216, width: 324 },
    ]);
    expect(line).toMatchObject({ text: "一球只要三十五塊", fontSize: 54, width: 540 });
    expect(line!.x + line!.width / 2).toBeCloseTo(960, 6);
  });

  it("換句時不會上下跳：有沒有重點字，一般的字都在同一個高度；多出來的高度往上長", () => {
    const [plain] = layoutOf("一球只要三十五塊", []);
    const [marked] = layoutOf("一球只要三十五塊", ["三十五塊"]);
    expect(marked!.y).toBeCloseTo(plain!.y, 6);
    expect(marked!.top + marked!.height).toBeCloseTo(1080 - 72, 6);
    expect(marked!.height - plain!.height).toBeCloseTo(27, 6);
    // 底線對齊：大的字中線比較高。
    expect(marked!.runs[0]!.dy).toBe(0);
    expect(marked!.runs[1]!.dy).toBeCloseTo(-27 * 0.38, 6);
  });

  it("換行：量的是放大之後的寬度；重點字盡量不拆成兩行，比一行還長才拆", () => {
    // 一行最多 32 個一般大小的字（1728 像素）。
    const text = `${"一".repeat(28)}三十五塊${"二".repeat(4)}`;
    expect(layoutOf(text, []).map((line) => line.text.length)).toEqual([32, 4]);
    const lines = layoutOf(text, ["三十五塊"]);
    expect(lines.map((line) => line.text)).toEqual(["一".repeat(28), `三十五塊${"二".repeat(4)}`]);
    for (const line of lines) expect(line.width).toBeLessThanOrEqual(1728);
    const long = "大".repeat(40);
    expect(layoutOf(long, [long]).map((line) => line.text.length)).toEqual([21, 19]);
  });

  it("自己在重點字中間斷了行：兩行都亮著；每一行記得是第幾個字", () => {
    const lines = layoutOf("只要三十\n五塊就好", ["三十五塊"]);
    expect(lines.map((line) => line.runs.map((run) => [run.text, run.fontSize]))).toEqual([[["只要", 54], ["三十", 81]], [["五塊", 81], ["就好", 54]]]);
    expect(lines.map((line) => line.source)).toEqual([{ item: 0, from: 0, to: 4 }, { item: 0, from: 4, to: 8 }]);
  });

  it("沒選顏色：照每一句的字和底色，挑看得清楚的", () => {
    const colorOf = (look: CaptionLook | null) => layoutOf("一球三十五塊", ["三十五塊"], { emphasis: { color: null, scale: 1.5 } }, look)[0]!.runs[1]!.color;
    const [yellow, white, red] = ["rgba(255, 225, 77, 1)", "rgba(255, 255, 255, 1)", "rgba(220, 38, 38, 1)"];
    expect(colorOf(null)).toBe(yellow);
    expect(colorOf({ color: "#FFE14D" }), "整句是黃字").toBe(white);
    expect(colorOf({ color: "#111827", backgroundColor: "#FFFFFFFF" }), "白底：黃色、白色都看不清楚").toBe(red);
    expect(colorOf({ color: "#111827", backgroundColor: "#FFD83DFF" }), "黃底").toBe(red);
    expect(colorOf({ backgroundColor: "#E02424FF" }), "白字紅底").toBe(yellow);
    expect(colorOf({ backgroundColor: "#00000080" }), "半透明黑底").toBe(yellow);
    expect(colorOf({ backgroundColor: "#FFFFFF33" }), "淡淡的白底：看到的主要還是影片").toBe(yellow);
  });

  it("自己選的顏色照用，和旁邊的字一樣也照用；只有和底色一樣、字會不見的那一句才換掉", () => {
    const colorOf = (color: `#${string}`, look: CaptionLook | null) => layoutOf("一球三十五塊", ["三十五塊"], { emphasis: { color, scale: 1.5 } }, look)[0]!.runs[1]!.color;
    expect(colorOf("#FF2020", null)).toBe("rgba(255, 32, 32, 1)");
    expect(colorOf("#FFFFFF", null)).toBe("rgba(255, 255, 255, 1)");
    expect(colorOf("#FF2020", { color: "#FFFFFF", backgroundColor: "#E02424FF" })).toBe("rgba(255, 225, 77, 1)");
  });

  it("翻譯那一行不管；這一句自己放大的，重點字再大一號", () => {
    const [main, sub] = layoutCaptions([item("免費參加", "真的免費", { scale: 2 }, ["免費"])], style({ emphasis: { color: "#FFE14D", scale: 1.5 } }), canvas, 1080, measure)!.lines;
    expect(main!.runs.map((run) => run.fontSize)).toEqual([162, 108]);
    expect(sub!.runs).toHaveLength(1);
  });
});

/** 記下畫了什麼的假畫布：每個字 10 像素寬。 */
function fakeCanvas() {
  const calls: Array<{ what: "fill" | "stroke" | "rect" | "clip" | "round"; text?: string; color?: string; x: number; width?: number }> = [];
  let clip: { x: number; width: number } | null = null;
  const target = {
    font: "", fillStyle: "", strokeStyle: "", lineWidth: 0, letterSpacing: "0px",
    save() {}, restore() { clip = null; }, beginPath() {},
    rect(x: number, _y: number, width: number) { clip = { x, width }; },
    clip() { calls.push({ what: "clip", ...clip! }); },
    fillRect(x: number, _y: number, width: number) { calls.push({ what: "rect", color: target.fillStyle, x, width }); },
    roundRect(x: number, _y: number, width: number) { calls.push({ what: "round", color: target.fillStyle, x, width }); },
    fill() {},
    measureText: (text: string) => ({ width: [...text].length * 10 }),
    fillText(text: string, x: number) { calls.push({ what: "fill", text, color: target.fillStyle, x }); },
    strokeText(text: string, x: number) { calls.push({ what: "stroke", text, color: target.strokeStyle, x }); },
  };
  return { ctx: target as unknown as CanvasRenderingContext2D, calls };
}

describe("講到哪個字，哪個字變色", () => {
  const canvas = { width: 1000, height: 1000 };
  // 每個字 10 像素、一行最多 6 個字："一二三四五六七八" 分成兩行。
  const layout = layoutCaptions([item("一二三四五六七八", "Sub")], style({ fontSize: 10, marginV: 0 }), { width: 100, height: 1000 }, 1000, () => 0)!;
  const lines = layoutCaptions([item("一二三 四五六七八", "Sub")], style({ fontSize: 150, outlineWidth: 5 }), canvas, 1000, measure)!;
  const draw = (mode: SpokenCaptions["mode"], spot: SpokenSpot | null, target = lines) => {
    const { ctx, calls } = fakeCanvas();
    drawCaptionLayout(ctx, target, { mode, color: "#FFE14D", spots: [spot] });
    return calls;
  };

  it("排版記得每一行是整句的第幾個字（空白、換行不算）", () => {
    expect(lines.lines.map(({ text, source }) => [text, source && [source.from, source.to]])).toEqual([["一二三 四五", [0, 5]], ["六七八", [5, 8]], ["Sub", null]]);
    expect(layout.lines).toHaveLength(2);
  });

  it("word：只有現在這個字換色，用範圍框住整行重畫一次，位置不會跑掉", () => {
    // 第四個字「四」前面有空白：從第 4 個位置開始。
    const calls = draw("word", { from: 3, to: 4, progress: 0.5 });
    const [first] = lines.lines;
    expect(calls.filter((call) => call.what === "clip")).toEqual([{ what: "clip", x: first!.x + 40, width: 10 }]);
    expect(calls.at(-1)).toEqual({ what: "fill", text: "一二三 四五", color: "#FFE14D", x: first!.x });
  });

  it("fill：唸過的都換色，現在這個字照進度；前面整行都唸完的整行換色", () => {
    const clips = draw("fill", { from: 6, to: 7, progress: 0.5 }).filter((call) => call.what === "clip");
    expect(clips).toHaveLength(2);
    expect(clips[0]!.width).toBeGreaterThan(lines.lines[0]!.width);
    // 第二行唸完「六」（10）＋「七」的一半（5）。
    expect(clips[1]!.x + clips[1]!.width!).toBeCloseTo(lines.lines[1]!.x + 15, 6);
  });

  it("box：在現在這個字後面畫圓角底色，字照原本的顏色", () => {
    const calls = draw("box", { from: 5, to: 6, progress: 0 });
    const boxes = calls.filter((call) => call.what === "round");
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toMatchObject({ color: "#FFE14D", x: lines.lines[1]!.x - 12, width: 10 + 24 });
    expect(calls.filter((call) => call.what === "fill").every((call) => call.color !== "#FFE14D")).toBe(true);
  });

  it("reveal：還沒唸到的字不畫（描邊也不畫），翻譯一直都在", () => {
    const texts = (spot: SpokenSpot | null) => draw("reveal", spot).filter((call) => call.what === "stroke").map((call) => call.text);
    expect(texts({ from: 3, to: 4, progress: 0 })).toEqual(["一二三 四", "Sub"]);
    expect(texts({ from: 7, to: 8, progress: 0 })).toEqual(["一二三 四五", "六七八", "Sub"]);
    expect(texts(null)).toEqual(["Sub"]);
  });

  it("這句的字本來就是那個顏色：唸到的字改成白色、底色改成黑色，才看得出來", () => {
    const yellow = layoutCaptions([item("一二三", null, { color: "#FFE14D" })], style({ fontSize: 150 }), canvas, 1000, measure)!;
    expect(draw("word", { from: 0, to: 1, progress: 0 }, yellow).at(-1)).toMatchObject({ what: "fill", color: "#FFFFFF" });
    expect(draw("box", { from: 0, to: 1, progress: 0 }, yellow).find((call) => call.what === "round")).toMatchObject({ color: "#000000" });
  });

  it("有重點字的句子：唸到哪裡照放大後的寬度算；重點字本來就是那個顏色，唸到時改成白色", () => {
    const marked = layoutCaptions([item("一球三十塊", null, null, ["三十塊"])], style({ fontSize: 100, emphasis: { color: "#FFE14D", scale: 1.5 } }), canvas, 1000, measure)!;
    const [line] = marked.lines;
    const word = draw("word", { from: 3, to: 4, progress: 0 }, marked);
    // 假畫布量字不管大小（一個字 10）：重點字從第 200 個像素開始（排版量的），第二個字再往右 10。
    expect(word.filter((call) => call.what === "clip")).toEqual([{ what: "clip", x: line!.x + 200 + 10, width: 10 }]);
    expect(word.slice(-2)).toEqual([
      { what: "fill", text: "一球", color: "#FFE14D", x: line!.x }, { what: "fill", text: "三十塊", color: "#FFFFFF", x: line!.x + 200 },
    ]);
    // 底色照那幾個字的大小畫（邊緣留字級的 0.08 倍）。
    expect(draw("box", { from: 3, to: 4, progress: 0 }, marked).find((call) => call.what === "round")).toMatchObject({ color: "#000000", x: line!.x + 210 - 12, width: 10 + 24 });
    expect(draw("box", { from: 0, to: 1, progress: 0 }, marked).find((call) => call.what === "round")).toMatchObject({ color: "#FFE14D", x: line!.x - 8, width: 10 + 16 });
    expect(draw("reveal", { from: 3, to: 4, progress: 0 }, marked).filter((call) => call.what === "fill").map((call) => call.text)).toEqual(["一球", "三十"]);
    expect(draw("reveal", { from: 1, to: 2, progress: 0 }, marked).filter((call) => call.what === "fill").map((call) => call.text)).toEqual(["一球"]);
  });

  it("還沒開口：變色的那幾種照平常的樣子畫", () => {
    expect(draw("word", null).filter((call) => call.what === "clip")).toEqual([]);
    expect(draw("box", null).filter((call) => call.what === "round")).toEqual([]);
    expect(draw("fill", null).filter((call) => call.what === "fill").map((call) => call.text)).toEqual(["一二三 四五", "六七八", "Sub"]);
  });
});

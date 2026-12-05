import { describe, expect, it } from "vitest";
import { EDITKIN_DEFAULT_CAPTION_STYLE, type CaptionView } from "@cut/project-adapter";
import { activeCaptions, captionDrawStyle, colorAlpha, cssColor, fontStack, fontString, layoutCaptions, wrapText, type CaptionDrawStyle } from "./captions";

/** 假的量字寬：每個字的寬度 = 字級（中英文一樣寬，方便算）。 */
const measure = (text: string, font: string) => [...text].length * Number(/([\d.]+)px/.exec(font)![1]);

function style(patch: Partial<CaptionDrawStyle> = {}): CaptionDrawStyle {
  return { ...captionDrawStyle({ captionStyle: { ...EDITKIN_DEFAULT_CAPTION_STYLE } })!, ...patch };
}

function caption(id: string, text: string, start: number, duration: number, translation: string | null = null): CaptionView {
  return { index: 0, id, text, start, duration, end: start + duration, translation: translation === null ? null : { text: translation, language: "en" }, templateOwned: false, deletable: true };
}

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
    expect(fontString({ fontFamily: "Noto Sans TC", fontSize: 54, color: "#fff", bold: true, italic: true }, 36)).toBe(
      'italic bold 36px "Noto Sans TC", "PingFang TC", "Noto Sans CJK TC", "Heiti TC", "Microsoft JhengHei", sans-serif',
    );
    expect(fontString({ fontFamily: 'Evil", serif; x', fontSize: 54, color: "#fff", bold: false, italic: false }, 20)).toBe(
      '20px "Evil, serif; x", "PingFang TC", "Noto Sans CJK TC", "Heiti TC", "Microsoft JhengHei", sans-serif',
    );
    expect(fontString({ fontFamily: "PingFang TC", fontSize: 54, color: "#fff", bold: false, italic: false }, 20).match(/PingFang TC/g)).toHaveLength(1);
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
    expect(activeCaptions(list, 1)).toEqual([{ text: "第一句", translation: null }]);
    expect(activeCaptions(list, 2.999)).toEqual([{ text: "第一句", translation: null }]);
    expect(activeCaptions(list, 3)).toEqual([{ text: "第三句", translation: "Third" }]);
    expect(activeCaptions(list, 5.5)).toEqual([{ text: "空翻譯", translation: null }]);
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
    const layout = layoutCaptions([{ text: "字幕", translation: "Sub" }], style(), canvas, 1080, measure)!;
    expect(layout.align).toBe("center");
    expect(layout.lines.map((line) => [line.text, line.fontSize])).toEqual([["字幕", 54], ["Sub", 36]]);
    const last = layout.lines.at(-1)!;
    expect(last.y + last.height / 2).toBeCloseTo(1080 - 72, 6);
    expect(layout.lines[0]!.x).toBe(960);
    expect(layout.outlineWidth).toBe(4);
    expect(layout.background).toBeNull();
  });

  it("輸出成 720p 時字級、邊距、外框都等比例縮小", () => {
    const layout = layoutCaptions([{ text: "字幕", translation: null }], style(), { width: 1280, height: 720 }, 1080, measure)!;
    const line = layout.lines[0]!;
    expect(line.fontSize).toBeCloseTo(36, 6);
    expect(line.y + line.height / 2).toBeCloseTo(720 - 48, 6);
    expect(layout.outlineWidth).toBeCloseTo(4 * (720 / 1080), 6);
  });

  it("九宮格位置：7 左上、5 正中、3 右下", () => {
    const topLeft = layoutCaptions([{ text: "上", translation: null }], style({ alignment: 7 }), canvas, 1080, measure)!;
    expect(topLeft.align).toBe("left");
    expect(topLeft.lines[0]!.x).toBeCloseTo(96, 6);
    expect(topLeft.lines[0]!.y - topLeft.lines[0]!.height / 2).toBeCloseTo(72, 6);
    const middle = layoutCaptions([{ text: "中", translation: null }], style({ alignment: 5 }), canvas, 1080, measure)!;
    expect(middle.lines[0]!.y).toBeCloseTo(540, 6);
    const bottomRight = layoutCaptions([{ text: "下", translation: null }], style({ alignment: 3 }), canvas, 1080, measure)!;
    expect(bottomRight.align).toBe("right");
    expect(bottomRight.lines[0]!.x).toBeCloseTo(1920 - 96, 6);
  });

  it("長字幕自動換行、不超出左右邊界；背景色有透明度才畫底", () => {
    const long = "這是一段非常非常長的字幕，要換行才放得下，不然會超出畫面左右兩邊".repeat(2);
    const layout = layoutCaptions([{ text: long, translation: null }], style({ backgroundColor: "#000000AA" }), canvas, 1080, measure)!;
    expect(layout.lines.length).toBeGreaterThan(1);
    for (const line of layout.lines) expect(line.width).toBeLessThanOrEqual(1920 - 96 * 2);
    expect(layout.background).toBe("rgba(0, 0, 0, 0.667)");
  });

  it("沒有字幕、畫布大小是 0 時不畫", () => {
    expect(layoutCaptions([], style(), canvas, 1080, measure)).toBeNull();
    expect(layoutCaptions([{ text: "x", translation: null }], style(), { width: 0, height: 0 }, 1080, measure)).toBeNull();
    expect(layoutCaptions([{ text: "\n", translation: null }], style(), canvas, 1080, measure)).toBeNull();
  });
});

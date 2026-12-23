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
  return { index: 0, id, text, start, duration, end: start + duration, translation: translation === null ? null : { text: translation, language: "en" }, look: null, templateOwned: false, deletable: true };
}

/** 要排的一句。 */
const item = (text: string, translation: string | null = null, look: CaptionLook | null = null): CaptionItem => ({ text, translation: translation === null ? null : { text: translation, language: "en" }, look });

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
    expect(layout.lines[0]).toMatchObject({ outlineWidth: 4, background: null });
  });

  it("輸出成 720p 時字級、邊距、外框都等比例縮小", () => {
    const layout = layoutCaptions([item("字幕")], style(), { width: 1280, height: 720 }, 1080, measure)!;
    const line = layout.lines[0]!;
    expect(line.fontSize).toBeCloseTo(36, 6);
    expect(line.y + line.height / 2).toBeCloseTo(720 - 48, 6);
    expect(line.outlineWidth).toBeCloseTo(4 * (720 / 1080), 6);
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
    expect(main).toMatchObject({ fontSize: 81, color: "rgba(255, 225, 77, 1)", outlineWidth: 6, background: "rgba(255, 0, 0, 1)" });
    expect(sub).toMatchObject({ fontSize: 36, color: "rgba(220, 232, 255, 1)" });
  });

  it("自己指定外框粗細時照指定的，不再跟著倍數放大", () => {
    const [line] = layoutCaptions([item("細邊", null, { scale: 2, outlineWidth: 1 })], style(), canvas, 1080, measure)!.lines;
    expect(line).toMatchObject({ fontSize: 108, outlineWidth: 1 });
  });

  it("同一刻有兩句：位置一樣就疊在一起，換了位置的各排各的，不會互相推擠", () => {
    const together = layoutCaptions([item("上"), item("下")], style(), canvas, 1080, measure)!;
    expect(together.lines[1]!.y - together.lines[0]!.y).toBeCloseTo(together.lines[0]!.height, 6);
    const apart = layoutCaptions([item("中央", null, { alignment: 5 }), item("下")], style(), canvas, 1080, measure)!;
    expect(apart.lines[0]!.y).toBeCloseTo(540, 6);
    expect(apart.lines[1]!.y + apart.lines[1]!.height / 2).toBeCloseTo(1080 - 72, 6);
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

  it("還沒開口：變色的那幾種照平常的樣子畫", () => {
    expect(draw("word", null).filter((call) => call.what === "clip")).toEqual([]);
    expect(draw("box", null).filter((call) => call.what === "round")).toEqual([]);
    expect(draw("fill", null).filter((call) => call.what === "fill").map((call) => call.text)).toEqual(["一二三 四五", "六七八", "Sub"]);
  });
});

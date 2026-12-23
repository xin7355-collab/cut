import { isObject, num, str, type CaptionView, type JsonObject } from "@cut/project-adapter";

/**
 * 字幕排版：預覽畫面與輸出影片共用同一套計算，手機上看到的就是輸出的樣子。
 * 規則照 Editkin 字幕樣式的意思（ASS 字幕的慣例）：alignment 是九宮格數字鍵位置（1–3 下、4–6 中、7–9 上），
 * marginV 是離上／下緣的距離，字級與邊距以「專案高度」為基準，輸出成較小解析度時等比例縮小。
 */

export interface TextStyle {
  fontFamily: string;
  fontSize: number;
  color: string;
  bold: boolean;
  italic: boolean;
}

export interface CaptionDrawStyle extends TextStyle {
  outlineColor: string;
  outlineWidth: number;
  alignment: number;
  marginV: number;
  backgroundColor: string;
  shadow: number;
  letterSpacing: number;
  translation: TextStyle;
}

export interface CaptionText {
  text: string;
  translation: string | null;
}

export interface CaptionLine {
  text: string;
  font: string;
  fontSize: number;
  color: string;
  /** 這一行的中線位置（textBaseline = middle）。 */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CaptionLayout {
  lines: CaptionLine[];
  align: "left" | "center" | "right";
  outlineColor: string;
  outlineWidth: number;
  shadow: number;
  letterSpacing: number;
  background: string | null;
  padding: number;
}

export type Measure = (text: string, font: string) => number;

const EPSILON = 1e-6;
const LINE_HEIGHT = 1.25;
/**
 * 選的字型沒有（或還沒下載到）的字，改用系統內建的中文字型：iPhone 是蘋方，其次 Android、舊 Mac、Windows 的內建字型。
 * 這裡刻意不放網頁字型（例如打包的 Noto Sans TC）：畫布遇到還沒下載的網頁字型會先用下一個字型畫，
 * 輸出到一半下載完成的話，後面的畫面就會突然換字型。
 */
const FALLBACK_FONTS = ['"PingFang TC"', '"Noto Sans CJK TC"', '"Heiti TC"', '"Microsoft JhengHei"', "sans-serif"];

/** 專案裡的字型名稱可能帶引號或空白（手改過的檔案）：拿掉，避免組出壞掉的 CSS 字型字串。 */
export function normalizeFamily(family: string): string {
  return family.replace(/["\\]/g, "").trim();
}

/** CSS／畫布用的字型清單：選的字型在前，後面接系統內建字型。選的字型是空字串時只用系統字型。 */
export function fontStack(family: string): string {
  const name = normalizeFamily(family);
  return [name ? `"${name}"` : null, ...FALLBACK_FONTS].filter((font, index, all) => font && all.indexOf(font) === index).join(", ");
}

export function captionDrawStyle(doc: JsonObject): CaptionDrawStyle | null {
  const style = doc.captionStyle;
  if (!isObject(style)) return null;
  const fontFamily = str(style.fontFamily) ?? "Noto Sans TC";
  const fontSize = positive(num(style.fontSize)) ?? 54;
  return {
    fontFamily,
    fontSize,
    color: str(style.color) ?? "#FFFFFF",
    bold: style.bold === true,
    italic: style.italic === true,
    outlineColor: str(style.outlineColor) ?? "#000000",
    outlineWidth: Math.max(0, num(style.outlineWidth) ?? 0),
    alignment: clampAlignment(num(style.alignment)),
    marginV: Math.max(0, num(style.marginV) ?? 72),
    backgroundColor: str(style.backgroundColor) ?? "#00000000",
    shadow: Math.max(0, num(style.shadow) ?? 0),
    letterSpacing: num(style.letterSpacing) ?? 0,
    translation: {
      fontFamily: str(style.translationFontFamily) ?? fontFamily,
      fontSize: positive(num(style.translationFontSize)) ?? Math.round(fontSize * 0.66),
      color: str(style.translationColor) ?? "#DCE8FF",
      bold: style.translationBold !== false,
      italic: style.translationItalic === true,
    },
  };
}

function positive(value: number | undefined): number | undefined {
  return value !== undefined && value > 0 ? value : undefined;
}

function clampAlignment(value: number | undefined): number {
  return value !== undefined && Number.isInteger(value) && value >= 1 && value <= 9 ? value : 2;
}

/** 播放頭這一刻要顯示的字幕：開頭算、結尾不算（剛好在結尾那一格已經換下一句）。 */
export function activeCaptions(captions: readonly CaptionView[], time: number): CaptionText[] {
  return captions
    .filter((caption) => caption.text.trim() && time >= caption.start - EPSILON && time < caption.end - EPSILON)
    .map((caption) => ({ text: caption.text, translation: caption.translation?.text.trim() ? caption.translation.text : null }));
}

export function fontString(style: Pick<TextStyle, "fontFamily" | "bold" | "italic">, size: number): string {
  return `${style.italic ? "italic " : ""}${style.bold ? "bold " : ""}${Math.max(1, Math.round(size * 100) / 100)}px ${fontStack(style.fontFamily)}`;
}

/** #RGB、#RRGGBB、#RRGGBBAA → CSS 顏色；看不懂的值用 fallback，不讓整段字幕消失。 */
export function cssColor(value: string, fallback = "#FFFFFF"): string {
  const hex = value.trim().replace(/^#/, "");
  if (!/^([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) return fallback;
  const full = hex.length === 3 ? hex.split("").map((char) => char + char).join("") : hex;
  const [r, g, b] = [0, 2, 4].map((offset) => Number.parseInt(full.slice(offset, offset + 2), 16));
  const alpha = full.length === 8 ? Number.parseInt(full.slice(6, 8), 16) / 255 : 1;
  return `rgba(${r}, ${g}, ${b}, ${Math.round(alpha * 1000) / 1000})`;
}

export function colorAlpha(value: string): number {
  const match = /rgba\(\d+, \d+, \d+, ([\d.]+)\)/.exec(cssColor(value, "rgba(0, 0, 0, 0)"));
  return match ? Number(match[1]) : 0;
}

/**
 * 換行：中日韓文字每個字之間都能斷；英文、數字整個字不拆，太長才逐字斷。使用者自己打的換行一定保留。
 */
export function wrapText(text: string, maxWidth: number, font: string, measure: Measure): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    const units = paragraph.match(/[A-Za-z0-9\u00C0-\u024F'’.,!?;:%&@#$\-_/()"]+\s*|\s+|./gu) ?? [];
    let line = "";
    for (const unit of units) {
      const candidate = line + unit;
      if (line && measure(candidate.trimEnd(), font) > maxWidth) {
        lines.push(line.trimEnd());
        line = unit.trimStart();
      } else {
        line = candidate;
      }
      // 單一個英文字就比整行寬：逐字拆開，不讓字幕超出畫面。用 [...] 拆，emoji 這類兩個 UTF-16 單位的字才不會被切壞。
      let chars = [...line];
      while (chars.length > 1 && measure(line.trimEnd(), font) > maxWidth) {
        let cut = chars.length - 1;
        while (cut > 1 && measure(chars.slice(0, cut).join(""), font) > maxWidth) cut -= 1;
        lines.push(chars.slice(0, cut).join(""));
        chars = chars.slice(cut);
        line = chars.join("");
      }
    }
    lines.push(line.trimEnd());
  }
  // 空白段落（例如連按兩次換行）不畫，但保留中間的段落結構。
  while (lines.length && !lines.at(-1)) lines.pop();
  while (lines.length && !lines[0]) lines.shift();
  return lines;
}

export function layoutCaptions(
  items: readonly CaptionText[],
  style: CaptionDrawStyle,
  canvas: { width: number; height: number },
  projectHeight: number,
  measure: Measure,
): CaptionLayout | null {
  if (!items.length || canvas.width <= 0 || canvas.height <= 0) return null;
  const scale = canvas.height / Math.max(1, projectHeight);
  const column = (style.alignment - 1) % 3;
  const row = style.alignment >= 7 ? "top" : style.alignment >= 4 ? "middle" : "bottom";
  const align = column === 0 ? "left" : column === 1 ? "center" : "right";
  const sideMargin = Math.max(canvas.width * 0.05, style.marginV * scale * 0.5);
  const maxWidth = Math.max(10, canvas.width - sideMargin * 2);

  const pending: Array<Omit<CaptionLine, "x" | "y">> = [];
  const add = (text: string, textStyle: TextStyle) => {
    const fontSize = textStyle.fontSize * scale;
    const font = fontString(textStyle, fontSize);
    for (const line of wrapText(text, maxWidth, font, measure)) {
      pending.push({ text: line, font, fontSize, color: cssColor(textStyle.color), width: measure(line, font), height: fontSize * LINE_HEIGHT });
    }
  };
  for (const item of items) {
    add(item.text, style);
    if (item.translation) add(item.translation, style.translation);
  }
  if (!pending.length) return null;

  const total = pending.reduce((sum, line) => sum + line.height, 0);
  const marginV = style.marginV * scale;
  let top = row === "top" ? marginV : row === "middle" ? (canvas.height - total) / 2 : canvas.height - marginV - total;
  const x = align === "left" ? sideMargin : align === "center" ? canvas.width / 2 : canvas.width - sideMargin;
  const lines = pending.map((line) => {
    const placed = { ...line, x, y: top + line.height / 2 };
    top += line.height;
    return placed;
  });
  const background = colorAlpha(style.backgroundColor) > 0 ? cssColor(style.backgroundColor) : null;
  return {
    lines,
    align,
    outlineColor: cssColor(style.outlineColor, "#000000"),
    outlineWidth: style.outlineWidth * scale,
    shadow: style.shadow * scale,
    letterSpacing: style.letterSpacing * scale,
    background,
    padding: style.fontSize * scale * 0.2,
  };
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function drawCaptionLayout(ctx: Context2D, layout: CaptionLayout): void {
  ctx.save();
  ctx.textAlign = layout.align;
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  // 字距：Safari 17.4 以前沒有 letterSpacing，就照原本字距畫，不影響內容。
  if ("letterSpacing" in ctx && layout.letterSpacing) (ctx as { letterSpacing: string }).letterSpacing = `${layout.letterSpacing}px`;
  for (const line of layout.lines) {
    ctx.font = line.font;
    if (layout.background) {
      const left = layout.align === "left" ? line.x : layout.align === "center" ? line.x - line.width / 2 : line.x - line.width;
      ctx.fillStyle = layout.background;
      ctx.fillRect(left - layout.padding, line.y - line.height / 2, line.width + layout.padding * 2, line.height);
    }
    if (layout.shadow > 0) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.6)";
      ctx.shadowOffsetX = layout.shadow;
      ctx.shadowOffsetY = layout.shadow;
    }
    if (layout.outlineWidth > 0) {
      // 描邊畫在字的外圍：線寬是外框寬度的兩倍（一半會被後面填的字蓋住）。
      ctx.strokeStyle = layout.outlineColor;
      ctx.lineWidth = layout.outlineWidth * 2;
      ctx.strokeText(line.text, line.x, line.y);
      ctx.shadowColor = "transparent";
    }
    ctx.fillStyle = line.color;
    ctx.fillText(line.text, line.x, line.y);
    ctx.shadowColor = "transparent";
  }
  ctx.restore();
}

import {
  emphasisOf, isObject, num, str, type CaptionLook, type CaptionStyleView, type CaptionView, type Emphasis, type JsonObject, type Karaoke, type SharedCaptionStyle,
} from "@cut/project-adapter";
import { markedSpans, type TextSpan } from "./captionMarks";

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
  /** 重點字的顏色、大小。 */
  emphasis: Emphasis;
  translation: TextStyle;
}

/** 要排的一句：主字幕、第二行翻譯、這一句自己的樣式、重點字。 */
export type CaptionItem = Pick<CaptionView, "text" | "translation" | "look" | "marks">;

/** 一行裡樣子一樣的一段：沒有重點字的那一行只有一段。 */
export interface CaptionRun {
  /** 是這一行的第幾個字元開始。 */
  at: number;
  text: string;
  font: string;
  fontSize: number;
  color: string;
  outlineWidth: number;
  /** 從行首往右多遠。 */
  x: number;
  /** 中線比這一行的高多少（負的是比較高）：大的字和旁邊的字底部對齊，不是中間對齊。 */
  dy: number;
  width: number;
}

export interface CaptionLine {
  text: string;
  /** 一般的字多大；重點字的在 runs。 */
  fontSize: number;
  runs: CaptionRun[];
  /** 這一行的左邊，和一般的字的中線（textAlign = left、textBaseline = middle）。 */
  x: number;
  y: number;
  /** 這一行佔的範圍：有重點字的那一行比較高，多出來的在上面。 */
  top: number;
  width: number;
  height: number;
  outlineColor: string;
  shadow: number;
  letterSpacing: number;
  background: string | null;
  padding: number;
  /** 是第幾句的主字幕、這一行從第幾個字元開始（空白不算）；翻譯那幾行是 null。 */
  source: { item: number; from: number; to: number } | null;
}

export interface CaptionLayout {
  lines: CaptionLine[];
}

export type Measure = (text: string, font: string) => number;

const EPSILON = 1e-6;
const LINE_HEIGHT = 1.25;
/** 中線到底線的距離是字級的幾倍；字身的底部比底線低 0.12 倍（Noto Sans TC、蘋方都差不多）。 */
const BASELINE = 0.38;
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

/** 手機自帶的兩套字型；專案用的是電腦版的別套字型時，多一個選項照原樣留著。 */
export function fontChoices(current: string): Array<{ value: string; label: string }> {
  const bundled = [{ value: "Noto Sans TC", label: "黑體" }, { value: "Noto Serif TC", label: "明體" }];
  return bundled.some((font) => font.value === current) ? bundled : [{ value: current, label: `電腦版的字型：${current}` }, ...bundled];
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
    emphasis: emphasisOf(doc),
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
export function activeCaptions(captions: readonly CaptionView[], time: number): CaptionView[] {
  return captions.filter((caption) => caption.text.trim() && time >= caption.start - EPSILON && time < caption.end - EPSILON);
}

/** 這一句實際用的樣式：整部片的，加上這一句自己改的；翻譯那一行一律照整部片的。 */
export function captionStyleOf<T extends SharedCaptionStyle & Pick<CaptionStyleView, "fontSize">>(style: T, look: CaptionLook | null): T {
  if (!look) return style;
  const { scale = 1, ...changed } = look;
  return { ...style, fontSize: style.fontSize * scale, outlineWidth: style.outlineWidth * scale, ...changed };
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

const UNITS = /[A-Za-z0-9\u00C0-\u024F\u1E00-\u1EFF'’.,!?;:%&@#$\-_/()"]+\s*|\s+|./gu;

/**
 * 換行：中日韓文字每個字之間都能斷；英文、數字整個字不拆，太長才逐字斷。使用者自己打的換行一定保留。
 * widthOf 量字串的第 from～to 個位置多寬；keep 是盡量不要拆開的幾段（重點字）。回傳每一行是字串的哪一段。
 */
function wrapLines(text: string, maxWidth: number, widthOf: (from: number, to: number) => number, keep: readonly TextSpan[] = []): TextSpan[] {
  const lines: TextSpan[] = [];
  const trimmed = (from: number, to: number) => from + text.slice(from, to).trimEnd().length;
  const tooWide = (from: number, to: number) => widthOf(from, trimmed(from, to)) > maxWidth;
  let at = 0;
  // 用括號把換行符號也切出來（奇數項），才知道每一段從哪裡開始。
  text.split(/(\r?\n)/).forEach((paragraph, index) => {
    const start = at;
    at += paragraph.length;
    if (index % 2) return;
    const units: TextSpan[] = [];
    for (const match of paragraph.matchAll(UNITS)) {
      const unit = { from: start + match.index, to: start + match.index + match[0].length };
      if (units.length && keep.some((span) => span.from < unit.from && unit.from < span.to)) units.at(-1)!.to = unit.to;
      else units.push(unit);
    }
    let from = start;
    let to = start;
    for (const unit of units) {
      if (to > from && tooWide(from, unit.to)) {
        lines.push({ from, to: trimmed(from, to) });
        from = unit.from + /^\s*/.exec(text.slice(unit.from, unit.to))![0].length;
      }
      to = unit.to;
      // 單一個英文字就比整行寬：逐字拆開，不讓字幕超出畫面。用 [...] 拆，emoji 這類兩個 UTF-16 單位的字才不會被切壞。
      let chars = [...text.slice(from, to)];
      while (chars.length > 1 && tooWide(from, to)) {
        let cut = chars.length - 1;
        const cutTo = () => from + chars.slice(0, cut).join("").length;
        while (cut > 1 && widthOf(from, cutTo()) > maxWidth) cut -= 1;
        lines.push({ from, to: cutTo() });
        from = cutTo();
        chars = chars.slice(cut);
      }
    }
    lines.push({ from, to: trimmed(from, to) });
  });
  // 空白段落（例如連按兩次換行）不畫，但保留中間的段落結構。
  while (lines.length && lines.at(-1)!.to === lines.at(-1)!.from) lines.pop();
  while (lines.length && lines[0]!.to === lines[0]!.from) lines.shift();
  return lines;
}

/** 整段都是同一種字的換行。 */
export function wrapText(text: string, maxWidth: number, font: string, measure: Measure): string[] {
  return wrapLines(text, maxWidth, (from, to) => measure(text.slice(from, to), font)).map(({ from, to }) => text.slice(from, to));
}

/** 空白不算，這段字有幾個字元（和 captionWords 的算法一致）。 */
const solidCount = (text: string) => [...text].filter((char) => /\S/.test(char)).length;

type PendingLine = Omit<CaptionLine, "x" | "y" | "top">;

const channels = (color: string) => /(\d+), (\d+), (\d+)/.exec(cssColor(color))!.slice(1).map(Number);
/** 兩個顏色差這麼少（0～441），放在一起看不出來。 */
const SAME_COLOR = 60;
const looksLike = (a: string, b: string) => {
  const other = channels(b);
  return Math.hypot(...channels(a).map((value, index) => value - other[index]!)) < SAME_COLOR;
};
/** 亮度差幾倍（WCAG 的算法，1～21）；大字要 3 倍才看得清楚。 */
function contrast(a: string, b: string): number {
  const [low, high] = [a, b].map((color) => {
    const [r, g, blue] = channels(color).map((value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * blue!;
  }).sort((one, two) => one - two);
  return (high! + 0.05) / (low! + 0.05);
}
const CLEAR_CONTRAST = 3;
/** 黃、白、紅、黑：不管什麼底色，至少有一個看得清楚。 */
const KEY_COLORS = ["#FFE14D", "#FFFFFF", "#DC2626", "#111827"] as const;

/** 重點字實際用的顏色：自己選的就照用，除非和底色一樣、整個字會不見；沒選過的挑一個和旁邊的字、底色都分得開的。 */
export function keyColorOf({ color, backgroundColor, emphasis }: Pick<CaptionDrawStyle, "color" | "backgroundColor" | "emphasis">): string {
  const panel = colorAlpha(backgroundColor) >= 0.5 ? backgroundColor : null;
  if (emphasis.color && !(panel && looksLike(emphasis.color, panel))) return emphasis.color;
  return KEY_COLORS.find((choice) => !looksLike(choice, color) && (!panel || contrast(choice, panel) >= CLEAR_CONTRAST)) ?? KEY_COLORS[0];
}

type RunLook = Pick<CaptionRun, "font" | "fontSize" | "color" | "outlineWidth">;

/** 字串的第 from～to 個位置，照重點字切成一段一段。 */
function splitRuns(from: number, to: number, marks: readonly TextSpan[]): Array<TextSpan & { marked: boolean }> {
  const runs: Array<TextSpan & { marked: boolean }> = [];
  let at = from;
  const add = (end: number, marked: boolean) => {
    if (end > at) runs.push({ from: at, to: end, marked });
    at = Math.max(at, end);
  };
  for (const mark of marks) {
    add(Math.min(to, mark.from), false);
    if (mark.from < to) add(Math.min(to, mark.to), true);
  }
  add(to, false);
  return runs;
}

/** 位置一樣的字幕疊在一起往上（或往下）排；自己指定了別的位置的那一句，各排各的。 */
export function layoutCaptions(
  items: readonly CaptionItem[],
  style: CaptionDrawStyle,
  canvas: { width: number; height: number },
  projectHeight: number,
  measure: Measure,
): CaptionLayout | null {
  if (!items.length || canvas.width <= 0 || canvas.height <= 0) return null;
  const scale = canvas.height / Math.max(1, projectHeight);
  const blocks = new Map<string, { alignment: number; marginV: number; lines: PendingLine[] }>();
  items.forEach((item, index) => {
    const own = captionStyleOf(style, item.look);
    const key = `${own.alignment}|${own.marginV}`;
    const block = blocks.get(key) ?? { alignment: own.alignment, marginV: own.marginV, lines: [] };
    blocks.set(key, block);
    const maxWidth = Math.max(10, canvas.width - sideMargin(canvas.width, own.marginV * scale) * 2);
    const add = (text: string, textStyle: TextStyle, main: boolean) => {
      const letterSpacing = own.letterSpacing * scale;
      const looks = [1, own.emphasis.scale].map((times, marked) => {
        const fontSize = textStyle.fontSize * scale * times;
        return {
          font: fontString(textStyle, fontSize), fontSize, outlineWidth: own.outlineWidth * scale * times,
          color: cssColor(marked ? keyColorOf(own) : textStyle.color),
        };
      }) as [RunLook, RunLook];
      const [plain, marked] = looks;
      const marks = main ? markedSpans(text, item.marks) : [];
      const widthOf = (from: number, to: number) => splitRuns(from, to, marks).reduce((sum, run) => sum + measure(text.slice(run.from, run.to), looks[run.marked ? 1 : 0].font), 0);
      let position = 0;
      for (const { from: first, to: last } of wrapLines(text, maxWidth, widthOf, marks)) {
        const line = text.slice(first, last);
        const from = position;
        position += solidCount(line);
        let width = 0;
        const runs = splitRuns(first, last, marks).map((run): CaptionRun => {
          const words = text.slice(run.from, run.to);
          const look = looks[run.marked ? 1 : 0];
          const x = width;
          const ownWidth = measure(words, look.font) + [...words].length * letterSpacing;
          width += ownWidth;
          return { ...look, at: run.from - first, text: words, x, dy: (plain.fontSize - look.fontSize) * BASELINE, width: ownWidth };
        });
        block.lines.push({
          text: line,
          fontSize: plain.fontSize,
          runs,
          width,
          height: plain.fontSize * LINE_HEIGHT + (runs.some((run) => run.fontSize > plain.fontSize) ? marked.fontSize - plain.fontSize : 0),
          outlineColor: cssColor(own.outlineColor, "#000000"),
          shadow: own.shadow * scale,
          letterSpacing,
          background: colorAlpha(own.backgroundColor) > 0 ? cssColor(own.backgroundColor) : null,
          padding: own.fontSize * scale * 0.2,
          source: main ? { item: index, from, to: position } : null,
        });
      }
    };
    add(item.text, own, true);
    if (item.translation?.text.trim()) add(item.translation.text, style.translation, false);
  });

  const lines: CaptionLine[] = [];
  for (const { alignment, marginV, lines: pending } of blocks.values()) {
    const column = (alignment - 1) % 3;
    const side = sideMargin(canvas.width, marginV * scale);
    const total = pending.reduce((sum, line) => sum + line.height, 0);
    let top = alignment >= 7 ? marginV * scale : alignment >= 4 ? (canvas.height - total) / 2 : canvas.height - marginV * scale - total;
    for (const line of pending) {
      const x = column === 0 ? side : column === 1 ? (canvas.width - line.width) / 2 : canvas.width - side - line.width;
      top += line.height;
      // 從底下量：有沒有重點字，一般的字都在同一個高度，換句時才不會上下跳。
      lines.push({ ...line, x, top: top - line.height, y: top - (line.fontSize * LINE_HEIGHT) / 2 });
    }
  }
  return lines.length ? { lines } : null;
}

/** 左右離畫面邊緣多遠（輸出的像素）。 */
function sideMargin(width: number, marginV: number): number {
  return Math.max(width * 0.05, marginV * 0.5);
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** 唸到哪裡：現在這個字是第 from～to 個字元（空白不算）、唸了幾成。 */
export interface SpokenSpot {
  from: number;
  to: number;
  progress: number;
}

/** 逐字變色：spots 是每一句唸到哪裡（null = 還沒開口）。 */
export type SpokenCaptions = Karaoke & { spots: readonly (SpokenSpot | null)[] };

/** 第 count 個字元（空白不算）唸完的地方，和下一個字元開始的地方，在字串裡的位置。 */
function boundaryOf(text: string, count: number): { end: number; next: number } {
  let seen = 0;
  let index = 0;
  let end = 0;
  for (const char of text) {
    if (/\S/.test(char)) {
      if (seen === count) return { end, next: index };
      seen += 1;
      end = index + char.length;
    }
    index += char.length;
  }
  return { end, next: index };
}

export function drawCaptionLayout(ctx: Context2D, layout: CaptionLayout, spoken: SpokenCaptions | null = null): void {
  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  const use = (line: CaptionLine, run: CaptionRun) => {
    ctx.font = run.font;
    // 字距：Safari 17.4 以前沒有 letterSpacing，就照原本字距畫，不影響內容。
    if ("letterSpacing" in ctx) (ctx as { letterSpacing: string }).letterSpacing = `${line.letterSpacing}px`;
  };
  const shadow = (line: CaptionLine, on: boolean) => {
    ctx.shadowColor = on && line.shadow > 0 ? "rgba(0, 0, 0, 0.6)" : "transparent";
    ctx.shadowOffsetX = on ? line.shadow : 0;
    ctx.shadowOffsetY = on ? line.shadow : 0;
  };
  const lines = layout.lines.map((line) => ({ line, runs: line.runs, mark: spoken && line.source ? markOf(ctx, use, line, spoken) : null }))
    // 唸到才出現：還沒唸到的那幾行整行不畫。
    .filter(({ mark }) => spoken?.mode !== "reveal" || !mark || mark.head > 0)
    .map((item) => (spoken?.mode === "reveal" && item.mark ? { ...item, runs: runsUpTo(item.runs, item.mark.head) } : item));

  for (const { line } of lines) {
    if (!line.background) continue;
    ctx.fillStyle = line.background;
    ctx.fillRect(line.x - line.padding, line.top, line.width + line.padding * 2, line.height);
  }
  if (spoken?.mode === "box") {
    for (const { line, mark } of lines) {
      if (!mark || mark.right <= mark.left) continue;
      const run = runAt(line, mark.head - 1);
      ctx.fillStyle = accentOn(run, spoken);
      const pad = run.fontSize * 0.08;
      const height = run.fontSize * LINE_HEIGHT;
      ctx.beginPath();
      ctx.roundRect(line.x + mark.left - pad, line.y + run.dy - height / 2, mark.right - mark.left + pad * 2, height, run.fontSize * 0.18);
      ctx.fill();
    }
  }
  // 先畫完所有行的描邊再填字：一行一行畫的話，下一行的描邊會蓋到上一行的字。
  for (const { line, runs } of lines) {
    for (const run of runs) {
      if (run.outlineWidth <= 0) continue;
      use(line, run);
      shadow(line, true);
      // 描邊畫在字的外圍：線寬是外框寬度的兩倍（一半會被後面填的字蓋住）。
      ctx.strokeStyle = line.outlineColor;
      ctx.lineWidth = run.outlineWidth * 2;
      ctx.strokeText(run.text, line.x + run.x, line.y + run.dy);
    }
  }
  for (const { line, runs } of lines) {
    for (const run of runs) {
      use(line, run);
      shadow(line, run.outlineWidth <= 0);
      ctx.fillStyle = run.color;
      ctx.fillText(run.text, line.x + run.x, line.y + run.dy);
    }
  }
  ctx.shadowColor = "transparent";
  if (spoken?.mode === "word" || spoken?.mode === "fill") {
    for (const { line, mark } of lines) {
      if (!mark) continue;
      const left = spoken.mode === "fill" ? -line.fontSize : mark.left;
      const right = spoken.mode === "fill" ? mark.reached : mark.right;
      if (right <= Math.max(0, left)) continue;
      // 用範圍框住再整行重畫一次：字的位置和底下那層完全重疊，不會因為拆開畫而差一點點。
      ctx.save();
      ctx.beginPath();
      ctx.rect(line.x + left, line.top - line.fontSize, right - left, line.height + line.fontSize * 2);
      ctx.clip();
      for (const run of line.runs) {
        use(line, run);
        ctx.fillStyle = accentOn(run, spoken);
        ctx.fillText(run.text, line.x + run.x, line.y + run.dy);
      }
      ctx.restore();
    }
  }
  ctx.restore();
}

/** 這一行的第 index 個字元在哪一段。 */
function runAt(line: CaptionLine, index: number): CaptionRun {
  return line.runs.findLast((run) => run.at <= index) ?? line.runs[0]!;
}

/** 只留這一行的前 head 個字元。 */
function runsUpTo(runs: readonly CaptionRun[], head: number): CaptionRun[] {
  return runs.filter((run) => run.at < head).map((run) => ({ ...run, text: run.text.slice(0, head - run.at) }));
}

/** 這幾個字本來就是那個顏色（例如重點字是黃色，唸到的字也是黃色）：改用白色、底色用黑色，才看得出唸到哪裡。 */
function accentOn(run: CaptionRun, { mode, color }: Karaoke): string {
  if (cssColor(color) !== run.color) return color;
  return mode === "box" ? "#000000" : "#FFFFFF";
}

/** 這一行唸到哪裡，單位是輸出的像素（從行首算起）；整行還沒唸到、已經唸完都有值。 */
interface LineMark {
  /** 現在這個字的左右；不在這一行就是 0、0。 */
  left: number;
  right: number;
  /** 唸過的部分到哪裡（跟著進度平順地往右）。 */
  reached: number;
  /** 唸到的部分是字串的前幾個字（reveal 用）。 */
  head: number;
}

function markOf(ctx: Context2D, use: (line: CaptionLine, run: CaptionRun) => void, line: CaptionLine, spoken: SpokenCaptions): LineMark {
  const { item, from, to } = line.source!;
  const spot = spoken.spots[item];
  if (!spot || spot.to <= from) return { left: 0, right: 0, reached: 0, head: 0 };
  if (spot.from >= to) return { left: 0, right: 0, reached: line.width + line.fontSize, head: line.text.length };
  const widthTo = (index: number) => {
    if (index <= 0) return 0;
    const run = runAt(line, index - 1);
    use(line, run);
    return run.x + ctx.measureText(run.text.slice(0, index - run.at)).width;
  };
  const start = boundaryOf(line.text, Math.max(0, spot.from - from)).next;
  const end = boundaryOf(line.text, Math.min(to, spot.to) - from).end;
  const left = widthTo(start);
  const right = widthTo(end);
  return { left, right, reached: left + (right - left) * spot.progress, head: end };
}

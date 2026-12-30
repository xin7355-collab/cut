import { isFiniteNumber, isObject, type JsonObject } from "./json";
import { ownOf } from "./own";

/** 字幕樣式：Editkin 的 captionStyle 裡手機能改的欄位，整部片共用一組。 */
export interface CaptionStyleView {
  fontFamily: string;
  fontSize: number;
  color: string;
  outlineColor: string;
  outlineWidth: number;
  alignment: number;
  marginV: number;
  bold: boolean;
  italic: boolean;
  backgroundColor: string;
  /** 第二行翻譯（雙語字幕）。 */
  translationFontSize: number;
  translationColor: string;
}

const isColor = (value: unknown) => typeof value === "string" && /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(value);

const isFontSize = (value: unknown) => isFiniteNumber(value) && value > 0 && value <= 400;

/** 整部片的樣式，每個欄位的合法範圍。 */
export const CAPTION_STYLE_RULES: Readonly<Record<keyof CaptionStyleView, (value: unknown) => boolean>> = {
  fontFamily: (value) => typeof value === "string" && value.trim().length > 0,
  fontSize: isFontSize,
  color: isColor,
  outlineColor: isColor,
  outlineWidth: (value) => isFiniteNumber(value) && value >= 0 && value <= 40,
  alignment: (value) => isFiniteNumber(value) && Number.isInteger(value) && value >= 1 && value <= 9,
  marginV: (value) => isFiniteNumber(value) && value >= 0,
  bold: (value) => typeof value === "boolean",
  italic: (value) => typeof value === "boolean",
  backgroundColor: isColor,
  translationFontSize: isFontSize,
  translationColor: isColor,
};

/** 只有整部片能設的欄位：單句的大小存倍數（scale）；翻譯那一行全片都一樣，才不會一句大一句小。 */
type WholeOnly = "fontSize" | "translationFontSize" | "translationColor";
/** 整部片、單句都能設的欄位。 */
export type SharedCaptionStyle = Omit<CaptionStyleView, WholeOnly>;

/** 這一句和整部片不一樣的地方（存在 caption.cut.style）；沒寫的欄位照整部片的樣式。 */
export interface CaptionLook extends Partial<SharedCaptionStyle> {
  /** 字是整部片的幾倍大（外框跟著放大）。存倍數不存字級：之後整部片改大、改小，重點那幾句才會一直比較大。 */
  scale?: number;
}

export const LOOK_SCALE = { min: 0.3, max: 4 } as const;
const { fontSize: _size, translationFontSize: _translationSize, translationColor: _translationColor, ...SHARED_RULES } = CAPTION_STYLE_RULES;
const LOOK_RULES: Readonly<Record<keyof CaptionLook, (value: unknown) => boolean>> = {
  ...SHARED_RULES,
  scale: (value) => isFiniteNumber(value) && value >= LOOK_SCALE.min && value <= LOOK_SCALE.max,
};

function styleProblem(style: unknown): string | null {
  if (style === undefined) return null;
  if (!isObject(style)) return "單句樣式的格式不對";
  const bad = Object.keys(style).find((key) => !Object.hasOwn(LOOK_RULES, key) || !LOOK_RULES[key as keyof CaptionLook](style[key]));
  return bad ? `單句樣式「${bad}」的值不合法` : null;
}

/** 一句最多幾個重點字、一個最多幾個字；一句話用不到這麼多，超過的是壞掉的檔案。 */
export const CAPTION_MARKS = { count: 20, length: 60 } as const;

function areMarks(marks: unknown): marks is string[] {
  return Array.isArray(marks) && marks.length <= CAPTION_MARKS.count
    && marks.every((mark) => typeof mark === "string" && mark.trim() !== "" && [...mark].length <= CAPTION_MARKS.length);
}

/** 這一句自己的設定（樣式、重點字）哪裡不合法（null = 沒有設定，或合法）。 */
export function captionOwnProblem(caption: JsonObject): string | null {
  const { style, marks } = ownOf(caption);
  return styleProblem(style) ?? (marks === undefined || areMarks(marks) ? null : `一句最多 ${CAPTION_MARKS.count} 個重點字，一個最多 ${CAPTION_MARKS.length} 個字`);
}

export function captionLookOf(caption: JsonObject): CaptionLook | null {
  const { style } = ownOf(caption);
  return isObject(style) && Object.keys(style).length > 0 && !styleProblem(style) ? (style as CaptionLook) : null;
}

/** 這一句要放大、變色的重點字。存的是字，不是第幾個字：之後改了錯字，其他的重點字還是對得上。 */
export function captionMarksOf(caption: JsonObject): readonly string[] {
  const { marks } = ownOf(caption);
  return areMarks(marks) ? marks : [];
}

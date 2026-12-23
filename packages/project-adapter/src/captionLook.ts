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

/** 這一句的樣式哪裡不合法（null = 沒有設定，或合法）。 */
export function captionOwnProblem(caption: JsonObject): string | null {
  const { style } = ownOf(caption);
  if (style === undefined) return null;
  if (!isObject(style)) return "單句樣式的格式不對";
  const bad = Object.keys(style).find((key) => !Object.hasOwn(LOOK_RULES, key) || !LOOK_RULES[key as keyof CaptionLook](style[key]));
  return bad ? `單句樣式「${bad}」的值不合法` : null;
}

export function captionLookOf(caption: JsonObject): CaptionLook | null {
  const { style } = ownOf(caption);
  return isObject(style) && Object.keys(style).length > 0 && !captionOwnProblem(caption) ? (style as CaptionLook) : null;
}

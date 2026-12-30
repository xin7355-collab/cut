import { asObjects, isFiniteNumber, isObject, num, str, type JsonObject, type JsonValue } from "./json";
import { isWhole, ownOf } from "./own";
import { OWN_KEY } from "./timing";

/**
 * 標題字卡（Editkin 的 motionGraphics）。
 *
 * 手機建立的都是第一版（v1）：文字、位置、顏色、四種進場動畫，電腦版 Editkin 0.15 打得開也畫得出來。
 * 第二版（v2）是電腦版的逐字動畫、跟著主體跑的標籤：手機只列出來、可以刪除，不改也不畫。
 * 這些是「檔案格式的事實」，出處：Editkin 0.15 src/domain/schema.ts、projectValidation.ts、render/captionAss.ts。
 */

export const GRAPHIC_SCHEMA = "hao.motion-composition/v1";
const GRAPHIC_SCHEMA_V2 = "hao.motion-composition/v2";

/** 種類只影響 Editkin 的名稱與預設描邊；貼圖用 tag，其他用 title。 */
export type GraphicKind = "title" | "card" | "tag" | "counter";
export type GraphicAnimation = "fade" | "slide_up" | "pop" | "spring_soft";
export type GraphicAlign = "left" | "center" | "right";

const KINDS: ReadonlySet<unknown> = new Set<GraphicKind>(["title", "card", "tag", "counter"]);
const ANIMATIONS: ReadonlySet<unknown> = new Set<GraphicAnimation>(["fade", "slide_up", "pop", "spring_soft"]);
const ALIGNS: ReadonlySet<unknown> = new Set<GraphicAlign>(["left", "center", "right"]);
const VISUAL_STYLES: ReadonlySet<unknown> = new Set([
  "solid_panel", "holo_scan_cyan", "holo_grid_lime", "target_lock_red", "spectral_wire_violet", "depth_glass_blue", "telemetry_beam_amber", "neon_extrude_white", "quantum_label_magenta",
]);
const COLOR = /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i;

/** 手機的字卡設定（`cut`）；電腦版建立的字卡沒有。 */
export interface GraphicOwn {
  /** 多行文字怎麼對齊。Editkin 一律靠左。 */
  align: GraphicAlign;
  /** 文字後面墊一塊底色（backgroundColor）；沒有的話那個顏色是文字的描邊。 */
  panel: boolean;
  /** 順時針轉幾度。 */
  rotation: number;
  /** 一出現就是完成的樣子，不要進場動畫。 */
  still: boolean;
  /** 躲在人後面：畫在主畫面的背景和人中間，人擋住的地方看不到字（人在哪由手機現算，不存）。 */
  under: boolean;
}

export interface GraphicView {
  index: number;
  id: string;
  name: string;
  kind: string;
  text: string;
  start: number;
  duration: number;
  end: number;
  /** 左上角的位置與寬度：畫面寬、高的比例。 */
  x: number;
  y: number;
  width: number;
  /** 專案畫布的像素。 */
  fontSize: number;
  fontFamily: string;
  fontWeight: number;
  letterSpacing: number;
  outlineWidth: number;
  shadowDepth: number;
  cornerRadius: number;
  textColor: string;
  backgroundColor: string;
  accentColor: string;
  animation: GraphicAnimation;
  /** 整支都顯示：時間跟著主畫面走。 */
  whole: boolean;
  own: GraphicOwn | null;
  /** 手機畫得出來、改得了；v2 與跟著主體跑的標籤是 false。 */
  supported: boolean;
}

/** Editkin 沒填時用的值（captionAss.ts）。 */
const DEFAULT_FONT = "Noto Sans TC";
const DEFAULT_WEIGHT = 700;
const DEFAULT_SHADOW = 2;
const DEFAULT_CORNER = 10;
const defaultOutline = (kind: string) => (kind === "card" ? 14 : 7);

function graphicOwnOf(graphic: JsonObject): GraphicOwn | null {
  if (!isObject(graphic[OWN_KEY])) return null;
  const { align, panel, rotation, still, under } = ownOf(graphic);
  return {
    align: ALIGNS.has(align) ? (align as GraphicAlign) : "left",
    panel: panel === true,
    rotation: isFiniteNumber(rotation) ? rotation : 0,
    still: still === true,
    under: under === "person",
  };
}

export function graphicsOf(doc: JsonObject): GraphicView[] {
  return asObjects(doc.motionGraphics).map((graphic, index): GraphicView => {
    const kind = str(graphic.kind) ?? "title";
    const start = num(graphic.timelineStart) ?? 0;
    const duration = num(graphic.duration) ?? 0;
    return {
      index,
      id: str(graphic.id) ?? `#${index}`,
      name: str(graphic.name) ?? "",
      kind,
      text: str(graphic.text) ?? "",
      start,
      duration,
      end: start + duration,
      x: num(graphic.x) ?? 0,
      y: num(graphic.y) ?? 0,
      width: num(graphic.width) ?? 1,
      fontSize: num(graphic.fontSize) ?? 54,
      fontFamily: str(graphic.fontFamily) ?? DEFAULT_FONT,
      fontWeight: num(graphic.fontWeight) ?? DEFAULT_WEIGHT,
      letterSpacing: num(graphic.letterSpacing) ?? 0,
      outlineWidth: num(graphic.outlineWidth) ?? defaultOutline(kind),
      shadowDepth: num(graphic.shadowDepth) ?? DEFAULT_SHADOW,
      cornerRadius: num(graphic.cornerRadius) ?? DEFAULT_CORNER,
      textColor: str(graphic.textColor) ?? "#FFFFFF",
      backgroundColor: str(graphic.backgroundColor) ?? "#000000",
      accentColor: str(graphic.accentColor) ?? "#000000",
      animation: ANIMATIONS.has(graphic.animation) ? (graphic.animation as GraphicAnimation) : "fade",
      whole: isWhole(graphic),
      own: graphicOwnOf(graphic),
      supported: graphic.schema === GRAPHIC_SCHEMA && graphic.trackId === undefined && graphicProblem(graphic) === null,
    };
  });
}

function within(value: JsonValue | undefined, min: number, max: number): boolean {
  return isFiniteNumber(value) && value >= min && value <= max;
}

function optional(value: JsonValue | undefined, valid: (value: JsonValue) => boolean): boolean {
  return value === undefined || valid(value);
}

const nonBlank = (value: JsonValue | undefined) => typeof value === "string" && value.trim().length > 0;

/**
 * 字卡哪裡不合法（null = 合法）：Editkin 0.15 validateProject 的規則，任何一條不過整份專案就打不開。
 * v2 的動畫參數與追蹤資料手機不會動到，留給 Editkin 自己檢查。
 */
export function graphicProblem(graphic: JsonObject): string | null {
  if (graphic.schema !== GRAPHIC_SCHEMA && graphic.schema !== GRAPHIC_SCHEMA_V2) return "字卡的格式版本不對";
  if (!nonBlank(graphic.id) || !nonBlank(graphic.name)) return "字卡沒有名稱";
  if (!nonBlank(graphic.text)) return "字卡的文字不能是空的";
  if (!KINDS.has(graphic.kind) || !ANIMATIONS.has(graphic.animation)) return "字卡的種類或動畫不對";
  if (!within(graphic.timelineStart, 0, Number.MAX_VALUE) || !isFiniteNumber(graphic.duration) || graphic.duration <= 0) return "字卡的時間不對";
  if (!within(graphic.x, 0, 1) || !within(graphic.y, 0, 1) || !within(graphic.width, 0, 1) || graphic.width === 0) return "字卡的位置超出畫面";
  if (!isFiniteNumber(graphic.fontSize) || graphic.fontSize <= 0) return "字卡的字級不對";
  if (!isFiniteNumber(graphic.offsetX) || !isFiniteNumber(graphic.offsetY)) return "字卡的位移不對";
  if (!optional(graphic.fontFamily, nonBlank) || !optional(graphic.fontWeight, (value) => within(value, 100, 1000))) return "字卡的字型不對";
  if (!optional(graphic.letterSpacing, isFiniteNumber) || !optional(graphic.cornerRadius, isFiniteNumber)) return "字卡的字距或圓角不對";
  if (!optional(graphic.outlineWidth, (value) => within(value, 0, 30)) || !optional(graphic.shadowDepth, (value) => within(value, 0, 40))) return "字卡的描邊或陰影太粗";
  for (const key of ["textColor", "backgroundColor", "accentColor"] as const) {
    if (typeof graphic[key] !== "string" || !COLOR.test(graphic[key])) return "字卡的顏色不對";
  }
  if (!optional(graphic.visualStyle, (value) => VISUAL_STYLES.has(value))) return "字卡的外觀樣式不對";
  return ownGraphicProblem(graphic);
}

function ownGraphicProblem(graphic: JsonObject): string | null {
  const own = graphic[OWN_KEY];
  if (own === undefined) return null;
  if (!isObject(own)) return "掌鏡的字卡資料格式不對";
  if (!optional(own.align, (value) => ALIGNS.has(value)) || !optional(own.rotation, (value) => within(value, -360, 360))) return "字卡的對齊或角度不對";
  for (const key of ["panel", "still", "whole"] as const) if (!optional(own[key], (value) => typeof value === "boolean")) return "掌鏡的字卡資料格式不對";
  return optional(own.under, (value) => value === "person") ? null : "「躲在人後面」的設定不對";
}

/** 手機建立一張字卡要給的欄位；其他必要欄位補 Editkin 的中性值。 */
export interface NewGraphicFields {
  id: string;
  name: string;
  kind: "title" | "tag";
  text: string;
  timelineStart: number;
  duration: number;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  fontFamily: string;
  fontWeight: number;
  outlineWidth: number;
  shadowDepth: number;
  cornerRadius: number;
  textColor: string;
  backgroundColor: string;
  accentColor: string;
  animation: GraphicAnimation;
  own: { align?: GraphicAlign; panel?: boolean; rotation?: number; still?: boolean; under?: boolean; whole?: boolean };
}

/** 一張新的字卡：欄位順序照 Editkin 的 schema，跟電腦版加的放在一起看不出差別。 */
export function newGraphic(fields: NewGraphicFields): JsonObject {
  const { own, id, name, kind, text, timelineStart, duration, x, y, width, fontSize, fontFamily, fontWeight, ...rest } = fields;
  return {
    schema: GRAPHIC_SCHEMA, id, name, kind, text, timelineStart, duration, x, y, width, fontSize, fontFamily, fontWeight,
    letterSpacing: 0, outlineWidth: rest.outlineWidth, shadowDepth: rest.shadowDepth, cornerRadius: rest.cornerRadius,
    textColor: rest.textColor, backgroundColor: rest.backgroundColor, accentColor: rest.accentColor, animation: rest.animation, offsetX: 0, offsetY: 0,
    [OWN_KEY]: graphicOwnJson(own),
  };
}

/** 存進檔案的樣子：對齊一定寫（有 cut 欄位才知道是手機排版的），其他預設值不寫。 */
export function graphicOwnJson(own: NewGraphicFields["own"]): JsonObject {
  const json: JsonObject = { align: own.align ?? "left" };
  if (own.panel) json.panel = true;
  if (own.rotation) json.rotation = own.rotation;
  if (own.still) json.still = true;
  if (own.under) json.under = "person";
  if (own.whole) json.whole = true;
  return json;
}

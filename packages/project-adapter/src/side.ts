import { asObjects, isFiniteNumber, isObject, type JsonObject } from "./json";

/**
 * 並排：同一段裡放兩三個畫面（兩張直的照片左右並排、之前和之後對比），存在片段的 `cut.side`。
 *
 * 是「一段自己帶著其他畫面」，不是拆成好幾條軌道：分割、拉長短、換順序、變速、轉場全部照舊，也不會只動到其中一個。
 * 聲音只用這一段自己的。其他畫面的時間跟著這段走，差幾秒記在 shift：切開、變速、倒著播之後還是對得上，不用重算。
 *
 * 格式說明：docs/editkin-compatibility/SCHEMA.md §8。
 */

/** columns：左右；rows：上下；feature：一個大的加一兩個小的。沒存是自動（照每個畫面的長相挑裁掉最少的）。 */
export type SideLayout = "columns" | "rows" | "feature";

/** 格子裡露出畫面的哪個部分：放大到蓋滿之後，多出來的往哪邊裁（0 = 留左邊、上面，1 = 留右邊、下面），再放大 zoom 倍。 */
export interface SideCrop {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

/** 一起放的另一個畫面。shift：它的時間比這一段自己的素材時間多幾秒（照片用不到，是 0）。 */
export interface SidePicture {
  readonly asset: string;
  readonly shift: number;
  /** 沒調過是 null（照 DEFAULT_CROP）。 */
  readonly crop: SideCrop | null;
}

export interface SideBySide {
  readonly layout: SideLayout | null;
  /** 這一段自己的畫面放在第幾格（0 是第一格）。 */
  readonly at: number;
  readonly crop: SideCrop | null;
  /** 其他格，照順序。 */
  readonly others: readonly SidePicture[];
  /** 格子中間的線是什麼顏色；null 是不畫。 */
  readonly line: `#${string}` | null;
  /** 每一格上面標的字（之前、之後），照格子的順序，空字串是那一格不標；null 是全部不標。 */
  readonly labels: readonly string[] | null;
}

/** 一段裡最多幾個畫面：再多每一格都太小，iPhone 同時也解不開那麼多支影片。 */
export const MAX_SIDE_PICTURES = 3;
/** 一格標的字最多幾個字。 */
export const MAX_SIDE_LABEL = 20;
export const SIDE_ZOOM = { min: 1, max: 4 } as const;
/** 沒調過時露出哪裡：左右取中間；上下偏上一點，直的照片裡人的臉多半在上半部，從正中間裁會切到頭。 */
export const DEFAULT_CROP: SideCrop = { x: 0.5, y: 0.4, zoom: 1 };

const LAYOUTS: ReadonlySet<unknown> = new Set<SideLayout>(["columns", "rows", "feature"]);
const HEX = /^#[0-9a-f]{6}$/i;

const within = (value: unknown, min: number, max: number): value is number => isFiniteNumber(value) && value >= min && value <= max;

function isCrop(value: unknown): value is JsonObject {
  return isObject(value) && within(value.x, 0, 1) && within(value.y, 0, 1) && within(value.zoom, SIDE_ZOOM.min, SIDE_ZOOM.max);
}

const cropOf = (value: unknown): SideCrop | null => (isCrop(value) ? { x: value.x as number, y: value.y as number, zoom: value.zoom as number } : null);

/** 並排的設定哪裡不對（null = 合法）。 */
export function sideProblem(side: unknown): string | null {
  if (!isObject(side) || !Array.isArray(side.others) || !side.others.length) return "並排的資料不對";
  const total = side.others.length + 1;
  if (total > MAX_SIDE_PICTURES) return `一段最多並排 ${MAX_SIDE_PICTURES} 個畫面`;
  if (!Number.isInteger(side.at) || !within(side.at, 0, total - 1)) return "並排的資料不對：找不到這一段自己的位置";
  if (side.layout !== undefined && !LAYOUTS.has(side.layout)) return "並排的排法不對";
  if (side.crop !== undefined && !isCrop(side.crop)) return "並排的裁切位置不對";
  for (const other of side.others) {
    if (!isObject(other) || typeof other.asset !== "string" || !other.asset || !isFiniteNumber(other.shift)) return "並排的資料不對";
    if (other.crop !== undefined && !isCrop(other.crop)) return "並排的裁切位置不對";
  }
  if (side.line !== undefined && !(typeof side.line === "string" && HEX.test(side.line))) return "並排中間的線顏色不對";
  const { labels } = side;
  if (labels !== undefined && !(Array.isArray(labels) && labels.length === total && labels.every((label) => typeof label === "string" && label.length <= MAX_SIDE_LABEL))) {
    return `並排標的字不對：每一格一個，最多 ${MAX_SIDE_LABEL} 個字`;
  }
  return null;
}

/** 讀出並排的設定；沒有、壞掉是 null（照一般的片段畫）。 */
export function sideFrom(value: unknown): SideBySide | null {
  if (!isObject(value) || sideProblem(value)) return null;
  return {
    layout: (value.layout ?? null) as SideLayout | null,
    at: value.at as number,
    crop: cropOf(value.crop),
    others: asObjects(value.others).map((other) => ({ asset: other.asset as string, shift: other.shift as number, crop: cropOf(other.crop) })),
    line: (value.line ?? null) as SideBySide["line"],
    labels: Array.isArray(value.labels) ? (value.labels as string[]) : null,
  };
}

const cropJson = (crop: SideCrop | null): JsonObject => {
  const same = crop === null || (crop.x === DEFAULT_CROP.x && crop.y === DEFAULT_CROP.y && crop.zoom === DEFAULT_CROP.zoom);
  return same ? {} : { crop: { x: crop.x, y: crop.y, zoom: crop.zoom } };
};

/** 存進檔案的樣子：和預設一樣的不寫。 */
export type SideData = JsonObject & { at: number; others: JsonObject[] };

export function sideJson(side: SideBySide): SideData {
  return {
    ...(side.layout ? { layout: side.layout } : {}),
    at: side.at,
    ...cropJson(side.crop),
    others: side.others.map((other) => ({ asset: other.asset, shift: other.shift, ...cropJson(other.crop) })),
    ...(side.line ? { line: side.line } : {}),
    ...(side.labels?.some((label) => label.trim()) ? { labels: [...side.labels] } : {}),
  };
}

/** 並排的其他畫面哪裡不對（null = 沒有並排，或沒問題）：素材不見了輸出會少一格。 */
export function sideAssetProblem(doc: JsonObject, side: SideBySide | null): string | null {
  for (const { asset: id } of side?.others ?? []) {
    const asset = asObjects(doc.assets).find((item) => item.id === id);
    if (!asset) return `找不到並排用的畫面 ${id}`;
    if ((asset.kind !== "video" && asset.kind !== "image") || typeof asset.compositionId === "string") return "並排只能放影片或照片";
  }
  return null;
}

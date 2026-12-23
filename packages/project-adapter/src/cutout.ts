import { asObjects, isFiniteNumber, isObject, type JsonObject, type JsonValue } from "./json";

/**
 * 去背與跟著人走的資料格式。
 *
 * 綠幕、藍幕是 Editkin 0.15 本來就有的功能（片段的 `chromaKey`，數值的意思與範圍見 docs/editkin-compatibility/SCHEMA.md §7），
 * 所以照它的格式存：回到電腦打開，去背照樣在。
 * 「只留人」（手機上的 AI）、「後面放什麼」、「畫面跟著人」Editkin 沒有，存在掌鏡自己的 `clip.cut`（own.ts）。
 */

export type KeyScreen = "green" | "blue";

/** 綠幕、藍幕的設定（Editkin ChromaKeySettings 裡會變的部分）。 */
export interface ChromaKey {
  screen: KeyScreen;
  /** 布幕的顏色。 */
  screenColor: string;
  /** 和布幕多像就去掉（0～0.5）：越大去得越多。 */
  similarity: number;
  /** 從去掉到留著，中間的過渡多寬（0.005～0.5）：越大邊緣越柔。 */
  softness: number;
  /** 整條邊往外或往內（−0.1～0.1）。 */
  edgeBias: number;
  /** 布幕反光染到人身上的顏色要洗掉多少（0～1）。 */
  despill: number;
}

const KEY_SCHEMA = "editkin.chroma-key/v1";
const KEY_ENGINE = "editkin-chroma-distance-keyer/v1";

/** 預設值和 Editkin 0.15 一樣：同一支影片在手機、電腦上第一眼看到的去背才會一樣。 */
export const DEFAULT_KEYS: Readonly<Record<KeyScreen, Readonly<ChromaKey>>> = {
  green: { screen: "green", screenColor: "#00B140", similarity: 0.075, softness: 0.12, edgeBias: 0, despill: 0.72 },
  blue: { screen: "blue", screenColor: "#0047BB", similarity: 0.065, softness: 0.115, edgeBias: 0, despill: 0.72 },
};

export const KEY_RANGES = {
  similarity: { min: 0, max: 0.5 },
  softness: { min: 0.005, max: 0.5 },
  edgeBias: { min: -0.1, max: 0.1 },
  despill: { min: 0, max: 1 },
} as const;

/** 布幕的顏色裡，綠（藍）至少要比另外兩個顏色多這麼多（0～255），不然分不出來是布幕。 */
const KEY_MARGIN = 16;

const HEX = /^#[0-9a-f]{6}$/i;

export function hexRgb(color: string): [number, number, number] {
  return [1, 3, 5].map((start) => Number.parseInt(color.slice(start, start + 2), 16)) as [number, number, number];
}

/** 這個顏色能不能當綠幕（藍幕）的布幕顏色。 */
export function isScreenColor(screen: KeyScreen, [r, g, b]: readonly [number, number, number]): boolean {
  return screen === "green" ? g >= Math.max(r, b) + KEY_MARGIN : b >= Math.max(r, g) + KEY_MARGIN;
}

/** 存進檔案的樣子（Editkin 的完整欄位）。 */
export function chromaKeyJson(key: ChromaKey): JsonObject {
  return {
    schema: KEY_SCHEMA, engine: KEY_ENGINE, enabled: true, screen: key.screen, screenColor: key.screenColor,
    similarity: key.similarity, softness: key.softness, edgeBias: key.edgeBias, despill: key.despill,
  };
}

/** 綠幕設定哪裡不合法（null = 合法），照 Editkin 0.15 的規則：不合法的話整份專案打不開。 */
export function chromaKeyProblem(value: JsonValue | undefined): string | null {
  if (!isObject(value)) return "綠幕設定的格式不對";
  if (value.schema !== KEY_SCHEMA || value.engine !== KEY_ENGINE || typeof value.enabled !== "boolean") return "綠幕設定是手機不認得的版本";
  if (value.screen !== "green" && value.screen !== "blue") return "只能去掉綠幕或藍幕";
  if (typeof value.screenColor !== "string" || !HEX.test(value.screenColor)) return "布幕顏色的格式不對";
  for (const [name, { min, max }] of Object.entries(KEY_RANGES)) {
    const number = value[name];
    if (!isFiniteNumber(number) || number < min || number > max) return "綠幕的調整值超出範圍";
  }
  if (!isScreenColor(value.screen, hexRgb(value.screenColor))) return value.screen === "green" ? "布幕的顏色不夠綠，分不出哪裡是布幕" : "布幕的顏色不夠藍，分不出哪裡是布幕";
  return null;
}

/** 片段的綠幕設定；沒有、關掉或格式不對是 null。 */
export function chromaKeyOf(clip: JsonObject): ChromaKey | null {
  const key = clip.chromaKey;
  if (!isObject(key) || key.enabled !== true || chromaKeyProblem(key)) return null;
  const { screen, screenColor, similarity, softness, edgeBias, despill } = key as unknown as ChromaKey;
  return { screen, screenColor, similarity, softness, edgeBias, despill };
}

/** Editkin 0.15 哪些情況不能開綠幕（null = 可以）：開了整份專案就存不了、打不開。 */
export function chromaKeyConflict(doc: JsonObject, clip: JsonObject): string | null {
  if (isObject(doc.colorManagement) && doc.colorManagement.mode === "aces2") return "這份專案用的是 ACES 色彩，Editkin 的綠幕去背只支援一般色彩。";
  if (isObject(doc.scene25d) && doc.scene25d.enabled === true) return "這份專案開了 2.5D 場景，不能用綠幕去背。";
  const role = isObject(clip.layer) ? clip.layer.role : undefined;
  if (role !== undefined && role !== "content") return "調整圖層、控制圖層不能用綠幕去背。";
  if (isObject(clip.floatingFrame)) return "用了浮動畫框的片段不能用綠幕去背。";
  return null;
}

/**
 * 去背之後，後面放什麼：blur = 原本的背景弄模糊（只留人才有用）、一個顏色、專案裡的一張照片。
 * 沒設定 = 不放：看得到下面那層畫面，主畫面則是黑色（或整支影片設定的背景）。
 */
export type Behind = "blur" | `#${string}` | { readonly asset: string };

export function isBehind(value: unknown): value is Behind {
  return value === "blur" || (typeof value === "string" && HEX.test(value)) || (isObject(value) && typeof value.asset === "string" && value.asset.length > 0);
}

/** 換背景用的照片哪裡不對（null = 沒用照片，或沒問題）。 */
export function behindProblem(doc: JsonObject, behind: Behind | null): string | null {
  if (behind === null || typeof behind === "string") return null;
  const asset = asObjects(doc.assets).find((item) => item.id === behind.asset);
  if (!asset) return `找不到換背景用的照片 ${behind.asset}`;
  return asset.kind === "image" ? null : "換背景只能用照片";
}

/**
 * 畫面跟著人走：這支素材的第幾秒，要讓哪個位置待在畫面中間。
 * 位置是佔整張（轉正後的）畫面的比例；時間用素材的時間：片段之後再切、修剪、變速都還是對的，不用重新找人。
 */
export type FollowPoint = readonly [time: number, x: number, y: number];
export type FollowPath = readonly FollowPoint[];

/** 一秒記兩點、連續一小時也不到這個數量；再多就是壞掉的檔。 */
const MAX_FOLLOW_POINTS = 10_000;

export function isFollowPath(value: unknown): value is FollowPath {
  if (!Array.isArray(value) || !value.length || value.length > MAX_FOLLOW_POINTS) return false;
  let previous = -Infinity;
  return value.every((point) => {
    if (!Array.isArray(point) || point.length !== 3 || !point.every((item) => isFiniteNumber(item))) return false;
    const [time, x, y] = point as [number, number, number];
    const ok = time > previous && x >= 0 && x <= 1 && y >= 0 && y <= 1;
    previous = time;
    return ok;
  });
}

/** 只留 from～to 秒（素材的時間）用得到的那一段；這段時間裡的位置不變。 */
export function sliceFollow(path: FollowPath, from: number, to: number): FollowPath {
  const first = path.findLastIndex(([time]) => time <= from);
  const last = path.findIndex(([time]) => time >= to);
  return path.slice(Math.max(0, first), last < 0 ? path.length : last + 1);
}

/** 素材的這一秒要讓哪裡待在中間：點和點之間直線走，頭尾之外停在最近的那一點。 */
export function followAt(path: FollowPath, time: number): { x: number; y: number } {
  let low = 0;
  let high = path.length - 1;
  if (time <= path[0]![0]) return { x: path[0]![1], y: path[0]![2] };
  if (time >= path[high]![0]) return { x: path[high]![1], y: path[high]![2] };
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (path[middle]![0] <= time) low = middle;
    else high = middle;
  }
  const [fromTime, fromX, fromY] = path[low]!;
  const [toTime, toX, toY] = path[high]!;
  const share = (time - fromTime) / (toTime - fromTime);
  return { x: fromX + (toX - fromX) * share, y: fromY + (toY - fromY) * share };
}

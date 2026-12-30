import { bytesToText, recordAt, SAME_FRAME, textToBytes } from "./bytes";
import { isFiniteNumber, isObject, type JsonObject, type JsonValue } from "./json";

/**
 * 馬賽克：畫面裡的臉、車牌、門牌從第幾秒到第幾秒、每一刻在哪裡。存在掌鏡自己的 `assets[].cut.mosaic`（Editkin 不認得，照原樣播）。
 *
 * 存在素材上、用素材的時間，不存在片段上：同一段影片切開、複製、放到並排或子母畫面、重新自動剪，臉都還是遮著的。
 * 存在片段上的話，之後再用同一支影片的別的地方時臉會露出來，自己不會發現。
 * 遮成什麼樣子（馬賽克、模糊、塗滿）、遮多大是整個專案一組，存在專案最上層的 `cut.mosaic`。
 */

/** 遮成什麼樣子：一格一格的馬賽克、模糊、塗滿一個顏色。 */
export type MosaicLook = "blocks" | "blur" | "solid";

const LOOKS: ReadonlySet<unknown> = new Set<MosaicLook>(["blocks", "blur", "solid"]);

export interface MosaicStyle {
  readonly face: MosaicLook;
  /** 自己框起來的（車牌、門牌、地址）。 */
  readonly spot: MosaicLook;
  /** 比 AI 找到的位置再大幾倍。 */
  readonly grow: number;
}

/** 字預設塗滿：馬賽克後的字還看得出筆畫的深淺，有可能被猜回來。 */
export const DEFAULT_MOSAIC: MosaicStyle = { face: "blocks", spot: "solid", grow: 1 };
export const MOSAIC_GROW = { min: 0.8, max: 2.5 } as const;

/** 素材裡的一段（秒）。 */
export type MosaicSpan = readonly [from: number, to: number];

/** 一塊要遮的東西在某一刻的位置：中心、寬高都是佔整張畫面的比例（0～1，可以超出畫面），angle 是順時針轉的弧度。 */
export interface MosaicBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
}

/** 位置的紀錄，點和點之間直線走。第一點之前、最後一點之後都不遮。 */
export interface MosaicPath {
  /** 素材的第幾秒（越來越大）；照片只有一點，是 0。 */
  readonly times: Float64Array;
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly width: Float32Array;
  readonly height: Float32Array;
  readonly angle: Float32Array;
}

export type MosaicKind = "face" | "spot";

/** 存進檔案的樣子：path 是一點一筆的 base64，from 是第一點在素材的第幾秒。 */
export interface MosaicTrackData {
  readonly id: string;
  readonly kind: MosaicKind;
  /** 看得最清楚的是素材的第幾秒：清單上的小圖用。 */
  readonly best: number;
  readonly from: number;
  readonly path: string;
  /** 使用者說這個不用遮。留著不刪：重新找一次時才知道這張已經看過了。 */
  readonly off?: true;
  /** 沒把握的幾段：要請使用者自己看。 */
  readonly unsure?: readonly MosaicSpan[];
}

export interface MosaicData {
  /** 哪幾段找過臉了：之後把片段拉長到沒找過的地方，才知道要再找。 */
  readonly seen: readonly MosaicSpan[];
  readonly tracks: readonly MosaicTrackData[];
}

export interface MosaicTrack {
  readonly id: string;
  readonly kind: MosaicKind;
  readonly best: number;
  readonly path: MosaicPath;
  readonly off: boolean;
  readonly unsure: readonly MosaicSpan[];
  /** 檔案裡的那一份：只改別的欄位時原封放回去。 */
  readonly data: MosaicTrackData;
}

export interface Mosaic {
  readonly seen: readonly MosaicSpan[];
  readonly tracks: readonly MosaicTrack[];
}

/** 一點一筆，六個 16 位元的整數：離上一點多久、中心 x、y、寬、高、角度。 */
const RECORD = 12;
/** 時間存到萬分之一秒；位置存到 1/16000、大小 1/32000（4K 不到四分之一個像素），角度存到萬分之一弧度。 */
const TICKS = 10_000;
const PLACES = 16_000;
const SIZES = 32_000;
const TURNS = 10_000;
const LONGEST_GAP = 65535;
/** 一條最多幾點（一秒 30 點、八十分鐘），一支影片最多幾條；再多就是壞掉的檔。 */
const MOST_POINTS = 144_000;
const MOST_TRACKS = 2_000;

const FIELDS = ["x", "y", "width", "height", "angle"] as const;

export function mosaicPathJson({ times, ...values }: MosaicPath): { from: number; path: string } {
  const from = Math.round(times[0]! * TICKS);
  const records: number[][] = [];
  let last = from;
  for (let index = 0; index < times.length; index += 1) {
    const now = FIELDS.map((key) => values[key][index]!);
    const at = Math.round(times[index]! * TICKS);
    // 停著不動好幾秒：間隔超過存得下的上限，中間照直線補一點。
    while (at - last > LONGEST_GAP) {
      const share = LONGEST_GAP / (at - last);
      const before = records.at(-1)!;
      records.push([LONGEST_GAP, ...now.map((value, field) => before[field + 1]! + (value - before[field + 1]!) * share)]);
      last += LONGEST_GAP;
    }
    // 兩點擠在同一個萬分之一秒：留後面那一點。
    const gap = at === last && index > 0 ? records.pop()![0]! : at - last;
    records.push([gap, ...now]);
    last = at;
  }
  const bytes = new DataView(new ArrayBuffer(records.length * RECORD));
  const signed = (value: number) => Math.max(-32767, Math.min(32767, Math.round(value)));
  const plain = (value: number) => Math.max(0, Math.min(65535, Math.round(value)));
  records.forEach(([gap, x, y, width, height, angle], index) => {
    const at = index * RECORD;
    bytes.setUint16(at, gap!, true);
    bytes.setInt16(at + 2, signed(x! * PLACES), true);
    bytes.setInt16(at + 4, signed(y! * PLACES), true);
    bytes.setUint16(at + 6, plain(width! * SIZES), true);
    bytes.setUint16(at + 8, plain(height! * SIZES), true);
    bytes.setInt16(at + 10, signed(angle! * TURNS), true);
  });
  return { from: from / TICKS, path: bytesToText(bytes) };
}

function decodePath(from: number, path: string): MosaicPath | null {
  if (!path || path.length > Math.ceil((MOST_POINTS * RECORD) / 3) * 4) return null;
  const bytes = textToBytes(path);
  const count = (bytes?.byteLength ?? 0) / RECORD;
  if (!bytes || !Number.isInteger(count) || !count) return null;
  const times = new Float64Array(count);
  const [x, y, width, height, angle] = FIELDS.map(() => new Float32Array(count)) as [Float32Array, Float32Array, Float32Array, Float32Array, Float32Array];
  let time = Math.round(from * TICKS);
  for (let index = 0; index < count; index += 1) {
    const at = index * RECORD;
    const gap = bytes.getUint16(at, true);
    if (index > 0 && gap === 0) return null;
    time += gap;
    times[index] = time / TICKS;
    x[index] = bytes.getInt16(at + 2, true) / PLACES;
    y[index] = bytes.getInt16(at + 4, true) / PLACES;
    width[index] = bytes.getUint16(at + 6, true) / SIZES;
    height[index] = bytes.getUint16(at + 8, true) / SIZES;
    angle[index] = bytes.getInt16(at + 10, true) / TURNS;
  }
  return { times, x, y, width, height, angle };
}

function spansOf(value: unknown): MosaicSpan[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const fine = value.every((span) => Array.isArray(span) && span.length === 2 && span.every(isFiniteNumber) && (span[0] as number) >= 0 && (span[1] as number) >= (span[0] as number));
  return fine ? (value as unknown as MosaicSpan[]) : null;
}

function decodeTrack(value: JsonObject): MosaicTrack | null {
  const { id, kind, best, from, path, off } = value;
  const unsure = spansOf(value.unsure);
  if (typeof id !== "string" || !id || (kind !== "face" && kind !== "spot") || !isFiniteNumber(best) || !isFiniteNumber(from) || from < 0 || typeof path !== "string") return null;
  if ((off !== undefined && typeof off !== "boolean") || !unsure) return null;
  const decoded = decodePath(from, path);
  return decoded && { id, kind, best, path: decoded, off: off === true, unsure, data: value as unknown as MosaicTrackData };
}

/** 解過的留著：專案每改一次都會把每個素材檢查一遍；關掉其中一張臉時，其他幾條不用重解。 */
const tracks = new WeakMap<JsonObject, MosaicTrack | null>();
const whole = new WeakMap<JsonObject, Mosaic | null>();

function trackOf(value: JsonValue): MosaicTrack | null {
  if (!isObject(value)) return null;
  let track = tracks.get(value);
  if (track === undefined) {
    track = decodeTrack(value);
    tracks.set(value, track);
  }
  return track;
}

function decode(value: JsonObject): Mosaic | null {
  const seen = spansOf(value.seen);
  if (!seen || !Array.isArray(value.tracks) || value.tracks.length > MOST_TRACKS) return null;
  const list = value.tracks.map(trackOf);
  if (!list.every((track) => track !== null) || new Set(list.map(({ id }) => id)).size < list.length) return null;
  return { seen, tracks: list };
}

/** 檔案裡的馬賽克資料；格式不對是 null。 */
export function mosaicFrom(value: JsonValue | undefined): Mosaic | null {
  if (!isObject(value)) return null;
  let mosaic = whole.get(value);
  if (mosaic === undefined) {
    mosaic = decode(value);
    whole.set(value, mosaic);
  }
  return mosaic;
}

/** 素材第 time 秒要遮在哪；那時候還沒出現、已經離開了是 null。 */
export function mosaicAt({ times, ...values }: MosaicPath, time: number): MosaicBox | null {
  const last = times.length - 1;
  if (time < times[0]! - SAME_FRAME || time > times[last]! + SAME_FRAME) return null;
  const index = recordAt(times, time);
  const next = Math.min(last, index + 1);
  const share = next > index ? Math.min(1, Math.max(0, (time - times[index]!) / (times[next]! - times[index]!))) : 0;
  const mix = (key: (typeof FIELDS)[number]) => values[key][index]! + (values[key][next]! - values[key][index]!) * share;
  return { x: mix("x"), y: mix("y"), width: mix("width"), height: mix("height"), angle: mix("angle") };
}

const growOk = (value: unknown): value is number => isFiniteNumber(value) && value >= MOSAIC_GROW.min - 1e-9 && value <= MOSAIC_GROW.max + 1e-9;

/** 專案的「遮成什麼樣子」哪裡不合法；沒有設定、合法是 null。 */
export function mosaicStyleProblem(value: JsonValue | undefined): string | null {
  if (value === undefined) return null;
  const fine = isObject(value) && [value.face, value.spot].every((look) => look === undefined || LOOKS.has(look)) && (value.grow === undefined || growOk(value.grow));
  return fine ? null : "馬賽克的樣子設定不對";
}

export function mosaicStyleFrom(value: JsonValue | undefined): MosaicStyle {
  if (!isObject(value)) return DEFAULT_MOSAIC;
  const look = (item: unknown, usual: MosaicLook) => (LOOKS.has(item) ? (item as MosaicLook) : usual);
  return { face: look(value.face, DEFAULT_MOSAIC.face), spot: look(value.spot, DEFAULT_MOSAIC.spot), grow: growOk(value.grow) ? value.grow : DEFAULT_MOSAIC.grow };
}

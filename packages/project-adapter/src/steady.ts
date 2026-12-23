import { isFiniteNumber, isObject, type JsonObject, type JsonValue } from "./json";

/**
 * 防手震：每一格要往哪裡移、轉多少，才會看起來沒有在晃。存在掌鏡自己的 `clip.cut.steady`（Editkin 不認得，照原樣播）。
 *
 * 時間用素材的時間，而且每一格都有：片段之後再切、修剪、變速都還是對的，不用重新分析。
 * 一分鐘 1,800 格，存成一般的數字陣列有 100 多 KB，而且每次修改專案都會被整個走過一遍；
 * 所以壓成一串文字（一格 8 個位元組，再換成 base64，一分鐘約 19 KB）。
 */
export interface SteadyPath {
  /** 畫面放大幾倍：移動之後露出來的邊要靠它補滿。 */
  readonly zoom: number;
  /** 每一格是素材的第幾秒（越來越大）。 */
  readonly times: Float64Array;
  /** 往右、往下移多少（畫面寬度的幾倍，上下也是用寬度算），順時針轉多少（弧度）。先轉、再移、再放大，都以畫面中心為準。 */
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly angle: Float32Array;
}

export interface SteadyShift {
  readonly x: number;
  readonly y: number;
  readonly angle: number;
}

/** 存進檔案的樣子：path 是一格一筆的 base64。 */
export interface SteadyData {
  readonly zoom: number;
  /** 第一格是素材的第幾秒。 */
  readonly from: number;
  readonly path: string;
}

const STEADY_ZOOM = { min: 1, max: 1.5 } as const;

/** 一格一筆，四個 16 位元的整數：離上一格多久、x、y、角度。 */
const RECORD = 8;
/** 時間存到萬分之一秒，移動和角度存到十萬分之一（1080p 大約 0.02 個像素）。 */
const TICKS = 10_000;
const STEPS = 100_000;
const LONGEST_GAP = 65535;
const FARTHEST = 32767;
/** 一秒 240 格、連續十分鐘；再多就是壞掉的檔。 */
export const STEADY_FRAMES = 144_000;

export function steadyJson({ zoom, times, x, y, angle }: SteadyPath): SteadyData {
  const from = Math.round(times[0]! * TICKS);
  const fields: number[] = [];
  let last = from;
  const push = (gap: number, index: number) => {
    fields.push(gap, ...[x, y, angle].map((values) => Math.max(-FARTHEST, Math.min(FARTHEST, Math.round(values[index]! * STEPS)))));
  };
  for (let index = 0; index < times.length; index += 1) {
    // 用四捨五入後的時間相減：各自捨入間隔的話，幾千格累積下來會差好幾格。
    const at = Math.round(times[index]! * TICKS);
    // 很久沒有新畫面（螢幕錄影停住不動）：間隔超過存得下的上限，中間補幾筆一樣的。
    while (at - last > LONGEST_GAP) {
      push(LONGEST_GAP, index - 1);
      last += LONGEST_GAP;
    }
    push(at - last, index);
    last = at;
  }
  const bytes = new DataView(new ArrayBuffer(fields.length * 2));
  fields.forEach((value, index) => bytes.setInt16(index * 2, value, true));
  let text = "";
  for (let index = 0; index < bytes.byteLength; index += 1) text += String.fromCharCode(bytes.getUint8(index));
  return { zoom, from: from / TICKS, path: btoa(text) };
}

function decode(value: JsonObject): SteadyPath | null {
  const { zoom, from, path } = value;
  if (!isFiniteNumber(zoom) || zoom < STEADY_ZOOM.min || zoom > STEADY_ZOOM.max || !isFiniteNumber(from) || typeof path !== "string") return null;
  if (!path || path.length > Math.ceil((STEADY_FRAMES * RECORD) / 3) * 4) return null;
  let text: string;
  try {
    text = atob(path);
  } catch {
    return null;
  }
  const count = text.length / RECORD;
  if (!Number.isInteger(count) || !count) return null;
  const bytes = new DataView(new ArrayBuffer(text.length));
  for (let index = 0; index < text.length; index += 1) bytes.setUint8(index, text.charCodeAt(index));
  const times = new Float64Array(count);
  const [x, y, angle] = [new Float32Array(count), new Float32Array(count), new Float32Array(count)];
  let time = Math.round(from * TICKS);
  for (let index = 0; index < count; index += 1) {
    const at = index * RECORD;
    const gap = bytes.getUint16(at, true);
    // 同一個時間不會有兩格：間隔 0 只有第一筆可以。
    if (index > 0 && gap === 0) return null;
    time += gap;
    times[index] = time / TICKS;
    x[index] = bytes.getInt16(at + 2, true) / STEPS;
    y[index] = bytes.getInt16(at + 4, true) / STEPS;
    angle[index] = bytes.getInt16(at + 6, true) / STEPS;
  }
  return { zoom, times, x, y, angle };
}

/** 解過的留著：專案每改一次都會把每個片段檢查一遍，沒改到的片段是同一個物件，不用每次重解。 */
const decoded = new WeakMap<JsonObject, SteadyPath | null>();

/** 檔案裡的防手震資料；格式不對是 null。 */
export function steadyPathOf(value: JsonValue | undefined): SteadyPath | null {
  if (!isObject(value)) return null;
  let path = decoded.get(value);
  if (path === undefined) {
    path = decode(value);
    decoded.set(value, path);
  }
  return path;
}

/** 影片檔的時間和存下來的可能差一點點捨入誤差；比 240 fps 的一格（4 毫秒）小很多。 */
const SAME_FRAME = 5e-4;

/** 素材第 time 秒是哪一格：最後一個「不比它晚」的；在頭尾之外就用最近的那一格。 */
function recordAt(times: Float64Array, time: number): number {
  let low = 0;
  let high = times.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (times[middle]! <= time + SAME_FRAME) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** 素材第 time 秒的那一格要怎麼移。沒分析到的地方停在最近的那一格：接點才不會跳一下。 */
export function steadyAt({ times, x, y, angle }: SteadyPath, time: number): SteadyShift {
  const index = recordAt(times, time);
  return { x: x[index]!, y: y[index]!, angle: angle[index]! };
}

/** 只留 from～to 秒（素材的時間）用得到的那一段。 */
export function sliceSteady({ zoom, times, x, y, angle }: SteadyPath, from: number, to: number): SteadyPath {
  const first = recordAt(times, from);
  const last = Math.max(first, recordAt(times, to)) + 1;
  return { zoom, times: times.slice(first, last), x: x.slice(first, last), y: y.slice(first, last), angle: angle.slice(first, last) };
}

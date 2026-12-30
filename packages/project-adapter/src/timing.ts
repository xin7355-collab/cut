import { isFiniteNumber, isObject, type JsonObject, type JsonValue } from "./json";

/**
 * 變速、倒轉、定格：Editkin 0.15 沒有這些欄位，存在掌鏡自己的 `clip.cut.time`。
 *
 * 片段的 `duration` 仍然是「在時間軸上多長」（重疊、相鄰、轉場的規則都不用改），`sourceStart` 仍然是用到的素材裡最早的那個時間點；
 * 這裡多記「用到素材幾秒」（source）和速度的形狀。兩者的比例就是平均速度，所以不管時間軸長度怎麼四捨五入到整數格，
 * 素材都剛好用完、不多不少：來回改速度不會越改越短，切開再各自改也不會漏掉或重複畫面。
 */

/** 掌鏡自己的資料都放在這個欄位底下（專案最上層、片段、字幕）。Editkin 不認得：打開再存檔就會被丟掉。 */
export const OWN_KEY = "cut";

/** 速度曲線的一點：在這段時間軸上的位置（0 = 開頭、1 = 結尾）與那一刻的倍數，點和點之間線性變化。 */
export type SpeedPoint = readonly [position: number, speed: number];

/** keep：維持原本的音高；tape：跟著變快變慢（快了變尖、慢了變低）；mute：靜音。 */
export type TimedSound = "keep" | "tape" | "mute";

export interface ClipTiming {
  /** 用到素材幾秒；0 = 定格（整段停在 sourceStart 那一格）。 */
  source: number;
  /** 固定變速選的倍數（曲線變速時不看）。實際倍數是 source ÷ duration，和它差不到一格。 */
  rate: number;
  curve: readonly SpeedPoint[] | null;
  /** 倒著播：第一格是素材這段的最後一格。 */
  reverse: boolean;
  sound: TimedSound;
}

export const SPEED_RANGE = { min: 0.1, max: 10 } as const;
/** 曲線的點數上限：介面用 5 點，切開時頭尾各多一點，留很多餘裕；再多就是壞掉的檔。 */
const MAX_CURVE_POINTS = 64;
const SOUNDS: ReadonlySet<string> = new Set(["keep", "tape", "mute"]);

/** 時間取到小數 9 位：切開、反推的浮點誤差不會一路累積，也不會在檔案裡留一長串小數。 */
export function roundTime(value: number): number {
  return Math.round(value * 1e9) / 1e9;
}

function speedOk(value: unknown): value is number {
  return isFiniteNumber(value) && value >= SPEED_RANGE.min - 1e-9 && value <= SPEED_RANGE.max + 1e-9;
}

/** 曲線哪裡不合法（null = 合法）：從 0 到 1、位置越來越大、倍數在範圍內。 */
export function curveProblem(curve: unknown): string | null {
  if (!Array.isArray(curve) || curve.length < 2 || curve.length > MAX_CURVE_POINTS) return "速度曲線至少要有兩個點";
  let previous = -1;
  for (const point of curve) {
    if (!Array.isArray(point) || point.length !== 2 || !isFiniteNumber(point[0]) || point[0] <= previous) return "速度曲線的位置要從左到右";
    if (!speedOk(point[1])) return `速度要在 ${SPEED_RANGE.min}～${SPEED_RANGE.max} 倍之間`;
    previous = point[0];
  }
  if (Math.abs((curve[0] as number[])[0]!) > 1e-9 || Math.abs((curve.at(-1) as number[])[0]! - 1) > 1e-9) return "速度曲線要從 0 到 1";
  return null;
}

/** 片段的變速資料哪裡不合法（null = 沒有變速資料，或合法）。 */
export function timingProblem(clip: JsonObject): string | null {
  const own = clip[OWN_KEY];
  if (own === undefined) return null;
  if (!isObject(own)) return "掌鏡的片段資料格式不對";
  const time = own.time;
  if (time === undefined) return null;
  if (!isObject(time) || !isFiniteNumber(time.source) || time.source < 0) return "變速資料不完整";
  if (time.sound !== undefined && !SOUNDS.has(time.sound as string)) return "變速後的聲音設定不對";
  if (time.curve !== undefined) return curveProblem(time.curve);
  if (time.rate !== undefined && !speedOk(time.rate)) return `速度要在 ${SPEED_RANGE.min}～${SPEED_RANGE.max} 倍之間`;
  return null;
}

/** 片段的變速資料；沒有變速（或資料壞掉，當作原速）是 null。 */
export function timingOf(clip: JsonObject): ClipTiming | null {
  const own = clip[OWN_KEY];
  if (!isObject(own) || !isObject(own.time) || timingProblem(clip)) return null;
  const { source, rate, curve, reverse, sound } = own.time;
  return {
    source: source as number,
    rate: isFiniteNumber(rate) ? rate : 1,
    curve: Array.isArray(curve) ? (curve as unknown as SpeedPoint[]) : null,
    reverse: reverse === true,
    sound: SOUNDS.has(sound as string) ? (sound as TimedSound) : "keep",
  };
}

/** 存進檔案的樣子：預設值不寫，檔案裡只留有意義的。 */
export function timingJson(timing: ClipTiming): JsonObject {
  const json: JsonObject = { source: roundTime(timing.source) };
  if (timing.source > 0) {
    if (timing.curve) json.curve = timing.curve.map(([position, speed]) => [roundTime(position), roundTime(speed)]) as JsonValue;
    else json.rate = timing.rate;
    if (timing.reverse) json.reverse = true;
    if (timing.sound !== "keep") json.sound = timing.sound;
  }
  return json;
}

export function isFrozen(timing: ClipTiming | null): boolean {
  return timing !== null && timing.source <= 1e-9;
}

/** 曲線從 0 到 u 的面積（速度對時間的積分）。 */
function areaUntil(curve: readonly SpeedPoint[], u: number): number {
  let area = 0;
  for (let index = 1; index < curve.length; index += 1) {
    const [fromU, fromV] = curve[index - 1]!;
    const [toU, toV] = curve[index]!;
    if (u >= toU) {
      area += ((fromV + toV) / 2) * (toU - fromU);
      continue;
    }
    if (u > fromU) area += ((fromV + valueBetween(curve[index - 1]!, curve[index]!, u)) / 2) * (u - fromU);
    break;
  }
  return area;
}

function valueBetween([fromU, fromV]: SpeedPoint, [toU, toV]: SpeedPoint, u: number): number {
  return fromV + ((toV - fromV) * (u - fromU)) / (toU - fromU);
}

/** 曲線在位置 u 的倍數。 */
export function curveValue(curve: readonly SpeedPoint[], u: number): number {
  if (u <= curve[0]![0]) return curve[0]![1];
  for (let index = 1; index < curve.length; index += 1) {
    if (u <= curve[index]![0]) return valueBetween(curve[index - 1]!, curve[index]!, u);
  }
  return curve.at(-1)![1];
}

/** 設定的平均倍數：決定變速後的片段在時間軸上多長。 */
export function nominalSpeed(timing: Pick<ClipTiming, "rate" | "curve">): number {
  return timing.curve ? areaUntil(timing.curve, 1) : timing.rate;
}

/** 變速後在時間軸上的長度（整數格，至少一格）。 */
export function timedDuration(timing: Pick<ClipTiming, "source" | "rate" | "curve">, fps: number): number {
  return Math.max(1, Math.round((timing.source / nominalSpeed(timing)) * fps)) / fps;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** 播到片段的第 local 秒時，一共用掉素材幾秒（0～source）。 */
function consumedAt(timing: ClipTiming, duration: number, local: number): number {
  if (duration <= 0) return 0;
  const u = clamp(local / duration, 0, 1);
  return timing.source * (timing.curve ? areaUntil(timing.curve, u) / areaUntil(timing.curve, 1) : u);
}

/**
 * 片段的第 local 秒要顯示素材的哪個時間點（從 sourceStart 算起的秒數）。沒有變速就是同一個秒數。
 * frame 是一格多長：倒著播時，第 i 格要顯示正著播的倒數第 i 格，而一格的畫面是「從它開始的那一刻」取的，所以要多退一格。
 */
export function sourceOffsetAt(timing: ClipTiming | null, duration: number, local: number, frame = 0): number {
  if (!timing) return local;
  if (!timing.reverse) return consumedAt(timing, duration, local);
  return clamp(timing.source - consumedAt(timing, duration, local + frame), 0, timing.source);
}

/** sourceOffsetAt 的反函數：素材的這個時間點（從 sourceStart 算起）在片段的第幾秒。預覽用影片播放器的時間推算播放頭。 */
export function timelineOffsetAt(timing: ClipTiming | null, duration: number, offset: number): number {
  if (!timing) return offset;
  if (isFrozen(timing)) return 0;
  const consumed = clamp(timing.reverse ? timing.source - offset : offset, 0, timing.source);
  if (!timing.curve) return (consumed / timing.source) * duration;
  const target = (consumed / timing.source) * areaUntil(timing.curve, 1);
  // 速度都大於 0，面積只會越來越大：二分搜尋一定收斂，40 次就到浮點數的極限。
  let low = 0;
  let high = 1;
  for (let step = 0; step < 40; step += 1) {
    const middle = (low + high) / 2;
    if (areaUntil(timing.curve, middle) < target) low = middle;
    else high = middle;
  }
  return ((low + high) / 2) * duration;
}

/** 播到第 local 秒那一刻的實際倍數（預覽設定播放速度用）。 */
export function speedAt(timing: ClipTiming | null, duration: number, local: number): number {
  if (!timing) return 1;
  if (isFrozen(timing) || duration <= 0) return 0;
  const mean = timing.source / duration;
  return timing.curve ? (mean * curveValue(timing.curve, clamp(local / duration, 0, 1))) / areaUntil(timing.curve, 1) : mean;
}

export interface TimeSlice {
  /** 這一小段最早用到的素材時間（從原本的 sourceStart 算起）。 */
  offset: number;
  timing: ClipTiming | null;
}

/** 只留片段的第 from～to 秒（分割、修剪、自動剪空白共用）：畫面和切之前完全一樣，只是頭尾少了。 */
export function sliceTiming(timing: ClipTiming | null, duration: number, from: number, to: number): TimeSlice {
  if (!timing) return { offset: from, timing: null };
  if (isFrozen(timing)) return { offset: 0, timing };
  const start = consumedAt(timing, duration, from);
  const end = consumedAt(timing, duration, to);
  const offset = timing.reverse ? timing.source - end : start;
  return { offset, timing: { ...timing, source: end - start, curve: timing.curve && sliceCurve(timing.curve, from / duration, to / duration) } };
}

/**
 * sliceTiming 的反方向：片段往前多 before 秒、往後多 after 秒（拉長）。原本那一段的畫面完全不變，
 * 多出來的照那一頭當時的速度接著走；速度曲線在兩頭補一段平的。
 */
export function extendTiming(timing: ClipTiming | null, duration: number, before: number, after: number): TimeSlice {
  if (!timing) return { offset: -before, timing: null };
  if (isFrozen(timing)) return { offset: 0, timing };
  const head = before * speedAt(timing, duration, 0);
  const tail = after * speedAt(timing, duration, duration);
  return {
    offset: timing.reverse ? -tail : -head,
    timing: { ...timing, source: head + timing.source + tail, curve: timing.curve && extendCurve(timing.curve, duration, before, after) },
  };
}

function extendCurve(curve: readonly SpeedPoint[], duration: number, before: number, after: number): SpeedPoint[] {
  const total = before + duration + after;
  const inside = curve.map(([position, speed]): SpeedPoint => [(before + position * duration) / total, speed]);
  const points: SpeedPoint[] = [...(before > 0 ? [[0, curve[0]![1]] as const] : []), ...inside, ...(after > 0 ? [[1, curve.at(-1)![1]] as const] : [])];
  // 一段平的中間不用留點：同一頭拉好幾次，點才不會越來越多（有上限）。
  return points.filter(([, speed], index) => index === 0 || index === points.length - 1 || speed !== points[index - 1]![1] || speed !== points[index + 1]![1]);
}

function sliceCurve(curve: readonly SpeedPoint[], from: number, to: number): SpeedPoint[] {
  const span = to - from;
  const inside = curve.filter(([position]) => position > from + 1e-6 && position < to - 1e-6).map(([position, speed]): SpeedPoint => [(position - from) / span, speed]);
  return [[0, curveValue(curve, from)], ...inside, [1, curveValue(curve, to)]];
}

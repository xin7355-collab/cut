import type { FollowPoint } from "@cut/project-adapter";
import { areaOf, type Box, type Detection, type SubjectKind } from "./people";

/**
 * 「畫面跟著人」要怎麼移：從每隔一小段時間看到的人，算出一條平順的路徑。純計算，Node 可測。
 * 想成一個掌鏡的人：主角站著講話，鏡頭就不動；主角走開了，鏡頭才平順地跟過去。
 */

/** 分析時看的一格：素材的第幾秒、看到誰。 */
export interface Sighting {
  time: number;
  found: readonly Detection[];
  /** 和上一格之間換了鏡頭（影片本來就剪接過），新鏡頭從素材的第幾秒開始：畫面要直接跳過去，不是慢慢移。 */
  cut?: number;
}

/** 同一個人連續被看到的位置。 */
interface Track {
  kind: SubjectKind;
  seen: { time: number; box: Box }[];
  /** 有多像主角：大、靠中間、出現得久的分數高。 */
  weight: number;
}

/** 多久沒看到就當成另一個人（走出畫面又回來）。 */
const LOST_SECONDS = 1.5;
/** 位置和大小至少要這麼接近，才算同一個人（0～1）。 */
const SAME_PERSON = 0.2;
/** 有人的話不跟寵物，除非寵物明顯才是主角。 */
const PET_WEIGHT = 0.25;

const center = (box: Box) => ({ x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 });

/** 兩個框有多可能是同一個人：中心差多遠、大小差多少。 */
function likeness(a: Box, b: Box): number {
  const from = center(a);
  const to = center(b);
  const size = (Math.hypot(a.right - a.left, a.bottom - a.top) + Math.hypot(b.right - b.left, b.bottom - b.top)) / 2;
  const near = 1 - Math.hypot(from.x - to.x, from.y - to.y) / (0.75 * size);
  return Math.max(0, near) * Math.sqrt(Math.min(areaOf(a), areaOf(b)) / Math.max(areaOf(a), areaOf(b)));
}

/** 把一個鏡頭裡看到的人連成一個一個的人，主角排第一個。 */
function tracksOf(shot: readonly Sighting[]): Track[] {
  const tracks: Track[] = [];
  for (const { time, found } of shot) {
    const pairs = found.flatMap((detection) => tracks
      .filter((track) => track.kind === detection.kind && time - track.seen.at(-1)!.time <= LOST_SECONDS)
      .map((track) => ({ track, detection, score: likeness(track.seen.at(-1)!.box, detection) })))
      .filter((pair) => pair.score > SAME_PERSON)
      .sort((a, b) => b.score - a.score);
    const taken = new Set<unknown>();
    for (const { track, detection } of pairs) {
      if (taken.has(track) || taken.has(detection)) continue;
      taken.add(track).add(detection);
      track.seen.push({ time, box: detection });
      track.weight += importance(detection);
    }
    for (const detection of found) {
      if (!taken.has(detection)) tracks.push({ kind: detection.kind, seen: [{ time, box: detection }], weight: importance(detection) });
    }
  }
  return tracks.sort((a, b) => b.weight - a.weight);
}

function importance(detection: Detection): number {
  const away = Math.min(1, Math.abs(center(detection).x - 0.5) * 2);
  return Math.sqrt(areaOf(detection)) * detection.score * (1 - away / 2) * (detection.kind === "pet" ? PET_WEIGHT : 1);
}

/** 鏡頭對準這個人的哪裡：站著的人對胸口（全身的中間是肚子，切成橫的會少了頭），坐著、特寫就對中間。ratio 是畫面的寬 ÷ 高。 */
function focusOf(box: Box, ratio: number): { x: number; y: number } {
  const width = (box.right - box.left) * ratio;
  const height = box.bottom - box.top;
  return { x: center(box).x, y: box.top + Math.min(height / 2, width * 0.75) };
}

/** 這個人在這一刻的位置；中間漏看了幾格就用前後推算，不在他出現的時間是 null。 */
function boxAt({ seen }: Track, time: number): Box | null {
  const next = seen.findIndex((item) => item.time >= time);
  if (next < 0) return null;
  const after = seen[next]!;
  if (after.time === time) return after.box;
  if (next === 0) return null;
  const before = seen[next - 1]!;
  const share = (time - before.time) / (after.time - before.time);
  const mix = (key: keyof Box) => before.box[key] + (after.box[key] - before.box[key]) * share;
  return { left: mix("left"), top: mix("top"), right: mix("right"), bottom: mix("bottom") };
}

/** 主角在這個範圍裡動，鏡頭不跟（佔整張畫面）：講話時身體會晃，一直跟會像暈船。 */
const LEASH = 0.04;
/** 鏡頭移動要多平順（秒）。 */
const EASE_SECONDS = 0.45;
/** 路徑每隔多久算一點（秒）：看的時間點隔得比較開，直接連起來移動會一段一段的。 */
const GRID = 0.1;
/** 整段移動不到這麼多，乾脆固定不動。 */
const STILL = 0.04;
/** 省略掉不影響路徑的點：最多差這麼多（直式畫面裡大約 3 個像素）。 */
const SIMPLIFY = 0.001;
/** 整條路徑大約最多存幾點（檔案規則是一萬點）：很長又一直在走的影片，差得多一點也沒關係。 */
const MOST_POINTS = 6000;

/** 前後三個取中間：偶爾框錯一次不會讓鏡頭抽一下。 */
function median(values: readonly number[]): number[] {
  return values.map((value, index) => {
    const three = [values[index - 1] ?? value, value, values[index + 1] ?? value].sort((a, b) => a - b);
    return three[1]!;
  });
}

const range = (values: readonly number[]) => Math.max(...values) - Math.min(...values);
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const between = (from: number, to: number, share: number) => from + (to - from) * share;

/** 像用一條短繩子牽著：主角走遠了才拉動。 */
function leashed(values: readonly number[]): number[] {
  let at = values[0]!;
  return values.map((value) => {
    if (Math.abs(value - at) > LEASH) at = value - Math.sign(value - at) * LEASH;
    return at;
  });
}

/**
 * 鏡頭每一刻對準哪裡。正著牽一次、倒著牽一次取平均：只正著牽，走動時主角一直偏在前面。
 * 停住的時候對準主角晃動的中間，不然走完停下來會停在旁邊；從一次停住到下一次停住，差的那一點慢慢補上。
 */
function steered(values: readonly number[]): number[] {
  const back = leashed([...values].reverse()).reverse();
  const held = leashed(values).map((value, index) => (value + back[index]!) / 2);
  const stops: { from: number; to: number; shift: number }[] = [];
  for (let from = 0, to = 0; from < held.length; from = to + 1) {
    to = from;
    while (held[to + 1] === held[from]) to += 1;
    if (to > from) stops.push({ from, to, shift: mean(values.slice(from, to + 1)) - held[from]! });
  }
  if (!stops.length) return held;
  return held.map((value, index) => {
    const next = stops.findIndex((stop) => stop.to >= index);
    const after = stops[next] ?? stops.at(-1)!;
    const before = stops[next - 1] ?? after;
    const share = after.from > before.to ? Math.min(1, Math.max(0, (index - before.to) / (after.from - before.to))) : 1;
    return value + between(before.shift, after.shift, share);
  });
}

/** 照固定的間隔重新取點（中間直線連），再前後平均，開始和停下來才不會頓一下。 */
function eased(values: readonly number[], times: readonly number[]): { times: number[]; values: number[] } {
  const [first, last] = [times[0]!, times.at(-1)!];
  const count = Math.max(1, Math.round((last - first) / GRID));
  const grid = Array.from({ length: count + 1 }, (_, index) => between(first, last, index / count));
  let next = 0;
  const dense = grid.map((time) => {
    while (next < times.length - 1 && times[next]! < time) next += 1;
    if (next === 0) return values[0]!;
    return between(values[next - 1]!, values[next]!, (time - times[next - 1]!) / (times[next]! - times[next - 1]!));
  });
  const reach = Math.ceil((3 * EASE_SECONDS) / GRID);
  const smooth = dense.map((_, index) => {
    let total = 0;
    let sum = 0;
    for (let other = Math.max(0, index - reach); other <= Math.min(count, index + reach); other += 1) {
      const weight = Math.exp(-((grid[other]! - grid[index]!) ** 2) / (2 * EASE_SECONDS ** 2));
      total += weight;
      sum += weight * dense[other]!;
    }
    return sum / total;
  });
  return { times: grid, values: smooth };
}

const round = (value: number, digits: number) => Math.round(Math.min(1, Math.max(0, value)) * 10 ** digits) / 10 ** digits;

/** 直線走得到的中間點都拿掉（Ramer–Douglas–Peucker）：檔案小很多，路徑一樣。 */
function simplified(points: readonly FollowPoint[], tolerance: number): FollowPoint[] {
  if (points.length <= 2) return [...points];
  const [first, last] = [points[0]!, points.at(-1)!];
  let worst = 0;
  let split = 0;
  points.forEach(([time, x, y], index) => {
    const share = (time - first[0]) / (last[0] - first[0]);
    const away = Math.max(Math.abs(x - between(first[1], last[1], share)), Math.abs(y - between(first[2], last[2], share)));
    if (away > worst) [worst, split] = [away, index];
  });
  if (worst <= tolerance) return [first, last];
  return [...simplified(points.slice(0, split + 1), tolerance).slice(0, -1), ...simplified(points.slice(split), tolerance)];
}

/** 一個鏡頭裡的路徑，最多 most 點；都沒看到人就停在中間。 */
function shotPath(shot: readonly Sighting[], rank: number, ratio: number, most: number): FollowPoint[] {
  const tracks = tracksOf(shot);
  const chosen = tracks[Math.min(rank, tracks.length - 1)];
  // 要跟的人不在畫面裡的時候，改看當時最像主角的；誰都不在就停在原地等。
  const order = chosen ? [chosen, ...tracks.filter((track) => track !== chosen)] : [];
  const spots = shot.flatMap(({ time }) => {
    const box = order.map((track) => boxAt(track, time)).find((item) => item !== null);
    return box ? [{ time, ...focusOf(box, ratio) }] : [];
  });
  if (!spots.length) return [[shot[0]!.time, 0.5, 0.5]];
  const seenAt = spots.map((spot) => spot.time);
  const across = eased(steered(median(spots.map((spot) => spot.x))), seenAt);
  const down = eased(steered(median(spots.map((spot) => spot.y))), seenAt);
  const [moves, tilts] = [range(across.values) >= STILL, range(down.values) >= STILL];
  // 幾乎沒動：固定對準那段時間的中間。
  const [x, y] = [mean(spots.map((spot) => spot.x)), mean(spots.map((spot) => spot.y))];
  if (!moves && !tilts) return [[seenAt[0]!, x, y]];
  const dense = across.times.map((time, index): FollowPoint => [time, moves ? across.values[index]! : x, tilts ? down.values[index]! : y]);
  let points = simplified(dense, SIMPLIFY);
  for (let tolerance = SIMPLIFY * 2; points.length > most; tolerance *= 2) points = simplified(points, tolerance);
  return points;
}

export interface FollowPlan {
  path: FollowPoint[];
  /** 同一個鏡頭裡最多有幾個人可以換著跟。 */
  people: number;
}

/** 出現時間不到主角的這麼多：路人，不列進「換一個人跟」。 */
const EXTRA_SHARE = 0.15;

/** 從分析結果算出鏡頭要怎麼移；整段都沒看到人（貓狗）是 null。rank：0 跟主角，1 跟第二顯眼的人… */
export function followPlan(sightings: readonly Sighting[], ratio: number, rank = 0): FollowPlan | null {
  if (!sightings.some(({ found }) => found.length > 0)) return null;
  const shots: Sighting[][] = [];
  for (const sighting of sightings) {
    if (sighting.cut !== undefined || !shots.length) shots.push([]);
    shots.at(-1)!.push(sighting);
  }
  const length = (list: readonly Sighting[]) => list.at(-1)!.time - list[0]!.time;
  const total = length(sightings);
  const path: FollowPoint[] = [];
  let people = 1;
  shots.forEach((shot, index) => {
    const tracks = tracksOf(shot);
    people = Math.max(people, tracks.filter((track) => track.weight >= tracks[0]!.weight * EXTRA_SHARE).length);
    const points = shotPath(shot, rank, ratio, 2 + (total ? (MOST_POINTS * length(shot)) / total : 0));
    const at = shot[0]!.cut;
    if (index > 0 && at !== undefined) {
      // 前一個鏡頭停在原地直到接點，下一個鏡頭從接點就定位。
      const [, x, y] = path.at(-1)!;
      path.push([at - 0.001, x, y], [at, points[0]![1], points[0]![2]]);
    }
    path.push(...points);
  });
  const rounded: FollowPoint[] = [];
  for (const [time, x, y] of path) {
    const point: FollowPoint = [Math.round(time * 1000) / 1000, round(x, 4), round(y, 4)];
    const last = rounded.at(-1);
    if (last && point[0] <= last[0]) continue;
    rounded.push(point);
  }
  return { path: rounded, people };
}

/** 縮圖一邊幾點。 */
const THUMB = 16;

/** 判斷有沒有換鏡頭用的縮圖（一點一個亮度）。stride：pixels 一列幾點，畫面靠左上放。 */
export function thumbnailOf({ pixels, width, height }: { pixels: ArrayLike<number>; width: number; height: number }, stride: number): Uint8Array {
  const thumb = new Uint8Array(THUMB * THUMB);
  for (let row = 0; row < THUMB; row += 1) {
    for (let column = 0; column < THUMB; column += 1) {
      const [top, bottom] = [Math.floor((row * height) / THUMB), Math.max(Math.floor((row * height) / THUMB) + 1, Math.floor(((row + 1) * height) / THUMB))];
      const [left, right] = [Math.floor((column * width) / THUMB), Math.max(Math.floor((column * width) / THUMB) + 1, Math.floor(((column + 1) * width) / THUMB))];
      let total = 0;
      for (let y = top; y < bottom; y += 1) {
        for (let x = left; x < right; x += 1) {
          const at = (y * stride + x) * 4;
          total += 0.299 * pixels[at]! + 0.587 * pixels[at + 1]! + 0.114 * pixels[at + 2]!;
        }
      }
      thumb[row * THUMB + column] = total / ((bottom - top) * (right - left));
    }
  }
  return thumb;
}

/** 兩張縮圖平均差多少（0～255）。 */
export function difference(before: ArrayLike<number>, after: ArrayLike<number>): number {
  let total = 0;
  for (let index = 0; index < after.length; index += 1) total += Math.abs(after[index]! - before[index]!);
  return total / after.length;
}

/** 平均差這麼多就是換了鏡頭：同一個鏡頭裡，人走動也只會差十幾。 */
const CUT_LEVEL = 45;

export function isCut(before: ArrayLike<number>, after: ArrayLike<number>): boolean {
  return difference(before, after) > CUT_LEVEL;
}

/** 一秒看幾次；太長的影片看疏一點，整支最多看 MAX_LOOKS 次（一次約 0.1 秒）。 */
const LOOKS_PER_SECOND = 3;
export const MAX_LOOKS = 600;

/** 這個範圍（素材的秒數）要在哪些時間點看：頭尾各一次、中間平均分；照片、定格只看一次。seconds 是整支要分析的總長。 */
export function lookTimes(from: number, to: number, seconds: number): number[] {
  if (to - from < 1e-6) return [from];
  const step = Math.max(1 / LOOKS_PER_SECOND, seconds / MAX_LOOKS);
  const count = Math.max(1, Math.ceil((to - from) / step - 1e-6));
  return Array.from({ length: count + 1 }, (_, index) => from + ((to - from) * index) / count);
}

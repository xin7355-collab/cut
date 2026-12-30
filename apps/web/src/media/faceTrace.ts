import type { Face } from "./faces";
import type { Motion, Pyramid } from "./motion";
import type { Box } from "./people";
import { carried, glide, type Patch } from "./spot";

/**
 * 把「每隔一小段時間看到的臉」連成一條一條：每一張臉從第幾秒到第幾秒、每一格在哪裡。純計算，Node 可測。
 *
 * 認臉的 AI 一秒只看幾次（看一次要算十張小圖），中間的每一格用畫面裡的小點跟著走（spot.ts）；
 * 下一次 AI 又看到時，把中間累積的誤差攤平。轉頭、被手擋住而 AI 暫時看不到的，繼續跟著走一陣子再放手。
 */

export interface TracePoint {
  time: number;
  /** 中心、大小：都是佔畫面寬、高的比例。 */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FaceTrace {
  points: TracePoint[];
  /** AI 真的看到幾次、最確定的那次有多確定（0～1）。 */
  seen: number;
  score: number;
  /** 最清楚的是第幾秒：清單上的小圖用。 */
  best: number;
  /** 沒把握的幾段（秒）：在畫面中間跟丟了、中間跟歪了。這附近臉可能露出來，要請使用者自己看。 */
  unsure: Array<[from: number, to: number]>;
}

/**
 * AI 沒再看到之後，最多再跟著走幾秒；新出現的臉往回跟最多幾秒（轉過頭來、走近了才認得出來，前面那一小段也看得到臉）。
 * 用三支有標準答案的影片量過：跟 2 秒、往回 1 秒時，有一支 2.5% 的格子會露出來（臉被書擋住超過 2 秒）；3 秒、1.5 秒時三支都沒有。
 */
const KEEP = 3;
const LOOK_BACK = 1.5;
/** 位置和大小要這麼接近才算同一張臉（0～1）。 */
const SAME_FACE = 0.3;
/** 連續這麼多格跟不住就放手。 */
const LET_GO = 8;
/** AI 又看到時，發現中間跟歪了這麼多（臉寬的幾倍）：那一段要請使用者自己看。 */
const ASTRAY = 0.3;
/** 只看到一次、又不到這麼確定的不算：手、燈、招牌、衣服上的花紋偶爾會被當成臉，多半只有一次。 */
const ONCE_SURE = 0.8;
/** 一條大半（這麼多）的時間都在另一條比較大的裡面：同一張臉認了兩次。 */
const INSIDE_SHARE = 0.8;
/** 換鏡頭、跟丟時，最後一點補到下一格之前這麼多秒：下一格開始就不遮。 */
const JUST_BEFORE = 0.001;

interface Live extends FaceTrace {
  patch: Patch;
  speed: { x: number; y: number };
  /** 上一次 AI 看到時是第幾個點。 */
  anchor: number;
  missed: number;
  /** 最清楚的那次有多清楚：又大又確定。 */
  clear: number;
}

const patchOf = (face: Box, width: number, height: number): Patch => ({
  x: ((face.left + face.right) / 2) * width, y: ((face.top + face.bottom) / 2) * height,
  width: (face.right - face.left) * width, height: (face.bottom - face.top) * height, angle: 0,
});

/** 兩塊有多可能是同一張臉：中心差多遠、大小差多少。 */
function likeness(a: Patch, b: Patch): number {
  const size = (a.width + b.width) / 2;
  const near = 1 - Math.hypot(a.x - b.x, a.y - b.y) / (1.2 * size);
  return Math.max(0, near) * Math.min(a.width, b.width) / Math.max(a.width, b.width);
}

export class FaceTracer {
  private readonly live: Live[] = [];
  private readonly done: FaceTrace[] = [];
  /** 最近一小段的畫面：新的臉要往回跟。 */
  private readonly recent: { time: number; picture: Pyramid }[] = [];
  /** 這個鏡頭從第幾秒開始。 */
  private since: number;
  /** recent 的第一格是不是這個鏡頭的第一格。 */
  private whole = true;

  /** from：從影片的第幾秒開始看。 */
  constructor(from: number) {
    this.since = from;
  }

  /** 每一格都要給，照時間順序。camera：上一格到這一格鏡頭怎麼動；cut：這一格換了鏡頭。 */
  push(time: number, picture: Pyramid, camera: Motion | null, cut = false): void {
    const before = this.recent.at(-1);
    if (cut && before) {
      this.finish(time - JUST_BEFORE);
      this.recent.length = 0;
      // 高速錄影是隔著看的：中間跳過的那幾格可能已經是新鏡頭，新的臉從那裡就開始遮。
      this.since = before.time + JUST_BEFORE;
      this.whole = true;
    } else if (before) {
      for (const face of [...this.live]) this.move(face, time, before.picture, picture, camera);
    }
    this.recent.push({ time, picture });
    while (this.recent.length > 1 && time - this.recent[0]!.time > LOOK_BACK) {
      this.recent.shift();
      this.whole = false;
    }
  }

  /** AI 看了剛才那一格，看到這些臉。 */
  see(faces: readonly Face[]): void {
    const now = this.recent.at(-1);
    if (now) this.match(now.time, now.picture, faces);
  }

  /** 看完了，看到影片的第幾秒為止（to）：全部的臉，照出現的先後。 */
  end(to: number): FaceTrace[] {
    this.finish(to);
    const real = this.done.filter(({ seen, score }) => seen > 1 || score >= ONCE_SURE);
    return real.filter((face) => !real.some((other) => other !== face && within(face, other))).sort((a, b) => a.points[0]!.time - b.points[0]!.time);
  }

  /** 換鏡頭、看完了：還跟著的都到這一刻為止。 */
  private finish(until: number): void {
    for (const face of [...this.live]) this.release(face, until, false);
  }

  /** lost：人還在畫面裡，可是跟不住了。 */
  private release(face: Live, until: number, lost: boolean): void {
    this.live.splice(this.live.indexOf(face), 1);
    const { points, seen, score, best, unsure } = face;
    const last = points.at(-1)!;
    if (lost) unsure.push([points[face.anchor]!.time, until]);
    if (until > last.time) points.push({ ...last, time: until });
    this.done.push({ points, seen, score, best, unsure });
  }

  private move(face: Live, time: number, before: Pyramid, after: Pyramid, camera: Motion | null): void {
    const { width, height } = after[0]!;
    const moved = glide(before, after, face.patch, face.speed);
    const next = moved ?? (camera ? carried(face.patch, camera, { width, height }) : face.patch);
    face.missed = moved ? 0 : face.missed + 1;
    face.speed = { x: next.x - face.patch.x, y: next.y - face.patch.y };
    face.patch = next;
    const left = next.x < 0 || next.y < 0 || next.x > width || next.y > height;
    if (left || time - face.points[face.anchor]!.time > KEEP || face.missed > LET_GO) {
      this.release(face, time - JUST_BEFORE, !left);
      return;
    }
    face.points.push(pointOf(time, next, width, height));
  }

  private match(time: number, picture: Pyramid, faces: readonly Face[]): void {
    const { width, height } = picture[0]!;
    const pairs = faces.flatMap((face) => {
      const patch = patchOf(face, width, height);
      return this.live.map((live) => ({ face, patch, live, score: likeness(live.patch, patch) }));
    }).filter((pair) => pair.score > SAME_FACE).sort((a, b) => b.score - a.score);
    const taken = new Set<unknown>();
    for (const { face, patch, live } of pairs) {
      if (taken.has(live) || taken.has(face)) continue;
      taken.add(live).add(face);
      this.settle(live, time, patch, width, height);
      const clear = face.score * patch.width;
      if (clear > live.clear) Object.assign(live, { best: time, clear });
      live.score = Math.max(live.score, face.score);
      live.seen += 1;
    }
    for (const face of faces) if (!taken.has(face)) this.live.push(this.meet(time, face, width, height));
  }

  /** AI 又看到了：從上一次看到到現在，累積的誤差照時間攤平。 */
  private settle(live: Live, time: number, patch: Patch, width: number, height: number): void {
    const { points, anchor } = live;
    const from = points[anchor]!.time;
    const target = pointOf(time, patch, width, height);
    const last = points.at(-1)!;
    const off = { x: target.x - last.x, y: target.y - last.y, width: Math.log(target.width / last.width), height: Math.log(target.height / last.height) };
    if (Math.hypot(off.x * width, off.y * height) > ASTRAY * patch.width) live.unsure.push([from, time]);
    for (let index = anchor + 1; index < points.length; index += 1) {
      const point = points[index]!;
      const share = time > from ? (point.time - from) / (time - from) : 1;
      point.x += off.x * share;
      point.y += off.y * share;
      point.width *= Math.exp(off.width * share);
      point.height *= Math.exp(off.height * share);
    }
    live.patch = patch;
    live.anchor = points.length - 1;
    live.missed = 0;
  }

  /** 新看到的臉：往回跟一小段。 */
  private meet(time: number, face: Face, width: number, height: number): Live {
    const start = patchOf(face, width, height);
    const points = [pointOf(time, start, width, height)];
    let patch = start;
    let speed = { x: 0, y: 0 };
    let index = this.recent.length - 1;
    for (; index > 0; index -= 1) {
      const next = glide(this.recent[index]!.picture, this.recent[index - 1]!.picture, patch, speed);
      if (!next || next.x < 0 || next.y < 0 || next.x > width || next.y > height) break;
      speed = { x: next.x - patch.x, y: next.y - patch.y };
      patch = next;
      points.unshift(pointOf(this.recent[index - 1]!.time, patch, width, height));
    }
    // 一路跟到這個鏡頭的第一格：從鏡頭的一開始就遮。
    if (index === 0 && this.whole && this.since < points[0]!.time) points.unshift({ ...points[0]!, time: this.since });
    return {
      points, seen: 1, score: face.score, best: time, unsure: [], patch: start, speed: { x: -speed.x, y: -speed.y }, anchor: points.length - 1, missed: 0, clear: face.score * start.width,
    };
  }
}

function pointOf(time: number, patch: Patch, width: number, height: number): TracePoint {
  return { time, x: patch.x / width, y: patch.y / height, width: patch.width / width, height: patch.height / height };
}

/** 一條路徑在某一刻的位置；那時候不在是 null。 */
export function pointAt(points: readonly TracePoint[], time: number): TracePoint | null {
  if (time < points[0]!.time || time > points.at(-1)!.time) return null;
  let [low, high] = [0, points.length - 1];
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (points[middle]!.time <= time) low = middle;
    else high = middle;
  }
  const [a, b] = [points[low]!, points[high]!];
  const share = b.time > a.time ? (time - a.time) / (b.time - a.time) : 0;
  const mix = (key: "x" | "y" | "width" | "height") => a[key] + (b[key] - a[key]) * share;
  return { time, x: mix("x"), y: mix("y"), width: mix("width"), height: mix("height") };
}

/** 這條大半都在另一條比較大的臉裡面：AI 把鼻子、下巴又認成一張臉。 */
function within(face: FaceTrace, other: FaceTrace): boolean {
  let covered = 0;
  for (const point of face.points) {
    const big = pointAt(other.points, point.time);
    if (big && big.width * big.height > point.width * point.height && Math.abs(point.x - big.x) < big.width / 2 && Math.abs(point.y - big.y) < big.height / 2) covered += 1;
  }
  return covered >= INSIDE_SHARE * face.points.length;
}

import type { ClipView, SteadyPath } from "@cut/project-adapter";

/**
 * 防手震：知道每一格鏡頭動了多少（motion.ts）之後，算出每一格要往回移多少。純計算，Node 可測。
 *
 * 畫面放大一點，四周就多出一圈可以移動的空間。把鏡頭原本晃動的路線想成一條彎彎曲曲的管子（管子的寬度就是那一圈空間），
 * 再把一根有彈性的鋼條穿過去：鋼條會自己找到最直、最順的走法，碰到管壁才彎。
 * 晃動都在管子的寬度以內時，鋼條是直的 → 畫面完全不動，像用腳架拍；使用者故意轉鏡頭時，鋼條順順地跟著彎過去。
 */

/** 連續的一段影片：每一格的時間（素材的秒數），和它跟上一格之間鏡頭動了多少。 */
export interface CameraTrack {
  readonly times: Float64Array;
  /** 畫面的內容從上一格到這一格移動多少（畫面寬度的幾倍）、轉多少（弧度）；看不出來是 NaN。第一格是 0。 */
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly angle: Float64Array;
  /** 哪幾格是新鏡頭的第一格（影片本來就剪接過）。 */
  readonly cuts: readonly number[];
  /** 畫面的高 ÷ 寬。 */
  readonly ratio: number;
}

/** 片段前後多看幾秒：之後把片段拉長一點，多出來的地方也是穩的。 */
export const STEADY_MARGIN = 2;

/** 防手震要看素材的哪一段。duration 是影片多長。 */
export function steadySpan(clip: Pick<ClipView, "sourceStart" | "sourceDuration">, duration: number): { from: number; to: number } {
  return { from: Math.max(0, clip.sourceStart - STEADY_MARGIN), to: Math.min(duration, clip.sourceStart + clip.sourceDuration + STEADY_MARGIN) };
}

export const DEFAULT_STEADY_ZOOM = 1.1;
export const STEADY_LEVELS = [
  { value: 1.05, label: "輕（少裁一點）" },
  { value: 1.1, label: "中（建議）" },
  { value: 1.2, label: "強（裁比較多）" },
] as const;

/** 鋼條多硬（秒）：大概要這麼久，才能從直的彎成跟著鏡頭走。 */
const STIFFNESS = 0.6;
/** 四周多出來的空間，最多撥幾成給「轉正」用；其他留給上下左右。 */
const TURN_SHARE = 0.35;
/** 一直看不出鏡頭怎麼動，超過這麼久就當成沒有動（整片黑、拍到牆壁）。 */
const BLIND_SECONDS = 0.5;
/** 存檔時會四捨五入：留一點點餘地，邊緣才不會露出一絲黑線。 */
const ROUNDING = 2e-5;

/** 看不出來的幾格：用前後看得出來的推算；太久的當成沒有動。 */
function filled(values: Float64Array, times: Float64Array, from: number, to: number): Float64Array {
  const result = values.slice(from, to);
  for (let index = 0; index < result.length; index += 1) {
    if (!Number.isNaN(result[index]!)) continue;
    let end = index;
    while (end < result.length && Number.isNaN(result[end]!)) end += 1;
    const before = index > 0 ? result[index - 1]! : NaN;
    const after = end < result.length ? result[end]! : NaN;
    const blind = times[from + end - 1]! - times[from + Math.max(0, index - 1)]! > BLIND_SECONDS;
    for (let at = index; at < end; at += 1) {
      const share = (at - index + 1) / (end - index + 1);
      const guess = Number.isNaN(before) ? after : Number.isNaN(after) ? before : before + (after - before) * share;
      result[at] = blind || Number.isNaN(guess) ? 0 : guess;
    }
    index = end;
  }
  return result;
}

/**
 * 解 (P + D)·v = r。P 是對稱的五對角矩陣（一格只和前後兩格有關），所以幾千格也只要走一遍。
 * main、one、two：P 的對角線、隔一格、隔兩格；extra 是 D。
 */
function solveBanded(main: Float64Array, one: Float64Array, two: Float64Array, extra: Float64Array, r: Float64Array): Float64Array {
  const size = main.length;
  const pivot = new Float64Array(size);
  const near = new Float64Array(size);
  const far = new Float64Array(size);
  const v = new Float64Array(size);
  for (let index = 0; index < size; index += 1) {
    const a = index >= 1 ? near[index - 1]! : 0;
    const b = index >= 2 ? far[index - 2]! : 0;
    const pivotA = index >= 1 ? pivot[index - 1]! : 0;
    const pivotB = index >= 2 ? pivot[index - 2]! : 0;
    pivot[index] = main[index]! + extra[index]! - a * a * pivotA - b * b * pivotB;
    // one[i]、two[i] 是第 i 格和第 i+1、i+2 格之間的係數。
    near[index] = index + 1 < size ? (one[index]! - (index >= 1 ? far[index - 1]! * near[index - 1]! * pivotA : 0)) / pivot[index]! : 0;
    far[index] = index + 2 < size ? two[index]! / pivot[index]! : 0;
    v[index] = r[index]! - (index >= 1 ? a * v[index - 1]! : 0) - (index >= 2 ? b * v[index - 2]! : 0);
  }
  for (let index = size - 1; index >= 0; index -= 1) {
    v[index] = v[index]! / pivot[index]! - (index + 1 < size ? near[index]! * v[index + 1]! : 0) - (index + 2 < size ? far[index]! * v[index + 2]! : 0);
  }
  return v;
}

/** 內點法：一開始離管壁遠遠的，每次把容許的誤差縮小這麼多，慢慢貼上去。 */
const SHRINK = 0.2;
const ROUNDS = 40;
/** 誤差縮到管子寬度的這麼多（平方）以下就夠了。 */
const PRECISE = 1e-9;

/**
 * 管子裡最順的路：在 values ± limits 之間，走得越少、轉彎越和緩越好（速度的平方＋硬度 × 加速度的平方，總和最小）。
 * 這是有上下限的二次規劃，用內點法解：每一輪只解一次五對角方程式，幾千格也只要幾毫秒。
 */
export function smoothestInside(times: Float64Array, values: Float64Array, limits: Float64Array): Float64Array {
  const size = values.length;
  if (size < 2) return values.slice();
  // 目標函數寫成 ½·sᵀPs：每一段速度、每一個轉彎各加幾個係數進去。
  const main = new Float64Array(size);
  const one = new Float64Array(size);
  const two = new Float64Array(size);
  for (let index = 0; index + 1 < size; index += 1) {
    const slow = 1 / (times[index + 1]! - times[index]!);
    main[index]! += slow;
    main[index + 1]! += slow;
    one[index]! -= slow;
  }
  for (let index = 1; index + 1 < size; index += 1) {
    const before = 1 / (times[index]! - times[index - 1]!);
    const after = 1 / (times[index + 1]! - times[index]!);
    const middle = (times[index + 1]! - times[index - 1]!) / 2;
    const weight = (STIFFNESS * STIFFNESS) / middle;
    const [p, q, r] = [before, -(before + after), after];
    main[index - 1]! += weight * p * p;
    main[index]! += weight * q * q;
    main[index + 1]! += weight * r * r;
    one[index - 1]! += weight * p * q;
    one[index]! += weight * q * r;
    two[index - 1]! += weight * p * r;
  }

  const s = values.slice();
  const low = new Float64Array(size);
  const high = new Float64Array(size);
  let slack = 0;
  for (let index = 0; index < size; index += 1) slack += limits[index]! / size;
  // 起點在管子正中間；乘數的單位是「力」，從管子寬度的一小部分開始。
  let goal = slack * slack;
  for (let index = 0; index < size; index += 1) {
    low[index] = goal / limits[index]!;
    high[index] = goal / limits[index]!;
  }
  const extra = new Float64Array(size);
  const force = new Float64Array(size);
  for (let round = 0; round < ROUNDS; round += 1) {
    for (let index = 0; index < size; index += 1) {
      const toLow = s[index]! - values[index]! + limits[index]!;
      const toHigh = values[index]! + limits[index]! - s[index]!;
      extra[index] = low[index]! / toLow + high[index]! / toHigh;
      let pull = main[index]! * s[index]!;
      if (index >= 1) pull += one[index - 1]! * s[index - 1]!;
      if (index >= 2) pull += two[index - 2]! * s[index - 2]!;
      if (index + 1 < size) pull += one[index]! * s[index + 1]!;
      if (index + 2 < size) pull += two[index]! * s[index + 2]!;
      force[index] = goal / toLow - goal / toHigh - pull;
    }
    const step = solveBanded(main, one, two, extra, force);
    // 一步最多走到離管壁還有一點點的地方，不能穿過去。
    let stride = 1;
    for (let index = 0; index < size; index += 1) {
      const toLow = s[index]! - values[index]! + limits[index]!;
      const toHigh = values[index]! + limits[index]! - s[index]!;
      const change = step[index]!;
      if (change < 0) stride = Math.min(stride, (-0.98 * toLow) / change);
      if (change > 0) stride = Math.min(stride, (0.98 * toHigh) / change);
      const lowChange = goal / toLow - low[index]! - (low[index]! / toLow) * change;
      const highChange = goal / toHigh - high[index]! + (high[index]! / toHigh) * change;
      if (lowChange < 0) stride = Math.min(stride, (-0.98 * low[index]!) / lowChange);
      if (highChange < 0) stride = Math.min(stride, (-0.98 * high[index]!) / highChange);
    }
    let gap = 0;
    for (let index = 0; index < size; index += 1) {
      const toLow = s[index]! - values[index]! + limits[index]!;
      const toHigh = values[index]! + limits[index]! - s[index]!;
      const change = step[index]!;
      low[index]! += stride * (goal / toLow - low[index]! - (low[index]! / toLow) * change);
      high[index]! += stride * (goal / toHigh - high[index]! + (high[index]! / toHigh) * change);
      s[index]! += stride * change;
      gap += low[index]! * (s[index]! - values[index]! + limits[index]!) + high[index]! * (values[index]! + limits[index]! - s[index]!);
    }
    gap /= 2 * size;
    if (gap < PRECISE * slack * slack) break;
    goal = SHRINK * gap;
  }
  return s;
}

/** 每一個鏡頭（影片本來就剪接過的話會有好幾個）是第幾格到第幾格。 */
function shotsOf({ times, cuts }: Pick<CameraTrack, "times" | "cuts">): Array<[from: number, to: number]> {
  const starts = [0, ...cuts, times.length];
  return starts.slice(0, -1).map((from, shot) => [from, starts[shot + 1]!]);
}

/** 平均前後各這麼久（秒），剩下的就是晃動，不是故意轉鏡頭。 */
const SWAY_SECONDS = 0.5;

/** 每一格晃了多少：鏡頭離前後一秒的平均位置多遠（畫面寬度的幾倍，轉動也換算進來）。 */
export function swayOf({ times, x, y, angle, cuts }: CameraTrack): Float32Array {
  const sway = new Float32Array(times.length);
  for (const [from, to] of shotsOf({ times, cuts })) {
    const squares = new Float64Array(to - from);
    // 轉動時離中心越遠的地方動越多：用畫面中間到邊緣的一半估計。
    for (const [steps, weight] of [[x, 1], [y, 1], [angle, 0.25]] as const) {
      const moves = filled(steps, times, from, to);
      moves[0] = 0;
      const place = new Float64Array(moves.length);
      const sums = new Float64Array(moves.length + 1);
      for (let index = 0; index < moves.length; index += 1) {
        place[index] = (index ? place[index - 1]! : 0) + moves[index]!;
        sums[index + 1] = sums[index]! + place[index]!;
      }
      for (let index = 0, low = 0, high = 0; index < moves.length; index += 1) {
        // 頭尾附近前後取一樣多：只有一邊的話，平順地轉鏡頭也會被當成晃動。
        while (times[from + index]! - times[from + low]! > SWAY_SECONDS) low += 1;
        while (high + 1 < moves.length && times[from + high + 1]! - times[from + index]! <= SWAY_SECONDS) high += 1;
        const reach = Math.min(index - low, high - index);
        const away = place[index]! - (sums[index + reach + 1]! - sums[index - reach]!) / (2 * reach + 1);
        squares[index]! += (weight * away) ** 2;
      }
    }
    for (let index = 0; index < squares.length; index += 1) sway[from + index] = Math.sqrt(squares[index]!);
  }
  return sway;
}

/** 防手震的路徑：每一格往回移多少。zoom 是放大幾倍，越大越穩，邊緣裁掉越多。 */
export function steadyPath(track: CameraTrack, zoom: number): SteadyPath {
  const { times, x, y, angle, ratio } = track;
  const size = times.length;
  const path = { zoom, times, x: new Float32Array(size), y: new Float32Array(size), angle: new Float32Array(size) };
  // 放大之後看得到的範圍（一半，畫面寬度的幾倍）。
  const wide = 1 / (2 * zoom);
  const high = ratio / (2 * zoom);
  const most = TURN_SHARE * (zoom - 1) * Math.min(ratio, 1 / ratio);
  for (const [from, to] of shotsOf(track)) {
    const count = to - from;
    if (count < 2) continue;
    const clock = times.slice(from, to);
    const [stepX, stepY, turn] = [x, y, angle].map((values) => filled(values, times, from, to)) as [Float64Array, Float64Array, Float64Array];
    // 新鏡頭的第一格沒有「上一格」。
    stepX[0] = stepY[0] = turn[0] = 0;

    const turned = new Float64Array(count);
    for (let index = 1; index < count; index += 1) turned[index] = turned[index - 1]! + turn[index]!;
    const level = smoothestInside(clock, turned, new Float64Array(count).fill(most));

    const [px, py, roomX, roomY] = [new Float64Array(count), new Float64Array(count), new Float64Array(count), new Float64Array(count)];
    for (let index = 0; index < count; index += 1) {
      const fix = level[index]! - turned[index]!;
      const [cos, sin] = [Math.cos(fix), Math.sin(fix)];
      if (index > 0) {
        // 畫面轉正之後，內容移動的方向也跟著轉。
        px[index] = px[index - 1]! + cos * stepX[index]! - sin * stepY[index]!;
        py[index] = py[index - 1]! + sin * stepX[index]! + cos * stepY[index]!;
      }
      // 轉了之後，看得到的範圍的四個角離畫面邊緣還有多遠：移動不能超過這麼多，不然角落會露出黑邊。
      const slant = Math.abs(sin);
      const freeX = 0.5 - (wide * cos + high * slant);
      const freeY = ratio / 2 - (high * cos + wide * slant);
      roomX[index] = freeX - slant * freeY - ROUNDING;
      roomY[index] = freeY - slant * freeX - ROUNDING;
      path.angle[from + index] = fix;
    }
    const [sx, sy] = [smoothestInside(clock, px, roomX), smoothestInside(clock, py, roomY)];
    for (let index = 0; index < count; index += 1) {
      path.x[from + index] = sx[index]! - px[index]!;
      path.y[from + index] = sy[index]! - py[index]!;
    }
  }
  return path;
}

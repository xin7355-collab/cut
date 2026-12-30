import { fitOf, missOf, track, type Grey, type Motion, type Pairs, type Pyramid } from "./motion";

/**
 * 跟住畫面裡的一塊東西（車牌、門牌、臉）：一格一格算它跑到哪裡。純計算，Node 可測。
 *
 * 兩種方法一起用，互相補：
 * - 一格接一格：挑裡面幾十個小點，看每一點跑去哪（motion.ts 的 track），多數同意的就是整塊的移動。變形、變暗都不怕，但誤差會慢慢累積。
 * - 和記得的樣子比：把那一塊移、轉、拉寬、拉高，直到最像。不會累積誤差；被擋住的部分不算進去。
 * 被擋住、走出畫面時照鏡頭的移動推算它在哪，看到一樣的東西再接回去。
 */

/** 畫面裡的一塊：中心、大小（像素）、順時針轉了多少（弧度）。 */
export interface Patch {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
}

/** 一塊裡最多挑幾乘幾個點；再多也不會更準。 */
const ACROSS = 7;
/** 點和點至少隔幾個像素。 */
const APART = 3;
/** 紋理至少要這麼明顯才挑（灰階差的平方）。 */
const TEXTURE = 6;
/** 裡面挑不到這麼多點時，連旁邊一圈一起看：牆上的門牌、車牌旁邊的車身跟著一起動。 */
const FEW = 8;
const AROUND = 1.5;
/** 正著找、倒著找，回到原地差這麼多像素以內才算數。 */
const ROUND_TRIP = 1;
/** 差幾個像素以內算同意：先寬後嚴。 */
const LIMITS = [3, 1.5, 1];

/** 裡面看得出有沒有移動的點（角落、文字的筆畫）。 */
function pointsIn({ width, height, pixels }: Grey, patch: Patch, share: number): Float64Array {
  const [wide, high] = [patch.width * share, patch.height * share];
  const columns = Math.max(1, Math.min(ACROSS, Math.floor(wide / APART)));
  const rows = Math.max(1, Math.min(ACROSS, Math.floor(high / APART)));
  const [cos, sin] = [Math.cos(patch.angle), Math.sin(patch.angle)];
  const found: number[] = [];
  const step = Math.max(1, Math.floor(Math.min(wide / columns, high / rows) / 4));
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      let best = TEXTURE;
      let [bestX, bestY] = [-1, -1];
      for (let v = ((row / rows) - 0.5) * high; v < (((row + 1) / rows) - 0.5) * high; v += step) {
        for (let u = ((column / columns) - 0.5) * wide; u < (((column + 1) / columns) - 0.5) * wide; u += step) {
          const x = Math.round(patch.x + u * cos - v * sin);
          const y = Math.round(patch.y + u * sin + v * cos);
          if (x < 3 || y < 3 || x >= width - 3 || y >= height - 3) continue;
          let [xx, xy, yy] = [0, 0, 0];
          for (let dy = -2; dy <= 2; dy += 1) {
            for (let dx = -2, at = (y + dy) * width + x - 2; dx <= 2; dx += 1, at += 1) {
              const gx = pixels[at + 1]! - pixels[at - 1]!;
              const gy = pixels[at + width]! - pixels[at - width]!;
              xx += gx * gx;
              xy += gx * gy;
              yy += gy * gy;
            }
          }
          const weak = ((xx + yy) / 2 - Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy)) / 100;
          if (weak > best) [best, bestX, bestY] = [weak, x, y];
        }
      }
      if (bestX >= 0) found.push(bestX, bestY);
    }
  }
  return Float64Array.from(found);
}

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;

interface Moved {
  patch: Patch;
  /** 有幾成的點同意（0～1）。 */
  agreed: number;
}

/** 從上一格的 patch 出發，照裡面每一點的移動算這一格在哪。guess：猜它大概移動了多少（像素）。 */
function flow(before: Pyramid, after: Pyramid, patch: Patch, points: Float64Array, guess: { x: number; y: number }, top: number): Moved | null {
  const asked = points.length / 2;
  const pairs: Pairs = { count: 0, from: new Float64Array(points.length), to: new Float64Array(points.length), weight: new Float64Array(asked).fill(1) };
  const place = new Float64Array(2);
  const share = 2 ** -top;
  const there = { x: guess.x * share, y: guess.y * share };
  for (let index = 0; index < points.length; index += 2) {
    const [x, y] = [points[index]!, points[index + 1]!];
    if (!track(before, after, there, x, y, place, top)) continue;
    const [nx, ny] = place as unknown as [number, number];
    if (!track(after, before, { x: (x - nx) * share, y: (y - ny) * share }, nx, ny, place, top) || Math.hypot(place[0]! - x, place[1]! - y) > ROUND_TRIP) continue;
    pairs.from[2 * pairs.count] = x - patch.x;
    pairs.from[2 * pairs.count + 1] = y - patch.y;
    pairs.to[2 * pairs.count] = nx - patch.x;
    pairs.to[2 * pairs.count + 1] = ny - patch.y;
    pairs.count += 1;
  }
  if (pairs.count < 3) return null;
  const list = Array.from({ length: pairs.count }, (_, index) => index);
  let fit = {
    c: 1, s: 0,
    x: median(list.map((index) => pairs.to[2 * index]! - pairs.from[2 * index]!)),
    y: median(list.map((index) => pairs.to[2 * index + 1]! - pairs.from[2 * index + 1]!)),
  };
  let agreed = 0;
  for (const limit of LIMITS) {
    const close = new Set(list.filter((index) => missOf(pairs, fit, index) < limit * limit));
    agreed = close.size / asked;
    if (close.size < 3) return null;
    // 點太少的時候，轉動、放大是湊出來的：只相信移動。
    const better = close.size >= 6 ? fitOf(pairs, (index) => close.has(index)) : null;
    if (better && Math.abs(Math.hypot(better.c, better.s) - 1) < 0.2 && Math.abs(Math.atan2(better.s, better.c)) < 0.2) fit = better;
  }
  const scale = Math.hypot(fit.c, fit.s);
  return { patch: { x: patch.x + fit.x, y: patch.y + fit.y, width: patch.width * scale, height: patch.height * scale, angle: patch.angle + Math.atan2(fit.s, fit.c) }, agreed };
}

/** 有幾成的點同意才算跟得住；這麼多就不用再找別的可能。 */
const AGREED = 0.4;
const CERTAIN = 0.7;

/** 上一格的 patch 這一格跑到哪裡，只看這兩格；看不出來是 null。speed：上一次移動了多少（像素），猜它繼續這樣動。 */
export function glide(before: Pyramid, after: Pyramid, patch: Patch, speed: { x: number; y: number }): Patch | null {
  let points = pointsIn(before[0]!, patch, 1);
  if (points.length < 2 * FEW) points = pointsIn(before[0]!, patch, AROUND);
  // 從多小的圖開始找：小方塊不能比這一塊大，不然看到的都是背景。
  const own = Math.max(0, Math.min(before.length - 1, Math.floor(Math.log2(Math.min(patch.width, patch.height) / 11))));
  let moved = flow(before, after, patch, points, speed, own);
  if (!moved || moved.agreed < CERTAIN) {
    const wide = flow(before, after, patch, points, { x: 0, y: 0 }, before.length - 1);
    if (wide && wide.agreed > (moved?.agreed ?? 0)) moved = wide;
  }
  return moved && moved.agreed >= AGREED ? moved.patch : null;
}

/** 記得的樣子：把那一塊取成最長邊這麼多點。 */
const LOOK = 28;
const LOOK_LEAST = 7;
/** 要算的有幾個：往右移、往下移、變寬、變高、轉，加上變亮、對比。變寬、變高分開：斜著看的車牌只有寬度變窄。 */
const UNKNOWNS = 7;

interface Look {
  readonly columns: number;
  readonly rows: number;
  /** 每一點的亮度，平均 0、標準差 1：明暗不同也認得出來。 */
  readonly values: Float64Array;
  /** 上面每一個未知數動一點點，每一點會差多少（一點接一點，一點 UNKNOWNS 個）。 */
  readonly slopes: Float64Array;
  /** 粗的樣子，跟丟時先用它比。 */
  readonly rough: { readonly columns: number; readonly rows: number; readonly values: Float64Array };
}

/** 從最適合的那一層取樣：一點大約對到一個像素，縮小時才不會漏掉中間的。大半在畫面外是 false。 */
function sample(pyramid: Pyramid, patch: Patch, columns: number, rows: number, into: Float64Array): boolean {
  const step = Math.min(patch.width / columns, patch.height / rows);
  const level = Math.max(0, Math.min(pyramid.length - 1, Math.round(Math.log2(step))));
  const { width, height, pixels } = pyramid[level]!;
  const share = 2 ** -level;
  const [cos, sin] = [Math.cos(patch.angle) * share, Math.sin(patch.angle) * share];
  const [cx, cy] = [(patch.x + 0.5) * share - 0.5, (patch.y + 0.5) * share - 0.5];
  let outside = 0;
  for (let row = 0, index = 0; row < rows; row += 1) {
    const v = ((row + 0.5) / rows - 0.5) * patch.height;
    for (let column = 0; column < columns; column += 1, index += 1) {
      const u = ((column + 0.5) / columns - 0.5) * patch.width;
      const x = cx + u * cos - v * sin;
      const y = cy + u * sin + v * cos;
      if (!(x >= 0 && y >= 0 && x < width - 1 && y < height - 1)) {
        outside += 1;
        into[index] = NaN;
        continue;
      }
      const [left, top] = [Math.floor(x), Math.floor(y)];
      const [fx, fy] = [x - left, y - top];
      const at = top * width + left;
      into[index] = (1 - fy) * ((1 - fx) * pixels[at]! + fx * pixels[at + 1]!) + fy * ((1 - fx) * pixels[at + width]! + fx * pixels[at + width + 1]!);
    }
  }
  return outside <= (columns * rows) / 2;
}

/** 兩份樣子有多像（−1～1），只看兩邊都在畫面裡的點。 */
function correlation(a: Float64Array, b: Float64Array): number {
  let [count, sumA, sumB, sumAA, sumBB, sumAB] = [0, 0, 0, 0, 0, 0];
  for (let index = 0; index < a.length; index += 1) {
    const [one, two] = [a[index]!, b[index]!];
    if (Number.isNaN(one) || Number.isNaN(two)) continue;
    count += 1;
    sumA += one;
    sumB += two;
    sumAA += one * one;
    sumBB += two * two;
    sumAB += one * two;
  }
  const spread = (sumAA - (sumA * sumA) / count) * (sumBB - (sumB * sumB) / count);
  return spread > 0 ? (sumAB - (sumA * sumB) / count) / Math.sqrt(spread) : -1;
}

/** 對比至少要這麼大（灰階），一片平的沒有東西可以認。 */
const PLAIN = 3;

/** 記下這一塊現在的樣子；一片平的、有一部分在畫面外的不記（null）。 */
function lookOf(pyramid: Pyramid, patch: Patch): Look | null {
  const long = Math.max(patch.width, patch.height);
  const columns = Math.max(LOOK_LEAST, Math.round((LOOK * patch.width) / long));
  const rows = Math.max(LOOK_LEAST, Math.round((LOOK * patch.height) / long));
  const values = new Float64Array(columns * rows);
  sample(pyramid, patch, columns, rows, values);
  let [mean, power] = [0, 0];
  for (const value of values) mean += value / values.length;
  for (const value of values) power += (value - mean) ** 2 / values.length;
  const contrast = Math.sqrt(power);
  if (!(contrast >= PLAIN)) return null;
  for (let index = 0; index < values.length; index += 1) values[index] = (values[index]! - mean) / contrast;
  const slopes = new Float64Array(values.length * UNKNOWNS);
  for (let row = 0, index = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1, index += 1) {
      const [left, right] = [Math.max(0, column - 1), Math.min(columns - 1, column + 1)];
      const [top, bottom] = [Math.max(0, row - 1), Math.min(rows - 1, row + 1)];
      const gx = (values[row * columns + right]! - values[row * columns + left]!) / (right - left);
      const gy = (values[bottom * columns + column]! - values[top * columns + column]!) / (bottom - top);
      // 位置用「一點」當單位：放大、轉動時離中心越遠移得越多。
      const [u, v] = [column - (columns - 1) / 2, row - (rows - 1) / 2];
      slopes.set([gx, gy, gx * u, gy * v, gy * u - gx * v, values[index]!, 1], index * UNKNOWNS);
    }
  }
  const rough = { columns: Math.max(3, Math.round((ROUGH * patch.width) / long)), rows: Math.max(3, Math.round((ROUGH * patch.height) / long)) };
  const coarse = new Float64Array(rough.columns * rough.rows);
  sample(pyramid, patch, rough.columns, rough.rows, coarse);
  return { columns, rows, values, slopes, rough: { ...rough, values: coarse } };
}

/** 解 UNKNOWNS 條方程式（對稱的）；解不出來是 false。答案寫在 right。 */
function solve(matrix: Float64Array, right: Float64Array): boolean {
  const size = UNKNOWNS;
  for (let pivot = 0; pivot < size; pivot += 1) {
    const lead = matrix[pivot * size + pivot]!;
    if (!(lead > 1e-9)) return false;
    for (let row = pivot + 1; row < size; row += 1) {
      const factor = matrix[row * size + pivot]! / lead;
      if (!factor) continue;
      for (let column = pivot; column < size; column += 1) matrix[row * size + column] = matrix[row * size + column]! - factor * matrix[pivot * size + column]!;
      right[row] = right[row]! - factor * right[pivot]!;
    }
  }
  for (let row = size - 1; row >= 0; row -= 1) {
    let value = right[row]!;
    for (let column = row + 1; column < size; column += 1) value -= matrix[row * size + column]! * right[column]!;
    right[row] = value / matrix[row * size + row]!;
  }
  return true;
}

interface Match {
  patch: Patch;
  /** 看得到幾成（0～1）：差太多的點當作被別的東西擋住。 */
  shown: number;
  /** 看得到的部分有多像（−1～1）。 */
  alike: number;
}

const FITTING_STEPS = 12;
/** 差多少算被擋住：一般誤差的幾倍；一般誤差至少當作這麼大（標準差的倍數），不然太像的時候雜訊也被當成擋住。 */
const COVERED = 3;
const LEAST_ERROR = 0.15;

/** 從 patch 附近開始，移、轉、拉寬、拉高到和記得的樣子最像。差太多的點不算（被手、路人擋住的那一塊）。 */
function align(look: Look, pyramid: Pyramid, patch: Patch): Match | null {
  const { columns, rows, values, slopes } = look;
  const count = values.length;
  const now = new Float64Array(count);
  const errors = new Float64Array(count);
  const weights = new Float64Array(count).fill(1);
  const matrix = new Float64Array(UNKNOWNS * UNKNOWNS);
  const right = new Float64Array(UNKNOWNS);
  let { x, y, width, height, angle } = patch;
  let best: Match | null = null;
  let quality = -1;
  for (let step = 0; step <= FITTING_STEPS; step += 1) {
    if (!sample(pyramid, { x, y, width, height, angle }, columns, rows, now)) break;
    // 現在的亮度 ＝ 記得的 × gain ＋ bias：只看沒被擋住的點，重複兩次讓擋住的部分退出去。
    let [shown, alike] = [0, 0];
    let [gain, bias] = [0, 0];
    for (let pass = 0; pass < 2; pass += 1) {
      let [total, sumT, sumI, sumTT, sumII, sumTI] = [0, 0, 0, 0, 0, 0];
      for (let index = 0; index < count; index += 1) {
        const [weight, level] = [weights[index]!, now[index]!];
        if (!weight || Number.isNaN(level)) continue;
        const value = values[index]!;
        total += weight;
        sumT += weight * value;
        sumI += weight * level;
        sumTT += weight * value * value;
        sumII += weight * level * level;
        sumTI += weight * value * level;
      }
      const spreadT = sumTT - (sumT * sumT) / total;
      const spreadI = sumII - (sumI * sumI) / total;
      const both = sumTI - (sumT * sumI) / total;
      if (!(spreadT > 0 && spreadI > 0)) return best;
      gain = both / spreadT;
      bias = (sumI - gain * sumT) / total;
      alike = both / Math.sqrt(spreadT * spreadI);
      if (gain <= 0) return best;
      const sizes: number[] = [];
      for (let index = 0; index < count; index += 1) {
        errors[index] = (now[index]! - bias) / gain - values[index]!;
        if (!Number.isNaN(errors[index]!)) sizes.push(Math.abs(errors[index]!));
      }
      const usual = Math.max(LEAST_ERROR, 1.4826 * median(sizes));
      shown = 0;
      for (let index = 0; index < count; index += 1) {
        const off = Math.abs(errors[index]!) / (COVERED * usual);
        weights[index] = off < 1 ? (1 - off * off) ** 2 : 0;
        if (off < 1) shown += 1 / count;
      }
    }
    if (alike * shown > quality) {
      quality = alike * shown;
      best = { patch: { x, y, width, height, angle }, shown, alike };
    }
    matrix.fill(0);
    right.fill(0);
    for (let index = 0; index < count; index += 1) {
      const weight = weights[index]!;
      if (!weight) continue;
      const at = index * UNKNOWNS;
      for (let row = 0; row < UNKNOWNS; row += 1) {
        const part = weight * slopes[at + row]!;
        right[row] = right[row]! + part * errors[index]!;
        for (let column = row; column < UNKNOWNS; column += 1) matrix[row * UNKNOWNS + column] = matrix[row * UNKNOWNS + column]! + part * slopes[at + column]!;
      }
    }
    for (let row = 1; row < UNKNOWNS; row += 1) for (let column = 0; column < row; column += 1) matrix[row * UNKNOWNS + column] = matrix[column * UNKNOWNS + row]!;
    if (!solve(matrix, right)) break;
    const [dx, dy, wider, taller, turn] = right as unknown as [number, number, number, number, number];
    // 一次最多修一小步：太大的多半是湊巧。
    const limit = (value: number, most: number) => Math.max(-most, Math.min(most, value));
    const [mx, my] = [(limit(dx, 3) * width) / columns, (limit(dy, 3) * height) / rows];
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    x -= mx * cos - my * sin;
    y -= mx * sin + my * cos;
    width *= 1 - limit(wider, 0.1);
    height *= 1 - limit(taller, 0.1);
    angle -= limit(turn, 0.1);
    if (Math.hypot(dx, dy) < 0.02 && Math.abs(wider) + Math.abs(taller) + Math.abs(turn) < 1e-3) break;
  }
  return best;
}

/** 照鏡頭的移動，這一塊會跑到哪裡。 */
export function carried(patch: Patch, camera: Motion, { width, height }: { width: number; height: number }): Patch {
  const [mx, my] = [(width - 1) / 2, (height - 1) / 2];
  const [cos, sin] = [Math.cos(camera.angle) * camera.scale, Math.sin(camera.angle) * camera.scale];
  const [px, py] = [patch.x - mx, patch.y - my];
  return {
    x: mx + px * cos - py * sin + camera.x * width, y: my + px * sin + py * cos + camera.y * width,
    width: patch.width * camera.scale, height: patch.height * camera.scale, angle: patch.angle + camera.angle,
  };
}

/** 看得到的部分要這麼像、至少看得到這麼多，才照記得的樣子修正。 */
const ALIKE = 0.85;
const SHOWN = 0.5;
/** 修正不能超過這一塊的幾成：再遠就是認到旁邊長得像的東西。 */
const NEARBY = 0.35;
/** 一格之間最多變大、變窄、轉這麼多（倍數的對數、弧度），長寬比最多變成一開始的兩倍：超過的是湊出來的。 */
const STRETCH = 0.08;
const SKEW = Math.LN2;
/** 跟丟之後要看得到這麼多、變形不超過這麼多才算找到：找的地方多，湊巧像的也多。 */
const FOUND_SHOWN = 0.85;
const FOUND_STRETCH = 0.3;
/** 往回看幾格找「最後一次確定的位置」。 */
const REMEMBER = 20;
/** 它自己的移動（扣掉鏡頭的，例如開走的車）：每一格只學這麼多，看不到之後慢慢當作停下來。 */
const LEARN = 0.2;
const SLOW_DOWN = 0.98;
/** 跟丟時每一邊隔幾成找一次；先用粗的樣子比一次，最像的這麼多個才仔細對。每個都仔細對的話，一格要十倍久。 */
const SEARCH_STEP = 0.25;
const CANDIDATES = 10;
/** 粗的樣子：最長邊幾點。 */
const ROUGH = 12;

export interface Step {
  patch: Patch;
  /** 有沒有把握：被擋住、走出畫面時是照鏡頭的移動猜的。 */
  sure: boolean;
}

/** 從 from 變成 to 合不合理：一格之間不會突然變形。ratio 是一開始的長寬比。 */
function plausible(from: Patch, to: Patch, ratio: number, stretch: number): boolean {
  return Math.abs(Math.log(to.width / from.width)) < stretch && Math.abs(Math.log(to.height / from.height)) < stretch
    && Math.abs(to.angle - from.angle) < stretch && Math.abs(Math.log(to.width / to.height / ratio)) < SKEW;
}

/** 跟住一塊東西：每給一格，說它跑到哪裡。 */
export class SpotFollower {
  private readonly first: Look | null;
  private recent: Look | null;
  private speed = { x: 0, y: 0 };
  /** 它自己一格移動多少（扣掉鏡頭的移動），只在確定的時候學。 */
  private own = { x: 0, y: 0 };
  /** 連續幾格沒把握。 */
  private lost = 0;
  /** 最後一次確定（和記得的樣子很像）的位置，照鏡頭和它自己的移動推到現在；太久以前的不算。 */
  private anchor: { patch: Patch; age: number } | null;
  private readonly ratio: number;

  constructor(picture: Pyramid, private patch: Patch) {
    this.ratio = patch.width / patch.height;
    this.first = lookOf(picture, patch);
    this.recent = this.first;
    this.anchor = { patch, age: 0 };
  }

  /** camera：這兩格之間鏡頭怎麼動（motionBetween）；看不出來是 null。 */
  step(before: Pyramid, after: Pyramid, camera: Motion | null): Step {
    const still = (patch: Patch) => (camera ? carried(patch, camera, before[0]!) : patch);
    const guess = (patch: Patch) => {
      const { x, y, ...rest } = still(patch);
      return { x: x + this.own.x, y: y + this.own.y, ...rest };
    };
    if (this.anchor) this.anchor = this.anchor.age >= REMEMBER || !camera ? null : { patch: guess(this.anchor.patch), age: this.anchor.age + 1 };
    const found = this.lost ? this.search(after, guess(this.patch)) : this.follow(before, after);
    if (found) {
      const [from, waiting] = [still(this.patch), this.lost > 0];
      this.speed = waiting ? { x: 0, y: 0 } : { x: found.x - this.patch.x, y: found.y - this.patch.y };
      if (!waiting && camera && this.anchor?.age === 0) this.own = { x: this.own.x + LEARN * (found.x - from.x - this.own.x), y: this.own.y + LEARN * (found.y - from.y - this.own.y) };
      this.patch = found;
      this.lost = 0;
    } else {
      // 剛跟丟：最後幾格多半已經被擋住的東西帶歪了，回到最後一次確定的地方重新推算。
      this.patch = this.lost || !this.anchor ? guess(this.patch) : this.anchor.patch;
      this.own = { x: this.own.x * SLOW_DOWN, y: this.own.y * SLOW_DOWN };
      this.lost += 1;
    }
    return { patch: this.patch, sure: found !== null };
  }

  private follow(before: Pyramid, after: Pyramid): Patch | null {
    const { patch, speed } = this;
    const moved = glide(before, after, patch, speed);
    const guess = moved ?? { ...patch, x: patch.x + speed.x, y: patch.y + speed.y };
    for (const look of this.first === this.recent ? [this.first] : [this.first, this.recent]) {
      const match = look && align(look, after, guess);
      if (!match || match.alike < ALIKE || match.shown < SHOWN || !plausible(guess, match.patch, this.ratio, STRETCH) || Math.hypot(match.patch.x - guess.x, match.patch.y - guess.y) > NEARBY * Math.max(guess.width, guess.height)) continue;
      if (look === this.first) {
        this.recent = this.first;
        if (match.shown > 0.8) this.anchor = { patch: match.patch, age: 0 };
      }
      return match.patch;
    }
    if (moved) this.recent = lookOf(after, moved) ?? this.recent;
    return moved;
  }

  /** 跟丟的時候：在推算的位置附近找一樣的東西。 */
  private search(after: Pyramid, patch: Patch): Patch | null {
    let best: Match | null = null;
    const reach = Math.min(1.5, 0.5 + this.lost * 0.02);
    for (const look of new Set([this.first, this.recent])) {
      if (!look) continue;
      const { columns, rows, values } = look.rough;
      const now = new Float64Array(values.length);
      const places: { near: Patch; score: number }[] = [];
      for (let dy = -reach; dy <= reach + 1e-9; dy += SEARCH_STEP) {
        for (let dx = -reach; dx <= reach + 1e-9; dx += SEARCH_STEP) {
          const near = { ...patch, x: patch.x + dx * patch.width, y: patch.y + dy * patch.height };
          if (sample(after, near, columns, rows, now)) places.push({ near, score: correlation(values, now) });
        }
      }
      for (const { near } of places.sort((a, b) => b.score - a.score).slice(0, CANDIDATES)) {
        const match = align(look, after, near);
        if (match && match.shown > FOUND_SHOWN && plausible(patch, match.patch, this.ratio, FOUND_STRETCH) && match.alike * match.shown > (best ? best.alike * best.shown : 0)) best = match;
      }
    }
    return best && best.alike >= ALIKE ? best.patch : null;
  }
}

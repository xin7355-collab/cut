/**
 * 兩格畫面之間，鏡頭動了多少（防手震、找晃動的片段用）。純計算，Node 可測。
 *
 * 做法是電腦視覺的教科書方法：在上一格挑一些「看得出有沒有移動」的小方塊（角落、紋理），到下一格附近找它們跑去哪
 * （Lucas–Kanade 光流，從縮小的圖找到放大的圖），再從這些移動裡找出最多小方塊同意的那一個「整張畫面的移動」：
 * 走動的人、車子是少數，會被當成不合群的丟掉，剩下的就是鏡頭自己的移動。
 */

/** 一張小灰階圖，一個位元組一個像素。 */
export interface Grey {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}

/** 同一格由大到小的好幾張（每張是前一張的一半）：先在小圖找個大概，再到大圖找準。 */
export type Pyramid = readonly Grey[];

/** 上一格的內容到這一格移到哪裡：先繞畫面中心轉、縮放，再移動。畫面往右、往下、順時針是正的。 */
export interface Motion {
  /** 移動了畫面寬度的幾倍（上下也是用寬度算）。 */
  readonly x: number;
  readonly y: number;
  /** 轉了多少（弧度）。 */
  readonly angle: number;
  /** 變大幾倍。 */
  readonly scale: number;
  /** 有幾成的小方塊同意（0～1）：越低越可能是認錯。 */
  readonly agreed: number;
}

/** 分析用的圖縮到長邊這麼多像素：再大不會更準（小方塊的位置本來就算得到像素的幾十分之一），只會更慢。 */
export const MOTION_SIZE = 320;

/** 最小的那張圖短邊至少要這麼多像素，不然小方塊放不下。 */
const SMALLEST = 20;

/** 把畫面切成一格一格，每格最多挑一個小方塊：不會全部擠在花紋最多的那一角。 */
const CELL = 20;
/** 小方塊的半徑（像素）。 */
const REACH = 5;
const SIDE = 2 * REACH + 1;
const AREA = SIDE * SIDE;
/** 小方塊的紋理至少要這麼明顯（灰階差的平方）：一片白牆看不出有沒有動。 */
const TEXTURE = 12;
/** 每一層最多修正幾次、移動小於多少像素就算找到了。 */
const STEPS = 8;
const SETTLED = 0.02;
/** 找到的位置和原來的小方塊，平均每個像素差這麼多以上就是認錯了（灰階 0～255）。 */
const MISMATCH = 14;

/** 找「最多小方塊同意的移動」時試幾次；同一組資料每次結果都一樣。 */
const TRIALS = 200;
/** 差幾個像素以內算同意：先寬後嚴。 */
const LOOSE = 1.5;
const STRICT = 0.6;
/** 至少要這麼多（而且佔全部的這麼多）小方塊同意，才相信找到的是鏡頭的移動。 */
const ENOUGH = 8;
const ENOUGH_SHARE = 0.25;
/** 兩格之間不可能縮放、旋轉這麼多：超過的是湊巧湊出來的。 */
const MOST_SCALE = 1.25;
const MOST_ANGLE = 0.3;

/** 畫布讀出來的 RGBA 換成灰階。 */
export function greyOf(rgba: Uint8ClampedArray, width: number, height: number): Grey {
  const pixels = new Uint8Array(width * height);
  for (let index = 0, at = 0; index < pixels.length; index += 1, at += 4) {
    pixels[index] = (rgba[at]! * 77 + rgba[at + 1]! * 150 + rgba[at + 2]! * 29) >> 8;
  }
  return { width, height, pixels };
}

function half({ width, height, pixels }: Grey): Grey {
  const wide = width >> 1;
  const high = height >> 1;
  const small = new Uint8Array(wide * high);
  for (let y = 0; y < high; y += 1) {
    let from = 2 * y * width;
    for (let x = 0; x < wide; x += 1, from += 2) {
      small[y * wide + x] = (pixels[from]! + pixels[from + 1]! + pixels[from + width]! + pixels[from + width + 1]! + 2) >> 2;
    }
  }
  return { width: wide, height: high, pixels: small };
}

export function pyramidOf(grey: Grey): Pyramid {
  const levels = [grey];
  while (Math.min(levels.at(-1)!.width, levels.at(-1)!.height) >= 2 * SMALLEST) levels.push(half(levels.at(-1)!));
  return levels;
}

/** 每一格挑紋理最明顯的地方：上下左右都有變化（角落）才行，一條直線看不出沿著線的移動。 */
function corners({ width, height, pixels }: Grey, cell: number): Float32Array {
  const found: number[] = [];
  const radius = 2;
  const margin = radius + 1;
  for (let top = margin; top + cell <= height - margin; top += cell) {
    for (let left = margin; left + cell <= width - margin; left += cell) {
      let best = TEXTURE;
      let bestX = -1;
      let bestY = -1;
      for (let y = top; y < top + cell; y += 2) {
        for (let x = left; x < left + cell; x += 2) {
          let xx = 0;
          let xy = 0;
          let yy = 0;
          for (let dy = -radius; dy <= radius; dy += 1) {
            for (let dx = -radius, at = (y + dy) * width + x - radius; dx <= radius; dx += 1, at += 1) {
              const gx = pixels[at + 1]! - pixels[at - 1]!;
              const gy = pixels[at + width]! - pixels[at - width]!;
              xx += gx * gx;
              xy += gx * gy;
              yy += gy * gy;
            }
          }
          // 兩個方向裡變化比較小的那個（結構張量的小特徵值），平均到每個像素；梯度是隔兩格相減，所以除以 4。
          const weak = ((xx + yy) / 2 - Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy)) / (4 * (2 * radius + 1) ** 2);
          if (weak > best) {
            best = weak;
            bestX = x;
            bestY = y;
          }
        }
      }
      if (bestX >= 0) found.push(bestX, bestY);
    }
  }
  return Float32Array.from(found);
}

const patch = new Float32Array(AREA);
const slopeX = new Float32Array(AREA);
const slopeY = new Float32Array(AREA);

/** 小方塊（中心在 x、y）的每個像素；位置不是整數時取四個鄰居的平均。超出圖外是 false。 */
function readPatch({ width, height, pixels }: Grey, x: number, y: number, into: Float32Array): boolean {
  const left = Math.floor(x - REACH);
  const top = Math.floor(y - REACH);
  if (left < 0 || top < 0 || left + SIDE >= width || top + SIDE >= height) return false;
  const fx = x - REACH - left;
  const fy = y - REACH - top;
  const a = (1 - fx) * (1 - fy);
  const b = fx * (1 - fy);
  const c = (1 - fx) * fy;
  const d = fx * fy;
  for (let row = 0, index = 0; row < SIDE; row += 1) {
    let at = (top + row) * width + left;
    for (let column = 0; column < SIDE; column += 1, index += 1, at += 1) {
      into[index] = a * pixels[at]! + b * pixels[at + 1]! + c * pixels[at + width]! + d * pixels[at + width + 1]!;
    }
  }
  return true;
}

/** 整張比對時，最多找多遠（最小那張圖的幾成）；兩張至少要重疊這麼多才算數。 */
const FARTHEST = 0.4;

/**
 * 整張圖大概移動了多少（最小那張圖的像素）：每一種移動都試，看哪一種疊起來差最少。
 * 只有最小的圖（幾十個像素寬）才試得起。猛甩鏡頭時，一格就移動畫面的一成，又糊成一片：小方塊自己找不到那麼遠。
 */
function roughShift(before: Grey, after: Grey): { x: number; y: number } {
  const { width, height } = before;
  const [mostX, mostY] = [Math.floor(width * FARTHEST), Math.floor(height * FARTHEST)];
  let best = Infinity;
  let shift = { x: 0, y: 0 };
  for (let dy = -mostY; dy <= mostY; dy += 1) {
    for (let dx = -mostX; dx <= mostX; dx += 1) {
      const [left, right] = [Math.max(0, -dx), Math.min(width, width - dx)];
      const [top, bottom] = [Math.max(0, -dy), Math.min(height, height - dy)];
      const area = (right - left) * (bottom - top);
      let bias = 0;
      for (let y = top; y < bottom; y += 1) {
        for (let x = left, a = y * width + left, b = (y + dy) * width + left + dx; x < right; x += 1, a += 1, b += 1) bias += after.pixels[b]! - before.pixels[a]!;
      }
      bias /= area;
      let total = 0;
      for (let y = top; y < bottom; y += 1) {
        for (let x = left, a = y * width + left, b = (y + dy) * width + left + dx; x < right; x += 1, a += 1, b += 1) total += Math.abs(after.pixels[b]! - before.pixels[a]! - bias);
      }
      // 移得越遠重疊越少、越容易湊巧很像：差不多時選近的。
      const miss = (total / area) * (1 + 0.5 * Math.hypot(dx / width, dy / height));
      if (miss < best) {
        best = miss;
        shift = { x: dx, y: dy };
      }
    }
  }
  return shift;
}

const moved = new Float32Array(AREA);

/**
 * 上一格在 (x, y) 的小方塊，這一格跑到哪裡（位置寫進 out）；找不到、認錯了是 false。
 * 從 top 這一層（平常是最小的圖）、大概的移動 rough（這一層的像素）開始，一層一層修準。
 */
export function track(before: Pyramid, after: Pyramid, rough: { x: number; y: number }, x: number, y: number, out: Float64Array, top = before.length - 1): boolean {
  // 每往大一層先乘 2，所以從一半開始。
  let shiftX = rough.x / 2;
  let shiftY = rough.y / 2;
  for (let level = top; level >= 0; level -= 1) {
    const share = 1 / 2 ** level;
    // 縮小一半時，第 0、1 個像素變成第 0 個：中心的位置差半個像素。
    const px = (x + 0.5) * share - 0.5;
    const py = (y + 0.5) * share - 0.5;
    shiftX *= 2;
    shiftY *= 2;
    const from = before[level]!;
    if (!readPatch(from, px, py, patch)) continue;
    let xx = 0;
    let xy = 0;
    let yy = 0;
    // 左右、上下的斜率直接從小方塊自己算；最外圈用單邊的差。
    for (let row = 0, index = 0; row < SIDE; row += 1) {
      for (let column = 0; column < SIDE; column += 1, index += 1) {
        const gx = column === 0 ? patch[index + 1]! - patch[index]! : column === SIDE - 1 ? patch[index]! - patch[index - 1]! : (patch[index + 1]! - patch[index - 1]!) / 2;
        const gy = row === 0 ? patch[index + SIDE]! - patch[index]! : row === SIDE - 1 ? patch[index]! - patch[index - SIDE]! : (patch[index + SIDE]! - patch[index - SIDE]!) / 2;
        slopeX[index] = gx;
        slopeY[index] = gy;
        xx += gx * gx;
        xy += gx * gy;
        yy += gy * gy;
      }
    }
    const determinant = xx * yy - xy * xy;
    // 這一層糊到看不出紋理：先用上一層的結果。
    if (determinant < 1e-3 * (xx + yy) ** 2 || xx + yy < AREA) continue;
    let mismatch = Infinity;
    let inside = true;
    for (let step = 0; step < STEPS; step += 1) {
      if (!readPatch(after[level]!, px + shiftX, py + shiftY, moved)) {
        inside = false;
        break;
      }
      // 整體變亮、變暗（自動曝光）不是移動：先扣掉平均。
      let bias = 0;
      for (let index = 0; index < AREA; index += 1) bias += moved[index]! - patch[index]!;
      bias /= AREA;
      let ex = 0;
      let ey = 0;
      mismatch = 0;
      for (let index = 0; index < AREA; index += 1) {
        const error = moved[index]! - patch[index]! - bias;
        ex += error * slopeX[index]!;
        ey += error * slopeY[index]!;
        mismatch += error < 0 ? -error : error;
      }
      mismatch /= AREA;
      const stepX = (xy * ey - yy * ex) / determinant;
      const stepY = (xy * ex - xx * ey) / determinant;
      shiftX += stepX;
      shiftY += stepY;
      if (stepX * stepX + stepY * stepY < SETTLED * SETTLED) break;
    }
    if (level === 0 && (!inside || mismatch > MISMATCH)) return false;
  }
  out[0] = x + shiftX;
  out[1] = y + shiftY;
  return true;
}

export interface Fit {
  /** 縮放 × cos、縮放 × sin、位移（像素）。 */
  c: number;
  s: number;
  x: number;
  y: number;
}

/** 一對一對的點：from 移到 to（以畫面中心為原點，像素）；weight 是這一點說話的份量。 */
export interface Pairs {
  count: number;
  from: Float64Array;
  to: Float64Array;
  weight: Float64Array;
}

/** 選中的點最合的「轉、縮放、移動」（最小平方）。 */
export function fitOf({ count, from, to }: Pairs, chosen: (index: number) => boolean): Fit | null {
  let total = 0;
  let [ax, ay, bx, by] = [0, 0, 0, 0];
  for (let index = 0; index < count; index += 1) {
    if (!chosen(index)) continue;
    total += 1;
    ax += from[2 * index]!;
    ay += from[2 * index + 1]!;
    bx += to[2 * index]!;
    by += to[2 * index + 1]!;
  }
  if (total < 2) return null;
  ax /= total;
  ay /= total;
  bx /= total;
  by /= total;
  let [spread, dot, cross] = [0, 0, 0];
  for (let index = 0; index < count; index += 1) {
    if (!chosen(index)) continue;
    const px = from[2 * index]! - ax;
    const py = from[2 * index + 1]! - ay;
    const qx = to[2 * index]! - bx;
    const qy = to[2 * index + 1]! - by;
    spread += px * px + py * py;
    dot += px * qx + py * qy;
    cross += px * qy - py * qx;
  }
  if (spread < 1) return null;
  const c = dot / spread;
  const s = cross / spread;
  return { c, s, x: bx - c * ax + s * ay, y: by - s * ax - c * ay };
}

function likely({ c, s }: Fit): boolean {
  const scale = Math.hypot(c, s);
  return scale < MOST_SCALE && scale > 1 / MOST_SCALE && Math.abs(Math.atan2(s, c)) < MOST_ANGLE;
}

/** 照這個移動，第 index 個點差了幾個像素（平方）。 */
export function missOf({ from, to }: Pairs, { c, s, x, y }: Fit, index: number): number {
  const px = from[2 * index]!;
  const py = from[2 * index + 1]!;
  return (c * px - s * py + x - to[2 * index]!) ** 2 + (s * px + c * py + y - to[2 * index + 1]!) ** 2;
}

/** 越靠近畫面邊緣份量越重（最外圈是正中間的 1＋這麼多倍）：人多半在中間，四周才是背景。 */
const EDGE_WEIGHT = 2;
/** 有這麼多份量的點幾乎沒動（像素），就當作鏡頭沒動、是中間的人在動。手持的影片裡，沒動的點最多只佔一成。 */
const STILL = 0.25;
const STILL_SHARE = 0.2;
/** 用嚴的標準，至少要有這麼多份量的點同意。 */
const STRICT_SHARE = 0.35;
const IDENTITY: Fit = { c: 1, s: 0, x: 0, y: 0 };

/** 照這個移動，同意的點總共多少份量（差得越少越重，差超過 limit 是 0）。 */
function votesFor(pairs: Pairs, fit: Fit, limit: number): number {
  let votes = 0;
  for (let index = 0; index < pairs.count; index += 1) votes += pairs.weight[index]! * Math.max(0, 1 - missOf(pairs, fit, index) / (limit * limit));
  return votes;
}

/**
 * 最多點同意的移動（RANSAC）：隨便挑兩個點算出一種移動，看有多少點同意，試很多次取最多的，再用同意的點一起算準。
 * 差得越少票越重：只數人頭的話，「差一點點、但剛好多拉到幾個走動的人」的移動會贏過真正準的那個。
 * 先看是不是根本沒動：腳架拍的、背景是一面牆的影片，看得出移動的小方塊幾乎都在人身上，照多數決鏡頭就會跟著人晃。
 * asked：一開始挑了幾個小方塊（找不到的也算不同意）。apart：挑的兩點至少隔幾個像素。
 */
function commonFit(pairs: Pairs, asked: number, apart: number): { fit: Fit; agreed: number } | null {
  const { count, from } = pairs;
  if (count < ENOUGH) return null;
  let seed = 1;
  const pick = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % count;
  };
  const total = pairs.weight.subarray(0, count).reduce((sum, weight) => sum + weight, 0);
  let best: Fit | null = null;
  let limits: readonly number[] = [];
  if (votesFor(pairs, IDENTITY, STILL) >= STILL_SHARE * total) {
    best = IDENTITY;
    limits = [STILL, STILL];
  } else {
    // 清楚的畫面用嚴的標準就選得出來；寬的標準會把「慢慢走動的人」和「背景」混成一種誰都不對的移動，只有糊到不行時才用。
    const winners = [{ limit: STRICT, votes: STRICT_SHARE * total, fit: null as Fit | null }, { limit: LOOSE, votes: 0, fit: null as Fit | null }];
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const one = pick();
      const two = pick();
      // 兩點太近時，位置差一點點就會算出很大的旋轉、縮放。
      if (Math.hypot(from[2 * one]! - from[2 * two]!, from[2 * one + 1]! - from[2 * two + 1]!) < apart) continue;
      const fit = fitOf(pairs, (index) => index === one || index === two);
      if (!fit || !likely(fit)) continue;
      for (const winner of winners) {
        const votes = votesFor(pairs, fit, winner.limit);
        if (votes > winner.votes) Object.assign(winner, { votes, fit });
      }
    }
    const [strict, loose] = winners as [(typeof winners)[number], (typeof winners)[number]];
    best = strict.fit ?? loose.fit;
    limits = strict.fit ? [STRICT, STRICT, STRICT] : [LOOSE, STRICT, STRICT, STRICT];
  }
  for (const limit of limits) {
    const current: Fit | null = best;
    if (!current) return null;
    const refined = fitOf(pairs, (index) => missOf(pairs, current, index) < limit * limit);
    if (refined && likely(refined)) best = refined;
  }
  if (!best) return null;
  let agreed = 0;
  for (let index = 0; index < count; index += 1) if (missOf(pairs, best, index) < LOOSE * LOOSE) agreed += 1;
  return agreed >= ENOUGH && agreed >= ENOUGH_SHARE * asked ? { fit: best, agreed: agreed / asked } : null;
}

/** 這麼多小方塊同意就不用再找別的可能。 */
const CERTAIN = 0.6;

/** 從「整張大概移動 rough」開始找每個小方塊，再算出最多小方塊同意的移動。 */
function motionFrom(before: Pyramid, after: Pyramid, points: Float32Array, rough: { x: number; y: number }): Motion | null {
  const { width, height } = before[0]!;
  const pairs: Pairs = { count: 0, from: new Float64Array(points.length), to: new Float64Array(points.length), weight: new Float64Array(points.length / 2) };
  const place = new Float64Array(2);
  const middleX = (width - 1) / 2;
  const middleY = (height - 1) / 2;
  for (let index = 0; index < points.length; index += 2) {
    const [x, y] = [points[index]!, points[index + 1]!];
    if (!track(before, after, rough, x, y, place)) continue;
    pairs.from[2 * pairs.count] = x - middleX;
    pairs.from[2 * pairs.count + 1] = y - middleY;
    pairs.to[2 * pairs.count] = place[0]! - middleX;
    pairs.to[2 * pairs.count + 1] = place[1]! - middleY;
    pairs.weight[pairs.count] = 1 + EDGE_WEIGHT * Math.max(Math.abs(x / middleX - 1), Math.abs(y / middleY - 1)) ** 2;
    pairs.count += 1;
  }
  const common = commonFit(pairs, points.length / 2, width / 5);
  if (!common) return null;
  const { fit, agreed } = common;
  return { x: fit.x / width, y: fit.y / width, angle: Math.atan2(fit.s, fit.c), scale: Math.hypot(fit.c, fit.s), agreed };
}

/**
 * 上一格到這一格，鏡頭動了多少。看不出來是 null：換了鏡頭、整片黑或白、糊到沒有紋理，或畫面被走動的人佔滿。
 * 兩格的大小要一樣。
 */
export function motionBetween(before: Pyramid, after: Pyramid): Motion | null {
  // 在一半大小的圖上挑小方塊：差別不大，快四倍。
  const coarse = before.length > 1 ? 1 : 0;
  const points = corners(before[coarse]!, Math.max(4, CELL >> coarse)).map((at) => (at + 0.5) * 2 ** coarse - 0.5);
  const near = motionFrom(before, after, points, { x: 0, y: 0 });
  if (near && near.agreed >= CERTAIN) return near;
  // 沒把握：可能是一下子移動了很多。整張比對比較花時間，所以平常不做。
  const rough = roughShift(before.at(-1)!, after.at(-1)!);
  const far = rough.x || rough.y ? motionFrom(before, after, points, rough) : null;
  return far && far.agreed > (near?.agreed ?? 0) ? far : near;
}

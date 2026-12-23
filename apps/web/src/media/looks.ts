import type { SmallPicture, Watcher } from "./footage";
import { greyOf, type Grey } from "./motion";

/** 一格畫面看起來怎麼樣（找拍壞的、挑封面共用）。純計算，Node 可測。 */
export interface Look {
  /**
   * 清不清楚：細的紋路和粗的紋路比，看最清楚的那幾塊——背景模糊、主角清楚的不算模糊。
   * 量過的照片（1080p）：清楚的 0.53 以上，糊 3 個像素 0.36～0.47、6 個 0.23～0.32、12 個 0.16～0.20。
   * 整張沒有紋路（一片牆、天空、全黑）看不出來，是 NaN。
   */
  sharp: number;
  /** 平均多亮（0～255）。 */
  light: number;
  /** 最亮的二十分之一從多亮開始：夜景整張很暗，但有亮的地方；手機放在口袋裡是全部都暗。 */
  bright: number;
}

/** 最亮的地方也不到這麼亮：手機放在口袋裡、鏡頭被蓋住。夜景有燈光，不會中。 */
export const DARK = 40;
/** 清楚的程度比這低，一定是模糊的。 */
export const BLURRY = 0.25;

/** 分成一塊一塊看（像素）；粗的紋路從縮成四分之一的圖看。 */
const TILE = 40;
const SHRINK = 4;
/** 粗的紋路至少要這麼明顯，這一塊才看得出清不清楚。 */
const TEXTURE = 8;
/** 最清楚的前兩成。 */
const BEST = 0.8;

/** 每個像素和上下左右的平均差多少（拉普拉斯），一塊一塊的均方根。 */
function detail(pixels: ArrayLike<number>, width: number, left: number, top: number, size: number): number {
  let total = 0;
  for (let y = Math.max(1, top); y < top + size; y += 1) {
    for (let x = Math.max(1, left), at = y * width + x; x < left + size; x += 1, at += 1) {
      const value = 4 * pixels[at]! - pixels[at - 1]! - pixels[at + 1]! - pixels[at - width]! - pixels[at + width]!;
      total += value * value;
    }
  }
  return Math.sqrt(total) / size;
}

function shrink({ width, height, pixels }: Grey): { width: number; pixels: Float32Array } {
  const wide = Math.floor(width / SHRINK);
  const high = Math.floor(height / SHRINK);
  const small = new Float32Array(wide * high);
  for (let y = 0; y < high * SHRINK; y += 1) {
    for (let x = 0, at = y * width; x < wide * SHRINK; x += 1, at += 1) small[Math.floor(y / SHRINK) * wide + Math.floor(x / SHRINK)]! += pixels[at]! / SHRINK ** 2;
  }
  return { width: wide, pixels: small };
}

/** 長邊 320 像素左右的灰階小圖（motion.ts 的 MOTION_SIZE）看起來怎麼樣。 */
export function lookOf(grey: Grey): Look {
  const { width, height, pixels } = grey;
  const counts = new Uint32Array(256);
  for (const value of pixels) counts[value]! += 1;
  let light = 0;
  counts.forEach((count, value) => (light += (count * value) / pixels.length));
  let bright = 255;
  for (let above = counts[255]!; bright > 0 && above < pixels.length / 20; above += counts[bright]!) bright -= 1;

  const small = shrink(grey);
  const ratios: number[] = [];
  // 最外面一圈的像素沒有鄰居可以比：最後一塊剛好貼到邊的話少看一點。
  for (let top = 0; top + TILE < height; top += TILE) {
    for (let left = 0; left + TILE < width; left += TILE) {
      const coarse = detail(small.pixels, small.width, left / SHRINK, top / SHRINK, TILE / SHRINK);
      if (coarse >= TEXTURE) ratios.push(detail(pixels, width, left, top, TILE) / coarse);
    }
  }
  ratios.sort((a, b) => a - b);
  return { sharp: ratios.length > 1 ? ratios[Math.floor((ratios.length - 1) * BEST)]! : NaN, light, bright };
}

/** 一段影片看起來怎麼樣：每隔一小段時間一格。 */
export interface LookTrack {
  times: Float64Array;
  looks: Look[];
}

/** 一秒看十格：半秒的模糊不會漏掉，也不用每一格都算。 */
const LOOK_GAP = 0.1;

export class LookLog implements Watcher {
  private readonly times: number[] = [];
  private readonly looks: Look[] = [];

  wants(time: number): boolean {
    return !this.times.length || time - this.times.at(-1)! >= LOOK_GAP - 1e-6;
  }

  look(time: number, { width, height, pixels }: SmallPicture): void {
    this.times.push(time);
    this.looks.push(lookOf(greyOf(pixels, width, height)));
  }

  get track(): LookTrack {
    return { times: Float64Array.from(this.times), looks: [...this.looks] };
  }
}

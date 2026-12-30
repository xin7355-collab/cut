import type { Size } from "./placement";

/** 在一格畫面上框出要遮的東西：框怎麼移、怎麼拉、放大看哪裡。純計算，Node 可測。 */

/** 框（佔畫面的比例），x、y 是中心。 */
export interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 一開始的框：車牌、門牌差不多的形狀（短邊的幾成）。 */
const START = { width: 0.36, height: 0.15 };
/** 最小、最大：長邊的幾分之一；再小的話，跟著走的時候沒有東西可以認。 */
const SMALLEST = 0.012;
/** 車牌在手機上只有半公分寬：放大這麼多倍才框得準。 */
export const CLOSE_UP = 3;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function startFrame({ width, height }: Size): Frame {
  const short = Math.min(width, height);
  return { x: 0.5, y: 0.5, width: (START.width * short) / width, height: (START.height * short) / height };
}

/** 中心移到這裡；至少有一半在畫面裡，才不會移到看不見。 */
export const movedTo = (frame: Frame, x: number, y: number): Frame => ({ ...frame, x: clamp(x, 0, 1), y: clamp(y, 0, 1) });

/** 拉一個角：對面那個角不動。corner：右下是 1、1，左上是 −1、−1。 */
export function pulled(frame: Frame, corner: { x: 1 | -1; y: 1 | -1 }, dx: number, dy: number, { width, height }: Size): Frame {
  const least = SMALLEST * Math.max(width, height);
  const pull = (centre: number, length: number, side: 1 | -1, by: number, whole: number) => {
    const fixed = centre - (side * length) / 2;
    const reach = clamp(side * (centre + (side * length) / 2 + by - fixed), least / whole, 1);
    return { centre: fixed + (side * reach) / 2, length: reach };
  };
  const [across, down] = [pull(frame.x, frame.width, corner.x, dx, width), pull(frame.y, frame.height, corner.y, dy, height)];
  return { x: clamp(across.centre, 0, 1), y: clamp(down.centre, 0, 1), width: across.length, height: down.length };
}

/** 看得到畫面的哪一塊（左上角，佔畫面的比例；大小是 1／zoom）：框放中間，不超出畫面。 */
export function viewAt({ x, y }: Frame, zoom: number): { x: number; y: number } {
  const side = 1 / zoom;
  return { x: clamp(x - side / 2, 0, 1 - side), y: clamp(y - side / 2, 0, 1 - side) };
}

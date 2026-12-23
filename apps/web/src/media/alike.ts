import type { ClipView } from "@cut/project-adapter";
import { difference } from "./follow";
import { motionBetween, type Pyramid } from "./motion";

/** 找拍了兩次的同一個畫面：照片連拍、同一個地方重拍好幾次。純計算，Node 可測。 */

/** 一段影片（或一張照片）的代表畫面：開頭、中間、結尾。 */
export interface Portrait {
  clip: ClipView;
  pictures: ReadonlyArray<{ pyramid: Pyramid; thumb: Uint8Array }>;
}

/** 縮圖扣掉整體亮度後平均差這麼多以上（0～255），一定不是同一個畫面：先用便宜的方法刷掉大部分。 */
const FAR = 26;
/** 對得起來的小方塊至少要有這麼多成，而且只差一點點位置、大小（畫面寬度的幾倍）。 */
const AGREED = 0.5;
const MOST_SHIFT = 0.15;
const MOST_ZOOM = 0.15;
/** 同一支影片的兩段，重疊超過短的那段幾成算重複。 */
const OVERLAP = 0.6;

const mean = (values: ArrayLike<number>) => Array.from(values).reduce((sum, value) => sum + value, 0) / values.length;

function levelled(thumb: Uint8Array): Float32Array {
  const middle = mean(thumb);
  return Float32Array.from(thumb, (value) => value - middle);
}

type Picture = Portrait["pictures"][number];

/** 是不是同一個畫面：先比縮圖，再看能不能把一張移一點點就疊到另一張上面。 */
function samePicture(a: Picture, b: Picture): boolean {
  const [one, two] = [a.pyramid[0]!, b.pyramid[0]!];
  if (one.width !== two.width || one.height !== two.height || difference(levelled(a.thumb), levelled(b.thumb)) > FAR) return false;
  const motion = motionBetween(a.pyramid, b.pyramid);
  return motion !== null && motion.agreed >= AGREED && Math.hypot(motion.x, motion.y) < MOST_SHIFT && Math.abs(motion.scale - 1) < MOST_ZOOM;
}

function sameSource(a: ClipView, b: ClipView): boolean {
  const shorter = Math.min(a.sourceDuration, b.sourceDuration);
  return Math.min(a.sourceStart + a.sourceDuration, b.sourceStart + b.sourceDuration) - Math.max(a.sourceStart, b.sourceStart) >= OVERLAP * shorter;
}

/** 兩段是不是拍同一個畫面：兩邊的代表畫面都要有一半以上在對方那裡找得到。 */
export function alike(a: Portrait, b: Portrait): boolean {
  // 同一支影片剪開的兩段本來就很像：用到的是同一段才算重複。
  if (a.clip.assetId === b.clip.assetId) return sameSource(a.clip, b.clip);
  if (!a.pictures.length || a.pictures.length !== b.pictures.length) return false;
  const matches = a.pictures.map((one) => b.pictures.map((two) => samePicture(one, two)));
  const found = matches.filter((row) => row.includes(true)).length;
  const back = b.pictures.filter((_, index) => matches.some((row) => row[index])).length;
  return Math.min(found, back) * 2 > a.pictures.length;
}

/**
 * 拍重複的：片段 id → 它像哪一段（留下來的那一段）。better：兩段裡要留 a 嗎。
 * 一群互相很像的只留一段，其他都列出來。
 */
export function repeats(portraits: readonly Portrait[], comparable: (a: ClipView, b: ClipView) => boolean, better: (a: ClipView, b: ClipView) => boolean): Map<string, string> {
  const groups: Portrait[][] = [];
  for (const portrait of portraits) {
    const group = groups.find((others) => others.some((other) => comparable(other.clip, portrait.clip) && alike(other, portrait)));
    if (group) group.push(portrait);
    else groups.push([portrait]);
  }
  return new Map(groups.flatMap((group) => {
    const best = group.reduce((kept, portrait) => (better(portrait.clip, kept.clip) ? portrait : kept));
    return group.filter((portrait) => portrait !== best).map(({ clip }) => [clip.id, best.clip.id] as const);
  }));
}

import { isFrozen, sourceOffsetAt, speedAt, type ClipTiming } from "@cut/project-adapter";

/**
 * 時間軸片段上的縮圖和聲音波形：哪個位置畫素材的第幾秒、先畫哪幾格、存在哪裡。這裡只有規則，解影片在 filmstripLoader.ts。
 */

/** 縮圖一格多寬（畫面上的像素），和影片軌的片段一樣高：正方形、裁中間，直的橫的都看得清楚也排得齊。 */
export const TILE = 40;
/** 波形一根多寬（含間隔）。 */
export const BAR = 3;

export interface StripClip {
  sourceStart: number;
  duration: number;
  timing: ClipTiming | null;
}

export interface StripScale {
  /** 一格（一根）幾個像素。 */
  pitch: number;
  /** 一秒幾個像素。 */
  pps: number;
  fps: number;
  /** 要畫片段的哪一段（從片段開頭算的像素）。 */
  from: number;
  to: number;
}

export interface StripMark {
  /** 從片段開頭算的位置（像素）；第一格可能是負的（被片段的開頭切掉一部分）。 */
  left: number;
  /** 這一格左邊、右邊是素材的第幾秒（倒著播時右邊比較小；定格兩邊一樣）。 */
  from: number;
  to: number;
}

/**
 * 每一格的位置和對應的素材時間。
 * 固定速度往前播的，格子對齊「素材的時間」而不是片段的開頭：拉片段的頭時畫面留在原地不跟著跑，
 * 放大縮小（每次兩倍）時也有一半的格子和剛才是同一張，不用重解。曲線、倒轉的才從片段開頭排。
 */
export function stripMarks(clip: StripClip, { pitch, pps, fps, from, to }: StripScale): StripMark[] {
  const { sourceStart, duration, timing } = clip;
  const width = duration * pps;
  const [first, last] = [Math.max(0, from), Math.min(width, to)];
  if (!(last > first)) return [];
  const marks: StripMark[] = [];
  if (!timing || (!timing.curve && !timing.reverse && !isFrozen(timing))) {
    const rate = speedAt(timing, duration, 0);
    const step = (pitch / pps) * rate;
    const origin = (sourceStart / rate) * pps;
    for (let index = Math.floor((first + origin) / pitch + 1e-6); index * pitch - origin < last - 1e-6; index += 1) {
      marks.push({ left: index * pitch - origin, from: index * step, to: (index + 1) * step });
    }
    return marks;
  }
  const at = (left: number) => sourceStart + sourceOffsetAt(timing, duration, Math.min(duration, left / pps), 1 / fps);
  for (let index = Math.floor(first / pitch + 1e-6); index * pitch < last - 1e-6; index += 1) {
    marks.push({ left: index * pitch, from: at(index * pitch), to: at((index + 1) * pitch) });
  }
  return marks;
}

/** 縮圖要看素材的第幾秒：這一格左邊那一刻，但不超出片段用到的範圍（第一格左邊可能是已經剪掉的畫面）。 */
export function tileTime(mark: StripMark, clip: StripClip, fps: number): number {
  const length = clip.timing ? clip.timing.source : clip.duration;
  const last = clip.sourceStart + Math.max(0, length - speedAt(clip.timing, clip.duration, clip.duration) / fps);
  return Math.min(last, Math.max(clip.sourceStart, mark.from));
}

/** 離要的時間多近的關鍵畫面可以直接用（一格蓋住的秒數的幾成）：差這一點在縮圖上看不出來。 */
const KEY_TOLERANCE = 0.35;
/** 為了一張縮圖最多解多少畫素：1080p 約 3 秒的畫面。再多就用關鍵畫面，手機才不會發燙。 */
const MAX_DECODE_PIXELS = 200e6;
const ASSUMED_FPS = 30;

/** 用前一個關鍵畫面（解一格就好），還是一路解到剛好那一格。gap：那一刻離關鍵畫面幾秒。 */
export function keyIsEnough(gap: number, span: number, pixels: number): boolean {
  return gap <= span * KEY_TOLERANCE || gap * ASSUMED_FPS * pixels > MAX_DECODE_PIXELS;
}

/** 最大聲的那一格（0～100，voiceMeter.ts）→ 波形高度 0～1：很小聲的底噪不畫，講話大約一半高。 */
export function barHeight(level: number): number {
  return Math.min(1, Math.max(0, (level - 45) / 45));
}

const key = (time: number) => Math.round(time * 1000);

/**
 * 縮圖放在一張大畫布的哪一格：格子數固定，滿了就換掉最久沒用到的，記憶體不會一直長大。
 * file 是檔案的編號（同一支影片剪成很多段時共用同一批縮圖）。
 */
export class SlotCache {
  private readonly order = new Map<string, { file: number; time: number; slot: number }>();
  private readonly files = new Map<number, Map<number, string>>();
  private readonly free: number[];

  constructor(private readonly size: number) {
    this.free = Array.from({ length: size }, (_, index) => size - 1 - index);
  }

  has(file: number, time: number): boolean {
    return this.files.get(file)?.has(key(time)) ?? false;
  }

  /** 剛好那一刻的；沒有就給差不超過 limit 秒、最接近的（還沒解好之前先頂著，差太多的會讓人看錯）。 */
  find(file: number, time: number, limit: number): number | null {
    const times = this.files.get(file);
    if (!times) return null;
    let id = times.get(key(time));
    if (id === undefined) {
      let best = key(limit) + 1;
      for (const [candidate, candidateId] of times) {
        const distance = Math.abs(candidate - key(time));
        if (distance >= best) continue;
        best = distance;
        id = candidateId;
      }
    }
    if (id === undefined) return null;
    const entry = this.order.get(id)!;
    this.order.delete(id);
    this.order.set(id, entry);
    return entry.slot;
  }

  /** 要放一張新的：回傳放在第幾格。 */
  take(file: number, time: number): number {
    const id = `${file}|${key(time)}`;
    const known = this.order.get(id);
    if (known) return known.slot;
    let slot = this.free.pop();
    if (slot === undefined) {
      const [oldId, old] = this.order.entries().next().value!;
      this.order.delete(oldId);
      this.files.get(old.file)!.delete(key(old.time));
      slot = old.slot;
    }
    this.order.set(id, { file, time, slot });
    const times = this.files.get(file) ?? new Map<number, string>();
    this.files.set(file, times);
    times.set(key(time), id);
    return slot;
  }

  clear(): void {
    this.order.clear();
    this.files.clear();
    this.free.length = 0;
    for (let slot = this.size - 1; slot >= 0; slot -= 1) this.free.push(slot);
  }
}

/** 想要的東西：哪支檔案的第幾秒；at 是它在時間軸的第幾秒（離播放頭近的先做）。 */
export interface StripWant {
  file: number;
  time: number;
  at: number;
}

/** 下一批：離播放頭最近的那支檔案，最多 limit 格，照時間排好（同一個解碼器往前解最省）。 */
export function nextBatch<T extends StripWant>(wants: readonly T[], focus: number, limit: number): T[] {
  const near = [...wants].sort((a, b) => Math.abs(a.at - focus) - Math.abs(b.at - focus));
  const picked: T[] = [];
  const seen = new Set<number>();
  for (const want of near) {
    if (want.file !== near[0]!.file || seen.has(key(want.time))) continue;
    seen.add(key(want.time));
    picked.push(want);
    if (picked.length === limit) break;
  }
  return picked.sort((a, b) => a.time - b.time);
}

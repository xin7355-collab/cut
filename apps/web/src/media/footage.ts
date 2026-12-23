import type { LinkedMedia } from "./library";
import { MOTION_SIZE } from "./motion";

/** 從頭到尾看一段影片的每一格（防手震、找廢片共用）：打開影片、縮成小圖交給 Watcher，中間不留任何一格。 */

/** 影片裡的一段（素材的秒數）。 */
export interface Span {
  from: number;
  to: number;
}

/** 縮小的一格（RGBA）。 */
export interface SmallPicture {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
}

export interface Watcher {
  /** 這一格要不要看。每一格都會依時間順序問一次：不看的不用縮圖、讀顏色，快很多。 */
  wants(time: number): boolean;
  /** 要看的那一格。pixels 只在這次呼叫裡有效。 */
  look(time: number, picture: SmallPicture): void;
}

/** 重疊的合成一段，依時間排序：同一支影片剪成很多段時，不用每段重看一次。 */
export function mergeSpans(spans: readonly Span[]): Span[] {
  const merged: Span[] = [];
  for (const { from, to } of [...spans].sort((a, b) => a.from - b.from)) {
    const last = merged.at(-1);
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else merged.push({ from, to });
  }
  return merged;
}

/** 連續做這麼久（毫秒）就停一下讓瀏覽器更新畫面：不停的話進度不會動，按取消也沒反應。 */
const BREATH_MS = 24;

export interface WatchOptions {
  signal: AbortSignal;
  /** 又看完了幾秒的影片。 */
  onSeconds: (seconds: number) => void;
}

/** 看一支影片的幾段；這支手機解不開畫面的影片是 false。 */
export async function watchFrames(linked: LinkedMedia, jobs: ReadonlyArray<Span & { watcher: Watcher }>, { signal, onSeconds }: WatchOptions): Promise<boolean> {
  // 解影片的程式比較大，用到才下載。
  const [{ openAsset }, { releaseCanvas }] = await Promise.all([import("./decode"), import("./image")]);
  const asset = await openAsset(linked);
  const canvas = document.createElement("canvas");
  try {
    const sink = asset.videoSink;
    if (!sink) return false;
    // 每一格都要讀回來算：放在一般記憶體的畫布，不用一直從顯示晶片搬。
    const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true })!;
    let rested = performance.now();
    for (const { from, to, watcher } of jobs) {
      let reached = from;
      for await (const sample of sink.samples(asset.startTime + from, asset.startTime + to)) {
        const time = sample.timestamp - asset.startTime;
        try {
          signal.throwIfAborted();
          if (watcher.wants(time)) {
            const scale = MOTION_SIZE / Math.max(sample.displayWidth, sample.displayHeight);
            const width = Math.max(1, Math.round(sample.displayWidth * scale));
            const height = Math.max(1, Math.round(sample.displayHeight * scale));
            if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
            // 縮小很多倍：不用平滑的話，細紋會變成每一格都不一樣的雜點，被當成在晃。
            ctx.imageSmoothingQuality = "high";
            sample.draw(ctx, 0, 0, width, height);
            watcher.look(time, { width, height, pixels: ctx.getImageData(0, 0, width, height).data });
          }
        } finally {
          sample.close();
        }
        if (time > reached) onSeconds(time - reached);
        reached = Math.max(reached, time);
        if (performance.now() - rested > BREATH_MS) {
          await new Promise((resolve) => setTimeout(resolve));
          rested = performance.now();
        }
      }
      if (to > reached) onSeconds(to - reached);
    }
    return true;
  } finally {
    releaseCanvas(canvas);
    asset.input.dispose();
  }
}

import type { LinkedMedia } from "./library";
import { MOTION_SIZE } from "./motion";
import { unreadable } from "./unreadable";

/** 從頭到尾看一段影片的每一格（防手震、找廢片、找臉共用）：打開影片、縮成小圖交給 Watcher，中間不留任何一格。 */

/** 影片裡的一段（素材的秒數）。 */
export interface Span {
  from: number;
  to: number;
}

/** 縮小的一格（RGBA）。 */
export interface SmallPicture {
  width: number;
  height: number;
  /** 每一格都是新的一份：可以留著，也可以交給背景執行緒。 */
  pixels: Uint8ClampedArray<ArrayBuffer>;
}

export interface Watcher {
  /** 要看多大的圖（長邊幾像素）；沒寫是 MOTION_SIZE。 */
  readonly size?: number;
  /** 這一格要不要看。每一格都會依時間順序問一次：不看的不用縮圖、讀顏色，快很多。 */
  wants(time: number): boolean;
  /** 要看的那一格。回傳 Promise 的話，等它做完才看下一格：背景執行緒還沒算完的不會越積越多。 */
  look(time: number, picture: SmallPicture): void | Promise<void>;
  /** 看夠了：後面的不用再解。 */
  readonly done?: boolean;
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

/** 要看的一段，和看的人。 */
export interface WatchJob extends Span {
  watcher: Watcher;
}

/** 打開的一支影片：想看哪幾段就看哪幾段，看完要 close()。 */
export interface OpenFootage {
  watch(job: WatchJob, options: WatchOptions): Promise<void>;
  close(): void;
}

/** 打開一支影片準備看；這支手機解不開畫面的影片是 null。 */
export async function openFootage(linked: LinkedMedia): Promise<OpenFootage | null> {
  // 解影片的程式比較大，用到才下載。
  const [{ openAsset }, { releaseCanvas }] = await Promise.all([import("./decode"), import("./image")]);
  const asset = await openAsset(linked);
  const sink = asset.videoSink;
  if (!sink) {
    asset.input.dispose();
    return null;
  }
  const canvas = document.createElement("canvas");
  // 每一格都要讀回來算：放在一般記憶體的畫布，不用一直從顯示晶片搬。
  const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true })!;
  let rested = performance.now();
  return {
    async watch({ from, to, watcher }, { signal, onSeconds }) {
      let reached = from;
      try {
        for await (const sample of sink.samples(asset.startTime + from, asset.startTime + to)) {
          const time = sample.timestamp - asset.startTime;
          let looking: void | Promise<void> = undefined;
          try {
            signal.throwIfAborted();
            if (watcher.wants(time)) {
              const scale = (watcher.size ?? MOTION_SIZE) / Math.max(sample.displayWidth, sample.displayHeight);
              const width = Math.max(1, Math.round(sample.displayWidth * scale));
              const height = Math.max(1, Math.round(sample.displayHeight * scale));
              if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
              // 縮小很多倍：不用平滑的話，細紋會變成每一格都不一樣的雜點，被當成在晃。
              ctx.imageSmoothingQuality = "high";
              sample.draw(ctx, 0, 0, width, height);
              looking = watcher.look(time, { width, height, pixels: ctx.getImageData(0, 0, width, height).data });
            }
          } finally {
            // 先還給解碼器再等：iPhone 的解碼器同時能給的畫面很少，留著不還會卡住。
            sample.close();
          }
          await looking;
          if (watcher.done) break;
          if (time > reached) onSeconds(time - reached);
          reached = Math.max(reached, time);
          if (performance.now() - rested > BREATH_MS) {
            await new Promise((resolve) => setTimeout(resolve));
            rested = performance.now();
          }
        }
      } catch (error) {
        throw unreadable(error, asset.name, `的第 ${reached.toFixed(1)} 秒附近`);
      }
      if (to > reached) onSeconds(to - reached);
    },
    close() {
      releaseCanvas(canvas);
      asset.input.dispose();
    },
  };
}

/** 看一支影片的幾段；這支手機解不開畫面的影片是 false。 */
export async function watchFrames(linked: LinkedMedia, jobs: readonly WatchJob[], options: WatchOptions): Promise<boolean> {
  const footage = await openFootage(linked);
  if (!footage) return false;
  try {
    for (const job of jobs) await footage.watch(job, options);
    return true;
  } finally {
    footage.close();
  }
}

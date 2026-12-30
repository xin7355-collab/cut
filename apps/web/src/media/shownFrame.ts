import type { FrameSource } from "./stage";

/** 播放時，畫面上的這一格和 currentTime 最多差這麼多（秒）；差更多就是舊的（剛換影片、剛跳到別的地方）。 */
const STALE_SECONDS = 0.25;

const shown = new WeakMap<HTMLVideoElement, number>();

/** 每換一格就記下是哪一格。 */
function watch(video: HTMLVideoElement): void {
  if (shown.has(video) || typeof video.requestVideoFrameCallback !== "function") return;
  shown.set(video, NaN);
  const note = (_now: number, { mediaTime }: VideoFrameCallbackMetadata) => {
    shown.set(video, mediaTime);
    video.requestVideoFrameCallback(note);
  };
  video.requestVideoFrameCallback(note);
}

/**
 * <video> 現在畫面上是哪一格（檔案裡的時間）。播放時 currentTime 一直往前走，和畫面上的那一格會差一兩格：
 * 防手震照錯的格子移，畫面會比沒開還抖。停住的時候 currentTime 就是剛跳到的那一格，不等瀏覽器通知（會晚一步）。
 */
export function shownMoment(video: HTMLVideoElement): number {
  watch(video);
  const moment = shown.get(video) ?? NaN;
  return !video.paused && Math.abs(moment - video.currentTime) < STALE_SECONDS ? moment : video.currentTime;
}

export type PictureElement = HTMLVideoElement | HTMLImageElement;

/** <video>、<img> 目前的畫面；還沒讀好、正在跳轉時是 null。 */
export function elementSource(element: PictureElement | null): FrameSource | null {
  if (!element) return null;
  const video = element instanceof HTMLVideoElement;
  const width = video ? element.videoWidth : element.naturalWidth;
  const height = video ? element.videoHeight : element.naturalHeight;
  const ready = video ? element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !element.seeking : element.complete;
  if (!ready || !width || !height) return null;
  // 同一個 <img> 會換著顯示不同的照片：用現在真的顯示的那個網址分辨是哪一張。
  return { width, height, ...(video ? { moment: shownMoment(element) } : { still: element.currentSrc }), draw: (ctx, rect) => ctx.drawImage(element, rect.x, rect.y, rect.width, rect.height) };
}

import { gradeKey } from "./color";
import type { GraderPool, GradeUse } from "./colorGl";
import { rasterSource } from "./frames";
import { gradeRaster, rasterizeImage } from "./image";
import { mediaUrl, type LinkedMedia } from "./library";
import { guardPlayback, REREAD_MS, setSource } from "./mediaServer";
import { isCutOut, isStepped, sourceTimeAt, type VisualSegment } from "./plan";
import type { Size } from "./placement";
import { zoomStep } from "./previewCutout";
import { setPlaybackSpeed } from "./previewSounds";
import { RasterCache } from "./rasterCache";
import { elementSource } from "./shownFrame";
import { stillZoom, type FrameSource } from "./stage";
import { TimeKeeper } from "./timeKeeper";

/** 解好的圖片最多留幾張。 */
const MAX_RASTERS = 8;

interface LayerVideo {
  element: HTMLVideoElement;
  keeper: TimeKeeper;
  unguard: () => void;
}

export interface LayerMoment {
  time: number;
  fps: number;
  playing: boolean;
  /** 畫布的大小（像素）：圖片先縮成用得到的大小。 */
  box: Size;
}

/**
 * 預覽時，主畫面那個播放器以外的畫面：疊在上面的子母畫面、圖片，並排的其他格。一個位置（slot）一個看不見的 <video>，跟著播放頭走。
 * 一律靜音：iPhone 同時只讓一支有聲音的影片播，第二支一出聲，主畫面就會被暫停。
 */
export class LayerPictures {
  private readonly videos = new Map<string, LayerVideo>();
  private readonly rasters: RasterCache;
  private again: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  /** host：看不見的 <video> 放在哪個元素裡。onReady：畫面讀好了，停住時請再畫一次。 */
  constructor(private readonly host: HTMLElement, private readonly graders: GraderPool, private readonly onReady: () => void) {
    this.rasters = new RasterCache(onReady, MAX_RASTERS);
  }

  /** 這一段現在的畫面。waiting：還在讀；null：畫不出來（太大先不預覽、照片解不開）。 */
  at(slot: string, segment: VisualSegment, linked: LinkedMedia, moment: LayerMoment, use: GradeUse = "main"): FrameSource | "waiting" | null {
    return segment.kind === "image" ? this.picture(segment, linked, moment.box, use) : this.movie(slot, segment, linked, moment);
  }

  /** 這個位置現在沒有影片要放。 */
  rest(slot: string): void {
    this.videos.get(slot)?.element.pause();
  }

  /** 用不到的位置收掉，解碼器還給手機。 */
  keep(wanted: (slot: string) => boolean): void {
    for (const [slot, video] of this.videos) {
      if (wanted(slot)) continue;
      release(video);
      this.videos.delete(slot);
    }
  }

  /** 停止播放：每一個都停在現在這一格。 */
  stop(): void {
    for (const { element } of this.videos.values()) element.pause();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.again);
    this.keep(() => false);
    this.rasters.dispose();
  }

  /** 照片、圖片：先縮成用得到的大小再貼，每一格都從原圖縮會很慢。濾鏡也先套好；要去背的不行，去背和調色要在畫的時候一起做。 */
  private picture(segment: VisualSegment, linked: LinkedMedia, box: Size, use: GradeUse): FrameSource | "waiting" | null {
    const zoom = zoomStep(stillZoom(segment));
    const grade = isCutOut(segment) ? undefined : segment.grade;
    const key = [segment.assetId, box.width, box.height, zoom, grade ? gradeKey(grade) : ""].join("|");
    const raster = this.rasters.get(key, async () => {
      const picture = await rasterizeImage(linked.file, linked.file.name, box, zoom);
      if (grade && !this.disposed) gradeRaster(picture, grade, this.graders.get(use));
      return picture;
    });
    return raster === "waiting" ? "waiting" : raster && { ...rasterSource(raster, grade !== undefined), still: key };
  }

  private movie(slot: string, segment: VisualSegment, linked: LinkedMedia, { time, fps, playing }: LayerMoment): FrameSource | "waiting" | null {
    const url = mediaUrl(linked);
    // 太大、這支手機先不預覽的檔案（mediaServer.ts）：輸出照樣會有。
    if (!url) return null;
    const video = this.videos.get(slot) ?? this.open();
    this.videos.set(slot, video);
    const { element, keeper } = video;
    if (setSource(element, url)) keeper.reset(true);
    const { duration, startTime } = linked.info;
    // 並排的另一支影片可以比較短：放完停在最後一格，和輸出一樣。
    const source = Math.min(sourceTimeAt(segment, time, 1 / fps), Math.max(0, duration - 1 / fps));
    const over = source >= duration - 1 / fps - 1e-6;
    const target = startTime + source;
    const loaded = element.readyState >= HTMLMediaElement.HAVE_METADATA;
    if (playing && !over && !isStepped(segment)) {
      setPlaybackSpeed(element, segment, time, true);
      if (loaded) keeper.follow(target);
      if (keeper.hold) element.pause();
      else if (element.paused) element.play().catch(() => undefined);
    } else {
      element.pause();
      if (loaded && !element.seeking) keeper.place(target);
      // 檔案這裡壞掉，還不能再讀：停著時不會每一格都來，過一下自己再畫一次，不然拉到好的地方還是停在舊的畫面。
      if (element.error) {
        clearTimeout(this.again);
        this.again = setTimeout(this.onReady, REREAD_MS);
      }
    }
    return elementSource(element) ?? "waiting";
  }

  private open(): LayerVideo {
    const element = document.createElement("video");
    element.muted = true;
    element.playsInline = true;
    element.preload = "auto";
    element.disablePictureInPicture = true;
    element.dataset.testid = "preview-overlay-video";
    element.className = "pointer-events-none absolute inset-0 h-full w-full opacity-0";
    // 先看著再聽事件：重讀之後它會回到壞掉的那一秒，我們要的位置要在那之後才設。
    const unguard = guardPlayback(element);
    for (const type of ["loadedmetadata", "loadeddata", "seeked"]) element.addEventListener(type, this.onReady);
    this.host.append(element);
    return { element, keeper: new TimeKeeper(element, true), unguard };
  }
}

function release({ element, unguard }: LayerVideo): void {
  unguard();
  element.pause();
  element.removeAttribute("src");
  // 拿掉網址後要再 load 一次，瀏覽器才會真的放掉解碼器。
  element.load();
  element.remove();
}

import type { GradeUse } from "./colorGl";
import { behindZoom } from "./cutoutFrames";
import { canvasOf, rasterizeImage, rasterSize, releaseCanvas } from "./image";
import { rasterSource } from "./frames";
import type { LinkedMedia } from "./library";
import { needsPerson, type VisualSegment } from "./plan";
import type { Size } from "./placement";
import { RasterCache } from "./rasterCache";
import { stillZoom, type FrameSource } from "./stage";
import { personIn, visionStatus } from "./vision";

/** 播放時最快多久看一次（毫秒）：影片一秒三十格左右，看得更密只會讓手機發燙。 */
const LOOK_INTERVAL_MS = 40;
const MAX_PHOTOS = 3;

/** 放大的倍數一級一級取：拖大小的拉桿時，不必每動一點就重來一次。 */
export function zoomStep(zoom: number): number {
  return 2 ** (Math.ceil(Math.log2(zoom) * 2) / 2);
}

export interface DressContext {
  media: ReadonlyMap<string, LinkedMedia>;
  /** 預覽畫布的大小（像素）。 */
  box: Size;
  use: GradeUse;
  playing: boolean;
  /** 有字躲在人後面（或快要出現了）：沒有去背的片段也要知道人在哪。 */
  under?: boolean;
  /** 現在是哪一張（影片的哪一格、哪一張照片）：一樣就不用再看一次。 */
  at: unknown;
}

/**
 * 預覽的去背、躲在人後面的字（主畫面、每一層疊加各用一個）。AI 看一格要十幾到幾十毫秒，影片卻一直在走：
 * 把送去看的那一格留一份，看完拿「那一格＋它自己的遮罩」來畫。畫面會慢一兩格，但是人和遮罩一定對得上；
 * 把上一格的遮罩套在這一格上的話，人一動，旁邊就露出背景、手少一塊。
 */
export class PreviewCutout {
  /** 看好的那一格；scene：是哪一支影片（並排的是哪一段）。 */
  private shown: { key: string; scene: string; canvas: HTMLCanvasElement; source: FrameSource } | null = null;
  private spare: HTMLCanvasElement | null = null;
  private busy = false;
  private lastLook = 0;
  private disposed = false;
  private readonly photos: RasterCache;

  /** onReady：看完一格、照片解好了，停住時請再畫一次。 */
  constructor(private readonly onReady: () => void) {
    this.photos = new RasterCache(onReady, MAX_PHOTOS);
  }

  /** 這一刻要畫的畫面，去背要用的都帶在上面。waiting：馬上就好，先留著上一張；AI 還在下載、不能用時照原樣畫。 */
  dress(segment: VisualSegment, source: FrameSource, context: DressContext): FrameSource | "waiting" {
    const person = needsPerson(segment, context.under ?? false);
    // 不用找人了就把看好的那一格丟掉：留到下一次要用的時候，會先閃一下好幾秒前的畫面。
    if (!person) this.forget();
    const behind = this.behindOf(segment, context);
    if (behind === "waiting") return "waiting";
    const picture = person ? this.personOf(segment, source, context) : source;
    return picture === "waiting" ? "waiting" : { ...picture, ...(behind ? { behind } : {}) };
  }

  dispose(): void {
    this.disposed = true;
    this.photos.dispose();
    this.forget();
    releaseCanvas(this.spare);
    this.spare = null;
  }

  private forget(): void {
    releaseCanvas(this.shown?.canvas ?? null);
    this.shown = null;
  }

  private behindOf(segment: VisualSegment, { media, box, use }: DressContext): FrameSource | "waiting" | null {
    if (typeof segment.behind !== "object") return null;
    const { asset } = segment.behind;
    const linked = media.get(asset);
    if (!linked) return null;
    const zoom = zoomStep(behindZoom(linked, segment, use, box));
    const raster = this.photos.get([asset, box.width, box.height, zoom].join("|"), () => rasterizeImage(linked.file, linked.file.name, box, zoom));
    return raster === "waiting" ? "waiting" : raster && rasterSource(raster);
  }

  private personOf(segment: VisualSegment, source: FrameSource, { box, playing, at }: DressContext): FrameSource | "waiting" {
    const { state } = visionStatus("segment");
    if (state === "failed") return source;
    const scene = segment.side ? segment.clipId : segment.assetId;
    const size = rasterSize(source, box, zoomStep(stillZoom(segment)));
    const key = [scene, at, size.width, size.height].join("|");
    if (this.shown?.key !== key) this.look(key, scene, source, size, playing);
    // 同一支影片的上一格先頂著：最多差幾十毫秒，看不出來。
    if (this.shown?.scene === scene) return this.shown.source;
    return state === "ready" ? "waiting" : source;
  }

  private look(key: string, scene: string, source: FrameSource, size: Size, playing: boolean): void {
    if (this.busy || (playing && performance.now() - this.lastLook < LOOK_INTERVAL_MS)) return;
    this.busy = true;
    this.lastLook = performance.now();
    const canvas = this.spare ?? canvasOf(size, true).canvas;
    this.spare = null;
    canvas.width = size.width;
    canvas.height = size.height;
    const whole = { x: 0, y: 0, ...size };
    source.draw(canvas.getContext("2d")!, whole);
    // 其他的照舊（濾鏡套過了沒、並排標的字）：只有畫面換成留下來的這一份。
    const kept: FrameSource = { ...source, draw: (ctx, rect) => ctx.drawImage(canvas, rect.x, rect.y, rect.width, rect.height) };
    void personIn(kept)
      .then((person) => {
        this.spare = this.shown?.canvas ?? null;
        this.shown = { key, scene, canvas, source: { ...kept, person } };
      })
      // 為什麼失敗、可以怎麼做，由畫面上的說明（VisionNote）講。
      .catch(() => {
        this.spare = canvas;
      })
      .finally(() => {
        this.busy = false;
        if (this.disposed) this.dispose();
        else this.onReady();
      });
  }
}

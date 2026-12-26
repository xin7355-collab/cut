import type { GraderPool } from "./colorGl";
import { CutoutSupply } from "./cutoutFrames";
import { rasterSource } from "./frames";
import { rasterizeImage, releaseCanvas, type Raster } from "./image";
import type { LinkedMedia } from "./library";
import { isCutOut, segmentIndexAt, sourceTimeAt, type VisualSegment } from "./plan";
import type { Size } from "./placement";
import { PreviewCutout } from "./previewCutout";
import { shownMoment } from "./shownFrame";
import { settledAt, Stage, steadied, stillZoom, type FrameSource, type StageProject } from "./stage";
import { heldTransitionAt, needsPrevious } from "./transitions";

/** 預覽最多畫多少像素：預覽畫面不大，720p 已經比 iPhone 上的預覽框還細。 */
export const PREVIEW_PIXELS = 1280 * 720;
/** 不能用顯示晶片、改用 CPU 套濾鏡、去背時：解析度降低、播放中最多每 0.1 秒畫一次，不讓播放卡住。 */
export const CPU_PREVIEW_PIXELS = 640 * 400;
export const CPU_PREVIEW_INTERVAL_MS = 100;
/**
 * 播放時螢幕一秒更新 60 次，影片通常只有 30 格，照片整段都一樣：同一格不重畫，手機才不會白白變燙。
 * 還是最多隔這麼久就重畫一次：手機把網頁放到背景時可能清掉畫布，不重畫的話那一段會一直是空的。
 */
const SAME_FRAME_MS = 1000;

/** 顯示大小（CSS 像素）換成畫布像素：照螢幕的密度，但總數不超過 limit。 */
export function previewPixels(box: Size, limit: number): Size {
  const ratio = Math.min(3, window.devicePixelRatio || 1);
  const scale = Math.min(ratio, Math.sqrt(limit / Math.max(1, box.width * box.height)));
  return { width: Math.max(1, Math.round(box.width * scale)), height: Math.max(1, Math.round(box.height * scale)) };
}

type PictureElement = HTMLVideoElement | HTMLImageElement;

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

/** 影片或照片某一刻的靜止畫面。影音函式庫用到才下載：不用這種轉場的人不必多等。 */
export async function grabStill(linked: LinkedMedia, segment: VisualSegment, time: number, frame: number, box: Size): Promise<Raster | null> {
  const zoom = stillZoom(segment);
  if (segment.kind === "image") return rasterizeImage(linked.file, linked.file.name, box, zoom);
  const [{ openAsset }, { rasterizeFrame }] = await Promise.all([import("./decode"), import("./frames")]);
  const asset = await openAsset(linked);
  try {
    return asset.videoSink ? await rasterizeFrame(asset.videoSink, asset.startTime + sourceTimeAt(segment, time, frame) + 1e-4, box, zoom) : null;
  } finally {
    asset.input.dispose();
  }
}

export interface PreviewFrame {
  segments: readonly VisualSegment[];
  media: ReadonlyMap<string, LinkedMedia>;
  time: number;
  /** 預覽框的大小（CSS 像素）。 */
  box: Size;
  project: StageProject;
  /** 這一刻的畫面來源（影片或照片）。 */
  element: PictureElement | null;
  /** 這一刻有連結的檔案可以顯示：畫面還沒讀好時先留著上一張，不要閃黑；沒有（空隙、還沒連結）就是黑的。 */
  expected: boolean;
  playing: boolean;
}

/**
 * 用畫布畫預覽，和輸出同一套畫法（stage.ts）：有滑動、溶解、模糊這類轉場、去背，或設了背景的專案才用，其他專案照樣直接顯示 <video>。
 * 「前一段的最後一格」：播放時就是換段前畫布上的那一張；停在轉場裡時另外從影片解一格出來。
 */
export class PreviewStage {
  private stage: Stage | null = null;
  private stageKey = "";
  private lastIndex = -1;
  private lastPaint = 0;
  /** 畫布上現在是哪一段的哪一格；還會自己變的（正在轉場、去背還在算）是 null。 */
  private painted: { stage: Stage; segment: VisualSegment; at: unknown } | null = null;
  /** 留著的是哪一段的最後一格、正在解哪一段的。 */
  private held: string | null = null;
  private grabbing: string | null = null;
  private disposed = false;
  private readonly cutout: PreviewCutout;

  /** onReady：前一段的最後一格解好了、去背算好了，停住時請再畫一次。 */
  constructor(private readonly canvas: HTMLCanvasElement, private readonly graders: GraderPool, private readonly onReady: () => void) {
    this.cutout = new PreviewCutout(onReady);
  }

  paint(frame: PreviewFrame): void {
    const { segments, time, project } = frame;
    if (!frame.box.width || !frame.box.height) return;
    const index = segmentIndexAt(segments, time);
    const segment = index >= 0 ? segments[index]! : null;
    const slow = segment !== null && (segment.grade !== undefined || isCutOut(segment)) && this.graders.get("main").cpu;
    if (slow && frame.playing && performance.now() - this.lastPaint < CPU_PREVIEW_INTERVAL_MS) return;
    const pixels = previewPixels(frame.box, slow ? CPU_PREVIEW_PIXELS : PREVIEW_PIXELS);
    // 高度照專案比例重算：預覽框的寬高各自取整數，比例差一點點就會留下細細的黑邊。
    const stage = this.prepare({ width: pixels.width, height: Math.max(1, Math.round((pixels.width * project.height) / project.width)) }, project);
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;

    const previous = index > 0 && segment && needsPrevious(segment.transitions) ? segments[index - 1]! : null;
    const adjacent = previous !== null && Math.abs(previous.end - segment!.start) < 0.5 / project.fps;
    const wanted = adjacent ? `${previous.clipId}|${previous.end}|${previous.sourceStart}|${this.stageKey}` : null;
    if (frame.playing && wanted && index !== this.lastIndex && this.lastIndex === index - 1) {
      // 剛從前一段播過來：畫布上就是它的最後一格。
      stage.hold(this.canvas);
      this.held = wanted;
    }
    const shown = frame.expected ? elementSource(frame.element) : null;
    if (frame.expected && !shown) return;
    const now = shown && segment && settledAt(segment, time, 1 / project.fps) ? { stage, segment, at: shown.still ?? shown.moment } : null;
    if (frame.playing && now && this.painted?.stage === stage && this.painted.segment === segment && this.painted.at === now.at
      && performance.now() - this.lastPaint < SAME_FRAME_MS) return;
    const picture = shown && segment ? steadied(segment, shown, frame.media) : shown;
    const source = picture && segment ? this.cutout.dress(segment, picture, { media: frame.media, box: stage.size, use: "main", playing: frame.playing }) : picture;
    if (source === "waiting") return;
    if (wanted && this.held !== wanted && heldTransitionAt(segment!.transitions, time - segment!.start, 1 / project.fps)) {
      stage.holdFrame(null, null, 0);
      if (!frame.playing) void this.grab(wanted, previous!, frame);
    }
    stage.draw(ctx, segment, source, time);
    // 給測試看的：現在畫的是哪一段，去背好了沒。
    this.canvas.dataset.cutout = !segment || !isCutOut(segment) ? "none" : segment.person && !source?.person ? "waiting" : "done";
    this.painted = now;
    this.lastIndex = index;
    this.lastPaint = performance.now();
  }

  dispose(): void {
    this.disposed = true;
    this.cutout.dispose();
    this.stage?.dispose();
    this.stage = null;
    this.painted = null;
    this.held = null;
    releaseCanvas(this.canvas);
  }

  /** 大小或專案設定變了才重建。 */
  private prepare(size: Size, project: StageProject): Stage {
    const key = [size.width, size.height, project.width, project.height, project.fps, project.backdrop].join("x");
    if (this.stage && key === this.stageKey) return this.stage;
    this.stage?.dispose();
    this.stage = new Stage(size, project, this.graders);
    this.stageKey = key;
    this.held = null;
    if (this.canvas.width !== size.width || this.canvas.height !== size.height) {
      this.canvas.width = size.width;
      this.canvas.height = size.height;
    }
    return this.stage;
  }

  private async grab(key: string, previous: VisualSegment, frame: PreviewFrame): Promise<void> {
    if (this.grabbing === key) return;
    this.grabbing = key;
    const linked = frame.media.get(previous.assetId);
    const step = 1 / frame.project.fps;
    const time = previous.end - step;
    const cutouts = new CutoutSupply(frame.media, this.canvas, "main");
    let raster: Raster | null = null;
    let source: FrameSource | null = null;
    try {
      raster = linked ? await grabStill(linked, previous, time, step, this.canvas) : null;
      const plain = raster && steadied(previous, rasterSource(raster), frame.media);
      source = plain && (await cutouts.dress(previous, plain).catch(() => plain));
    } catch {
      // 解不出來（例如檔案被系統清掉）：前一段當成黑畫面，不讓預覽整個停住。
    }
    // 等的時候使用者可能已經移到別的地方、改了大小或離開：只有還是同一格要用才放進去。
    const current = this.grabbing === key && !this.disposed && this.stage && key.endsWith(this.stageKey);
    if (current) {
      this.stage!.holdFrame(previous, source, time);
      this.held = key;
      this.grabbing = null;
      this.onReady();
    }
    releaseCanvas(raster?.canvas ?? null);
    cutouts.release();
  }
}

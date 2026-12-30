import type { GraderPool } from "./colorGl";
import { CutoutSupply } from "./cutoutFrames";
import { rasterSource } from "./frames";
import { rasterizeImage, releaseCanvas, type Raster } from "./image";
import { LayerPictures } from "./layerPictures";
import type { LinkedMedia } from "./library";
import { isCutOut, segmentIndexAt, sourceTimeAt, type SideView, type VisualSegment } from "./plan";
import type { Size } from "./placement";
import { PreviewCutout } from "./previewCutout";
import { elementSource, type PictureElement } from "./shownFrame";
import { panelOf, sidePicture, sideStill } from "./sidePicture";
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
/** 並排的其他格還沒讀好時，播放中最多等這麼久（先留著上一張），再久就先畫好了的那幾格，不要整個畫面卡住。 */
const BESIDE_WAIT_MS = 300;
/** 播放時提早幾秒把下一段並排的其他畫面讀好：輪到它時才開始讀的話，那一格會先空一下。 */
const BESIDE_AHEAD_SECONDS = 1.5;

/** 顯示大小（CSS 像素）換成畫布像素：照螢幕的密度，但總數不超過 limit。 */
export function previewPixels(box: Size, limit: number): Size {
  const ratio = Math.min(3, window.devicePixelRatio || 1);
  const scale = Math.min(ratio, Math.sqrt(limit / Math.max(1, box.width * box.height)));
  return { width: Math.max(1, Math.round(box.width * scale)), height: Math.max(1, Math.round(box.height * scale)) };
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
  /** 畫布上現在是哪一段；空隙是 null。 */
  private lastSegment: VisualSegment | null = null;
  /** 是它的哪一格；還會自己變的（正在轉場、去背還在算）是 null。 */
  private painted: { stage: Stage; segment: VisualSegment; at: unknown } | null = null;
  /** 留著的是哪一段的最後一格、正在解哪一段的。 */
  private held: string | null = null;
  private grabbing: string | null = null;
  private disposed = false;
  private readonly cutout: PreviewCutout;
  /** 並排的其他格的畫面從哪裡來。 */
  private readonly beside: LayerPictures;

  /** host：看不見的 <video> 放在哪個元素裡。onReady：前一段的最後一格解好了、去背算好了、並排的其他格讀好了，停住時請再畫一次。 */
  constructor(private readonly canvas: HTMLCanvasElement, host: HTMLElement, private readonly graders: GraderPool, private readonly onReady: () => void) {
    this.cutout = new PreviewCutout(onReady);
    this.beside = new LayerPictures(host, graders, onReady);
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
    const own = frame.expected ? elementSource(frame.element) : null;
    if (frame.expected && !own) return;
    const arranged = this.arrange(frame, index, own, stage.size);
    if (arranged === "waiting") return;
    const at = arranged ? arranged.at : own?.still ?? own?.moment;
    const now = at !== undefined && segment && settledAt(segment, time, 1 / project.fps) ? { stage, segment, at } : null;
    if (frame.playing && now && this.painted?.stage === stage && this.painted.segment === segment && this.painted.at === now.at
      && performance.now() - this.lastPaint < SAME_FRAME_MS) return;
    const picture = arranged ? arranged.picture : own && segment ? steadied(segment, own, frame.media) : own;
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
    this.lastSegment = segment;
    this.lastPaint = performance.now();
  }

  /** 停止播放：並排的其他格也停在現在這一格。 */
  stop(): void {
    this.beside.stop();
  }

  dispose(): void {
    this.disposed = true;
    this.cutout.dispose();
    this.beside.dispose();
    this.stage?.dispose();
    this.stage = null;
    this.painted = null;
    this.lastSegment = null;
    this.held = null;
    releaseCanvas(this.canvas);
  }

  /**
   * 並排的這一段現在排好的樣子（own 是播放器給的、這一段自己的畫面）；不是並排是 null。at：每一格現在各是哪一張，都沒變就不用重畫。
   * waiting：其他格還在讀，先留著畫布上那一張。播放時快輪到的下一段，也先把它的其他格讀好、跳到開頭。
   */
  private arrange(frame: PreviewFrame, index: number, own: FrameSource | null, box: Size): { at: string | undefined; picture: FrameSource } | "waiting" | null {
    const { segments, media, project, time, playing } = frame;
    const segment = segments[index];
    const used = new Set<string>();
    const read = (one: VisualSegment, side: SideView, moment: { time: number; playing: boolean }) => {
      const panel = panelOf(one, side, media, project);
      const sources = panel.cells.map((cell, position) => {
        if (position === side.own) return own && steadied(cell.segment, own, media);
        const linked = media.get(cell.segment.assetId);
        if (!linked) return null;
        const slot = `${one.clipId}|${position}`;
        used.add(slot);
        return this.beside.at(slot, cell.segment, linked, { ...moment, fps: project.fps, box });
      });
      return { side, panel, sources };
    };
    const now = segment?.side ? read(segment, segment.side, { time, playing }) : null;
    const next = segments[index + 1];
    if (playing && next?.side && next.start - time < BESIDE_AHEAD_SECONDS) read(next, next.side, { time: next.start, playing: false });
    this.beside.keep((slot) => used.has(slot));
    if (!now) return null;
    const { side, panel, sources } = now;
    if (sources.includes("waiting") && this.lastSegment === segment && (!playing || performance.now() - this.lastPaint < BESIDE_WAIT_MS)) return "waiting";
    const ready = sources.map((source) => (source === "waiting" ? null : source));
    const marks = ready.map((source) => source?.still ?? source?.moment);
    const at = marks.includes(undefined) ? undefined : marks.join("|");
    const still = ready.every((source) => source?.still !== undefined) ? at : undefined;
    return { at, picture: sidePicture(side, panel, ready, project, time, still) };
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
    const { media, project } = frame;
    const step = 1 / project.fps;
    const time = previous.end - step;
    const cutouts = new CutoutSupply(media, this.canvas, "main");
    const rasters: Raster[] = [];
    const still = async (segment: VisualSegment): Promise<FrameSource | null> => {
      const linked = media.get(segment.assetId);
      const raster = linked ? await grabStill(linked, segment, time, step, this.canvas) : null;
      if (!raster) return null;
      rasters.push(raster);
      return steadied(segment, rasterSource(raster), media);
    };
    let source: FrameSource | null = null;
    try {
      const plain = await (previous.side ? sideStill(previous, previous.side, media, project, time, still) : still(previous));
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
    rasters.forEach(({ canvas }) => releaseCanvas(canvas));
    cutouts.release();
  }
}

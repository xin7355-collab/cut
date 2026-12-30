import { formatClock, isFrozen } from "@cut/project-adapter";
import type { GradeUse, GraderPool } from "./colorGl";
import { gradeKey } from "./color";
import { CutoutSupply } from "./cutoutFrames";
import type { OpenedAsset } from "./decode";
import { forwardFrames, rasterizeFrame, rasterSource, reverseFrames, stillFrames, type FrameReader } from "./frames";
import { gradeRaster, rasterizeImage, releaseCanvas, type Raster } from "./image";
import type { LinkedMedia } from "./library";
import { isCutOut, segmentIndexAt, sourceTimeAt, type Segment, type SideView, type VisualSegment } from "./plan";
import type { Size } from "./placement";
import { panelOf, sidePicture, type SidePanel } from "./sidePicture";
import { steadied, stillZoom, type FrameSource } from "./stage";
import { unreadable } from "./unreadable";

/** 取格時往後偏一點點：避免 2.9999999 秒這種浮點誤差拿到上一格。比 240 fps 的一格（4 毫秒）小很多。 */
const SAMPLE_NUDGE = 1e-4;
const EPSILON = 1e-6;

/** 整段都是同一張畫面：照片，或影片的定格。 */
function isStill(segment: VisualSegment): boolean {
  return segment.kind === "image" || isFrozen(segment.timing ?? null);
}

/** 靜止畫面的濾鏡先套好、之後每格直接貼。去背的不行：要先去背再調色，兩件一起在畫的時候做。 */
function gradedOnce(segment: VisualSegment): boolean {
  return segment.grade !== undefined && !isCutOut(segment);
}

/** 同一張畫面、同一個大小、同一組濾鏡才能沿用已經縮放、套好色的畫布。 */
function stillKey(segment: VisualSegment): string {
  return [segment.assetId, segment.kind === "image" ? "" : segment.sourceStart, stillZoom(segment), gradedOnce(segment) ? gradeKey(segment.grade!) : ""].join("|");
}

export interface TrackContext {
  media: ReadonlyMap<string, LinkedMedia>;
  /** 打開的影片；照片不在裡面（畫到那一段才解）。 */
  opened: ReadonlyMap<string, OpenedAsset>;
  graders: GraderPool;
  /** 輸出的大小。 */
  size: Size;
  /** 專案的大小：並排怎麼排照它算，和預覽才會一樣。 */
  project: Size;
  fps: number;
  frameCount: number;
  /** 同時有幾支影片一起讀（並排的每一格各一支）。 */
  sharing?: number;
}

/**
 * 輸出時一條畫面軌的畫面：一格一格往後要。換段時關掉上一段的解碼器；照片與定格只解一次，
 * 連續兩段是同一張、同一個大小、同一個濾鏡時沿用，用不到了就立刻放掉（一張 4K 照片約 32 MB）。
 */
export class TrackFrames {
  private index = -1;
  private hint = 0;
  private reader: FrameReader | null = null;
  private still: { key: string; raster: Raster } | null = null;
  /** 現在這一段是並排的：每一格各自一條，自己讀自己的。still：每一格都是照片、定格時，整段共用的記號。 */
  private beside: { panel: SidePanel; tracks: TrackFrames[]; still: object | undefined } | null = null;
  private readonly cutouts: CutoutSupply;

  constructor(private readonly segments: readonly VisualSegment[], private readonly context: TrackContext, private readonly use: GradeUse) {
    this.cutouts = new CutoutSupply(context.media, context.size, use);
  }

  /** 第 frame 格要畫哪一段、什麼畫面；空隙是 null。每一格都要依序呼叫一次：解碼器只能往後讀。under：這一格有字躲在人後面，人在哪也要一起準備好。 */
  async at(frame: number, under = false): Promise<{ segment: VisualSegment; source: FrameSource | null } | null> {
    const index = segmentIndexAt(this.segments, frame / this.context.fps, this.hint);
    const segment = index >= 0 ? this.segments[index]! : null;
    if (index !== this.index) {
      await this.reader?.close();
      this.reader = null;
      await this.closeBeside();
      this.index = index;
      if (!segment || segment.side || !isStill(segment) || this.still?.key !== stillKey(segment)) this.releaseStill();
      if (segment) {
        this.hint = index;
        if (segment.side) this.beside = this.openBeside(segment, segment.side);
        else this.reader = await this.read(segment, frame, () => this.open(segment, frame));
      }
    }
    if (segment?.side && this.beside) {
      const { panel, tracks, still } = this.beside;
      const pictures = await Promise.all(tracks.map((track) => track.at(frame)));
      const { project, fps } = this.context;
      const picture = sidePicture(segment.side, panel, pictures.map((one) => one?.source ?? null), project, frame / fps, still);
      return { segment, source: await this.cutouts.dress(segment, picture, under) };
    }
    const { reader } = this;
    const source = segment && reader ? await this.read(segment, frame, () => reader.next()) : null;
    return segment && { segment, source: source && (await this.cutouts.dress(segment, steadied(segment, source, this.context.media), under)) };
  }

  /** 解不開時說得出是哪一支、時間軸第幾秒。 */
  private async read<T>(segment: VisualSegment, frame: number, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw unreadable(error, this.context.media.get(segment.assetId)!.file.name, `在時間軸 ${formatClock(frame / this.context.fps)} 附近`);
    }
  }

  /** 第 frame 格要換到的下一段；同一段、空隙是 null。 */
  entering(frame: number): VisualSegment | null {
    const index = segmentIndexAt(this.segments, frame / this.context.fps, this.hint);
    return index >= 0 && index !== this.index ? this.segments[index]! : null;
  }

  async close(): Promise<void> {
    const { reader } = this;
    this.reader = null;
    this.index = -1;
    this.releaseStill();
    this.cutouts.release();
    await reader?.close();
    await this.closeBeside();
  }

  private openBeside(segment: VisualSegment, side: SideView): NonNullable<TrackFrames["beside"]> {
    const { context, use } = this;
    const panel = panelOf(segment, side, context.media, context.project);
    return {
      panel,
      tracks: panel.cells.map((cell) => new TrackFrames([cell.segment], { ...context, sharing: panel.cells.length }, use)),
      still: panel.cells.every((cell) => isStill(cell.segment)) ? {} : undefined,
    };
  }

  private async closeBeside(): Promise<void> {
    const { beside } = this;
    this.beside = null;
    for (const track of beside?.tracks ?? []) await track.close();
  }

  private releaseStill(): void {
    releaseCanvas(this.still?.raster.canvas ?? null);
    this.still = null;
  }

  /** 從第 firstFrame 格開始讀這一段。 */
  private async open(segment: VisualSegment, firstFrame: number): Promise<FrameReader> {
    const { media, opened, graders, size, fps, frameCount, sharing } = this.context;
    const { file, info } = media.get(segment.assetId)!;
    const zoom = stillZoom(segment);
    if (isStill(segment)) {
      if (!this.still) {
        const asset = opened.get(segment.assetId);
        const raster = segment.kind === "image"
          ? await rasterizeImage(file, file.name, size, zoom)
          : await rasterizeFrame(asset!.videoSink!, asset!.startTime + sourceTimeAt(segment, segment.start) + SAMPLE_NUDGE, size, zoom);
        if (raster) {
          this.still = { key: stillKey(segment), raster };
          if (gradedOnce(segment)) gradeRaster(raster, segment.grade!, graders.get(this.use));
        }
      }
      return stillFrames(this.still && { ...rasterSource(this.still.raster, gradedOnce(segment)), still: this.still });
    }
    const asset = opened.get(segment.assetId)!;
    const timestamps = frameTimestamps(segment, asset, fps, firstFrame, frameCount);
    if (!segment.timing?.reverse) return forwardFrames(asset.videoSink!, timestamps);
    return reverseFrames(asset.videoSink!, [...timestamps], { width: info.width ?? size.width, height: info.height ?? size.height }, size, zoom, sharing);
  }
}

/** 這個片段從 firstFrame 起的每一格要用素材的哪個時間點（依序）。 */
function* frameTimestamps(segment: Segment, asset: OpenedAsset, fps: number, firstFrame: number, frameCount: number): Generator<number> {
  for (let frame = firstFrame; frame < frameCount; frame += 1) {
    const time = frame / fps;
    if (time >= segment.end - EPSILON) return;
    yield asset.startTime + sourceTimeAt(segment, time, 1 / fps) + SAMPLE_NUDGE;
  }
}

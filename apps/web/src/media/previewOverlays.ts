import type { CaptionView, GraphicView } from "@cut/project-adapter";
import { CaptionPainter, type CaptionLooks } from "./captionPainter";
import { activeCaptions } from "./captions";
import type { GraderPool } from "./colorGl";
import { releaseCanvas } from "./image";
import { LayerPictures } from "./layerPictures";
import type { LinkedMedia } from "./library";
import { isCutOut, segmentIndexAt, type VisualSegment } from "./plan";
import type { Size } from "./placement";
import { PreviewCutout } from "./previewCutout";
import { PREVIEW_PIXELS, previewPixels } from "./previewStage";
import { Stage, steadied, type FrameSource, type StageProject } from "./stage";
import { TitlePainter } from "./titles";

export interface OverlayFrame {
  tracks: readonly (readonly VisualSegment[])[];
  media: ReadonlyMap<string, LinkedMedia>;
  time: number;
  /** 預覽框的大小（CSS 像素）。 */
  box: Size;
  project: StageProject;
  playing: boolean;
}

/**
 * 停住時的樣子：不套轉場。剛好停在開頭（還在淡入）的話什麼都看不到，剛加上去、改了大小都會以為沒有用；
 * 播放時才照實際的動畫。字卡也是這樣。
 */
function settled({ transitions: _, ...segment }: VisualSegment): VisualSegment {
  return segment;
}

/** null：這一刻沒有東西；waiting：有，但畫面還沒讀好。 */
type Layer = { segment: VisualSegment; source: FrameSource | "waiting" } | null;

/** 預覽時疊在主畫面上的東西：子母畫面的影片、圖片、浮水印。畫在另一張透明的畫布上，和輸出同一套畫法（Stage.overlay）。 */
export class PreviewOverlays {
  /** 每一層的畫面從哪裡來。 */
  private readonly pictures: LayerPictures;
  /** 第幾層 → 那一層的去背；沒有去背的層沒有。 */
  private readonly cutouts = new Map<number, PreviewCutout>();
  private stage: Stage | null = null;
  private stageKey = "";
  /** 畫布上現在是哪幾段。 */
  private shown = "";

  /** host：看不見的 <video> 放在哪個元素裡。onReady：畫面讀好了，停住時請再畫一次。 */
  constructor(private readonly canvas: HTMLCanvasElement, host: HTMLElement, private readonly graders: GraderPool, private readonly onReady: () => void) {
    this.pictures = new LayerPictures(host, graders, onReady);
  }

  paint(frame: OverlayFrame): void {
    const { tracks, time, box, project } = frame;
    if (!box.width || !box.height) return;
    const pixels = previewPixels(box, PREVIEW_PIXELS);
    const layers = tracks.map((segments, level): Layer => {
      const slot = `overlay-${level}` as const;
      const segment = segments[segmentIndexAt(segments, time)];
      const linked = segment && frame.media.get(segment.assetId);
      if (!segment || !linked || segment.kind !== linked.info.kind) {
        this.pictures.rest(slot);
        return null;
      }
      const shown = this.pictures.at(slot, segment, linked, { time, fps: project.fps, playing: frame.playing, box: pixels }, slot);
      const picture = shown && shown !== "waiting" ? steadied(segment, shown, frame.media) : shown;
      const source = picture && picture !== "waiting" && isCutOut(segment)
        ? this.cutoutOf(level).dress(segment, picture, { media: frame.media, box: pixels, use: slot, playing: frame.playing })
        : picture;
      return source && { segment: frame.playing ? segment : settled(segment), source };
    });
    this.pictures.keep((slot) => Number(slot.slice("overlay-".length)) < tracks.length);
    for (const [level, cutout] of this.cutouts) {
      if (level < tracks.length) continue;
      cutout.dispose();
      this.cutouts.delete(level);
    }

    const shown = layers.map((layer) => layer?.segment.clipId ?? "").join("|");
    // 正在跳到新的位置：先留著上一張，不要閃一下空白。
    if (shown === this.shown && layers.some((layer) => layer?.source === "waiting")) return;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const stage = this.prepare(pixels, project);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    layers.forEach((layer, level) => {
      if (layer && layer.source !== "waiting") stage.overlay(ctx, layer.segment, layer.source, time, level);
    });
    this.shown = shown;
  }

  /** 停止播放：子母畫面也停在現在這一格。 */
  stop(): void {
    this.pictures.stop();
  }

  dispose(): void {
    this.pictures.dispose();
    this.cutouts.forEach((cutout) => cutout.dispose());
    this.cutouts.clear();
    this.stage?.dispose();
    this.stage = null;
    releaseCanvas(this.canvas);
  }

  private prepare(size: Size, project: StageProject): Stage {
    const key = [size.width, size.height, project.width, project.height].join("x");
    if (this.stage && key === this.stageKey) return this.stage;
    this.stage?.dispose();
    this.stage = new Stage(size, project, this.graders);
    this.stageKey = key;
    this.canvas.width = size.width;
    this.canvas.height = size.height;
    return this.stage;
  }

  private cutoutOf(level: number): PreviewCutout {
    let cutout = this.cutouts.get(level);
    if (!cutout) {
      cutout = new PreviewCutout(this.onReady);
      this.cutouts.set(level, cutout);
    }
    return cutout;
  }
}

/** 文字用的畫布照螢幕的密度開，字才不會糊。 */
function sharpSize(box: Size): Size {
  const ratio = Math.min(3, window.devicePixelRatio || 1);
  return { width: Math.round(box.width * ratio), height: Math.round(box.height * ratio) };
}

/** 預覽上的字幕：和輸出同一套排版（captionPainter.ts），這裡看到的位置、大小、換行就是輸出的樣子。 */
export class PreviewCaptions {
  private painter: CaptionPainter | null = null;
  private looks: CaptionLooks | null = null;
  private key = "";
  /** 畫布上現在是哪幾句；null 是要重畫。 */
  private shown: readonly CaptionView[] | null = null;

  constructor(private readonly canvas: HTMLCanvasElement) {}

  /** looks 換了一個新的物件就全部重排，所以沒變的時候要傳同一個。 */
  paint(captions: readonly CaptionView[], looks: CaptionLooks, time: number, box: Size, project: Size, playing: boolean): void {
    if (!box.width || !box.height) return;
    const size = sharpSize(box);
    const key = [size.width, size.height, project.width, project.height].join("x");
    if (key !== this.key) {
      this.key = key;
      this.canvas.width = size.width;
      this.canvas.height = size.height;
      this.painter = null;
    }
    if (!this.painter || looks !== this.looks) {
      this.painter = new CaptionPainter(size, project, looks);
      this.looks = looks;
      this.shown = null;
    }
    const visible = activeCaptions(captions, time);
    const same = this.shown?.length === visible.length && visible.every((caption, index) => caption === this.shown![index]);
    // 逐字變色每一格都不一樣；其他時候同一句只畫一次，播放時省電。
    if (same && (!looks.karaoke || !visible.length)) return;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, size.width, size.height);
    this.painter.draw(ctx, visible, time, !playing);
    this.shown = visible;
  }

  /** 字型剛下載好：字寬變了，重新排版。 */
  refresh(): void {
    this.painter = null;
  }

  dispose(): void {
    this.painter = null;
    releaseCanvas(this.canvas);
  }
}

/** 預覽上的字卡、貼圖：另一張透明的畫布（在字幕上面，和輸出的順序一樣）。 */
export class PreviewTitles {
  private painter: TitlePainter | null = null;
  private key = "";
  private blank = true;

  constructor(private readonly canvas: HTMLCanvasElement) {}

  paint(titles: readonly GraphicView[], time: number, box: Size, project: Size, playing: boolean): void {
    if (!box.width || !box.height) return;
    const size = sharpSize(box);
    const key = [size.width, size.height, project.width, project.height].join("x");
    if (!this.painter || key !== this.key) {
      this.painter?.clear();
      this.painter = new TitlePainter(size, project);
      this.key = key;
      this.canvas.width = size.width;
      this.canvas.height = size.height;
      this.blank = true;
    }
    const visible = titles.filter((title) => time >= title.start && time < title.end);
    if (!visible.length && this.blank) return;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, size.width, size.height);
    this.painter.draw(ctx, visible, time, !playing);
    this.blank = !visible.length;
  }

  /** 字型剛下載好：已經畫好的圖是用備援字型畫的，全部重來。 */
  refresh(): void {
    this.painter?.clear();
  }

  dispose(): void {
    this.painter?.clear();
    this.painter = null;
    releaseCanvas(this.canvas);
  }
}

import { activeCaptions, drawCaptionLayout, layoutCaptions } from "./captions";
import { FrameGrader } from "./colorGl";
import { captionFontRequests, fontNotes, loadCaptionFonts, withoutFamilies } from "./fonts";
import { rasterSource } from "./frames";
import { canvasOf, releaseCanvas, type Raster } from "./image";
import type { LinkedMedia } from "./library";
import { outputSize, segmentIndexAt, type RenderPlan, type VisualSegment } from "./plan";
import type { Size } from "./placement";
import { grabStill } from "./previewStage";
import { Stage } from "./stage";
import { heldTransitionAt } from "./transitions";

/** 字型最多等多久：等不到就用手機內建的字型。 */
const FONT_TIMEOUT_MS = 15_000;

export interface FrameOptions {
  plan: RenderPlan;
  media: ReadonlyMap<string, LinkedMedia>;
  time: number;
  size: Size;
  captions: boolean;
}

export interface RenderedFrame {
  canvas: HTMLCanvasElement;
  notes: string[];
}

/** 時間軸某一刻的完整畫面（位置、濾鏡、轉場、字幕），和輸出的影片同一套畫法。用完要 releaseCanvas。 */
export async function renderFrame({ plan, media, time, size, captions }: FrameOptions): Promise<RenderedFrame> {
  const step = 1 / plan.fps;
  const notes: string[] = [];
  let grader: FrameGrader | null = null;
  const stage = new Stage(size, plan, plan.fps, () => (grader ??= new FrameGrader(() => undefined)));
  const { canvas, ctx } = canvasOf(size);
  const rasters: Array<Raster | null> = [];
  const still = async (segment: VisualSegment, at: number) => {
    const linked = media.get(segment.assetId);
    const raster = linked ? await grabStill(linked, segment, at, step, size) : null;
    rasters.push(raster);
    return raster && rasterSource(raster);
  };
  try {
    const index = segmentIndexAt(plan.video, time);
    const segment = plan.video[index] ?? null;
    const previous = index > 0 ? plan.video[index - 1]! : null;
    // 停在「前後兩段合在一起」的轉場裡：先畫好前一段的最後一格。
    if (segment && previous && Math.abs(previous.end - segment.start) < step / 2 && heldTransitionAt(segment.transitions, time - segment.start, step)) {
      stage.holdFrame(previous, await still(previous, previous.end - step), previous.end - step);
    }
    stage.draw(ctx, segment, segment ? await still(segment, time) : null, time);
    const active = captions && plan.captionStyle ? activeCaptions(plan.captions, time) : [];
    if (active.length && plan.captionStyle) {
      const current = plan.captions.filter((caption) => time >= caption.start && time < caption.end);
      const report = await loadCaptionFonts(captionFontRequests(plan.captionStyle, current), { timeoutMs: FONT_TIMEOUT_MS, retryFailed: true });
      notes.push(...fontNotes(report));
      const style = report.failed.length ? withoutFamilies(plan.captionStyle, report.failed) : plan.captionStyle;
      const layout = layoutCaptions(active, style, size, plan.height, (text, font) => {
        ctx.font = font;
        return ctx.measureText(text).width;
      });
      if (layout) drawCaptionLayout(ctx, layout);
    }
    return { canvas, notes };
  } catch (error) {
    releaseCanvas(canvas);
    throw error;
  } finally {
    rasters.forEach((raster) => releaseCanvas(raster?.canvas ?? null));
    stage.dispose();
    (grader as FrameGrader | null)?.dispose();
  }
}

const JPEG_QUALITY = 0.92;

/** 把某一刻存成照片（JPEG，和 1080p 影片一樣大）：當封面用。 */
export async function renderCover(options: Omit<FrameOptions, "size"> & { fileName: string }): Promise<{ file: File; notes: string[] }> {
  const { canvas, notes } = await renderFrame({ ...options, size: outputSize(options.plan.width, options.plan.height, "1080p") });
  try {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
    if (!blob) throw new Error("瀏覽器沒辦法把畫面存成照片：關掉其他分頁後再試一次");
    return { file: new File([blob], options.fileName, { type: "image/jpeg" }), notes };
  } finally {
    releaseCanvas(canvas);
  }
}

import type { GraphicView } from "@cut/project-adapter";
import { CaptionPainter } from "./captionPainter";
import { GraderPool, type GradeUse } from "./colorGl";
import { CutoutSupply } from "./cutoutFrames";
import { fontNotes, fontRequests, loadFonts, withoutFamilies } from "./fonts";
import { rasterSource } from "./frames";
import { canvasOf, gradeRaster, releaseCanvas, type Raster } from "./image";
import type { LinkedMedia } from "./library";
import { isCutOut, outputSize, segmentIndexAt, type RenderPlan, type VisualSegment } from "./plan";
import type { Size } from "./placement";
import { grabStill } from "./previewStage";
import { labelFonts, sideStill } from "./sidePicture";
import { atRest, Stage, steadied, type DrawUnder, type FrameSource } from "./stage";
import { isUnder, TitlePainter, underAt } from "./titles";
import { heldTransitionAt } from "./transitions";
import { voiceOf } from "./voiceMeter";

/** 字型最多等多久：等不到就用手機內建的字型。 */
const FONT_TIMEOUT_MS = 15_000;

export interface FrameOptions {
  plan: RenderPlan;
  media: ReadonlyMap<string, LinkedMedia>;
  time: number;
  size: Size;
  /** 要不要畫字幕；字卡、浮水印、子母畫面一定會畫。 */
  captions: boolean;
  /** 躲在人後面的改畫這個（量人擋到哪裡用，見 hideTitle.ts）；沒給就是專案裡的字卡。 */
  under?: DrawUnder;
}

export interface RenderedFrame {
  canvas: HTMLCanvasElement;
  notes: string[];
}

/** 時間軸某一刻的完整畫面（位置、濾鏡、轉場、疊加、字幕、字卡），和輸出的影片同一套畫法；字卡、疊加和停著的預覽一樣，不套進場、退場。用完要 releaseCanvas。 */
export async function renderFrame({ plan, media, time, size, captions, under: given }: FrameOptions): Promise<RenderedFrame> {
  const step = 1 / plan.fps;
  const notes: string[] = [];
  const graders = new GraderPool();
  const stage = new Stage(size, plan, graders);
  const titles = new TitlePainter(size, plan);
  const words = new TitlePainter(size, plan);
  const { canvas, ctx } = canvasOf(size);
  const rasters: Array<Raster | null> = [];
  const cutouts: CutoutSupply[] = [];
  const dressed = (segment: VisualSegment, source: FrameSource, use: GradeUse, under: boolean) => {
    const supply = new CutoutSupply(media, size, use);
    cutouts.push(supply);
    return supply.dress(segment, source, under);
  };
  const still = async (segment: VisualSegment, at: number, use: GradeUse, under = false): Promise<FrameSource | null> => {
    if (segment.side) return dressed(segment, await sideStill(segment, segment.side, media, plan, at, (cell) => still(cell, at, use)), use, under);
    const linked = media.get(segment.assetId);
    const raster = linked ? await grabStill(linked, segment, at, step, size) : null;
    rasters.push(raster);
    if (!raster) return null;
    // 照片可能是去背的圖檔：濾鏡要直接套在它自己的畫布上，透明的地方才留得住。這裡才要去背的，等畫的時候一起做。
    const graded = segment.kind === "image" && segment.grade !== undefined && !isCutOut(segment);
    if (graded) gradeRaster(raster, segment.grade!, graders.get(use));
    return dressed(segment, steadied(segment, rasterSource(raster, graded), media), use, under);
  };
  try {
    const index = segmentIndexAt(plan.video, time);
    const segment = plan.video[index] ?? null;
    const previous = index > 0 ? plan.video[index - 1]! : null;
    // 停在「前後兩段合在一起」的轉場裡：前一段的最後一格也要畫。
    const held = segment && previous && Math.abs(previous.end - segment.start) < step / 2 && heldTransitionAt(segment.transitions, time - segment.start, step)
      ? { segment: previous, at: previous.end - step } : null;
    const showing = (at: number) => (graphic: GraphicView) => at >= graphic.start && at < graphic.end;
    // 畫布不會等字型：字幕、字卡、並排標的字，都要先下載好才開始畫。
    const now = {
      captionStyle: captions ? plan.captionStyle : null,
      captions: captions ? plan.captions.filter((caption) => time >= caption.start && time < caption.end) : [],
      graphics: plan.graphics.filter((graphic) => showing(time)(graphic) || (held && showing(held.at)(graphic))),
    };
    const labels = labelFonts([segment, previous].filter((item) => item !== null));
    const report = await loadFonts(fontRequests(now.captionStyle, now.captions, [...now.graphics, ...labels]), { timeoutMs: FONT_TIMEOUT_MS, retryFailed: true });
    notes.push(...fontNotes(report));
    const drawn = withoutFamilies(now, report.failed);
    const hiddenAt = (at: number): DrawUnder | undefined => {
      const hidden = underAt(drawn.graphics, at);
      return given ?? (hidden.length ? (to) => words.draw(to, hidden, at, true) : undefined);
    };
    /** 主畫面的一格：at 那一刻有字躲在人後面的話，連人在哪一起準備好。 */
    const main = async (one: VisualSegment, at: number) => {
      const under = hiddenAt(at);
      return [one, await still(one, at, "main", under !== undefined), at, under] as const;
    };
    if (held) stage.holdFrame(...(await main(held.segment, held.at)));
    if (segment) stage.draw(ctx, ...(await main(segment, time)));
    else stage.draw(ctx, null, null, time, hiddenAt(time));
    for (const [level, segments] of plan.overlays.entries()) {
      const layer = segments[segmentIndexAt(segments, time)];
      const source = layer && (await still(layer, time, `overlay-${level}`));
      if (source) stage.overlay(ctx, atRest(layer), source, time, level);
    }
    new CaptionPainter(size, plan, { style: drawn.captionStyle, karaoke: plan.karaoke, voice: voiceOf(plan.audio, media) }).draw(ctx, drawn.captions, time, true);
    titles.draw(ctx, drawn.graphics.filter((title) => !isUnder(title)), time, true);
    return { canvas, notes };
  } catch (error) {
    releaseCanvas(canvas);
    throw error;
  } finally {
    rasters.forEach((raster) => releaseCanvas(raster?.canvas ?? null));
    cutouts.forEach((supply) => supply.release());
    stage.dispose();
    titles.clear();
    words.clear();
    graders.dispose();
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

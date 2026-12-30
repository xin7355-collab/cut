import { zoomAt, type SideCrop } from "@cut/project-adapter";
import { fontString } from "./captions";
import type { TitleFonts } from "./fonts";
import type { LinkedMedia } from "./library";
import { cellSizeOf, type SideView, type VisualSegment } from "./plan";
import type { Size } from "./placement";
import { cellScale, chooseLayout, coverRect, labelPlaces, sideLines, sideRects, within } from "./sideBySide";
import type { FrameSource, Paint } from "./stage";
import type { Rect } from "./transitions";

/**
 * 並排：把好幾個畫面排成一張和影片一樣大的畫面。排好之後就是一個普通的來源（FrameSource），
 * 位置、濾鏡、轉場、模糊背景都不必知道有並排這件事；預覽、輸出、封面都用這裡，看到的才會是輸出的樣子。
 */

/** 標的字：黑體粗體，和字幕、字卡共用自己帶的字型。 */
export const LABEL_FONT = { fontFamily: "Noto Sans TC", bold: true, italic: false };
/** 標的字多大、線多粗：短邊的幾成。 */
const LABEL_SIZE = 0.055;
const LINE_WIDTH = 0.006;
/** 底色四周的留白：字級的幾倍。 */
const LABEL_PADDING = { x: 0.5, y: 0.22 };
const LABEL_BACK = "rgba(0, 0, 0, 0.55)";
/** 還沒讀好、沒連結的那一格：深灰，看得出那裡有一格，不是壞掉。 */
const EMPTY_CELL = "#1e293b";
/** 前一格往下一格底下多畫一點：片段轉過、縮放過的時候，兩格的邊各自是半透明的，中間會透出一條黑線。 */
const SEAM = 2;

/** 這一段要怎麼排：每一格的位置（佔整張的幾成），和照那一格放大過的片段。 */
export interface SidePanel {
  rects: readonly Rect[];
  /** transform.scale 是這一格的畫面要放大幾倍（和一般片段同一種記法），照片、停住的那一格才知道要先縮成多大。 */
  cells: readonly { segment: VisualSegment; crop: SideCrop }[];
}

export function panelOf(segment: VisualSegment, side: SideView, media: ReadonlyMap<string, LinkedMedia>, project: Size): SidePanel {
  const sizes = side.cells.map((cell) => cellSizeOf(media, cell));
  const rects = sideRects(side.layout ?? chooseLayout(sizes, project), side.cells.length, project);
  const outer = segment.transform?.scale ?? 1;
  return {
    rects,
    cells: side.cells.map((cell, index) => ({
      crop: cell.crop,
      segment: { ...cell.segment, transform: { x: 0, y: 0, scale: cellScale(sizes[index], rects[index]!, project, cell.crop) * outer, rotation: 0, opacity: 1 } },
    })),
  };
}

/**
 * 排好的那一張。sources 照格子的順序，沒有的（還沒讀好、沒連結）是 null；time 是時間軸第幾秒（慢慢推近用）。
 * still：每一格都是同一張（照片、定格）時，給一個整段都不變的記號，模糊背景做一次就能一直用。
 */
export function sidePicture(side: SideView, panel: SidePanel, sources: readonly (FrameSource | null)[], project: Size, time: number, still?: unknown): FrameSource {
  const { rects, cells } = panel;
  const arranged = (paintOf: (source: FrameSource) => Paint): Paint => (ctx, rect) => {
    cells.forEach(({ segment, crop }, index) => {
      const area = overlapped(within(rects[index]!, rect), rect);
      const source = sources[index];
      ctx.save();
      ctx.beginPath();
      ctx.rect(area.x, area.y, area.width, area.height);
      ctx.clip();
      if (source) {
        const zoom = segment.motion ? zoomAt(segment.motion, (time - segment.start) / (segment.end - segment.start)) : 1;
        paintOf(source)(ctx, squeezed(area, (cell) => coverRect(source, cell, zoom === 1 ? crop : { ...crop, zoom: crop.zoom * zoom }), rect.width / rect.height / (project.width / project.height)));
      } else {
        ctx.fillStyle = EMPTY_CELL;
        ctx.fillRect(area.x, area.y, area.width, area.height);
      }
      ctx.restore();
    });
  };
  return {
    width: project.width,
    height: project.height,
    cells: rects,
    ...(still === undefined ? {} : { still }),
    draw: arranged(({ draw }) => draw),
    ...(sources.some((source) => source?.unmasked) ? { unmasked: arranged(({ draw, unmasked }) => unmasked ?? draw) } : {}),
    ...(side.line || side.labels ? { over: (ctx: CanvasRenderingContext2D, rect: Rect) => drawMarks(ctx, side, rects, rect) } : {}),
  };
}

/** 停住的一張（封面、轉場裡前一段的最後一格）：read 解出每一格在 time 那一刻的畫面。一格一格來，不同時開好幾支影片。 */
export async function sideStill(segment: VisualSegment, side: SideView, media: ReadonlyMap<string, LinkedMedia>, project: Size, time: number, read: (cell: VisualSegment) => Promise<FrameSource | null>): Promise<FrameSource> {
  const panel = panelOf(segment, side, media, project);
  const sources: (FrameSource | null)[] = [];
  for (const cell of panel.cells) sources.push(await read(cell.segment));
  return sidePicture(side, panel, sources, project, time);
}

/**
 * 整張被壓扁時（squeeze：寬高比變成原本的幾倍；給 AI 看的圖一律壓成正方形），格子裡的畫面要跟著一起壓扁，不是照壓扁後的格子重新裁一次——
 * 那樣 AI 看到的人和真正畫出來的人位置不同，遮罩就對不上。
 */
function squeezed(area: Rect, cover: (area: Rect) => Rect, squeeze: number): Rect {
  const { x, y, width, height } = cover({ ...area, x: area.x / squeeze, width: area.width / squeeze });
  return { x: x * squeeze, y, width: width * squeeze, height };
}

/** 不是最右邊、最下面的格子往外多一點，下一格會蓋上來。 */
function overlapped(cell: Rect, area: Rect): Rect {
  const wide = area.x + area.width - (cell.x + cell.width) > 0.5 ? SEAM : 0;
  const high = area.y + area.height - (cell.y + cell.height) > 0.5 ? SEAM : 0;
  return { ...cell, width: cell.width + wide, height: cell.height + high };
}

/** 中間的線、每一格標的字：濾鏡套好之後才畫，選了黑白濾鏡，白線還是白的、字也清楚。 */
function drawMarks(ctx: CanvasRenderingContext2D, side: SideView, rects: readonly Rect[], area: Rect): void {
  const short = Math.min(area.width, area.height);
  if (side.line) {
    ctx.fillStyle = side.line;
    for (const { x, y, width, height } of sideLines(rects, area, Math.max(1, short * LINE_WIDTH))) ctx.fillRect(x, y, width, height);
  }
  if (!side.labels) return;
  ctx.save();
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  labelPlaces(rects, area).forEach((place, index) => {
    const text = side.labels![index]?.trim();
    if (!text) return;
    // 字太多放不進這一格就縮小，不換行、不超出去。
    let size = short * LABEL_SIZE;
    ctx.font = fontString(LABEL_FONT, size);
    const wide = ctx.measureText(text).width + 2 * LABEL_PADDING.x * size;
    if (wide > place.width) {
      size *= place.width / wide;
      ctx.font = fontString(LABEL_FONT, size);
    }
    const width = Math.min(wide, place.width);
    const height = size * (1 + 2 * LABEL_PADDING.y);
    ctx.fillStyle = LABEL_BACK;
    ctx.beginPath();
    ctx.roundRect(place.x, place.y, width, height, height * 0.3);
    ctx.fill();
    ctx.fillStyle = "#FFFFFF";
    ctx.fillText(text, place.x + LABEL_PADDING.x * size, place.y + height / 2);
  });
  ctx.restore();
}

/** 標的字要用到的字型和字（給 fontRequests）。 */
export function labelFonts(segments: readonly VisualSegment[]): TitleFonts[] {
  const texts = segments.flatMap(({ side }) => side?.labels ?? []);
  return texts.length ? [{ text: texts.join(""), fontFamily: LABEL_FONT.fontFamily, fontWeight: 700 }] : [];
}

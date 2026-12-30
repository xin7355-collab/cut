import type { GraphicAlign, GraphicAnimation, GraphicView } from "@cut/project-adapter";
import { cssColor, fontString, wrapText, type Measure } from "./captions";
import { canvasOf, releaseCanvas } from "./image";
import type { Size } from "./placement";

/**
 * 標題字卡、貼圖、文字浮水印：預覽與輸出共用同一套排版和動畫。
 *
 * 排版用專案的像素算、畫的時候才換算成輸出大小：換行的位置在預覽、720p、1080p 都一樣。
 * 兩種字卡：
 * - 手機建立的（有 cut 欄位）：可以置中、靠右、墊底色；x、y、width 是排好之後那一塊的位置。
 * - 電腦版建立的：照 Editkin 0.15 輸出的規則——靠左、從 (x, y) 往右下排、離右邊 80 像素換行，backgroundColor 是描邊、accentColor 是陰影。
 */

const LINE_HEIGHT = 1.25;
/** 手機排的字卡一行最寬佔畫面的幾成。 */
const MAX_WIDTH_SHARE = 0.92;
const EDITKIN_WRAP_MARGIN = 80;
/** 底色四周的留白：字級的幾倍。 */
const PANEL_PADDING = { x: 0.4, y: 0.16 };

export type TitleText = Pick<GraphicView,
  | "text" | "x" | "y" | "width" | "fontSize" | "fontFamily" | "fontWeight" | "letterSpacing" | "outlineWidth" | "shadowDepth" | "cornerRadius"
  | "textColor" | "backgroundColor" | "accentColor"> & { own: { align: GraphicAlign; panel: boolean; rotation: number } | null };

/** 躲在人後面的字卡：和主畫面一起畫（stage.ts），不是疊在最上面。 */
export const isUnder = (title: Pick<GraphicView, "own">): boolean => title.own?.under === true;

/** time 這一刻看得到的、躲在人後面的字卡。 */
export const underAt = (titles: readonly GraphicView[], time: number): GraphicView[] => titles.filter((title) => isUnder(title) && titleFrameAt(title, time) !== null);

/** 排好的文字，單位都是專案像素，從整塊的左上角算起。 */
export interface TitleBlock extends Size {
  /** 每一行的位置；y 是那一行的中線。 */
  lines: { text: string; x: number; y: number }[];
  font: string;
  align: GraphicAlign;
}

/** 換行、量大小（含底色的留白）。只和文字、字級、樣式有關，和放在哪裡無關。 */
export function layoutTitle(title: TitleText, project: Size, measure: Measure): TitleBlock {
  const { fontSize, own } = title;
  const font = fontString({ fontFamily: title.fontFamily, bold: title.fontWeight >= 600, italic: false }, fontSize);
  const padX = own?.panel ? fontSize * PANEL_PADDING.x : 0;
  const padY = own?.panel ? fontSize * PANEL_PADDING.y : 0;
  const maxWidth = own ? project.width * MAX_WIDTH_SHARE - 2 * padX : project.width - EDITKIN_WRAP_MARGIN;
  const texts = wrapText(title.text, Math.max(fontSize, maxWidth), font, measure);
  const spacing = (text: string) => Math.max(0, [...text].length - 1) * title.letterSpacing;
  const width = Math.max(1, ...texts.map((text) => measure(text, font) + spacing(text))) + 2 * padX;
  const lineHeight = fontSize * LINE_HEIGHT;
  const align = own?.align ?? "left";
  return {
    width,
    height: Math.max(1, texts.length) * lineHeight + 2 * padY,
    lines: texts.map((text, index) => ({
      text,
      x: align === "left" ? padX : align === "center" ? width / 2 : width - padX,
      y: padY + (index + 0.5) * lineHeight,
    })),
    font,
    align,
  };
}

/**
 * 整塊的左上角在畫布上的位置（專案像素）。x、width 是存檔時量好的那一塊：字型不同（電腦、別支手機）量出來的寬度會差一點，
 * 置中的照中間對齊、靠右的照右邊對齊，才不會歪一邊。
 */
export function titleOrigin(title: Pick<TitleText, "x" | "y" | "width" | "own">, width: number, project: Size): { x: number; y: number } {
  const room = title.width * project.width - width;
  const align = title.own?.align ?? "left";
  return { x: title.x * project.width + (align === "left" ? 0 : align === "center" ? room / 2 : room), y: title.y * project.height };
}

/** 字卡這一刻的樣子：不透明度、往下偏移（專案像素）、以中心縮放的倍數。 */
export interface TitleFrame {
  alpha: number;
  dy: number;
  scale: number;
}

const STEADY: TitleFrame = { alpha: 1, dy: 0, scale: 1 };

/** 進場、退場各淡多久（秒），照 Editkin 0.15 輸出的時間。 */
const FADES: Record<GraphicAnimation, { in: number; out: number }> = {
  fade: { in: 0.18, out: 0.14 },
  slide_up: { in: 0.16, out: 0.14 },
  pop: { in: 0.09, out: 0.14 },
  spring_soft: { in: 0.08, out: 0.14 },
};
const SLIDE = { pixels: 36, seconds: 0.36 };
const POP = { from: 0.7, seconds: 0.26 };
const SPRING = { from: 0.72, over: 1.08, peak: 0.21, settle: 0.39 };

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const mix = (from: number, to: number, u: number) => from + (to - from) * clamp01(u);

/** time 這一刻的樣子；還沒出現或已經結束是 null。開頭算、結尾不算，和字幕一樣。 */
export function titleFrameAt(title: Pick<GraphicView, "start" | "end" | "animation"> & { own: { still: boolean } | null }, time: number): TitleFrame | null {
  const local = time - title.start;
  const left = title.end - time;
  if (local < -1e-6 || left <= 1e-6) return null;
  if (title.own?.still) return STEADY;
  const fade = FADES[title.animation];
  const alpha = Math.min(clamp01(local / fade.in), clamp01(left / fade.out));
  switch (title.animation) {
    case "fade":
      return { alpha, dy: 0, scale: 1 };
    case "slide_up":
      return { alpha, dy: mix(SLIDE.pixels, 0, local / SLIDE.seconds), scale: 1 };
    case "pop":
      return { alpha, dy: 0, scale: mix(POP.from, 1, local / POP.seconds) };
    case "spring_soft":
      return {
        alpha,
        dy: 0,
        scale: local < SPRING.peak ? mix(SPRING.from, SPRING.over, local / SPRING.peak) : mix(SPRING.over, 1, (local - SPRING.peak) / (SPRING.settle - SPRING.peak)),
      };
  }
}

type Context = CanvasRenderingContext2D;

let scratch: Context | null = null;

/** 量字寬（字型要先載入，見 fonts.ts）。 */
export const measureText: Measure = (text, font) => {
  scratch ??= canvasOf({ width: 1, height: 1 }).ctx;
  scratch.font = font;
  return scratch.measureText(text).width;
};

interface TitleRaster {
  canvas: HTMLCanvasElement;
  /** 四周多留的邊（描邊、陰影會超出文字）。 */
  margin: number;
  /** 排好的寬度（專案像素）：算位置用，不必每一格重新量字。 */
  width: number;
}

/** 影響長相的欄位都一樣，就能沿用同一張圖；位置、時間、動畫每格都在變，不算。 */
function rasterKey(title: TitleText): string {
  return JSON.stringify([
    title.text, title.fontSize, title.fontFamily, title.fontWeight, title.letterSpacing, title.outlineWidth, title.shadowDepth, title.cornerRadius,
    title.textColor, title.backgroundColor, title.accentColor, title.own?.align, title.own?.panel, title.own === null,
  ]);
}

/**
 * 把字卡畫到畫布上。文字先畫成一張透明的小圖，之後每格只改位置、大小、透明度再貼上去：
 * 每格都重新描邊的話，舊 iPhone 輸出會慢好幾倍。看不到的字卡馬上放掉，不讓一支片的幾十張字卡一直佔記憶體。
 */
export class TitlePainter {
  private readonly rasters = new Map<string, TitleRaster>();

  constructor(private readonly size: Size, private readonly project: Size) {}

  /** 畫 time 這一刻看得到的字卡，後面的在上面。settled：不套進場、退場動畫（預覽停住的時候）。 */
  draw(ctx: Context, titles: readonly GraphicView[], time: number, settled = false): void {
    const k = this.size.height / this.project.height;
    const used = new Set<string>();
    for (const title of titles) {
      const moving = titleFrameAt(title, time);
      if (!moving) continue;
      const frame = settled ? STEADY : moving;
      const key = rasterKey(title);
      used.add(key);
      const raster = this.rasters.get(key) ?? this.rasterize(key, title, k);
      const { width, height } = raster.canvas;
      const origin = titleOrigin(title, raster.width, this.project);
      // 起點取整數像素：停住的時候文字才會銳利。
      const left = Math.round(origin.x * k) - raster.margin;
      const top = Math.round(origin.y * k) - raster.margin;
      ctx.save();
      ctx.globalAlpha = frame.alpha;
      ctx.translate(left + width / 2, top + height / 2 + frame.dy * k);
      if (title.own?.rotation) ctx.rotate((title.own.rotation * Math.PI) / 180);
      if (frame.scale !== 1) ctx.scale(frame.scale, frame.scale);
      ctx.drawImage(raster.canvas, -width / 2, -height / 2);
      ctx.restore();
    }
    for (const [key, raster] of this.rasters) {
      if (used.has(key)) continue;
      releaseCanvas(raster.canvas);
      this.rasters.delete(key);
    }
  }

  /** 全部重畫（字型剛下載好）；不用了也呼叫它放掉記憶體。 */
  clear(): void {
    for (const raster of this.rasters.values()) releaseCanvas(raster.canvas);
    this.rasters.clear();
  }

  private rasterize(key: string, title: TitleText, k: number): TitleRaster {
    const block = layoutTitle(title, this.project, measureText);
    const outline = title.own?.panel ? 0 : title.outlineWidth;
    // 表情符號、日文注音這類字會比字級稍微大一點：多留字級的兩成，不讓邊緣被切掉。
    const margin = Math.ceil((outline + title.shadowDepth + title.fontSize * 0.2) * k) + 2;
    const { canvas, ctx } = canvasOf({ width: Math.ceil(block.width * k) + 2 * margin, height: Math.ceil(block.height * k) + 2 * margin }, true);
    ctx.setTransform(k, 0, 0, k, margin, margin);
    ctx.font = block.font;
    ctx.textAlign = block.align;
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    if (title.letterSpacing && "letterSpacing" in ctx) ctx.letterSpacing = `${title.letterSpacing}px`;
    if (title.own?.panel) {
      ctx.fillStyle = cssColor(title.backgroundColor, "#000000");
      ctx.beginPath();
      ctx.roundRect(0, 0, block.width, block.height, Math.max(0, title.cornerRadius));
      ctx.fill();
    }
    // 陰影的位移不受 setTransform 影響，要自己換算成輸出像素。
    const shadow = (on: boolean) => {
      ctx.shadowColor = on && title.shadowDepth > 0 ? cssColor(title.accentColor, "#000000") : "transparent";
      ctx.shadowOffsetX = on ? title.shadowDepth * k : 0;
      ctx.shadowOffsetY = on ? title.shadowDepth * k : 0;
    };
    // 先畫完所有行的描邊再填字：一行一行畫的話，下一行的描邊會蓋到上一行的字。
    if (outline > 0) {
      shadow(true);
      ctx.strokeStyle = cssColor(title.backgroundColor, "#000000");
      ctx.lineWidth = outline * 2;
      for (const line of block.lines) ctx.strokeText(line.text, line.x, line.y);
    }
    shadow(outline <= 0);
    ctx.fillStyle = cssColor(title.textColor);
    for (const line of block.lines) ctx.fillText(line.text, line.x, line.y);
    const raster = { canvas, margin, width: block.width };
    this.rasters.set(key, raster);
    return raster;
  }
}

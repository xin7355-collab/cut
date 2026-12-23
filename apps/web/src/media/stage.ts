import { maxZoom, zoomAt, type Backdrop, type ClipShape } from "@cut/project-adapter";
import type { GraderPool, GradeUse } from "./colorGl";
import { canvasOf, releaseCanvas } from "./image";
import type { VisualSegment } from "./plan";
import { fillScale, placementOf, type Placement, type Size } from "./placement";
import {
  containRect, frameEffectAt, heldTransitionAt, needsPrevious, NO_EFFECT, type FrameEffect, type HeldTransition, type Rect,
} from "./transitions";

/**
 * 把一格畫出來：主畫面（背景、位置、濾鏡、轉場）和疊在上面的畫面都在這裡，預覽和輸出共用同一份，看到的才會是輸出的樣子。
 * 字幕、字卡、整支影片的淡入淡出由呼叫的一方最後再加。
 */

/** 要畫的來源：解碼後的影格、照片、<video> 目前的畫面。 */
export interface FrameSource {
  /** 轉正後的原始大小：決定等比放進畫面的範圍。 */
  width: number;
  height: number;
  /** 已經套過濾鏡（靜止畫面只套一次）。 */
  graded?: boolean;
  /** 把整張畫面畫進目前座標系的這個範圍。 */
  draw(ctx: CanvasRenderingContext2D, rect: Rect): void;
}

/** 最糊的時候模糊多大（標準差佔畫面高度的比例）。 */
const BLUR_SHARE = 0.04;
/** 模糊背景：糊到看得出顏色和大概的形狀，再暗一點，前面的畫面才跳得出來。 */
const BACKDROP_BLUR = 0.5;
const BACKDROP_SHADE = "rgba(0, 0, 0, 0.25)";
/** 圓角的半徑：短邊的幾成。 */
const CORNER_SHARE = 0.12;
/** 套濾鏡的畫布大小取這個的倍數：甩鏡時可見範圍每格都不一樣大，每格重開一張畫布會很慢。 */
const GRADE_STEP = 64;

type Context = CanvasRenderingContext2D;

/**
 * 主畫面的預覽要不要用畫布畫：有「前後兩段同時出現」或模糊、故障感的轉場，或是黑邊要換成別的背景，用 CSS 做不出來。
 */
export function needsStage(segments: readonly VisualSegment[], backdrop: Backdrop | null): boolean {
  return backdrop !== null
    || segments.some(({ transitions }) => needsPrevious(transitions) || [transitions?.in, transitions?.out].some((item) => item?.kind === "blur" || item?.kind === "glitch"));
}

/** 這一刻片段自己的變化：轉場，加上鏡頭慢慢推近、拉遠。 */
export function segmentEffectAt(segment: VisualSegment, time: number): FrameEffect {
  const length = segment.end - segment.start;
  const effect = frameEffectAt(segment.transitions, time - segment.start, length);
  return segment.motion ? { ...effect, scale: effect.scale * zoomAt(segment.motion, (time - segment.start) / length) } : effect;
}

/** 靜止畫面要先放大到幾倍再畫才不會糊：片段自己的縮放，加上慢慢推近最大的時候。 */
export function stillZoom(segment: VisualSegment): number {
  return (segment.transform?.scale ?? 1) * maxZoom(segment.motion ?? null);
}

/** 畫布對應的專案：片段的位置用專案像素記，背景是整支影片的設定。 */
export interface StageProject extends Size {
  fps: number;
  backdrop: Backdrop | null;
}

export class Stage {
  private readonly layers = new Map<string, Context>();
  /** 「前一段的最後一格」畫好了沒。 */
  private holding = false;

  constructor(readonly size: Size, private readonly project: StageProject, private readonly graders: GraderPool) {}

  /** 畫 time 這一刻的主畫面（先塗黑）。source 是 null（空隙、解不出來）就是全黑。 */
  draw(ctx: Context, segment: VisualSegment | null, source: FrameSource | null, time: number): void {
    const mix = segment ? heldTransitionAt(segment.transitions, time - segment.start, 1 / this.project.fps) : null;
    if (!mix) {
      this.clip(ctx, segment, source, time);
      return;
    }
    const next = this.layer("next");
    this.clip(next, segment, source, time);
    drawMix(ctx, mix, this.holding ? this.layer("held").canvas : null, next.canvas, this.size);
  }

  /**
   * 疊在主畫面上的一段（子母畫面、圖片、浮水印）：底下的畫面留著。level 是第幾層。
   * 會動到整個畫面的轉場（前後兩段合在一起、模糊、故障感）不套，只有淡入淡出、滑動、縮放、閃白。
   */
  overlay(ctx: Context, segment: VisualSegment, source: FrameSource, time: number, level: number): void {
    this.place(ctx, segment, source, segmentEffectAt(segment, time), `overlay-${level}`);
  }

  /** 把現在畫好的主畫面（還沒加字幕）留一份，下一段的轉場要用。 */
  hold(canvas: HTMLCanvasElement): void {
    this.layer("held").drawImage(canvas, 0, 0);
    this.holding = true;
  }

  /** 直接畫出「前一段的最後一格」留著（預覽停在轉場裡的時候）；沒有前一段就清掉。 */
  holdFrame(segment: VisualSegment | null, source: FrameSource | null, time: number): void {
    this.holding = segment !== null && source !== null;
    if (this.holding) this.clip(this.layer("held"), segment, source, time);
  }

  dispose(): void {
    for (const ctx of this.layers.values()) releaseCanvas(ctx.canvas);
    this.layers.clear();
    this.holding = false;
  }

  /** 工作用的畫布：第一次用到才建立，之後重複用。 */
  private layer(name: string, size: Size = this.size): Context {
    let ctx = this.layers.get(name);
    if (!ctx) {
      ctx = canvasOf(size).ctx;
      this.layers.set(name, ctx);
    }
    return ctx;
  }

  /** 一段自己的畫面：背景、位置、濾鏡，加上只動自己的轉場。 */
  private clip(target: Context, segment: VisualSegment | null, source: FrameSource | null, time: number): void {
    fillBlack(target, this.size);
    if (!segment || !source) return;
    const effect = segmentEffectAt(segment, time);
    const paint = (ctx: Context) => {
      // 背景只跟著轉場一起動：慢慢推近的是前面的畫面。
      this.background(ctx, segment, source, frameEffectAt(segment.transitions, time - segment.start, segment.end - segment.start));
      this.place(ctx, segment, source, effect, "main");
    };
    if (effect.blur <= 0 && effect.glitch <= 0) {
      paint(target);
      return;
    }
    const work = this.layer("work");
    fillBlack(work, this.size);
    paint(work);
    if (effect.blur > 0) this.blur(work.canvas, effect.glitch > 0 ? work : target, effect.blur);
    if (effect.glitch > 0) this.glitch(work.canvas, target, effect.glitch, Math.round(time * this.project.fps));
  }

  /** 畫面蓋不滿的地方（黑邊）：換成一個顏色，或同一個畫面放大到蓋滿、弄模糊。 */
  private background(ctx: Context, segment: VisualSegment, source: FrameSource, effect: FrameEffect): void {
    const { backdrop } = this.project;
    // 已經蓋滿的片段看不到模糊背景，不用白做工（要多畫好幾次）；單一顏色照塗，去背的圖片後面才會是那個顏色。
    if (!backdrop || (backdrop === "blur" && this.covers(segment, source))) return;
    const { width, height } = this.size;
    const placement = placementOf(effect, undefined, this.size, this.project);
    const soft = backdrop === "blur" ? this.soften(this.enlarged(segment, source), BACKDROP_BLUR) : null;
    ctx.save();
    if (placement) {
      ctx.globalAlpha = placement.alpha;
      ctx.setTransform(placement.a, placement.b, placement.c, placement.d, placement.e, placement.f);
    }
    if (soft) {
      ctx.drawImage(soft.canvas, 0, 0, soft.width, soft.height, 0, 0, width, height);
      ctx.fillStyle = BACKDROP_SHADE;
    } else {
      ctx.fillStyle = backdrop;
    }
    ctx.fillRect(0, 0, width, height);
    if (effect.flash > 0) {
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = `rgba(255, 255, 255, ${effect.flash})`;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.restore();
  }

  /** 片段原本的擺法（不算轉場）就蓋滿整個畫面。慢慢推近只會更大，不用另外算。 */
  private covers(segment: VisualSegment, source: FrameSource): boolean {
    const content = snapped(containRect(source.width, source.height, this.size), this.size);
    const placement = placementOf(NO_EFFECT, segment.transform, this.size, this.project);
    if (placement && placement.alpha < 1) return false;
    const { a, b, c, d, e, f } = placement ?? IDENTITY;
    const area = a * d - b * c;
    if (!area) return false;
    // 畫布的四個角換回片段自己的座標：全部落在畫面內容裡就是蓋滿了（差不到半個像素不算）。
    return [[0, 0], [this.size.width, 0], [0, this.size.height], [this.size.width, this.size.height]].every(([px, py]) => {
      const x = (d * (px! - e) - c * (py! - f)) / area;
      const y = (a * (py! - f) - b * (px! - e)) / area;
      return x >= content.x - 0.5 && x <= content.x + content.width + 0.5 && y >= content.y - 0.5 && y <= content.y + content.height + 0.5;
    });
  }

  /** 模糊背景的底：同一個畫面（濾鏡、方向都一樣）放大到蓋滿。只要一半大小：反正要弄模糊。 */
  private enlarged(segment: VisualSegment, source: FrameSource): HTMLCanvasElement {
    const half = { width: Math.ceil(this.size.width / 2), height: Math.ceil(this.size.height / 2) };
    const rotation = segment.transform?.rotation ?? 0;
    const placement = placementOf(NO_EFFECT, { x: 0, y: 0, scale: fillScale(source, this.project, rotation) ?? 1, rotation, opacity: 1 }, half, this.project);
    const paint = (ctx: Context) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      fillBlack(ctx, half);
      if (placement) ctx.setTransform(placement.a, placement.b, placement.c, placement.d, placement.e, placement.f);
      source.draw(ctx, containRect(source.width, source.height, half));
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    };
    if (segment.grade && !source.graded) {
      const grader = this.graders.get("backdrop");
      paint(grader.begin(half.width, half.height));
      return grader.finish(segment.grade);
    }
    const layer = this.layer("enlarged", half);
    paint(layer);
    return layer.canvas;
  }

  /**
   * 照片段的位置與轉場效果畫一格，疊在已經畫好的東西上面（主畫面底下是黑色或背景）。照 Editkin 的做法（placement.ts）：
   * 片段畫面以輸出畫面中心縮放、順時針旋轉、位移，不透明度讓它淡出淡入；閃白是把畫面內容（不含黑邊）的 RGB 加亮，再跟著不透明度一起變淡。
   */
  private place(ctx: Context, segment: VisualSegment, source: FrameSource, effect: FrameEffect, use: GradeUse): void {
    const content = snapped(containRect(source.width, source.height, this.size), this.size);
    const placement = placementOf(effect, segment.transform, this.size, this.project);
    if (placement && placement.alpha <= 0) return;
    ctx.save();
    try {
      if (placement) {
        ctx.globalAlpha = placement.alpha;
        ctx.setTransform(placement.a, placement.b, placement.c, placement.d, placement.e, placement.f);
      }
      if (segment.shape) {
        ctx.beginPath();
        shapePath(ctx, segment.shape, content);
        ctx.clip();
      }
      if (segment.grade && !source.graded) {
        // 先擺好位置再套濾鏡：放大裁切的影片照輸出的大小算，不會先縮小、調色、再放大而變糊；看不到的部分也不用算。
        const visible = visibleBounds(content, placement, this.size);
        if (!visible) return;
        const grader = this.graders.get(use);
        const layer = grader.begin(visible.width, visible.height);
        layer.setTransform(1, 0, 0, 1, 0, 0);
        fillBlack(layer, visible);
        const at = placement ?? IDENTITY;
        layer.setTransform(at.a, at.b, at.c, at.d, at.e - visible.x, at.f - visible.y);
        source.draw(layer, content);
        layer.setTransform(1, 0, 0, 1, 0, 0);
        const graded = grader.finish(segment.grade);
        // 只貼畫面內容的範圍：黑邊也套到濾鏡的話，加亮的濾鏡會讓黑邊變灰（Editkin 只調畫面內容）。
        ctx.beginPath();
        ctx.rect(content.x, content.y, content.width, content.height);
        ctx.clip();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(graded, visible.x, visible.y);
        if (placement) ctx.setTransform(placement.a, placement.b, placement.c, placement.d, placement.e, placement.f);
      } else {
        source.draw(ctx, content);
      }
      if (effect.flash > 0) {
        // lighter = 把顏色加上去（不是蓋上一層白）：暗的地方也會變亮，和 Editkin 的加亮一樣。
        ctx.globalCompositeOperation = "lighter";
        ctx.fillStyle = `rgba(255, 255, 255, ${effect.flash})`;
        ctx.fillRect(content.x, content.y, content.width, content.height);
      }
    } finally {
      ctx.restore();
    }
  }

  private blur(from: HTMLCanvasElement, to: Context, amount: number): void {
    const soft = this.soften(from, amount);
    to.drawImage(soft.canvas, 0, 0, soft.width, soft.height, 0, 0, this.size.width, this.size.height);
  }

  /**
   * 模糊：Safari 的畫布沒有 filter，改成縮小再放大。每次只縮一半、放大也一倍一倍來：
   * 一次縮到底會漏掉中間的像素，畫面一動就閃爍；一次放大會看到一格一格的方塊。
   * 回傳的畫布是工作用的（下次呼叫會蓋掉），只有左上角 width×height 有東西，貼的時候再放大成整個畫面。
   */
  private soften(from: HTMLCanvasElement, amount: number): Size & { canvas: HTMLCanvasElement } {
    const { width, height } = this.size;
    const half = { width: Math.ceil(width / 2), height: Math.ceil(height / 2) };
    const factor = Math.max(1, 2 * amount * BLUR_SHARE * height);
    const goal = { width: Math.max(1, Math.round(width / factor)), height: Math.max(1, Math.round(height / factor)) };
    let current = from;
    let size: Size = { width: from.width, height: from.height };
    let turn = 0;
    const step = (next: Size) => {
      const layer = this.layer(`blur-${turn}`, half);
      // 工作畫布比這一步的圖大，縮放時邊緣會取到隔壁那一格：那裡是前面幾步留下來的別的畫面，右邊、下面就會混進不對的顏色。
      // 先畫一張多兩個像素的墊在底下，隔壁那一格就是同樣的顏色。
      layer.drawImage(current, 0, 0, size.width, size.height, 0, 0, next.width + 2, next.height + 2);
      layer.drawImage(current, 0, 0, size.width, size.height, 0, 0, next.width, next.height);
      current = layer.canvas;
      size = next;
      turn = 1 - turn;
    };
    while (size.width > goal.width || size.height > goal.height) {
      step({ width: Math.max(goal.width, Math.ceil(size.width / 2)), height: Math.max(goal.height, Math.ceil(size.height / 2)) });
    }
    while (size.width * 2 <= half.width && size.height * 2 <= half.height) step({ width: size.width * 2, height: size.height * 2 });
    return { canvas: current, ...size };
  }

  /** 故障感：幾條橫帶左右錯開，再把紅、藍往兩邊拉開。每兩格換一次樣子；同一格每次畫都一樣，預覽和輸出才會相同。 */
  private glitch(from: HTMLCanvasElement, to: Context, amount: number, frame: number): void {
    const { width, height } = this.size;
    const seed = Math.floor(frame / 2) * 101;
    const torn = this.layer("torn");
    torn.drawImage(from, 0, 0);
    for (let y = 0, index = 0; y < height; index += 1) {
      const band = Math.min(height - y, Math.max(2, Math.ceil(height * (0.02 + 0.1 * noise(seed + index)))));
      if (noise(seed + index + 31) < 0.15 + 0.45 * amount) {
        const shift = Math.round((noise(seed + index + 67) - 0.5) * 0.4 * width * amount);
        torn.drawImage(from, 0, y, width, band, shift, y, width, band);
      }
      y += band;
    }
    const spread = Math.max(1, Math.round(width * 0.025 * amount));
    const channel = this.layer("channel");
    fillBlack(to, this.size);
    to.save();
    to.globalCompositeOperation = "lighter";
    for (const [color, shift] of [["#f00", -spread], ["#0f0", 0], ["#00f", spread]] as const) {
      channel.drawImage(torn.canvas, 0, 0);
      channel.save();
      // multiply 純色 = 只留下那個顏色的分量。
      channel.globalCompositeOperation = "multiply";
      channel.fillStyle = color;
      channel.fillRect(0, 0, width, height);
      channel.restore();
      to.drawImage(channel.canvas, shift, 0);
    }
    to.restore();
  }
}

const IDENTITY: Placement = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, alpha: 1 };

/**
 * 差不到一個像素的黑邊直接蓋滿：預覽框取整數，比例會差一點點；平常看不出來，
 * 但是推、拉遠的時候畫面的邊會移到中間，就看得到一條黑線。
 */
function snapped(content: Rect, box: Size): Rect {
  const wide = box.width - content.width < 1;
  const tall = box.height - content.height < 1;
  return { x: wide ? 0 : content.x, y: tall ? 0 : content.y, width: wide ? box.width : content.width, height: tall ? box.height : content.height };
}

/** 圓形取畫面正中間、直徑是短邊的圓；圓角是整個畫面。 */
function shapePath(ctx: Context, shape: ClipShape, content: Rect): void {
  const short = Math.min(content.width, content.height);
  if (shape === "circle") ctx.arc(content.x + content.width / 2, content.y + content.height / 2, short / 2, 0, 2 * Math.PI);
  else ctx.roundRect(content.x, content.y, content.width, content.height, short * CORNER_SHARE);
}

function fillBlack(ctx: Context, size: Size): void {
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, size.width, size.height);
}

/** 0～1 的假亂數，同一個 seed 永遠一樣。 */
function noise(seed: number): number {
  let value = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b);
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}

/** 畫面內容擺好之後，落在畫布裡的範圍（整數像素，大小取 GRADE_STEP 的倍數）；整個在畫布外是 null。 */
export function visibleBounds(content: Rect, placement: Placement | null, box: Size): Rect | null {
  const at = placement ?? IDENTITY;
  const corners = [[content.x, content.y], [content.x + content.width, content.y], [content.x, content.y + content.height], [content.x + content.width, content.y + content.height]] as const;
  const xs = corners.map(([x, y]) => at.a * x + at.c * y + at.e);
  const ys = corners.map(([x, y]) => at.b * x + at.d * y + at.f);
  const left = Math.max(0, Math.floor(Math.min(...xs)));
  const top = Math.max(0, Math.floor(Math.min(...ys)));
  const right = Math.min(box.width, Math.ceil(Math.max(...xs)));
  const bottom = Math.min(box.height, Math.ceil(Math.max(...ys)));
  if (right <= left || bottom <= top) return null;
  const round = (value: number, limit: number) => Math.min(limit, Math.ceil(value / GRADE_STEP) * GRADE_STEP);
  return { x: left, y: top, width: round(right - left, box.width), height: round(bottom - top, box.height) };
}

/** 前一段停住的最後一格（沒有就是黑的）和下一段合在一起。位移取整數像素，兩段之間才不會有一條黑縫。 */
function drawMix(ctx: Context, mix: HeldTransition, previous: HTMLCanvasElement | null, next: HTMLCanvasElement, size: Size): void {
  const { width, height } = size;
  const { progress } = mix;
  const x = Math.round(progress * width);
  const y = Math.round(progress * height);
  const old = (dx = 0, dy = 0) => {
    if (previous) ctx.drawImage(previous, dx, dy);
  };
  const reveal = (left: number, top: number, wide: number, high: number) => {
    old();
    if (wide > 0 && high > 0) ctx.drawImage(next, left, top, wide, high, left, top, wide, high);
  };
  const zoomed = (canvas: HTMLCanvasElement, scale: number) => ctx.drawImage(canvas, (width - width * scale) / 2, (height - height * scale) / 2, width * scale, height * scale);
  fillBlack(ctx, size);
  switch (mix.kind) {
    case "push-left":
      old(-x, 0);
      ctx.drawImage(next, width - x, 0);
      break;
    case "push-right":
      old(x, 0);
      ctx.drawImage(next, x - width, 0);
      break;
    case "push-up":
      old(0, -y);
      ctx.drawImage(next, 0, height - y);
      break;
    case "push-down":
      old(0, y);
      ctx.drawImage(next, 0, y - height);
      break;
    case "wipe-left":
      reveal(width - x, 0, x, height);
      break;
    case "wipe-right":
      reveal(0, 0, x, height);
      break;
    case "wipe-up":
      reveal(0, height - y, width, y);
      break;
    case "wipe-down":
      reveal(0, 0, width, y);
      break;
    case "dissolve":
      old();
      ctx.save();
      ctx.globalAlpha = progress;
      ctx.drawImage(next, 0, 0);
      ctx.restore();
      break;
    case "circle":
      old();
      ctx.save();
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, (progress * Math.hypot(width, height)) / 2, 0, 2 * Math.PI);
      ctx.clip();
      ctx.drawImage(next, 0, 0);
      ctx.restore();
      break;
    case "zoom-out":
      // 像鏡頭往後拉：舊的畫面縮小淡掉，新的從放大慢慢縮回原大小。
      zoomed(next, 1.25 - 0.25 * progress);
      if (previous) {
        ctx.save();
        ctx.globalAlpha = 1 - progress;
        zoomed(previous, 1 - 0.4 * progress);
        ctx.restore();
      }
      break;
  }
}

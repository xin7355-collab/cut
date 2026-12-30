import { followAt, maxZoom, steadyAt, zoomAt, type Backdrop, type ClipShape, type GraphicView, type TransformView } from "@cut/project-adapter";
import type { GraderPool, GradeUse } from "./colorGl";
import { eraserPixels, MASK_SIZE, type Cut, type PersonMask, type Region } from "./cutout";
import { canvasOf, releaseCanvas } from "./image";
import type { LinkedMedia } from "./library";
import { masked } from "./mosaicDraw";
import { isCutOut, sourceTimeAt, zoomsInside, type VisualSegment } from "./plan";
import { fillScale, followed, inverseOf, pictureMapping, placementOf, type Placement, type Size } from "./placement";
import { isUnder } from "./titles";
import {
  containRect, frameEffectAt, heldTransitionAt, needsPrevious, NO_EFFECT, type FrameEffect, type HeldTransition, type Rect,
} from "./transitions";

/**
 * 把一格畫出來：主畫面（背景、位置、濾鏡、轉場）和疊在上面的畫面都在這裡，預覽和輸出共用同一份，看到的才會是輸出的樣子。
 * 字幕、字卡、整支影片的淡入淡出由呼叫的一方最後再加。
 */

/** 把整張畫面畫進目前座標系的這個範圍。 */
export type Paint = (ctx: CanvasRenderingContext2D, rect: Rect) => void;

/** 要畫的來源：解碼後的影格、照片、<video> 目前的畫面。 */
export interface FrameSource {
  /** 轉正後的原始大小：決定等比放進畫面的範圍。 */
  width: number;
  height: number;
  /** 已經套過濾鏡（靜止畫面只套一次）。 */
  graded?: boolean;
  /** 影片的哪一格（檔案裡的時間）：防手震照它查這一格要移多少；放慢時同一格會連續給好幾次，人在哪只要算一次。 */
  moment?: number;
  /** 整段都是同一張（照片、定格）：是哪一張。模糊背景做一次就能一直用；影片每一格都不一樣，沒有這個。 */
  still?: unknown;
  /** 人像去背：這一格裡人在哪；還沒算好是沒有（照原樣畫）。 */
  person?: PersonMask;
  /** 這張是好幾個畫面拼起來的（並排）：每一格在哪。找人要一格一格看，不同的場景擠在一張裡，AI 常常少認一塊。 */
  cells?: readonly Region[];
  /** 去背後放在後面的照片。 */
  behind?: FrameSource;
  draw: Paint;
  /** 沒打馬賽克的同一張（有打才有這個）：只給找人的 AI 看，臉遮掉之後它常常認不出那是人，去背會少掉半個人。要顯示的一律用 draw。 */
  unmasked?: Paint;
  /** 濾鏡套好之後才蓋上去的東西（並排中間的線、標的字）：不跟著變色。 */
  over?: Paint;
}

/** 最糊的時候模糊多大（標準差佔畫面高度的比例）。 */
const BLUR_SHARE = 0.04;
/** 模糊背景：糊到只剩顏色、認不出是什麼（認得出來會搶走注意力），再暗一點，前面的畫面才跳得出來。糊多少照短邊算，直的、橫的看起來才一樣。 */
const BACKDROP_BLUR = 1;
const BACKDROP_SHADE = "rgba(0, 0, 0, 0.25)";
/** 去背後的模糊背景：先縮成這麼大（長邊）把人擦掉，再縮到這麼小（模糊）。後面那個是照輸出畫面的長邊算。 */
const BEHIND_SIZE = 320;
const BEHIND_BLUR = 48;
/** 圓角的半徑：短邊的幾成。 */
const CORNER_SHARE = 0.12;
/** 套濾鏡的畫布大小取這個的倍數：甩鏡時可見範圍每格都不一樣大，每格重開一張畫布會很慢。 */
const GRADE_STEP = 64;

type Context = CanvasRenderingContext2D;

/** 把躲在人後面的字畫到畫布上（TitlePainter）；這一刻沒有這種字就不用給。 */
export type DrawUnder = (ctx: Context) => void;

/**
 * 主畫面的預覽要不要用畫布畫：有「前後兩段同時出現」或模糊、故障感的轉場，空的地方要放東西，去背，用 CSS 做不出來；
 * 防手震、馬賽克每一格的位置都不一樣，用 CSS 做的話會和 <video> 換格的時間對不上。
 * 手機上做的專案預設放模糊的背景：每一段都剛好蓋滿的話看不到它，照樣用 <video>，手機才不會白白變燙。
 * sizeOf：這一段的影片、照片本身多大；還不知道的當作會露出來。titles：有字躲在人後面的話，要夾在背景和人中間畫。
 */
export function needsStage(segments: readonly VisualSegment[], project: Size & Pick<StageProject, "backdrop">, sizeOf: (segment: VisualSegment) => Size | null, titles: readonly GraphicView[]): boolean {
  const { backdrop } = project;
  const covered = (segment: VisualSegment) => {
    const source = sizeOf(segment);
    return source !== null && covers(source, segment.transform, project, project);
  };
  return (backdrop === "blur" ? !segments.every(covered) : backdrop !== null) || titles.some(isUnder)
    || segments.some((segment) => segment.side !== undefined || isCutOut(segment) || segment.steady !== undefined || segment.mosaic !== undefined || needsPrevious(segment.transitions)
      || [segment.transitions?.in, segment.transitions?.out].some((item) => item?.kind === "blur" || item?.kind === "glitch"));
}

/** 片段原本的擺法（不算轉場）就蓋滿整個畫面。慢慢推近只會更大，不用另外算。size 是畫布多大，project 是片段的位置用哪個大小記的。 */
export function covers(source: Size, transform: TransformView | undefined, size: Size, project: Size): boolean {
  const content = snapped(containRect(source.width, source.height, size), size);
  const back = inverseOf(placementOf(NO_EFFECT, transform, size, project) ?? IDENTITY);
  // 畫布的四個角換回片段自己的座標：全部落在畫面內容裡就是蓋滿了（差不到半個像素不算）。
  return back !== null && [[0, 0], [size.width, 0], [0, size.height], [size.width, size.height]].every(([px, py]) => {
    const x = back.a * px! + back.c * py! + back.e;
    const y = back.b * px! + back.d * py! + back.f;
    return x >= content.x - 0.5 && x <= content.x + content.width + 0.5 && y >= content.y - 0.5 && y <= content.y + content.height + 0.5;
  });
}

/** 這一刻片段自己的變化：轉場，加上鏡頭慢慢推近、拉遠。 */
export function segmentEffectAt(segment: VisualSegment, time: number): FrameEffect {
  const length = segment.end - segment.start;
  const effect = frameEffectAt(segment.transitions, time - segment.start, length);
  return segment.motion ? { ...effect, scale: effect.scale * zoomAt(segment.motion, (time - segment.start) / length) } : effect;
}

/** 這一刻畫出來的樣子只看影片放到哪一格：沒有正在轉場、慢慢推近（並排的是每一格自己推近）、跟著人走，也不用等去背算好。step 是一格多長。 */
export function settledAt(segment: VisualSegment, time: number, step: number): boolean {
  return segmentEffectAt(segment, time) === NO_EFFECT && !segment.follow && !isCutOut(segment) && !zoomsInside(segment)
    && heldTransitionAt(segment.transitions, time - segment.start, step) === null;
}

/**
 * 疊加的畫面停住時的樣子（預覽停著、封面）：不套進場、退場。剛好停在開頭（還在淡入）的話什麼都看不到，剛加上去、改了大小都會以為沒有用；
 * 播放、輸出影片時才照實際的動畫。字卡也是這樣（TitlePainter 的 settled）。
 */
export function atRest({ transitions: _, ...segment }: VisualSegment): VisualSegment {
  return segment;
}

/** 這一刻片段的擺法：使用者調的位置；開了「跟著人」的，把人移到中間。zoom 是推近、轉場放大的倍數。 */
export function framingAt(segment: VisualSegment, picture: Size | null, project: Size & { fps: number }, time: number, zoom: number): TransformView | undefined {
  if (!segment.follow || !picture) return segment.transform;
  const { x, y } = followAt(segment.follow, sourceTimeAt(segment, time, 1 / project.fps));
  // 防手震把畫面從中心放大了一點，人的位置跟著往外；每一格的小移動不算進去，不然鏡頭又跟著抖。
  const wider = segment.steady?.zoom ?? 1;
  return followed(segment.transform, { x: 0.5 + (x - 0.5) * wider, y: 0.5 + (y - 0.5) * wider }, picture, project, zoom);
}

/** 靜止畫面要先放大到幾倍再畫才不會糊：片段自己的縮放、防手震放大的，加上慢慢推近最大的時候。 */
export function stillZoom(segment: VisualSegment): number {
  return (segment.transform?.scale ?? 1) * (segment.steady?.zoom ?? 1) * maxZoom(segment.motion ?? null);
}

/**
 * 影格、照片一解出來就先做的兩件事：打馬賽克，再防手震（放大一點、往回移，超出原本範圍的裁掉）。
 * 後面的去背、濾鏡、位置、轉場看到的就是一支本來就遮好、很穩的影片，不必每個都知道有這兩件事，也就不會有哪一個漏掉。
 */
export function prepared(segment: VisualSegment, picture: FrameSource, media: ReadonlyMap<string, LinkedMedia>): FrameSource {
  const time = picture.moment === undefined ? null : picture.moment - (media.get(segment.assetId)?.info.startTime ?? 0);
  const source = masked(picture, segment.mosaic, time, segment.kind === "video");
  if (!segment.steady || time === null) return source;
  const { zoom } = segment.steady;
  const { x, y, angle } = steadyAt(segment.steady, time);
  const held = (paint: Paint): Paint => (ctx, rect) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.width, rect.height);
    ctx.clip();
    ctx.translate(rect.x + rect.width / 2, rect.y + rect.height / 2);
    ctx.scale(zoom, zoom);
    // x、y 都是畫面「寬度」的幾倍。
    ctx.translate(x * rect.width, y * rect.width);
    ctx.rotate(angle);
    paint(ctx, { x: -rect.width / 2, y: -rect.height / 2, width: rect.width, height: rect.height });
    ctx.restore();
  };
  return { ...source, draw: held(source.draw), ...(source.unmasked ? { unmasked: held(source.unmasked) } : {}) };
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
  /** 留著的模糊背景是哪一段、哪一張照片的。片段改過（濾鏡、角度）就是新的物件，會重做。 */
  private softened: { segment: VisualSegment; still: unknown } | null = null;

  constructor(readonly size: Size, private readonly project: StageProject, private readonly graders: GraderPool) {}

  /** 畫 time 這一刻的主畫面（先塗黑）。source 是 null（空隙、解不出來）就是全黑。 */
  draw(ctx: Context, segment: VisualSegment | null, source: FrameSource | null, time: number, under?: DrawUnder): void {
    const mix = segment ? heldTransitionAt(segment.transitions, time - segment.start, 1 / this.project.fps) : null;
    if (!mix) {
      this.clip(ctx, segment, source, time, under);
      return;
    }
    const next = this.layer("next");
    this.clip(next, segment, source, time, under);
    drawMix(ctx, mix, this.holding ? this.layer("held").canvas : null, next.canvas, this.size);
  }

  /**
   * 疊在主畫面上的一段（子母畫面、圖片、浮水印）：底下的畫面留著。level 是第幾層。
   * 會動到整個畫面的轉場（前後兩段合在一起、模糊、故障感）不套，只有淡入淡出、滑動、縮放、閃白。
   */
  overlay(ctx: Context, segment: VisualSegment, source: FrameSource, time: number, level: number): void {
    this.place(ctx, segment, source, segmentEffectAt(segment, time), segment.transform, `overlay-${level}`);
  }

  /** 把現在畫好的主畫面（還沒加字幕）留一份，下一段的轉場要用。 */
  hold(canvas: HTMLCanvasElement): void {
    this.layer("held").drawImage(canvas, 0, 0);
    this.holding = true;
  }

  /** 直接畫出「前一段的最後一格」留著（預覽停在轉場裡的時候）；沒有前一段就清掉。 */
  holdFrame(segment: VisualSegment | null, source: FrameSource | null, time: number, under?: DrawUnder): void {
    this.holding = segment !== null && source !== null;
    if (this.holding) this.clip(this.layer("held"), segment, source, time, under);
  }

  dispose(): void {
    for (const ctx of this.layers.values()) releaseCanvas(ctx.canvas);
    this.layers.clear();
    this.holding = false;
    this.softened = null;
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

  /** 透明的工作畫布：每次拿到都是空的；大小不對就重開。 */
  private sheet(name: string, size: Size): Context {
    let ctx = this.layers.get(name);
    if (!ctx) {
      ctx = canvasOf(size, true).ctx;
      this.layers.set(name, ctx);
    }
    const { canvas } = ctx;
    if (canvas.width !== size.width || canvas.height !== size.height) {
      canvas.width = size.width;
      canvas.height = size.height;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, size.width, size.height);
    return ctx;
  }

  /** 一段自己的畫面：背景、位置、濾鏡、躲在人後面的字，加上只動自己的轉場。 */
  private clip(target: Context, segment: VisualSegment | null, source: FrameSource | null, time: number, under?: DrawUnder): void {
    fillBlack(target, this.size);
    if (!segment || !source) {
      under?.(target);
      return;
    }
    const effect = segmentEffectAt(segment, time);
    const transform = framingAt(segment, source, this.project, time, effect.scale);
    const behind = this.backdropOf(segment, source, transform);
    const picture = behind === "blur" || under ? this.once(source, placementOf(effect, transform, this.size, this.project)) : source;
    // 背景只跟著轉場一起動：慢慢推近的是前面的畫面。
    const moving = frameEffectAt(segment.transitions, time - segment.start, segment.end - segment.start);
    const opacity = transform?.opacity ?? 1;
    const compose = (ctx: Context) => {
      if (behind === "blur" && opacity * effect.alpha < 1) {
        // 模糊的背景是這一段自己的畫面：調淡、淡入淡出要整個一起變暗。各自變淡的話，後面那層會從前面透出來，
        // 不透明度調到一半看起來幾乎沒變。先照沒變淡的畫好，再蓋一層半透明的黑，和整張一起變淡是同一回事。
        this.background(ctx, segment, picture, { ...moving, alpha: 1 }, behind);
        this.place(ctx, segment, picture, { ...effect, alpha: 1 }, transform && { ...transform, opacity: 1 }, "main");
        paint(ctx, `rgba(0, 0, 0, ${1 - opacity * effect.alpha})`, { x: 0, y: 0, ...this.size });
      } else {
        if (behind) this.background(ctx, segment, picture, moving, behind);
        this.place(ctx, segment, picture, effect, transform, "main");
      }
      if (under) ctx.drawImage(this.hidden(segment, picture, effect, transform, under), 0, 0);
    };
    if (effect.blur <= 0 && effect.glitch <= 0) {
      compose(target);
      return;
    }
    const work = this.layer("work");
    fillBlack(work, this.size);
    compose(work);
    if (effect.blur > 0) this.blur(work.canvas, effect.glitch > 0 ? work : target, effect.blur);
    if (effect.glitch > 0) this.glitch(work.canvas, target, effect.glitch, Math.round(time * this.project.fps));
  }

  /**
   * 躲在人後面的字：字先畫在一張透明的畫布上，再把人蓋上去——只蓋在有字的地方（source-atop），最後整張貼回去。
   * 不直接把人疊回畫面上：修過邊的人和原本的畫面差一點點，字一出現、一消失，人的輪廓就會跳一下。
   * 還不知道人在哪（AI 還在下載、這一格沒有人）就是普通的字，全部看得到。
   */
  private hidden(segment: VisualSegment, picture: FrameSource, effect: FrameEffect, transform: TransformView | undefined, under: DrawUnder): HTMLCanvasElement {
    const sheet = this.sheet("under", this.size);
    under(sheet);
    if (picture.person || segment.chroma) {
      sheet.globalCompositeOperation = "source-atop";
      this.place(sheet, { ...segment, person: true, behind: undefined }, picture, effect, transform, "main");
    }
    return sheet.canvas;
  }

  /**
   * 影片的同一格要畫兩次時（後面放模糊的同一個畫面、有字躲在人後面）：只從影片取一次、留在畫布上，兩次都從那一份畫。
   * 從影片取圖比從畫布取慢很多（沒有顯示晶片的 WebKit 上，1080p 一次 50 毫秒以上，畫布只要 3 毫秒），播放、輸出時每一格都要。
   * 只用在沒縮放、沒轉的片段（直的影片直接放進橫的，大多是這樣）：照原大小搬過去，看不出差別。動過的多畫一次會變糊，照舊直接從影片畫。
   */
  private once(source: FrameSource, placement: Placement | null): FrameSource {
    const { a, b, c, d, e, f } = placement ?? IDENTITY;
    if (source.still !== undefined || a !== 1 || b !== 0 || c !== 0 || d !== 1 || !Number.isInteger(e) || !Number.isInteger(f)) return source;
    const content = snapped(containRect(source.width, source.height, this.size), this.size);
    const left = Math.floor(content.x);
    const top = Math.floor(content.y);
    const sheet = this.sheet("picture", { width: Math.ceil(content.x + content.width) - left, height: Math.ceil(content.y + content.height) - top });
    source.draw(sheet, { ...content, x: content.x - left, y: content.y - top });
    const { canvas } = sheet;
    return {
      ...source,
      draw(ctx, rect) {
        if (rect.width === content.width && rect.height === content.height) ctx.drawImage(canvas, rect.x - (content.x - left), rect.y - (content.y - top));
        // 模糊的背景：最外面那一圈可能只畫到半個像素，放大後整圈會暗一點，不要。
        else ctx.drawImage(canvas, 1, 1, canvas.width - 2, canvas.height - 2, rect.x, rect.y, rect.width, rect.height);
      },
    };
  }

  /** 前面的畫面蓋不到的地方放什麼：去背的片段照自己選的，其他的照整支影片的設定。 */
  private backdropOf(segment: VisualSegment, source: FrameSource, transform: TransformView | undefined): Backdrop | FrameSource | null {
    const { backdrop } = this.project;
    const { behind } = segment;
    // 「原本的背景弄模糊」：背景還在片段自己的範圍裡（place 畫的），外面和沒去背的一樣。
    if (!cutOf(segment, source) || behind === "blur") {
      // 已經蓋滿的片段看不到模糊背景，不用白做工（要多畫好幾次）；單一顏色照塗，去背的圖片後面才會是那個顏色。
      return backdrop === "blur" && covers(source, transform, this.size, this.project) ? null : backdrop;
    }
    if (behind !== undefined) return typeof behind === "string" ? behind : (source.behind ?? null);
    // 沒選後面放什麼：不能放模糊的自己，不然綠幕、拿掉的背景又從後面透出來。
    return backdrop === "blur" ? null : backdrop;
  }

  /** 把前面的畫面蓋不到的地方畫好：一個顏色、一張照片，或同一個畫面放大到蓋滿、弄模糊。 */
  private background(ctx: Context, segment: VisualSegment, source: FrameSource, effect: FrameEffect, behind: Backdrop | FrameSource): void {
    const placement = placementOf(effect, undefined, this.size, this.project);
    ctx.save();
    if (placement) {
      ctx.globalAlpha = placement.alpha;
      place(ctx, placement);
    }
    const all = { x: 0, y: 0, ...this.size };
    if (behind === "blur") {
      this.softBackdrop(ctx, segment, source, all);
    } else if (typeof behind === "string") {
      paint(ctx, behind, all);
    } else {
      drawCover(ctx, behind, all);
    }
    if (effect.flash > 0) brighten(ctx, effect.flash, all);
    ctx.restore();
  }

  /** 模糊的同一個畫面，再暗一點。照片、定格整段都一樣：做一次留著重複貼，播放、輸出時不用每一格都重新模糊。 */
  private softBackdrop(ctx: Context, segment: VisualSegment, source: FrameSource, all: Rect): void {
    const draw = (to: Context) => {
      const soft = this.soften(this.enlarged(segment, source), BACKDROP_BLUR * (Math.min(all.width, all.height) / all.height));
      to.drawImage(soft.canvas, 0, 0, soft.width, soft.height, 0, 0, all.width, all.height);
      paint(to, BACKDROP_SHADE, all);
    };
    if (source.still === undefined) {
      draw(ctx);
      return;
    }
    const kept = this.layer("backdrop");
    if (this.softened?.segment !== segment || this.softened.still !== source.still) {
      draw(kept);
      this.softened = { segment, still: source.still };
    }
    ctx.drawImage(kept.canvas, 0, 0);
  }

  /** 模糊背景的底：同一個畫面（濾鏡、方向都一樣）放大到蓋滿。只要一半大小：反正要弄模糊。 */
  private enlarged(segment: VisualSegment, source: FrameSource): HTMLCanvasElement {
    const half = { width: Math.ceil(this.size.width / 2), height: Math.ceil(this.size.height / 2) };
    const rotation = segment.transform?.rotation ?? 0;
    const placement = placementOf(NO_EFFECT, { x: 0, y: 0, scale: fillScale(source, this.project, rotation) ?? 1, rotation, opacity: 1 }, half, this.project);
    const draw = (ctx: Context) => {
      if (placement) place(ctx, placement);
      source.draw(ctx, containRect(source.width, source.height, half));
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    };
    if (segment.grade && !source.graded) {
      const grader = this.graders.get("backdrop");
      draw(grader.begin(half.width, half.height));
      return grader.finish(segment.grade);
    }
    const layer = this.layer("enlarged", half);
    fillBlack(layer, half);
    draw(layer);
    return layer.canvas;
  }

  /**
   * 人像去背、後面放「原本的背景，弄模糊」（像手機的人像模式）。直接模糊的話，人的顏色會暈到旁邊，看起來像在發光：
   * 先把人擦掉，一半一半縮小；擦掉的洞用更小的那幾張（顏色從洞的四周暈進來）補滿，再一倍一倍放大回來。
   * shown：這個片段的畫面在輸出裡有多大（長邊佔幾成）。放大裁切的片段少縮一點，看起來才一樣模糊。
   */
  private blurredBehind(segment: VisualSegment, source: FrameSource, person: PersonMask, shown: number): HTMLCanvasElement {
    const long = Math.max(source.width, source.height);
    const sizes: Size[] = [{ width: Math.max(1, Math.round((source.width / long) * BEHIND_SIZE)), height: Math.max(1, Math.round((source.height / long) * BEHIND_SIZE)) }];
    while (Math.max(sizes.at(-1)!.width, sizes.at(-1)!.height) > 4) {
      const { width, height } = sizes.at(-1)!;
      sizes.push({ width: Math.max(1, Math.ceil(width / 2)), height: Math.max(1, Math.ceil(height / 2)) });
    }
    const levels = sizes.map((size, index) => this.sheet(`behind-${index}`, size));
    const fill = (index: number, from: Context) => levels[index]!.drawImage(from.canvas, 0, 0, sizes[index]!.width, sizes[index]!.height);

    const first = levels[0]!;
    source.draw(first, { x: 0, y: 0, ...sizes[0]! });
    const eraser = this.sheet("eraser", { width: MASK_SIZE, height: MASK_SIZE });
    const pixels = eraser.createImageData(MASK_SIZE, MASK_SIZE);
    eraserPixels(person, pixels.data);
    eraser.putImageData(pixels, 0, 0);
    first.globalCompositeOperation = "destination-out";
    const { x, y, width, height } = person.region;
    first.drawImage(eraser.canvas, x * sizes[0]!.width, y * sizes[0]!.height, width * sizes[0]!.width, height * sizes[0]!.height);
    for (let index = 1; index < levels.length; index += 1) fill(index, levels[index - 1]!);

    // 最小的那張還是半透明：自己疊自己幾次就變實心，顏色不變。
    const last = levels.at(-1)!;
    for (let pass = 0; pass < 6; pass += 1) fill(levels.length - 1, last);
    // 最清楚只用到哪一張：大小最接近想要的模糊程度的那張。
    const enough = sizes.findIndex((size) => Math.max(size.width, size.height) <= BEHIND_BLUR * shown * Math.SQRT2);
    const sharpest = enough < 0 ? levels.length - 1 : Math.max(1, enough);
    for (let index = levels.length - 2; index >= 0; index -= 1) {
      // 比想要的模糊程度清楚的那幾張：只是拿來一倍一倍放大，自己的細節不要。
      levels[index]!.globalCompositeOperation = index >= sharpest ? "destination-over" : "copy";
      fill(index, levels[index + 1]!);
    }
    if (!segment.grade || source.graded) return first.canvas;
    const grader = this.graders.get("behind");
    grader.begin(sizes[0]!.width, sizes[0]!.height).drawImage(first.canvas, 0, 0);
    return grader.finish(segment.grade);
  }

  /** 去背後，要在片段自己的範圍裡先畫好的背景；不用（畫在整個畫面後面，或什麼都不放）是 null。 */
  private behindInside(segment: VisualSegment, source: FrameSource, person: PersonMask | null, content: Rect, scale: number, use: GradeUse): ((ctx: Context) => void) | null {
    const { behind } = segment;
    if (behind === "blur") {
      if (!person) return null;
      const soft = this.blurredBehind(segment, source, person, (Math.max(content.width, content.height) * scale) / Math.max(this.size.width, this.size.height));
      return (ctx) => ctx.drawImage(soft, content.x, content.y, content.width, content.height);
    }
    // 主畫面的顏色、照片鋪滿整個畫面（background）；疊加的只鋪在自己的範圍裡，旁邊要看得到底下的畫面。
    if (behind === undefined || use === "main") return null;
    if (typeof behind === "string") return (ctx) => paint(ctx, behind, content);
    const photo = source.behind;
    return photo ? (ctx) => drawCover(ctx, photo, content) : null;
  }

  /**
   * 照片段的位置與轉場效果畫一格，疊在已經畫好的東西上面（主畫面底下是黑色或背景）。照 Editkin 的做法（placement.ts）：
   * 片段畫面以輸出畫面中心縮放、順時針旋轉、位移，不透明度讓它淡出淡入；閃白是把畫面內容（不含黑邊）的 RGB 加亮，再跟著不透明度一起變淡。
   */
  private place(ctx: Context, segment: VisualSegment, source: FrameSource, effect: FrameEffect, transform: TransformView | undefined, use: GradeUse): void {
    const content = snapped(containRect(source.width, source.height, this.size), this.size);
    const placement = placementOf(effect, transform, this.size, this.project);
    if (placement && placement.alpha <= 0) return;
    const at = placement ?? IDENTITY;
    const cut = cutOf(segment, source);
    const grade = source.graded ? null : (segment.grade ?? null);
    ctx.save();
    try {
      ctx.globalAlpha = at.alpha;
      place(ctx, at);
      if (segment.shape) {
        ctx.beginPath();
        shapePath(ctx, segment.shape, content);
        ctx.clip();
      }
      if (!cut && !grade) {
        source.draw(ctx, content);
        source.over?.(ctx, content);
        if (effect.flash > 0) brighten(ctx, effect.flash, content);
        return;
      }
      // 先擺好位置再去背、套濾鏡：放大裁切的影片照輸出的大小算，不會先縮小、處理、再放大而變糊；看不到的部分也不用算。
      const visible = visibleBounds(content, placement, this.size);
      if (!visible) return;
      const grader = this.graders.get(use);
      const layer = grader.begin(visible.width, visible.height, cut !== null);
      place(layer, at, visible);
      source.draw(layer, content);
      const behind = cut && this.behindInside(segment, source, cut.person, content, transform?.scale ?? 1, use);
      const front = grader.finish(grade, cut && { ...cut, toPicture: pictureMapping(at, content, visible), flash: behind ? 0 : effect.flash });
      if (!cut) {
        // 只貼畫面內容的範圍：黑邊也套到濾鏡的話，加亮的濾鏡會讓黑邊變灰（Editkin 只調畫面內容）。
        ctx.beginPath();
        ctx.rect(content.x, content.y, content.width, content.height);
        ctx.clip();
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (behind) {
        // 前後兩層先合成一張再貼：不透明度、剪成圓形要兩層一起算，不然半透明時會看到後面那層。
        const mixed = this.sheet("mixed", visible);
        place(mixed, at, visible);
        behind(mixed);
        mixed.setTransform(1, 0, 0, 1, 0, 0);
        mixed.drawImage(front, 0, 0);
        place(mixed, at, visible);
        if (effect.flash > 0) brighten(mixed, effect.flash, content);
        ctx.drawImage(mixed.canvas, visible.x, visible.y);
      } else {
        ctx.drawImage(front, visible.x, visible.y);
      }
      if (!cut && (source.over || effect.flash > 0)) {
        place(ctx, at);
        source.over?.(ctx, content);
        if (effect.flash > 0) brighten(ctx, effect.flash, content);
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

/** 這一格要怎麼去背；沒有去背、人在哪還沒算好（預覽剛打開）是 null，照原樣畫。 */
function cutOf(segment: VisualSegment, source: FrameSource): Pick<Cut, "key" | "person"> | null {
  const key = segment.chroma ?? null;
  const person = (segment.person && source.person) || null;
  return key || person ? { key, person } : null;
}

/** 換成片段的座標；工作畫布只有畫布上的一塊時，origin 是那一塊的左上角。 */
function place(ctx: Context, at: Omit<Placement, "alpha">, origin = { x: 0, y: 0 }): void {
  ctx.setTransform(at.a, at.b, at.c, at.d, at.e - origin.x, at.f - origin.y);
}

function paint(ctx: Context, color: string, { x, y, width, height }: Rect): void {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, width, height);
}

/** 閃白：lighter 是把顏色加上去（不是蓋上一層白），暗的地方也會變亮，和 Editkin 的加亮一樣。 */
function brighten(ctx: Context, amount: number, area: Rect): void {
  ctx.globalCompositeOperation = "lighter";
  paint(ctx, `rgba(255, 255, 255, ${amount})`, area);
}

/** 等比放大到鋪滿這個範圍（置中，多的裁掉）。 */
function drawCover(ctx: Context, photo: FrameSource, { x, y, width, height }: Rect): void {
  const scale = Math.max(width / photo.width, height / photo.height);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  photo.draw(ctx, { x: x + (width - photo.width * scale) / 2, y: y + (height - photo.height * scale) / 2, width: photo.width * scale, height: photo.height * scale });
  ctx.restore();
}

/** 圓形取畫面正中間、直徑是短邊的圓；圓角是整個畫面。 */
function shapePath(ctx: Context, shape: ClipShape, content: Rect): void {
  const short = Math.min(content.width, content.height);
  if (shape === "circle") ctx.arc(content.x + content.width / 2, content.y + content.height / 2, short / 2, 0, 2 * Math.PI);
  else ctx.roundRect(content.x, content.y, content.width, content.height, short * CORNER_SHARE);
}

function fillBlack(ctx: Context, size: Size): void {
  paint(ctx, "#000", { x: 0, y: 0, ...size });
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

import { mosaicAt, type MosaicLook } from "@cut/project-adapter";
import { canvasOf } from "./image";
import type { SegmentMosaic } from "./plan";
import type { Size } from "./placement";
import type { FrameSource } from "./stage";

/**
 * 把畫面裡的臉、車牌打上馬賽克。包在影格外面：後面的防手震、去背、濾鏡、位置、轉場、模糊背景看到的就已經是遮好的畫面，
 * 不會有哪一個效果漏掉。預覽、封面、輸出共用。
 */

/** AI 的框是眉毛到下巴：畫一個比它大的橢圓，額頭、耳朵才遮得到（框的四個角也剛好都在裡面）。自己框的東西多留一點邊。 */
export const FACE_SPREAD = { width: 1.5, height: 1.6 } as const;
export const SPOT_SPREAD = 1.25;
/** 圓角的半徑：短邊的幾成。 */
const CORNER_SHARE = 0.15;

/** 馬賽克的長邊切成幾格。照長邊算：車牌很扁，照高度切的話橫的會有三十格，字又看得出來了。 */
const BLOCKS = 7;
/** 短邊至少幾格。 */
const LEAST_BLOCKS = 2;

/** 這一刻要遮的一塊，單位是這張畫面自己的像素。 */
export interface Mark {
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  /** 臉是橢圓的，其他是圓角的長方形。 */
  round: boolean;
  look: MosaicLook;
}

/** 這一刻要遮哪幾塊。time：素材的第幾秒；照片沒有時間（null），每一塊都算。 */
export function marksAt({ tracks, style }: SegmentMosaic, time: number | null, { width, height }: Size): Mark[] {
  return tracks.flatMap(({ kind, path }): Mark[] => {
    const box = mosaicAt(path, time ?? path.times[0]!);
    if (!box) return [];
    const face = kind === "face";
    const [wide, high] = face ? [FACE_SPREAD.width, FACE_SPREAD.height] : [SPOT_SPREAD, SPOT_SPREAD];
    return [{ x: box.x * width, y: box.y * height, width: box.width * width * wide * style.grow, height: box.height * height * high * style.grow, angle: box.angle, round: face, look: face ? style.face : style.spot }];
  });
}

/** 切成幾格：塗滿是一格。 */
export function blocksOf({ width, height, look }: Pick<Mark, "width" | "height" | "look">): { columns: number; rows: number } {
  if (look === "solid") return { columns: 1, rows: 1 };
  const side = (length: number) => Math.min(BLOCKS, Math.max(LEAST_BLOCKS, Math.round((BLOCKS * length) / Math.max(width, height))));
  return { columns: side(width), rows: side(height) };
}

/** 先把整張畫面縮到長邊這麼多像素，每一塊都從這一份取顏色：影片一格只要多讀一次。 */
const GLANCE = 640;
/** 一格的顏色是那一格所有像素的平均：先取大一點的圖，再一半一半縮小。最多縮這麼多次。 */
const HALVINGS = 5;
const BOARD = BLOCKS * 2 ** HALVINGS;

type Context = CanvasRenderingContext2D;
let glance: Context | null = null;
let boards: [Context, Context] | null = null;

/** 縮小的整張畫面。solid：底下先塗黑，不透明。 */
function glanceOf(source: FrameSource, solid: boolean): { ctx: Context; scale: number } {
  const scale = Math.min(1, GLANCE / Math.max(source.width, source.height));
  const [width, height] = [Math.max(1, Math.round(source.width * scale)), Math.max(1, Math.round(source.height * scale))];
  glance ??= canvasOf({ width, height }, true).ctx;
  const { canvas } = glance;
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
  glance.clearRect(0, 0, width, height);
  if (solid) {
    glance.fillStyle = "#000";
    glance.fillRect(0, 0, width, height);
  }
  glance.imageSmoothingQuality = "medium";
  source.draw(glance, { x: 0, y: 0, width, height });
  return { ctx: glance, scale };
}

/** 這一塊縮成 columns × rows 個像素，放在回傳的畫布左上角。 */
function squashed(mark: Mark, from: { ctx: Context; scale: number }, solid: boolean): { canvas: HTMLCanvasElement; columns: number; rows: number } {
  boards ??= [canvasOf({ width: BOARD, height: BOARD }, true).ctx, canvasOf({ width: BOARD, height: BOARD }, true).ctx];
  const { columns, rows } = blocksOf(mark);
  const finest = Math.log2(Math.max(1, (Math.max(mark.width / columns, mark.height / rows)) * from.scale));
  const steps = Math.min(HALVINGS, Math.ceil(finest));
  let [width, height] = [columns * 2 ** steps, rows * 2 ** steps];
  let [now, next] = boards;
  now.clearRect(0, 0, width, height);
  now.imageSmoothingQuality = "medium";
  now.save();
  now.beginPath();
  now.rect(0, 0, width, height);
  now.clip();
  // 超出畫面的部分沒有顏色：先鋪一層整張畫面的顏色，不透明的影片遮起來才不會透出底下的東西。
  if (solid) now.drawImage(from.ctx.canvas, 0, 0, width, height);
  now.scale(width / mark.width, height / mark.height);
  now.translate(mark.width / 2, mark.height / 2);
  now.rotate(-mark.angle);
  now.translate(-mark.x, -mark.y);
  now.drawImage(from.ctx.canvas, 0, 0, from.ctx.canvas.width / from.scale, from.ctx.canvas.height / from.scale);
  now.restore();
  for (let step = 0; step < steps; step += 1) {
    next.clearRect(0, 0, width / 2, height / 2);
    next.imageSmoothingQuality = "medium";
    next.drawImage(now.canvas, 0, 0, width, height, 0, 0, width / 2, height / 2);
    [now, next] = [next, now];
    [width, height] = [width / 2, height / 2];
  }
  return { canvas: now.canvas, columns, rows };
}

/** 把這一塊的形狀加進路徑，往內縮 inset 個像素。 */
function outline(ctx: Context, { x, y, width, height, angle, round }: Mark, inset = 0): void {
  const [wide, high] = [Math.max(0, width / 2 - inset), Math.max(0, height / 2 - inset)];
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  if (round) {
    // 先移到橢圓的起點：不然會從上一個形狀拉一條線過來。
    ctx.moveTo(wide, 0);
    ctx.ellipse(0, 0, wide, high, 0, 0, 2 * Math.PI);
  } else {
    ctx.roundRect(-wide, -high, 2 * wide, 2 * high, CORNER_SHARE * 2 * Math.min(wide, high));
  }
  ctx.restore();
}

/** 換成畫面自己的座標：整張畫面被壓扁時（給 AI 看的正方形），遮的地方跟著一起壓扁。 */
function enter(ctx: Context, rect: { x: number; y: number; width: number; height: number }, { width, height }: Size): void {
  ctx.translate(rect.x, rect.y);
  ctx.scale(rect.width / width, rect.height / height);
}

/** 挖空的地方比遮的小幾個像素（畫出來的大小）：邊緣才不會透出一圈底色。 */
const OVERLAP = 1;

/**
 * 遮好的畫面（unmasked 留著沒遮的，找人的 AI 才認得出來）。time：這一格是素材的第幾秒；照片是 null。solid：這張畫面一定不透明（影片）。
 * 正在淡入淡出、或有透明地方的圖，遮的東西也是半透明的，蓋上去會透出底下的臉：先把那幾塊挖空不畫，再把遮好的填進去。
 */
export function masked(source: FrameSource, mosaic: SegmentMosaic | undefined, time: number | null, solid: boolean): FrameSource {
  const marks = mosaic ? marksAt(mosaic, time, source) : [];
  if (!marks.length) return source;
  return {
    ...source,
    unmasked: source.draw,
    draw(ctx, rect) {
      const small = glanceOf(source, solid);
      ctx.save();
      if (!solid || ctx.globalAlpha < 1) {
        const pixel = Math.max(source.width / rect.width, source.height / rect.height);
        for (const mark of marks) {
          // 一塊一塊挖：兩塊重疊的時候一起挖，重疊的地方反而會被畫出來。
          ctx.save();
          enter(ctx, rect, source);
          ctx.beginPath();
          ctx.rect(-pixel, -pixel, source.width + 2 * pixel, source.height + 2 * pixel);
          outline(ctx, mark, OVERLAP * pixel);
          ctx.restore();
          ctx.clip("evenodd");
        }
      }
      source.draw(ctx, rect);
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.rect(rect.x, rect.y, rect.width, rect.height);
      ctx.clip();
      enter(ctx, rect, source);
      for (const mark of marks) {
        const { canvas, columns, rows } = squashed(mark, small, solid);
        ctx.save();
        ctx.beginPath();
        outline(ctx, mark);
        ctx.clip();
        ctx.translate(mark.x, mark.y);
        ctx.rotate(mark.angle);
        ctx.imageSmoothingEnabled = mark.look === "blur";
        ctx.drawImage(canvas, 0, 0, columns, rows, -mark.width / 2, -mark.height / 2, mark.width, mark.height);
        ctx.restore();
      }
      ctx.restore();
    },
  };
}

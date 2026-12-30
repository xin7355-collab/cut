import type { JsonObject, ProjectView } from "@cut/project-adapter";
import type { LinkedMedia } from "./library";
import type { PlacedBox } from "./overlayPlace";
import { buildRenderPlan } from "./plan";
import type { Size } from "./placement";
import type { TitleBlock } from "./titles";

/**
 * 字躲在人後面要擺在哪裡：人在哪，畫的時候每一格都現算（stage.ts）；這裡只在剛加上去、剛打開的時候看播放頭那一格，
 * 把字擺到「頭擋住一點、其他都看得到」的高度。
 *
 * 人擋到哪裡不另外算一次，直接用真正的畫法量：把字換成塗滿整個畫面的顏色，沒被蓋掉的地方就是字看得到的地方。
 * 這樣放大、移動、轉過、並排、綠幕的片段，量到的都和之後輸出的一樣。
 */

/** 整個畫面切成 COVER_SIZE 見方的格子，那一格的字會不會被擋住（1 會、0 不會）。 */
export type Cover = Uint8Array;
export const COVER_SIZE = 256;

/** 塗滿整個畫面的顏色：桃紅，人身上幾乎不會有。和它差多少才算被人蓋掉（三個顏色的差加起來）。 */
const PAINT = [255, 0, 255] as const;
const PAINT_OFF = 128;
/** 量的那一格多大（長邊）：格子只有 256 個，再大也不會更準。 */
const LOOK_SIZE = 640;
/** 人至少要佔畫面多少才算有看到人：雜訊、遠遠的路人不算。 */
const LEAST_PERSON = 0.005;
/** 一列至少要有幾格是人才算：一兩格的雜訊不算。 */
const LEAST_RUN = 3;
/** 被擋住不到這麼多，看不出字躲在後面；這麼多以內還很好讀；超過 TOO_HIDDEN 就看不懂了。 */
export const BARELY_HIDDEN = 0.03;
export const WELL_HIDDEN = 0.25;
export const TOO_HIDDEN = 0.45;
/** 離畫面邊緣至少留多少（短邊的幾成）；字太寬、太高留不下的放正中間。 */
const EDGE = 0.04;
/** 量字被擋住多少時，橫的、直的各取幾點。 */
const SAMPLES = { across: 48, down: 16 };

/** 塗滿顏色、把人蓋上去之後的畫面（COVER_SIZE 見方的 RGBA）→ 哪裡被人蓋掉了。 */
export function coverOf(pixels: Uint8ClampedArray): Cover {
  return Uint8Array.from({ length: COVER_SIZE * COVER_SIZE }, (_, index) =>
    PAINT.reduce<number>((sum, value, channel) => sum + Math.abs(pixels[index * 4 + channel]! - value), 0) > PAINT_OFF ? 1 : 0);
}

/** 每一列有幾格是人、那些格子的平均位置（0～1）。 */
function rowsOf(cover: Cover): { y: number; count: number; x: number }[] {
  return Array.from({ length: COVER_SIZE }, (_, row) => {
    let count = 0;
    let sum = 0;
    for (let column = 0; column < COVER_SIZE; column += 1) {
      if (!cover[row * COVER_SIZE + column]) continue;
      count += 1;
      sum += column + 0.5;
    }
    return { y: (row + 0.5) / COVER_SIZE, count, x: count ? sum / count / COVER_SIZE : 0 };
  });
}

/** 這一格裡有沒有人。 */
export function hasPerson(cover: Cover): boolean {
  return cover.reduce((sum, value) => sum + value, 0) / cover.length >= LEAST_PERSON;
}

/** 放在這裡的字卡有幾成會被人擋住（0～1）。 */
export function hiddenShare(cover: Cover, box: PlacedBox, project: Size): number {
  const angle = (box.rotation * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  let hidden = 0;
  for (let row = 0; row < SAMPLES.down; row += 1) {
    for (let column = 0; column < SAMPLES.across; column += 1) {
      const dx = ((column + 0.5) / SAMPLES.across - 0.5) * box.width;
      const dy = ((row + 0.5) / SAMPLES.down - 0.5) * box.height;
      const x = Math.floor(((box.cx + dx * cos - dy * sin) / project.width) * COVER_SIZE);
      const y = Math.floor(((box.cy + dx * sin + dy * cos) / project.height) * COVER_SIZE);
      if (x >= 0 && y >= 0 && x < COVER_SIZE && y < COVER_SIZE) hidden += cover[y * COVER_SIZE + x]!;
    }
  }
  return hidden / (SAMPLES.across * SAMPLES.down);
}

/**
 * 字的中心放在哪裡最好看（專案像素）；沒有人是 null。最後一行的中間對齊頭頂：頭擋住下半截的一小塊，上半截和兩邊都看得到——
 * 再低就認不出是什麼字，再高就碰不到人，看不出躲在後面。左右對著那個人，字太寬就靠回畫面裡。
 */
export function hidingSpot(cover: Cover, { width, height, lines }: TitleBlock, project: Size): { cx: number; cy: number } | null {
  const rows = rowsOf(cover).filter(({ count }) => count >= LEAST_RUN);
  if (!rows.length || !hasPerson(cover)) return null;
  const top = rows[0]!.y;
  const edge = EDGE * Math.min(project.width, project.height);
  const inside = (centre: number, length: number, whole: number) => {
    const least = length / 2 + edge;
    return least >= whole / 2 ? whole / 2 : Math.max(least, Math.min(whole - least, centre));
  };
  const cy = inside(top * project.height - lines.at(-1)!.y + height / 2, height, project.height);
  // 頭在哪：頭頂到這張字卡底下那一段，人的平均位置（張開的手、歪一邊的身體不算進去）。
  const head = rows.filter(({ y }) => y <= Math.max(top, (cy + height / 2) / project.height));
  const x = head.reduce((sum, row) => sum + row.x * row.count, 0) / head.reduce((sum, { count }) => sum + count, 0);
  return { cx: inside(x * project.width, width, project.width), cy };
}

/** 時間軸第 time 秒的主畫面，哪裡的字會被人擋住。解不開畫面、AI 用不了時丟出可以給使用者看的說明。 */
export async function coverAt(doc: JsonObject, view: ProjectView, media: ReadonlyMap<string, LinkedMedia>, time: number): Promise<Cover> {
  const [{ renderFrame }, { canvasOf, releaseCanvas }] = await Promise.all([import("./cover"), import("./image")]);
  const scale = LOOK_SIZE / Math.max(view.width, view.height);
  const size = { width: Math.round(view.width * scale), height: Math.round(view.height * scale) };
  const plan = { ...buildRenderPlan(doc, view, new Set(media.keys())), graphics: [], overlays: [] };
  const { canvas } = await renderFrame({
    plan, media, time, size, captions: false,
    under: (ctx) => {
      ctx.fillStyle = `rgb(${PAINT.join(" ")})`;
      ctx.fillRect(0, 0, size.width, size.height);
    },
  });
  const small = canvasOf({ width: COVER_SIZE, height: COVER_SIZE }, true);
  try {
    small.ctx.imageSmoothingQuality = "medium";
    small.ctx.drawImage(canvas, 0, 0, COVER_SIZE, COVER_SIZE);
    return coverOf(small.ctx.getImageData(0, 0, COVER_SIZE, COVER_SIZE).data);
  } finally {
    releaseCanvas(canvas);
    releaseCanvas(small.canvas);
  }
}

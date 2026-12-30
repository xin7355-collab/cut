import { areaOf, overlap, type Box } from "./people";
import type { Size } from "./placement";
import type { Rect } from "./transitions";

/**
 * 找臉：畫面切成哪幾塊給模型看、模型（BlazeFace 全景版）的輸出怎麼換成臉的位置、同一張臉重複的合成一個。純計算，Node 可測。
 *
 * 模型只看 192×192 的圖：整張縮進去的話，路人的臉只剩幾個像素。所以除了整張看一次，再切成九塊（互相重疊）各看一次；
 * 遠處的人群還要切得更小。
 */

/** 看到的一張臉（0～1，佔整張畫面的比例）和有多確定（0～1）。 */
export interface Face extends Box {
  readonly score: number;
}

/** 模型看的圖多大（見方）。 */
export const FACE_SIZE = 192;
/** 固定的位置（錨點）每邊有幾個；每一個位置模型給 16 個數字：框的中心、寬高，和 6 個五官的位置（用不到）。 */
const GRID = 48;
const NUMBERS = 16;
/** 有多確定才算。 */
export const FACE_SURE = 0.5;

/** 每邊切成 count 塊、一塊佔 share：相鄰的重疊，剛好在接縫上的臉也有一塊看得到完整的。 */
function tiles(count: number, share: number): Rect[] {
  const starts = Array.from({ length: count }, (_, index) => ((1 - share) * index) / (count - 1));
  return starts.flatMap((y) => starts.map((x) => ({ x, y, width: share, height: share })));
}

const LARGE = tiles(3, 0.42);
const SMALL_ACROSS = 5;
const SMALL = tiles(SMALL_ACROSS, 0.25);

/**
 * 要看的幾塊（0～1）：整張、九大塊，再加上小塊。小塊有 25 個，全部都看要多花兩倍半的時間：平常分成五組輪流看（turn 是第幾次看），
 * 每一組直的、橫的各一塊，散在整張畫面；null 是全部都看。
 * 用六支影片量過：有很小的臉時才全部看（faceWatch.ts）和每次都全部看，蓋得到的一樣多（93%）；只看九塊是 71%，遠處的路人幾乎都漏掉。
 */
export function lookAreas(turn: number | null): Rect[] {
  const mine = (index: number) => ((index % SMALL_ACROSS) + 2 * Math.floor(index / SMALL_ACROSS)) % SMALL_ACROSS;
  return [{ x: 0, y: 0, width: 1, height: 1 }, ...LARGE, ...SMALL.filter((_, index) => turn === null || mine(index) === turn % SMALL_ACROSS)];
}

/** 臉寬不到畫面長邊的這麼多，九大塊就常常認不出來。 */
const TINY = 0.025;

/** 這張臉是不是很小：旁邊多半還有更小的。 */
export const isTiny = ({ left, right }: Box, { width, height }: Size): boolean => (right - left) * width < TINY * Math.max(width, height);

/** 這一塊等比縮進 FACE_SIZE 見方之後的樣子：放在正中間，旁邊是黑的。 */
export function fitted(area: Rect, { width, height }: Size): Rect {
  const scale = FACE_SIZE / Math.max(area.width * width, area.height * height);
  const [wide, high] = [area.width * width * scale, area.height * height * scale];
  return { x: (FACE_SIZE - wide) / 2, y: (FACE_SIZE - high) / 2, width: wide, height: high };
}

/** 把畫面裡的一塊縮成模型要的圖（RGB，-1～1）：每一點取它蓋到的像素的平均，只挑其中一個的話細節會變成雜點。 */
export function shrunk(pixels: ArrayLike<number>, size: Size, area: Rect): Float32Array {
  const input = new Float32Array(FACE_SIZE * FACE_SIZE * 3).fill(-1);
  const at = fitted(area, size);
  const [left, top] = [area.x * size.width, area.y * size.height];
  const step = (area.width * size.width) / at.width;
  const firstX = Math.ceil(at.x - 0.5);
  const lastX = Math.min(FACE_SIZE, Math.ceil(at.x + at.width - 0.5));
  for (let y = Math.ceil(at.y - 0.5); y < Math.min(FACE_SIZE, Math.ceil(at.y + at.height - 0.5)); y += 1) {
    const [y0, y1] = reach(top + (y - at.y) * step, step, size.height);
    for (let x = firstX; x < lastX; x += 1) {
      const [x0, x1] = reach(left + (x - at.x) * step, step, size.width);
      let [red, green, blue] = [0, 0, 0];
      for (let row = y0; row < y1; row += 1) {
        for (let from = (row * size.width + x0) * 4, to = (row * size.width + x1) * 4; from < to; from += 4) {
          red += pixels[from]!;
          green += pixels[from + 1]!;
          blue += pixels[from + 2]!;
        }
      }
      const share = 2 / (255 * (y1 - y0) * (x1 - x0));
      const into = (y * FACE_SIZE + x) * 3;
      input[into] = red * share - 1;
      input[into + 1] = green * share - 1;
      input[into + 2] = blue * share - 1;
    }
  }
  return input;
}

/** 從 start 開始、step 這麼寬的一格，蓋到哪幾個像素（至少一個）。 */
function reach(start: number, step: number, limit: number): [number, number] {
  const from = Math.min(limit - 1, Math.max(0, Math.round(start)));
  return [from, Math.min(limit, Math.max(from + 1, Math.round(start + step)))];
}

/** 貼著小圖的邊（這條邊不是整張畫面的邊）：多半是被切到一半的臉，隔壁那一塊或整張會看到完整的。 */
const EDGE = 0.03;

/** 模型看完 area 這一塊的輸出 → 臉在整張畫面的哪裡。 */
export function facesOf(numbers: ArrayLike<number>, scores: ArrayLike<number>, area: Rect, size: Size): Face[] {
  if (numbers.length !== GRID * GRID * NUMBERS || scores.length !== GRID * GRID) throw new Error("找臉模型的輸出大小不對");
  const at = fitted(area, size);
  const found: Face[] = [];
  for (let index = 0; index < scores.length; index += 1) {
    const score = 1 / (1 + Math.exp(-scores[index]!));
    if (!(score >= FACE_SURE)) continue;
    const from = index * NUMBERS;
    const x = ((index % GRID) + 0.5) * (FACE_SIZE / GRID) + numbers[from]!;
    const y = (Math.floor(index / GRID) + 0.5) * (FACE_SIZE / GRID) + numbers[from + 1]!;
    const [wide, high] = [numbers[from + 2]! / 2, numbers[from + 3]! / 2];
    const across = (value: number) => (value - at.x) / at.width;
    const down = (value: number) => (value - at.y) / at.height;
    const inside = { left: across(x - wide), right: across(x + wide), top: down(y - high), bottom: down(y + high) };
    const cut = (inside.left < EDGE && area.x > 0) || (inside.top < EDGE && area.y > 0)
      || (inside.right > 1 - EDGE && area.x + area.width < 1 - 1e-6) || (inside.bottom > 1 - EDGE && area.y + area.height < 1 - 1e-6);
    if (cut || !(areaOf(inside) > 0)) continue;
    found.push({
      left: area.x + inside.left * area.width, right: area.x + inside.right * area.width,
      top: area.y + inside.top * area.height, bottom: area.y + inside.bottom * area.height, score,
    });
  }
  return found;
}

/** 重疊超過這麼多是同一張臉。 */
const SAME_FACE = 0.3;
/** 小框有這麼多在大框裡面：看到的是臉的一部分（嘴巴、下巴），留大的。 */
const INSIDE = 0.6;

/** 小的那個框有多少在另一個裡面（0～1）。 */
export function inside(a: Box, b: Box): number {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return width > 0 && height > 0 ? (width * height) / Math.min(areaOf(a), areaOf(b)) : 0;
}

/** 好幾塊、好幾個錨點都看到同一張臉：照有多確定加權平均成一個，由最確定的開始。 */
export function mergeFaces(found: readonly Face[]): Face[] {
  const merged: Face[] = [];
  let rest = [...found].sort((a, b) => b.score - a.score);
  while (rest.length) {
    const first = rest[0]!;
    const same = rest.filter((face) => face === first || overlap(face, first) > SAME_FACE);
    rest = rest.filter((face) => !same.includes(face));
    const total = same.reduce((sum, { score }) => sum + score, 0);
    const mean = (key: keyof Box) => same.reduce((sum, face) => sum + face[key] * face.score, 0) / total;
    merged.push({ left: mean("left"), top: mean("top"), right: mean("right"), bottom: mean("bottom"), score: first.score });
  }
  return merged.filter((face) => !merged.some((other) => other !== face && areaOf(other) > areaOf(face) && inside(face, other) > INSIDE));
}

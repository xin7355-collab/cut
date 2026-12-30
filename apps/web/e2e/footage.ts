import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 測防手震、找拍壞的、挑封面用的假影片：一張大圖（到處都有深淺斑塊和硬邊的小方塊，中間一顆白點），
 * 每一格照算好的位置裁一塊下來，就像拿著手機對著一面海報拍。
 * 晃多少、哪幾秒模糊是自己定的；白點在輸出的影片裡還晃多少，量得出來。
 */

/** 畫面大小、裁切範圍四周留的邊。 */
export const SCENE = { width: 1280, height: 720 };
const MARGIN = 120;
/** 白點的半徑（像素）。 */
const SPOT = 22;

/** 每個格點固定的亂數（0～1）。 */
function speck(x: number, y: number, seed: number): number {
  let value = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177);
  value = Math.imul(value ^ (value >>> 13), 1103515245);
  return ((value ^ (value >>> 16)) >>> 0) / 2 ** 32;
}

/** 斑塊的大圖（PGM）。place 不同就是不同的地方。 */
export function drawScene(dir: string, place: number): string {
  const [width, height] = [SCENE.width + 2 * MARGIN, SCENE.height + 2 * MARGIN];
  const pixels = Buffer.alloc(width * height);
  const ease = (value: number) => value * value * (3 - 2 * value);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let light = 0;
      for (const [size, weight, seed] of [[130, 0.45, 1], [48, 0.35, 2], [21, 0.2, 3]] as const) {
        const [left, top] = [Math.floor(x / size), Math.floor(y / size)];
        const [fx, fy] = [ease(x / size - left), ease(y / size - top)];
        const at = (dx: number, dy: number) => speck(left + dx, top + dy, seed + 10 * place);
        light += weight * ((at(0, 0) * (1 - fx) + at(1, 0) * fx) * (1 - fy) + (at(0, 1) * (1 - fx) + at(1, 1) * fx) * fy);
      }
      // 硬邊的小方塊：有清楚的邊，才分得出清楚和模糊。
      const tile = speck(Math.floor(x / 26), Math.floor(y / 26), 7 + 10 * place);
      if (tile > 0.8) light = tile > 0.9 ? 1 : 0;
      // 最亮到 150：白點是唯一的亮點，找它的位置不會認錯。
      const spot = Math.hypot(x - width / 2, y - height / 2) - SPOT;
      pixels[y * width + x] = Math.round(spot < 0 ? 255 : spot < 1 ? 255 - spot * 150 : 30 + light * 120);
    }
  }
  const path = join(dir, `scene-${place}.pgm`);
  writeFileSync(path, Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`, "latin1"), pixels]));
  return path;
}

/** 手抖：兩種快慢的晃動加起來，最大離開中心幾個像素。 */
export const shake = (size: number) => ({
  x: `${0.6 * size}*sin(2*PI*2.3*t)+${0.4 * size}*sin(2*PI*5.7*t+1)`,
  y: `${0.6 * size}*sin(2*PI*2.9*t+2)+${0.4 * size}*sin(2*PI*6.3*t)`,
});

export interface FootageSpec {
  seconds: number;
  /** 每一格往右、往下偏幾個像素（ffmpeg 的式子，t 是秒）；不給就是腳架拍的。 */
  move?: { x: string; y: string };
  /** 拍哪裡（換一個數字就是完全不同的地方）。 */
  place?: number;
  /** 再套上去的 ffmpeg 濾鏡（弄模糊、變暗）。 */
  draw?: string;
}

/** 沒有聲音的假影片（30 fps）。 */
export function makeFootage(dir: string, name: string, { seconds, move = { x: "0", y: "0" }, place = 0, draw }: FootageSpec): string {
  const path = join(dir, name);
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-loop", "1", "-framerate", "30", "-t", String(seconds), "-i", drawScene(dir, place),
    "-vf", [`crop=${SCENE.width}:${SCENE.height}:x='${MARGIN}+${move.x}':y='${MARGIN}+${move.y}':exact=1`, ...(draw ? [draw] : []), "format=yuv420p"].join(","),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-an", path,
  ], { stdio: ["ignore", "pipe", "pipe"] });
  return path;
}

/** 很長但很小的影片（每秒 10 格）：前半支全黑，後半支一直有東西在動。幾秒就做得好，測試不用等。 */
export function makeLongFootage(dir: string, name: string, seconds: number): string {
  const path = join(dir, name);
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc2=s=320x180:r=10:d=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
    "-vf", `drawbox=color=black:t=fill:enable='lt(t,${seconds / 2})',format=yuv420p`, "-c:v", "libx264", "-preset", "veryfast", "-g", "10", "-c:a", "aac", "-shortest", path,
  ], { stdio: ["ignore", "pipe", "pipe"] });
  return path;
}

/** 白點在每一格的位置（像素，算到小數）；沒看到是 null。 */
export function spots(file: string, size: { width: number; height: number } = SCENE): Array<{ x: number; y: number } | null> {
  const raw = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-vf", `scale=${size.width}:${size.height},format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1024 * 1024 * 1024 });
  const area = size.width * size.height;
  return Array.from({ length: raw.length / area }, (_, frame) => {
    let [total, sumX, sumY] = [0, 0, 0];
    for (let index = 0; index < area; index += 1) {
      const weight = raw[frame * area + index]! - 190;
      if (weight <= 0) continue;
      total += weight;
      sumX += weight * (index % size.width);
      sumY += weight * Math.floor(index / size.width);
    }
    return total > 500 ? { x: sumX / total, y: sumY / total } : null;
  });
}

/** 白點離平均位置多遠（均方根，像素）：完全不動是 0。 */
export function wobble(places: ReadonlyArray<{ x: number; y: number } | null>): number {
  const seen = places.filter((place) => place !== null);
  const middle = { x: seen.reduce((sum, { x }) => sum + x, 0) / seen.length, y: seen.reduce((sum, { y }) => sum + y, 0) / seen.length };
  return Math.sqrt(seen.reduce((sum, { x, y }) => sum + (x - middle.x) ** 2 + (y - middle.y) ** 2, 0) / seen.length);
}

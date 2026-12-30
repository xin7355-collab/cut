import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { drawScene, SCENE } from "./footage";

/** 測「框住車牌跟著走」用的假影片：到處都有斑塊的牆上掛著一塊牌子，鏡頭晃著拍。牌子每一格在哪裡算得出來，才量得到有沒有遮住。 */

/** 牌子多大（像素）。 */
export const PLATE = { width: 200, height: 84 };

/** 牌子的圖（PGM）：白底、黑框、七個 5×7 格的「字」。 */
function drawPlate(dir: string): string {
  const { width, height } = PLATE;
  const pixels = Buffer.alloc(width * height, 235);
  const box = (x0: number, y0: number, w: number, h: number, light: number) => {
    for (let y = y0; y < y0 + h; y += 1) pixels.fill(light, y * width + x0, y * width + x0 + w);
  };
  for (const [x, y, w, h] of [[0, 0, width, 4], [0, height - 4, width, 4], [0, 0, 4, height], [width - 4, 0, 4, height]] as const) box(x, y, w, h, 20);
  const glyphs = [0x1f8c63f, 0x3e8fa1f, 0x0fc21f8, 0x31fc631, 0x1e8fa3e, 0x3f0fc3f, 0x118fe31];
  glyphs.forEach((glyph, index) => {
    for (let row = 0; row < 7; row += 1) {
      for (let column = 0; column < 5; column += 1) if ((glyph >> ((row * 5 + column) % 29)) & 1) box(14 + index * 25 + column * 4, 21 + row * 6, 4, 6, 20);
    }
  });
  const path = join(dir, "plate.pgm");
  writeFileSync(path, Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`, "latin1"), pixels]));
  return path;
}

export interface PlateSpec {
  seconds: number;
  /** 鏡頭每一格往右、往下偏幾個像素（ffmpeg 的式子，t 是秒）。 */
  move: { x: string; y: string };
  /** 牌子的中心一開始在畫面的哪裡（像素）。 */
  at: { x: number; y: number };
}

/** 沒有聲音的假影片（30 fps，SCENE 那麼大）。 */
export function makePlateVideo(dir: string, name: string, { seconds, move, at }: PlateSpec): string {
  const path = join(dir, name);
  const corner = { x: at.x - PLATE.width / 2, y: at.y - PLATE.height / 2 };
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", "-loop", "1", "-framerate", "30", "-t", String(seconds), "-i", drawScene(dir, 3), "-loop", "1", "-framerate", "30", "-t", String(seconds), "-i", drawPlate(dir),
    "-filter_complex", `[0]crop=${SCENE.width}:${SCENE.height}:x='120+${move.x}':y='120+${move.y}':exact=1,format=yuv444p[wall];[1]format=yuv444p[plate];[wall][plate]overlay=x='${corner.x}-(${move.x})':y='${corner.y}-(${move.y})':eval=frame:format=yuv444,format=yuv420p`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-an", path,
  ], { stdio: ["ignore", "pipe", "pipe"] });
  return path;
}

/**
 * 每一格裡，牌子的字看得出來多少（0～1）：牌子那一塊和原本的牌子比，完全一樣是 1、遮成一片或只剩大格子接近 0。
 * where：第 t 秒牌子的中心在哪裡（像素，SCENE 的座標）。
 */
export function readable(dir: string, file: string, where: (time: number) => { x: number; y: number }): number[] {
  const { width, height } = PLATE;
  // 只看字的細節：和旁邊幾個像素的平均相減，整塊變亮變暗、大格子都不算。
  const detail = (pixels: Buffer, line: number, left: number, top: number) => {
    const values: number[] = [];
    for (let y = 12; y < height - 12; y += 2) {
      for (let x = 8; x < width - 8; x += 1) {
        const at = (dx: number) => pixels[(top + y) * line + left + x + dx]!;
        values.push(2 * at(0) - at(-6) - at(6));
      }
    }
    return values;
  };
  const plate = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", drawPlate(dir), "-f", "rawvideo", "-pix_fmt", "gray", "-"]);
  const wanted = detail(plate, width, 0, 0);
  const power = wanted.reduce((sum, value) => sum + value * value, 0);
  const raw = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-vf", `scale=${SCENE.width}:${SCENE.height},format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1024 * 1024 * 1024 });
  const area = SCENE.width * SCENE.height;
  return Array.from({ length: raw.length / area }, (_, frame) => {
    const picture = raw.subarray(frame * area, (frame + 1) * area);
    const { x, y } = where(frame / 30);
    let best = 0;
    // 影片的格子對齊會差一兩個像素：附近都比一次，取最像的。
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        const [left, top] = [Math.round(x - width / 2) + dx, Math.round(y - height / 2) + dy];
        if (left < 0 || top < 0 || left + width > SCENE.width || top + height > SCENE.height) continue;
        best = Math.max(best, detail(picture, SCENE.width, left, top).reduce((sum, value, index) => sum + value * wanted[index]!, 0) / power);
      }
    }
    return best;
  });
}

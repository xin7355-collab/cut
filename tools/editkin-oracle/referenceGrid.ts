// 產生標準答案共用的部分：一張色票交給真的 ffmpeg 跑一串濾鏡，回傳每個顏色變成什麼。
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 色票：每個通道 9 階，共 729 色，每色 4×4 格（避免任何色度縮減把相鄰顏色混在一起），排成 27×27。 */
export const LEVELS = [0, 32, 64, 96, 128, 159, 191, 223, 255];
const BLOCK = 4;
const SIDE = 27;
export const SIZE = SIDE * BLOCK;
const colors: [number, number, number][] = [];
for (const red of LEVELS) for (const green of LEVELS) for (const blue of LEVELS) colors.push([red, green, blue]);

export function ffmpegVersion(): string {
  return execFileSync("ffmpeg", ["-hide_banner", "-version"], { encoding: "utf8" }).split("\n")[0]!.replace(/ Copyright.*$/, "");
}

/** 準備好色票，交給 run 一組一組算；用完把暫存檔刪掉。filters 要輸出 rgba。 */
export function withGrid(run: (apply: (filters: string) => Uint8Array) => void): void {
  const work = mkdtempSync(join(tmpdir(), "cut-reference-"));
  try {
    const grid = new Uint8Array(SIZE * SIZE * 4);
    colors.forEach(([red, green, blue], index) => {
      const top = Math.floor(index / SIDE) * BLOCK;
      const left = (index % SIDE) * BLOCK;
      for (let y = top; y < top + BLOCK; y += 1) {
        for (let x = left; x < left + BLOCK; x += 1) grid.set([red, green, blue, 255], (y * SIZE + x) * 4);
      }
    });
    const input = join(work, "grid.rgba");
    writeFileSync(input, grid);
    run((filters) => {
      const output = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${SIZE}x${SIZE}`, "-i", input, "-vf", filters, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { maxBuffer: 64 * 1024 * 1024 });
      // 取每一格中間的點（不在格子邊上），四個數字：紅、綠、藍、透明度。
      const result = new Uint8Array(colors.length * 4);
      colors.forEach((_, index) => {
        const at = ((Math.floor(index / SIDE) * BLOCK + 1) * SIZE + (index % SIDE) * BLOCK + 1) * 4;
        result.set(output.subarray(at, at + 4), index * 4);
      });
      return result;
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

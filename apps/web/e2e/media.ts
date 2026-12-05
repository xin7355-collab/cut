import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, nav, test as appTest } from "./helpers";

/**
 * 手機剪輯的 E2E 素材：測試時才用 ffmpeg 產生（純色畫面＋固定音高），不把影片放進 repo。
 * 純色與單一音高讓輸出結果可以客觀檢查：哪一秒該是哪個顏色、哪個音高、哪裡該是黑畫面與靜音。
 */
function run(command: string, args: string[]): Buffer {
  try {
    return execFileSync(command, args, { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    throw new Error(missing
      ? `找不到 ${command}：手機剪輯的 E2E 要用它產生測試影片、檢查輸出的 MP4。CI 會自動安裝；本機請先安裝 ffmpeg。`
      : `${command} 執行失敗：${(error as { stderr?: Buffer }).stderr?.toString() ?? String(error)}`);
  }
}

interface VideoSpec {
  color: string;
  tone: number;
  seconds: number;
  width?: number;
  height?: number;
  sampleRate?: number;
  /** 再畫上去的 ffmpeg 濾鏡（例如右半邊換顏色）：測旋轉、裁切時分得出哪邊是哪邊。 */
  draw?: string;
}

export function makeVideo(dir: string, name: string, spec: VideoSpec): string {
  const path = join(dir, name);
  const size = `${spec.width ?? 640}x${spec.height ?? 360}`;
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=${spec.color}:s=${size}:r=30:d=${spec.seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=${spec.tone}:sample_rate=${spec.sampleRate ?? 44100}:duration=${spec.seconds}`,
    ...(spec.draw ? ["-vf", spec.draw] : []),
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path,
  ]);
  return path;
}

/**
 * 有停頓的測試影片：audio 是 ffmpeg aevalsrc 的式子（t = 秒），null 代表沒有聲音軌。
 * 用來測「自動剪掉空白」：哪幾秒有聲音是自己定的，剪完的位置可以算得出來。
 */
export function makeTalkVideo(dir: string, name: string, seconds: number, audio: string | null): string {
  const path = join(dir, name);
  const video = ["-f", "lavfi", "-i", `color=c=orange:s=320x180:r=30:d=${seconds}`];
  const sound = audio ? ["-f", "lavfi", "-i", `aevalsrc=${audio}:s=48000:d=${seconds}`] : [];
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y", ...video, ...sound,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", ...(audio ? ["-c:a", "aac", "-shortest"] : ["-an"]), path,
  ]);
  return path;
}

/** 純色照片：測「照片整段顯示同一張、比例和畫面不同時加黑邊」。副檔名決定格式（.jpg、.png）。 */
export function makePhoto(dir: string, name: string, color: string, width: number, height: number): string {
  const path = join(dir, name);
  run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=${color}:s=${width}x${height}`, "-frames:v", "1", path]);
  return path;
}

/** 背景音樂：只有聲音的 M4A（AAC），固定音高、1/8 滿刻度（和測試影片一樣大聲）。 */
export function makeMusic(dir: string, name: string, tone: number, seconds: number): string {
  const path = join(dir, name);
  run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${tone}:sample_rate=44100:duration=${seconds}`, "-c:a", "aac", path]);
  return path;
}

/** 網站空間（OPFS）media 資料夾裡的檔名：影片、照片副本實際存在哪。 */
export async function copyFiles(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await root.getDirectoryHandle("media");
    } catch {
      return [];
    }
    const names: string[] = [];
    for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
    return names.sort();
  });
}

export interface Media {
  dir: string;
  red: string;
  blue: string;
  long: string;
  /** 和範例專案（澎湖）素材同名、同長度的影片：測電腦專案照檔名連結。 */
  penghu: string[];
}

export const test = appTest.extend<object, { media: Media }>({
  media: [
    async ({}, use) => {
      const dir = mkdtempSync(join(tmpdir(), "cut-e2e-"));
      try {
        await use({
          dir,
          red: makeVideo(dir, "red.mp4", { color: "red", tone: 440, seconds: 3 }),
          blue: makeVideo(dir, "blue.mov", { color: "blue", tone: 880, seconds: 3, sampleRate: 48000 }),
          long: makeVideo(dir, "long.mp4", { color: "green", tone: 660, seconds: 40, width: 320, height: 180 }),
          penghu: [
            makeVideo(dir, "IMG_0001.MOV", { color: "yellow", tone: 300, seconds: 12, width: 320, height: 180 }),
            makeVideo(dir, "IMG_0002.MOV", { color: "cyan", tone: 500, seconds: 8, width: 320, height: 180 }),
            makeVideo(dir, "IMG_0003.MOV", { color: "magenta", tone: 700, seconds: 20, width: 320, height: 180 }),
          ],
        });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    { scope: "worker" },
  ],
});

/** 真的在瀏覽器裡一格一格編碼：本機幾秒，CI 機器慢又和其他測試搶 CPU，等久一點。 */
export const RENDER_TIMEOUT = 90_000;

export async function exportVideo(page: Page, quality: "720p" | "1080p") {
  await nav(page, "匯出").click();
  await page.getByLabel("輸出畫質").selectOption(quality);
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  const done = page.getByTestId("render-done");
  await expect(done).toBeVisible({ timeout: RENDER_TIMEOUT });
  return done;
}

export async function downloadVideo(page: Page): Promise<string> {
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "存到相簿／分享" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^手機剪輯 .+\.mp4$/);
  return download.path();
}

export interface StreamInfo {
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
  nb_frames?: string;
  sample_rate?: string;
  channels?: number;
}

export function probe(file: string): { streams: StreamInfo[]; duration: number } {
  const json = JSON.parse(run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]).toString()) as { streams: StreamInfo[]; format: { duration: string } };
  return { streams: json.streams, duration: Number(json.format.duration) };
}

/** 某一秒整個畫面的平均顏色（縮成 1×1）。 */
export function averageColor(file: string, seconds: number): [number, number, number] {
  const raw = run("ffmpeg", ["-v", "error", "-ss", String(seconds), "-i", file, "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  return [raw[0]!, raw[1]!, raw[2]!];
}

export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 720p 輸出裡字幕會出現的區域（預設樣式：置中、離底部 72/1080）。純藍、純紅背景的綠色是 0，白字接近 255。 */
export const CAPTION_AREA: Area = { x: 480, y: 560, width: 320, height: 150 };

/** 某一秒、某個區域的原始像素（RGB 各一個位元組）。 */
export function cropRgb(file: string, seconds: number, area: Area): Buffer {
  return run("ffmpeg", ["-v", "error", "-ss", String(seconds), "-i", file, "-frames:v", "1", "-vf", `crop=${area.width}:${area.height}:${area.x}:${area.y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
}

/** 某一秒、某個區域的平均顏色（RGB）。照片、截圖（PNG）也可以用：秒數給 0。 */
export function areaColor(file: string, seconds: number, area: Area): [number, number, number] {
  const raw = cropRgb(file, seconds, area);
  const sum = [0, 0, 0];
  for (let index = 0; index + 2 < raw.length; index += 3) {
    sum[0]! += raw[index]!;
    sum[1]! += raw[index + 1]!;
    sum[2]! += raw[index + 2]!;
  }
  const pixels = Math.max(1, raw.length / 3);
  return sum.map((value) => Math.round(value / pixels)) as [number, number, number];
}

/** 某一秒、某個區域裡最亮的綠色值：純藍、純紅背景的綠色是 0，白色字幕的綠色接近 255。 */
export function maxGreen(file: string, seconds: number, area: Area): number {
  const raw = cropRgb(file, seconds, area);
  let max = 0;
  for (let index = 1; index < raw.length; index += 3) max = Math.max(max, raw[index]!);
  return max;
}

/**
 * 兩張同區域截圖裡「差很多」的像素數（綠色差超過 96：一邊是白字筆畫、一邊是紅底）。
 * 同一個字型重新編碼一次只會在邊緣有些微差（遠小於 96）；換了字型，筆畫位置不同，會有上百個像素差很多。
 */
export function strongDiff(a: Buffer, b: Buffer): number {
  let count = 0;
  for (let index = 1; index < Math.min(a.length, b.length); index += 3) if (Math.abs(a[index]! - b[index]!) > 96) count += 1;
  return count;
}

/** 一段時間裡的聲音：音高（用過零點估算）與音量（RMS，滿刻度 = 1）。 */
export function tone(file: string, from: number, to: number): { frequency: number; rms: number } {
  const raw = run("ffmpeg", ["-v", "error", "-i", file, "-f", "s16le", "-ac", "1", "-ar", "48000", "-"]);
  const samples = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2));
  const start = Math.floor(from * 48000);
  const end = Math.min(samples.length, Math.floor(to * 48000));
  let crossings = 0;
  let energy = 0;
  for (let index = start; index < end; index += 1) {
    const value = samples[index]!;
    energy += value * value;
    if (index > start && (samples[index - 1]! < 0) !== (value < 0)) crossings += 1;
  }
  const count = Math.max(1, end - start);
  return { frequency: crossings / 2 / ((end - start) / 48000), rms: Math.sqrt(energy / count) / 32768 };
}

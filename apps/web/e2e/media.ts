import { execFileSync, spawnSync } from "node:child_process";
import { randomFillSync } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  /** 寫進檔案的拍攝時間（ISO 8601）；不給就像通訊軟體傳來的影片一樣沒有。 */
  takenAt?: string;
}

export function makeVideo(dir: string, name: string, spec: VideoSpec): string {
  const path = join(dir, name);
  const size = `${spec.width ?? 640}x${spec.height ?? 360}`;
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=${spec.color}:s=${size}:r=30:d=${spec.seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=${spec.tone}:sample_rate=${spec.sampleRate ?? 44100}:duration=${spec.seconds}`,
    ...(spec.draw ? ["-vf", spec.draw] : []), ...(spec.takenAt ? ["-metadata", `creation_time=${spec.takenAt}`] : []),
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path,
  ]);
  return path;
}

/** 亮度 = 時間的影片：第 t 秒的灰階是 LEVEL_PER_SECOND×t（最長 4 秒）。看某個畫面多亮，就知道那裡放的是素材的第幾秒。 */
export const LEVEL_PER_SECOND = (50 * 255) / 219;
export function makeRamp(dir: string, name: string, seconds: number): string {
  return makeVideo(dir, name, { color: "black", tone: 440, seconds, width: 320, height: 180, draw: "geq=lum='16+T*50':cb=128:cr=128" });
}

/**
 * 大一點的測試影片（測「存到一半被打斷」）：小影片後面接一個 MP4 的 free 區塊（讀影片的程式會略過）裝亂數。
 * 不用 ffmpeg 編出好幾 MB 的影片：慢，而且純色畫面壓縮後很小；亂數也讓「接錯位置、拼錯內容」比得出來。
 */
export function makeBigVideo(dir: string, name: string, extraBytes: number): string {
  const path = makeVideo(dir, name, { color: "purple", tone: 520, seconds: 2, width: 320, height: 180 });
  const box = Buffer.alloc(8 + extraBytes);
  box.writeUInt32BE(8 + extraBytes, 0);
  box.write("free", 4, "latin1");
  randomFillSync(box, 8);
  appendFileSync(path, box);
  return path;
}

/** 中間壞掉的影片（像下載到一半、錄影被中斷）：第 from～to 秒的畫面資料塗掉，檔頭和其他地方都好好的。每秒一個關鍵影格。 */
export function makeDamagedVideo(dir: string, name: string, { seconds, from, to }: { seconds: number; from: number; to: number }): string {
  const path = join(dir, name);
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=320x180:rate=30:duration=${seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path,
  ]);
  return damage(path, "v", from, to);
}

/** 把檔案裡第 from～to 秒的畫面（v）或聲音（a）塗掉。 */
export function damage(path: string, stream: "v" | "a", from: number, to: number): string {
  const packets = run("ffprobe", ["-v", "error", "-select_streams", stream, "-show_entries", "packet=pts_time,size,pos", "-of", "csv=p=0", path]).toString().trim().split("\n");
  const bytes = readFileSync(path);
  for (const packet of packets) {
    const [time, size, position] = packet.split(",").map(Number) as [number, number, number];
    if (time >= from && time < to) bytes.fill(0xff, position, position + size);
  }
  writeFileSync(path, bytes);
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

/** 16 位元單聲道 WAV（ffmpeg 讀得懂、不用另外裝套件）。 */
function wavFile(samples: Float32Array, rate: number): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((value, index) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32_767), index * 2));
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/**
 * 聲音自己算好（48 kHz 單聲道，±1）的影片：測降噪、拉平這種要精確控制聲音內容的情況
 * （ffmpeg 的式子寫不出會慢慢變的音高、固定種子的噪音）。AAC 用 192 kbps，小聲的噪音也保留得住。
 */
export function makeSoundVideo(dir: string, name: string, samples: Float32Array): string {
  const wav = join(dir, `${name}.wav`);
  writeFileSync(wav, wavFile(samples, 48_000));
  const path = join(dir, name);
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=orange:s=320x180:r=30:d=${samples.length / 48_000}`, "-i", wav,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-shortest", path,
  ]);
  return path;
}

/** 純色照片：測「照片整段顯示同一張、比例和畫面不同時旁邊放什麼」。副檔名決定格式（.jpg、.png）；draw 是再畫上去的 ffmpeg 濾鏡。 */
export function makePhoto(dir: string, name: string, color: string, width: number, height: number, draw?: string): string {
  const path = join(dir, name);
  run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=${color}:s=${width}x${height}${draw ? `,format=rgb24,${draw}` : ""}`, "-frames:v", "1", path]);
  return path;
}

/** 在 JPEG 裡加上拍攝時間（EXIF 的 DateTimeOriginal，例如「2026:12:02 10:00:00」），像相機拍的照片。 */
export function stampPhoto(path: string, takenAt: string): string {
  const jpeg = readFileSync(path);
  const tiff = Buffer.alloc(64);
  tiff.write("MM\0*", 0, "latin1");
  tiff.writeUInt32BE(8, 4);
  // 主目錄只有一項：指到 26 的 EXIF 子目錄；子目錄也只有一項：20 個字元的時間放在 44。
  tiff.writeUInt16BE(1, 8);
  tiff.writeUInt16BE(0x8769, 10);
  tiff.writeUInt16BE(4, 12);
  tiff.writeUInt32BE(1, 14);
  tiff.writeUInt32BE(26, 18);
  tiff.writeUInt16BE(1, 26);
  tiff.writeUInt16BE(0x9003, 28);
  tiff.writeUInt16BE(2, 30);
  tiff.writeUInt32BE(20, 32);
  tiff.writeUInt32BE(44, 36);
  tiff.write(takenAt, 44, "latin1");
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const header = Buffer.from([0xff, 0xe1, 0, 0]);
  header.writeUInt16BE(body.length + 2, 2);
  writeFileSync(path, Buffer.concat([jpeg.subarray(0, 2), header, body, jpeg.subarray(2)]));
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

/** 匯出頁的聲音、淡入淡出選項；沒給就用預設（拉平音量、不淡入淡出）。 */
export interface ExportChoices {
  sound?: "level" | "level-denoise" | "original";
  fade?: 0 | 0.5 | 1 | 2;
}

export async function exportVideo(page: Page, quality: "720p" | "1080p", choices: ExportChoices = {}) {
  await nav(page, "匯出").click();
  await page.getByLabel("輸出畫質").selectOption(quality);
  if (choices.sound) await page.getByLabel("聲音處理").selectOption(choices.sound);
  if (choices.fade !== undefined) await page.getByLabel("開頭結尾淡入淡出").selectOption(String(choices.fade));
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

/** 匯出頁改成「只要聲音」。 */
export async function exportAudio(page: Page) {
  await nav(page, "匯出").click();
  await page.getByLabel("輸出什麼").selectOption("audio");
  await expect(page.getByLabel("輸出畫質")).toHaveCount(0);
  await page.getByRole("button", { name: "開始輸出聲音" }).click();
  const done = page.getByTestId("render-done");
  await expect(done).toBeVisible({ timeout: RENDER_TIMEOUT });
  return done;
}

export async function downloadAudio(page: Page): Promise<string> {
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "存到檔案／分享" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^手機剪輯 .+\.(m4a|wav)$/);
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

/** 畫面上相對位置（0～1 的左、上、右、下）圍出的一塊裡，亮的和暗的差多少（0～255；各去掉最極端的 5%，壓縮的雜點不算）。 */
export function contrast(file: string, [left, top, right, bottom]: readonly [number, number, number, number], seconds = 0): number {
  const { width = 0, height = 0 } = probe(file).streams.find((stream) => stream.codec_type === "video")!;
  const raw = cropRgb(file, seconds, { x: Math.round(width * left), y: Math.round(height * top), width: Math.round(width * (right - left)), height: Math.round(height * (bottom - top)) });
  const light = Array.from({ length: raw.length / 3 }, (_, index) => 0.299 * raw[index * 3]! + 0.587 * raw[index * 3 + 1]! + 0.114 * raw[index * 3 + 2]!).sort((a, b) => a - b);
  return light[Math.floor(light.length * 0.95)]! - light[Math.floor(light.length * 0.05)]!;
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

/**
 * 整支的聲音（左右平均成單聲道、48 kHz，±1）：解碼一次，多個時間段一起算。
 * 用 16 位元整數輸出（和 tone() 一樣）：ffmpeg 混成單聲道時，輸出浮點數不會把左右各乘 0.5（是各乘 0.707），量起來會大 3 dB。
 */
export function samples(file: string): Float32Array {
  const raw = run("ffmpeg", ["-v", "error", "-i", file, "-f", "s16le", "-ac", "1", "-ar", "48000", "-"]);
  const pcm = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.length / 2));
  return Float32Array.from(pcm, (value) => value / 32_768);
}

/** 一段時間的音量（RMS，滿刻度正弦波約 0.707）。 */
export function rmsOf(data: Float32Array, from: number, to: number): number {
  const start = Math.floor(from * 48_000);
  const end = Math.min(data.length, Math.floor(to * 48_000));
  let energy = 0;
  for (let index = start; index < end; index += 1) energy += data[index]! * data[index]!;
  return Math.sqrt(energy / Math.max(1, end - start));
}

/**
 * 一段時間裡某個音高的成分有多大（單一頻率的傅立葉係數，換算成那個正弦波的 RMS）：
 * 人聲與背景音樂用不同音高，就能分開量（例如音樂有沒有在講話時被調小）。時間段取整數個週期，其他音高幾乎不會漏進來。
 */
export function band(data: Float32Array, from: number, to: number, frequency: number): number {
  const start = Math.floor(from * 48_000);
  const end = Math.min(data.length, Math.floor(to * 48_000));
  const step = (2 * Math.PI * frequency) / 48_000;
  let real = 0;
  let imaginary = 0;
  for (let index = start; index < end; index += 1) {
    real += data[index]! * Math.cos(step * index);
    imaginary -= data[index]! * Math.sin(step * index);
  }
  return (Math.SQRT2 * Math.hypot(real, imaginary)) / Math.max(1, end - start);
}

/**
 * 響度（ffmpeg 的 ebur128 濾鏡，ITU-R BS.1770，和電腦版 Editkin 用的 loudnorm 同一套量法）：
 * integrated（LUFS）與真實峰值（dBTP）。給 from／to 只量那一段。
 */
export function loudness(file: string, from?: number, to?: number): { integrated: number; truePeak: number } {
  const range = from === undefined ? [] : ["-ss", String(from), ...(to === undefined ? [] : ["-to", String(to)])];
  const result = spawnSync("ffmpeg", ["-hide_banner", "-nostats", ...range, "-i", file, "-map", "0:a", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(`ffmpeg 量響度失敗：${result.error?.message ?? result.stderr}`);
  const summary = result.stderr.slice(result.stderr.lastIndexOf("Summary:"));
  const number = (pattern: RegExp) => {
    const text = pattern.exec(summary)?.[1];
    if (text === undefined) throw new Error(`ffmpeg 的響度報告看不懂：${summary}`);
    return text === "-inf" ? Number.NEGATIVE_INFINITY : Number(text);
  };
  return { integrated: number(/I:\s+(-inf|-?[\d.]+) LUFS/), truePeak: number(/Peak:\s+(-inf|-?[\d.]+) dBFS/) };
}

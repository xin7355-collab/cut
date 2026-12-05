import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as appTest } from "./helpers";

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
}

export function makeVideo(dir: string, name: string, spec: VideoSpec): string {
  const path = join(dir, name);
  const size = `${spec.width ?? 640}x${spec.height ?? 360}`;
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=${spec.color}:s=${size}:r=30:d=${spec.seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=${spec.tone}:sample_rate=${spec.sampleRate ?? 44100}:duration=${spec.seconds}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", path,
  ]);
  return path;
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

/** 某一秒、某個區域裡最亮的綠色值：純藍、純紅背景的綠色是 0，白色字幕的綠色接近 255。 */
export function maxGreen(file: string, seconds: number, area: { x: number; y: number; width: number; height: number }): number {
  const raw = run("ffmpeg", ["-v", "error", "-ss", String(seconds), "-i", file, "-frames:v", "1", "-vf", `crop=${area.width}:${area.height}:${area.x}:${area.y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  let max = 0;
  for (let index = 1; index < raw.length; index += 3) max = Math.max(max, raw[index]!);
  return max;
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

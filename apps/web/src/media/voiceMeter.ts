import type { CaptionView } from "@cut/project-adapter";
import { VOICE_CHUNK, VOICE_STEP, type Loudness } from "./captionWords";
import { openAsset, type OpenedAsset } from "./decode";
import type { LinkedMedia } from "./library";
import { sourceTimeAt, type AudioSegment } from "./plan";

/**
 * 量每一句字幕底下的聲音大小聲：逐字變色靠它知道哪裡在停頓（captionWords.ts）。
 * 量的是素材本身，剪接、搬動、變速之後同一段不用再量；只留每 20 毫秒一個數字，一小時約 180 KB。
 */

const STEPS = Math.round(VOICE_CHUNK / VOICE_STEP);

interface Measured {
  chunks: Map<number, Uint8Array>;
  /** silent：檔案沒有聲音軌；unreadable：這支手機解不開（iOS 26 以前），照字數平均。 */
  state: "ok" | "silent" | "unreadable";
}

/** 跟著檔案走：檔案沒人用了，量過的結果也一起清掉。 */
const measured = new WeakMap<File, Measured>();

type Media = ReadonlyMap<string, LinkedMedia>;

/** 字幕底下用到素材的哪幾塊（素材 id → 第幾個 10 秒）。背景音樂、音效不算：量它們會把旋律當成人聲。 */
export function voiceChunks(segments: readonly AudioSegment[], captions: readonly CaptionView[]): Map<string, Set<number>> {
  const needed = new Map<string, Set<number>>();
  for (const segment of segments) {
    if (segment.role !== "voice") continue;
    for (const caption of captions) {
      const from = Math.max(segment.start, caption.start);
      const to = Math.min(segment.end, caption.end);
      if (to <= from) continue;
      const [first, last] = [sourceTimeAt(segment, from), sourceTimeAt(segment, to)].map((time) => Math.floor(Math.max(0, time) / VOICE_CHUNK)) as [number, number];
      const chunks = needed.get(segment.assetId) ?? new Set<number>();
      needed.set(segment.assetId, chunks);
      for (let chunk = Math.min(first, last); chunk <= Math.max(first, last); chunk += 1) chunks.add(chunk);
    }
  }
  return needed;
}

/** 還沒量過的那幾塊。 */
function missing(needed: ReadonlyMap<string, ReadonlySet<number>>, media: Media): Array<{ linked: LinkedMedia; assetId: string; chunks: number[] }> {
  return [...needed].flatMap(([assetId, chunks]) => {
    const linked = media.get(assetId);
    const known = linked && measured.get(linked.file);
    if (!linked || linked.info.kind === "image" || (known && known.state !== "ok")) return [];
    const rest = [...chunks].filter((chunk) => !known?.chunks.has(chunk)).sort((a, b) => a - b);
    return rest.length ? [{ linked, assetId, chunks: rest }] : [];
  });
}

export interface MeasureVoiceOptions {
  signal: AbortSignal;
  onProgress?: (fraction: number) => void;
  /** 已經打開的素材（輸出時）：不用再開一次。 */
  opened?: ReadonlyMap<string, OpenedAsset>;
}

/** 量還沒量過的部分；有量到新的東西回 true。一支讀不了就跳過（那幾句照字數平均），不讓預覽或輸出整個停下來。 */
export async function measureVoice(segments: readonly AudioSegment[], captions: readonly CaptionView[], media: Media, options: MeasureVoiceOptions): Promise<boolean> {
  const { signal, opened } = options;
  const jobs = missing(voiceChunks(segments, captions), media);
  const total = jobs.reduce((sum, job) => sum + job.chunks.length, 0);
  let done = 0;
  for (const { linked, assetId, chunks } of jobs) {
    await measureChunks(linked, chunks, {
      signal,
      opened: opened?.get(assetId),
      onChunk: () => {
        done += 1;
        options.onProgress?.(done / total);
      },
    });
  }
  return total > 0;
}

/** 量一支檔案的第幾個 10 秒（時間軸的波形也用這個，量過的兩邊共用）。讀不了的記下來，之後不再試。 */
export async function measureChunks(linked: LinkedMedia, chunks: readonly number[], { signal, opened, onChunk }: { signal: AbortSignal; opened?: OpenedAsset; onChunk?: () => void }): Promise<void> {
  signal.throwIfAborted();
  const entry: Measured = measured.get(linked.file) ?? { chunks: new Map(), state: "ok" };
  measured.set(linked.file, entry);
  let asset: OpenedAsset | null = opened ?? null;
  try {
    asset ??= await openAsset(linked, { video: false });
    if (!asset.audioSink) {
      entry.state = asset.hasAudio ? "unreadable" : "silent";
      return;
    }
    for (const chunk of chunks) {
      entry.chunks.set(chunk, await measureChunk(asset, chunk, signal));
      onChunk?.();
      // 量完一塊讓畫面喘口氣（預覽可能正在播）。
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } catch (error) {
    if (signal.aborted) throw error;
    entry.state = "unreadable";
  } finally {
    if (!opened) asset?.input.dispose();
  }
}

/** 這支檔案第幾個 10 秒的大小聲（每 20 毫秒一個數字）；還沒量是 undefined，沒有聲音、讀不了是 null。 */
export function levelsOf(file: File, chunk: number): Uint8Array | null | undefined {
  const entry = measured.get(file);
  return entry && entry.state !== "ok" ? null : entry?.chunks.get(chunk);
}

async function measureChunk(asset: OpenedAsset, chunk: number, signal: AbortSignal): Promise<Uint8Array> {
  const energy = new Float64Array(STEPS);
  const counts = new Uint32Array(STEPS);
  const from = asset.startTime + chunk * VOICE_CHUNK;
  for await (const sample of asset.audioSink!.samples(Math.max(0, from), from + VOICE_CHUNK)) {
    try {
      signal.throwIfAborted();
      const data = new Float32Array(sample.numberOfFrames);
      for (let plane = 0; plane < Math.min(2, sample.numberOfChannels); plane += 1) {
        sample.copyTo(data, { planeIndex: plane, format: "f32-planar" });
        addEnergy(energy, counts, data, sample.timestamp - from, sample.sampleRate);
      }
    } finally {
      sample.close();
    }
  }
  return toLevels(energy, counts);
}

/** 把一段聲音的能量加進每 20 毫秒一格；offset 是這段聲音從這一塊的第幾秒開始。 */
export function addEnergy(energy: Float64Array, counts: Uint32Array, data: Float32Array, offset: number, sampleRate: number): void {
  for (let index = 0; index < data.length; index += 1) {
    const step = Math.floor((offset + index / sampleRate) / VOICE_STEP + 1e-6);
    if (step < 0 || step >= energy.length) continue;
    energy[step]! += data[index]! ** 2;
    counts[step]! += 1;
  }
}

/** 能量 → 分貝＋100（0～100）；沒有資料的格子當作沒聲音。 */
export function toLevels(energy: Float64Array, counts: Uint32Array): Uint8Array {
  return Uint8Array.from(energy, (sum, index) => {
    const power = counts[index] ? sum / counts[index]! : 0;
    return power > 0 ? Math.min(100, Math.max(0, Math.round(10 * Math.log10(power) + 100))) : 0;
  });
}

/** 時間軸某一刻的人聲多大聲；還沒量到的地方回 undefined。 */
export function voiceOf(segments: readonly AudioSegment[], media: Media): Loudness {
  const voices = segments.filter((segment) => segment.role === "voice");
  return (time) => {
    let loudest = 0;
    for (const segment of voices) {
      if (time < segment.start || time >= segment.end) continue;
      const linked = media.get(segment.assetId);
      const entry = linked && measured.get(linked.file);
      if (entry?.state === "silent") continue;
      const source = Math.max(0, sourceTimeAt(segment, time));
      const chunk = Math.floor(source / VOICE_CHUNK);
      const level = entry?.chunks.get(chunk)?.[Math.min(STEPS - 1, Math.floor((source - chunk * VOICE_CHUNK) / VOICE_STEP))];
      if (level === undefined) return undefined;
      loudest = Math.max(loudest, level);
    }
    return loudest;
  };
}

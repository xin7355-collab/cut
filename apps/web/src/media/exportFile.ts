import {
  AudioSample, BufferTarget, getFirstEncodableAudioCodec, Output, Quality, StreamTarget, type AudioCodec, type AudioSampleSource, type OutputFormat,
} from "mediabunny";
import type { AudioReader } from "./audioChain";
import { OUTPUT_CHANNELS, OUTPUT_SAMPLE_RATE } from "./audio";
import { openAsset, type OpenedAsset } from "./decode";
import type { MeasuredLoudness, SoundMode } from "./exportAudio";
import { ImageError } from "./image";
import type { LinkedMedia } from "./library";
import type { Size } from "./placement";
import { AUDIO_BITRATE, type AudioSegment, type RenderPlan } from "./plan";
import { VisionError } from "./vision";

/** 輸出影片（render.ts）和只輸出聲音（renderAudio.ts）共用的部分：寫檔、挑得出聲的片段、錯誤說明。 */

/** 給使用者看的輸出錯誤（訊息裡有可以怎麼做）。 */
export class RenderError extends Error {
  override name = "RenderError";
}

export interface RenderProgress {
  frame: number;
  frameCount: number;
  elapsedMs: number;
  /**
   * 還沒開始寫檔的準備工作。fonts：下載字幕字型；cutout：下載去背要用的 AI；captions：對每個字的時間（逐字變色）；
   * loudness：先把整支的聲音量一遍（拉平要先知道響度）。
   */
  stage?: "fonts" | "cutout" | "captions" | "loudness";
  /** 這個階段的進度 0～1（下載字型沒有）。 */
  fraction?: number;
}

export interface ExportOptions {
  plan: RenderPlan;
  media: ReadonlyMap<string, LinkedMedia>;
  /** 不含副檔名。 */
  fileStem: string;
  signal: AbortSignal;
  onProgress?: (progress: RenderProgress) => void;
  /** 聲音後製（預設 level：和電腦版 Editkin 一樣拉平到 −18 LUFS）。 */
  sound?: SoundMode;
  /** 整支影片開頭結尾淡入淡出（畫面從黑、聲音從無）的秒數；0 或不給 = 不淡。 */
  fade?: number;
  /** 一次輸出好幾支的其中一支。 */
  batch?: ExportBatch;
}

/** 一次輸出好幾支（同一支影片的好幾種比例）時，每一支之間要知道的事。 */
export interface ExportBatch {
  /** 第幾支（從 0 算）：暫存檔各用各的名字，全部做完才讓使用者一支一支存。 */
  slot: number;
  /** 前面做好、還放在記憶體裡的位元組（舊版 iOS 不能寫暫存檔）：和這一支加起來不能超過上限。 */
  held: number;
  /** 每一支的聲音都一樣：第一支量好響度之後，後面的直接用，不用每支都把整部聽一遍。 */
  loudness: MeasuredLoudness;
}

export interface RenderResult {
  file: File;
  /** 只有聲音的檔案是 null。 */
  size: Size | null;
  duration: number;
  audioCodec: AudioCodec | null;
  /** disk：邊做邊寫進手機暫存空間；memory：整支放在記憶體（舊版 iOS 沒有寫檔功能時）。 */
  storage: "disk" | "memory";
  notes: string[];
}

/**
 * 只能放記憶體輸出時的上限：iPhone 上一個分頁吃到數百 MB 就可能被系統直接關掉。
 * 收尾時封裝好的資料會再複製一份成 Blob（短暫佔兩倍），加上解碼／編碼的緩衝約 100～200 MB，
 * 200 MB 讓 2 GB 記憶體的舊 iPhone 也留得住；以 estimateBytes 估（舊版 iOS 沒有聲音），1080p 約 2.7 分鐘、720p 約 6 分鐘。
 */
export const MEMORY_LIMIT_BYTES = 200 * 1024 * 1024;
const DISK_PREFIX = "cut-export";
const diskName = (slot: number) => (slot ? `${DISK_PREFIX}-${slot + 1}.mp4` : `${DISK_PREFIX}.mp4`);

export const NO_AUDIO_SUPPORT = "這支手機的瀏覽器還不能在網頁裡處理聲音（iOS 26 起的 Safari 才支援）";

/** 支援就邊做邊寫進手機的暫存空間（OPFS，iOS 26 起的 Safari 可以），輸出多長都不吃記憶體。 */
async function openDisk(name: string): Promise<{ root: FileSystemDirectoryHandle; handle: FileSystemFileHandle } | null> {
  try {
    if (!navigator.storage?.getDirectory || typeof FileSystemFileHandle === "undefined" || !("createWritable" in FileSystemFileHandle.prototype)) return null;
    const root = await navigator.storage.getDirectory();
    return { root, handle: await root.getFileHandle(name, { create: true }) };
  } catch {
    return null;
  }
}

/** 只保留最近一次的輸出：開始輸出前、按「重新輸出」時，把上一次的暫存檔（可能有好幾支）都刪掉，不佔手機空間。 */
export async function clearExportCache(): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    const names: string[] = [];
    for await (const name of root.keys()) if (name.startsWith(DISK_PREFIX)) names.push(name);
    for (const name of names) await root.removeEntry(name).catch(() => undefined);
  } catch {
    // 沒有這種暫存空間的瀏覽器：本來就沒有東西要清。
  }
}

export interface OutputFile {
  output: Output;
  storage: "disk" | "memory";
  /** 收尾，回傳寫好的檔案。 */
  finish(name: string, type: string): Promise<File>;
  /** 失敗或取消：停掉編碼、不留半個檔案。 */
  discard(): Promise<void>;
}

/** 開始寫檔。只能放記憶體時先呼叫 checkMemory（太長就在那裡丟出說明）。slot：一次輸出好幾支時的第幾支。 */
export async function openOutputFile(format: (toDisk: boolean) => OutputFormat, checkMemory: () => void, slot = 0): Promise<OutputFile> {
  const name = diskName(slot);
  const disk = await openDisk(name);
  if (!disk) checkMemory();
  const writable = disk ? await disk.handle.createWritable() : null;
  const target = writable ? new StreamTarget(writable, { chunked: true, chunkSize: 4 * 1024 * 1024 }) : new BufferTarget();
  const output = new Output({ format: format(writable !== null), target });
  return {
    output,
    storage: disk ? "disk" : "memory",
    async finish(fileName, type) {
      await output.finalize();
      const data: Blob = disk ? await disk.handle.getFile() : new Blob([(target as BufferTarget).buffer!], { type });
      // 用 File 包一層換成好認的檔名；不會複製內容（同一塊資料）。
      return new File([data], fileName, { type });
    },
    async discard() {
      if (output.state !== "finalized" && output.state !== "canceled") await output.cancel().catch(() => undefined);
      if (disk) await disk.root.removeEntry(name).catch(() => undefined);
    },
  };
}

export function minutes(seconds: number): string {
  return seconds >= 90 ? `${Math.floor(seconds / 60)} 分鐘` : `${Math.round(seconds)} 秒`;
}

/** 還有影片沒連結就不能輸出：畫面和聲音都會缺一塊。 */
export function requireLinked(plan: RenderPlan): void {
  if (plan.frameCount < 1) throw new RenderError("時間軸是空的，沒有東西可以輸出。");
  if (plan.missingVideo.length) {
    throw new RenderError(`還有 ${plan.missingVideo.length} 個影片或照片沒有連結：${plan.missingVideo.map((asset) => asset.name).join("、")}。請先到「專案」選它們。`);
  }
}

/** 打開輸出要用的素材；用完每個都要 input.dispose()。 */
export async function openAssets(ids: ReadonlySet<string>, media: ReadonlyMap<string, LinkedMedia>, signal: AbortSignal, into: Map<string, OpenedAsset>, options?: { video?: boolean }): Promise<void> {
  for (const assetId of ids) {
    const linked = media.get(assetId);
    if (!linked) continue;
    try {
      into.set(assetId, await openAsset(linked, options));
    } catch (error) {
      throw new RenderError(`讀不到「${linked.file.name}」（${error instanceof Error ? error.message : String(error)}）：請到「專案」重新選擇這支影片。`);
    }
    signal.throwIfAborted();
  }
}

export interface AudiblePick {
  /** 有聲音、這個瀏覽器也解得開的片段。 */
  segments: AudioSegment[];
  /** 素材本來有沒有聲音：用來分辨「影片沒聲音」和「瀏覽器處理不了」。 */
  hasSound: boolean;
}

/** 挑出得出聲的片段；解不開、沒連結的寫進 notes，不默默少一段聲音。 */
export function audibleSegments(plan: RenderPlan, opened: ReadonlyMap<string, OpenedAsset>, notes: string[]): AudiblePick {
  const withSound = plan.audio.filter((segment) => opened.get(segment.assetId)?.hasAudio);
  const segments = withSound.filter((segment) => opened.get(segment.assetId)?.audioSink);
  if (segments.length && segments.length < withSound.length) {
    const names = [...new Set(withSound.filter((segment) => !opened.get(segment.assetId)?.audioSink).map((segment) => opened.get(segment.assetId)!.name))];
    notes.push(`${names.join("、")} 的聲音格式這個瀏覽器解不開，那幾段會沒有聲音。`);
  }
  const names = (assets: RenderPlan["missingAudio"]) => assets.map((asset) => asset.name).join("、");
  const unlinked = plan.missingAudio.filter((asset) => !asset.bundled);
  const undownloaded = plan.missingAudio.filter((asset) => asset.bundled);
  if (unlinked.length) notes.push(`沒連結的聲音素材不會出現在輸出的檔案裡：${names(unlinked)}。`);
  if (undownloaded.length) notes.push(`內建的聲音還沒下載好，輸出的檔案裡沒有：${names(undownloaded)}。連上網路、等幾秒再輸出一次。`);
  return { segments, hasSound: withSound.length > 0 };
}

export function encodableAudio(codecs: AudioCodec[]): Promise<AudioCodec | null> {
  return getFirstEncodableAudioCodec(codecs, { numberOfChannels: OUTPUT_CHANNELS, sampleRate: OUTPUT_SAMPLE_RATE, quality: new Quality({ bitrate: AUDIO_BITRATE }) });
}

/** 把 [from, to) 這些取樣交給編碼器（reader 只能依序往後讀，呼叫的一方要一段接一段）。 */
export async function writeAudio(source: AudioSampleSource, reader: AudioReader, from: number, to: number): Promise<void> {
  if (to <= from) return;
  const channels = await reader.read(to - from);
  const data = new Float32Array((to - from) * OUTPUT_CHANNELS);
  channels.forEach((channel, plane) => data.set(channel, plane * (to - from)));
  const sample = new AudioSample({ data, format: "f32-planar", numberOfChannels: OUTPUT_CHANNELS, sampleRate: OUTPUT_SAMPLE_RATE, timestamp: from / OUTPUT_SAMPLE_RATE });
  await source.add(sample);
  sample.close();
}

/** 輸出途中切到別的 App、鎖定螢幕，iPhone 會停掉網頁的編碼：記下來，錯誤訊息才講得出真正的原因。 */
export function watchInterruption(): { interrupted(): boolean; stop(): void } {
  let interrupted = false;
  const onVisibility = () => {
    if (document.visibilityState === "hidden") interrupted = true;
  };
  document.addEventListener("visibilitychange", onVisibility);
  return {
    interrupted: () => interrupted,
    stop: () => document.removeEventListener("visibilitychange", onVisibility),
  };
}

export function toUserError(error: unknown, interrupted: boolean, signal: AbortSignal): Error {
  if (signal.aborted) return new DOMException("已取消輸出", "AbortError");
  if (error instanceof RenderError) return error;
  if (error instanceof ImageError || error instanceof VisionError) return new RenderError(error.message);
  const name = error instanceof DOMException ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "QuotaExceededError") return new RenderError("手機空間不夠放輸出的檔案：清出一些空間（或改用 720p）後再試一次。");
  if (interrupted) return new RenderError("輸出被中斷了：iPhone 切到別的 App 或鎖定螢幕時會停掉網頁的影片編碼。請留在這個畫面、不要鎖定螢幕，再輸出一次。");
  if (name === "NotReadableError" || name === "NotFoundError") return new RenderError("讀不到影片檔（手機可能清掉了暫存）：請到「專案」重新選擇影片後再輸出。");
  return new RenderError(`輸出失敗：${message}。可以先改用 720p 再試一次；還是不行，請把這段訊息回報給開發者。`);
}

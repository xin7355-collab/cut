import {
  ALL_FORMATS, AudioSample, AudioSampleSink, AudioSampleSource, BlobSource, BufferTarget, CanvasSource, Input, Mp4OutputFormat, Output,
  Quality, StreamTarget, VideoSampleSink, canEncodeVideo, getFirstEncodableAudioCodec, type AudioCodec, type VideoSample,
} from "mediabunny";
import { AudioMixer, OUTPUT_CHANNELS, OUTPUT_SAMPLE_RATE, type AudioPlacement, type PcmSource } from "./audio";
import { activeCaptions, drawCaptionLayout, layoutCaptions } from "./captions";
import { captionFontRequests, fontNotes, loadCaptionFonts, withoutFamilies } from "./fonts";
import type { LinkedMedia } from "./library";
import { AUDIO_BITRATE, estimateBytes, outputSize, segmentIndexAt, videoBitrate, type QualityId, type RenderPlan, type Segment } from "./plan";

/** 給使用者看的輸出錯誤（訊息裡有可以怎麼做）。 */
export class RenderError extends Error {
  override name = "RenderError";
}

export interface RenderProgress {
  frame: number;
  frameCount: number;
  elapsedMs: number;
  /** fonts：還在下載字幕字型，還沒開始做畫面。 */
  stage?: "fonts";
}

export interface RenderOptions {
  plan: RenderPlan;
  media: ReadonlyMap<string, LinkedMedia>;
  quality: QualityId;
  fileName: string;
  signal: AbortSignal;
  onProgress?: (progress: RenderProgress) => void;
}

export interface RenderResult {
  file: File;
  width: number;
  height: number;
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
const DISK_FILE = "cut-export.mp4";
/** 影像與聲音以 1 秒為一段交錯送進封裝器：只送影像不送聲音的話，封裝器會把影像整段留在記憶體等聲音。 */
const WINDOW_SECONDS = 1;
/** 取格時往後偏一點點：避免 2.9999999 秒這種浮點誤差拿到上一格。比 240 fps 的一格（4 毫秒）小很多。 */
const SAMPLE_NUDGE = 1e-4;
const EPSILON = 1e-6;
/**
 * 等字幕字型最多多久：一部片幾百個字約幾百 KB，4G 下幾秒內就好；超過就改用手機內建字型輸出並說明，
 * 不讓使用者在 0% 一直等下去。
 */
const FONT_TIMEOUT_MS = 20_000;

interface OpenedAsset {
  name: string;
  input: Input;
  startTime: number;
  videoSink: VideoSampleSink | null;
  /** 檔案裡有聲音軌（不一定解得開）：用來分辨「影片本來就沒聲音」和「這個瀏覽器處理不了聲音」。 */
  hasAudio: boolean;
  audioSink: AudioSampleSink | null;
}

async function openAsset(linked: LinkedMedia): Promise<OpenedAsset> {
  const input = new Input({ source: new BlobSource(linked.file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    return {
      name: linked.file.name,
      input,
      startTime: linked.info.startTime,
      videoSink: video && (await video.canDecode()) ? new VideoSampleSink(video) : null,
      hasAudio: audio !== null,
      audioSink: audio && (await audio.canDecode()) ? new AudioSampleSink(audio) : null,
    };
  } catch (error) {
    input.dispose();
    throw error;
  }
}

/** 這個片段從 firstFrame 起的每一格要用素材的哪個時間點（依序）。 */
function* frameTimestamps(segment: Segment, asset: OpenedAsset, fps: number, firstFrame: number, frameCount: number): Generator<number> {
  for (let frame = firstFrame; frame < frameCount; frame += 1) {
    const time = frame / fps;
    if (time >= segment.end - EPSILON) return;
    yield asset.startTime + segment.sourceStart + (time - segment.start) + SAMPLE_NUDGE;
  }
}

function pcmSource(asset: OpenedAsset, placement: AudioPlacement): PcmSource {
  // 前後多抓一點，片段頭尾的內插才有資料；解碼器本身也需要一點前導。
  const iterator = asset.audioSink!.samples(Math.max(0, placement.start + placement.offset - 0.05), placement.end + placement.offset + 0.05);
  return {
    async next() {
      const result = await iterator.next();
      if (result.done) return null;
      const sample = result.value;
      try {
        const channels: Float32Array[] = [];
        for (let plane = 0; plane < Math.min(2, sample.numberOfChannels); plane += 1) {
          const data = new Float32Array(sample.numberOfFrames);
          sample.copyTo(data, { planeIndex: plane, format: "f32-planar" });
          channels.push(data);
        }
        return { timestamp: sample.timestamp, sampleRate: sample.sampleRate, channels };
      } finally {
        sample.close();
      }
    },
    async close() {
      await iterator.return(undefined);
    },
  };
}

/**
 * 支援就邊做邊寫進手機的暫存空間（OPFS，iOS 26 起的 Safari 可以），輸出多長都不吃記憶體；
 * 只保留最近一次的輸出，下一次輸出會覆蓋。
 */
async function openDisk(): Promise<{ root: FileSystemDirectoryHandle; handle: FileSystemFileHandle } | null> {
  try {
    if (!navigator.storage?.getDirectory || typeof FileSystemFileHandle === "undefined" || !("createWritable" in FileSystemFileHandle.prototype)) return null;
    const root = await navigator.storage.getDirectory();
    return { root, handle: await root.getFileHandle(DISK_FILE, { create: true }) };
  } catch {
    return null;
  }
}

function minutes(seconds: number): string {
  return seconds >= 90 ? `${Math.floor(seconds / 60)} 分鐘` : `${Math.round(seconds)} 秒`;
}

function toUserError(error: unknown, interrupted: boolean, signal: AbortSignal): Error {
  if (signal.aborted) return new DOMException("已取消輸出", "AbortError");
  if (error instanceof RenderError) return error;
  const name = error instanceof DOMException ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "QuotaExceededError") return new RenderError("手機空間不夠放輸出的影片：清出一些空間（或改用 720p）後再試一次。");
  if (interrupted) return new RenderError("輸出被中斷了：iPhone 切到別的 App 或鎖定螢幕時會停掉網頁的影片編碼。請留在這個畫面、不要鎖定螢幕，再輸出一次。");
  if (name === "NotReadableError" || name === "NotFoundError") return new RenderError("讀不到影片檔（手機可能清掉了暫存）：請到「專案」重新選擇影片後再輸出。");
  return new RenderError(`輸出失敗：${message}。可以先改用 720p 再試一次；還是不行，請把這段訊息回報給開發者。`);
}

/** 依照輸出規劃，在手機上把影片逐格畫出來、混好聲音，編碼成 MP4。 */
export async function renderVideo(options: RenderOptions): Promise<RenderResult> {
  const { plan, media, signal } = options;
  if (plan.frameCount < 1) throw new RenderError("時間軸是空的，沒有東西可以輸出。");
  if (plan.missingVideo.length) {
    throw new RenderError(`還有 ${plan.missingVideo.length} 支影片沒有連結：${plan.missingVideo.map((asset) => asset.name).join("、")}。請先按「連結影片」選它們。`);
  }
  const size = outputSize(plan.width, plan.height, options.quality);
  const bitrate = videoBitrate(size, plan.fps);
  if (!(await canEncodeVideo("avc", { width: size.width, height: size.height, quality: new Quality({ bitrate }) }))) {
    throw new RenderError(`這個瀏覽器不能在網頁裡編碼 ${size.width}×${size.height} 的 H.264 影片：請用 iPhone 的 Safari（iOS 16.4 以上），或改用 720p。`);
  }

  const opened = new Map<string, OpenedAsset>();
  const notes: string[] = [];
  let output: Output | null = null;
  let mixer: AudioMixer | null = null;
  let frames: AsyncGenerator<VideoSample | null> | null = null;
  let disk: Awaited<ReturnType<typeof openDisk>> = null;
  let interrupted = false;
  const onVisibility = () => {
    if (document.visibilityState === "hidden") interrupted = true;
  };
  document.addEventListener("visibilitychange", onVisibility);

  try {
    const used = new Set([...plan.video.map((segment) => segment.assetId), ...plan.audio.map((segment) => segment.assetId)]);
    for (const assetId of used) {
      const linked = media.get(assetId);
      if (!linked) continue;
      try {
        opened.set(assetId, await openAsset(linked));
      } catch (error) {
        throw new RenderError(`讀不到「${linked.file.name}」（${error instanceof Error ? error.message : String(error)}）：請到「專案」重新選擇這支影片。`);
      }
      signal.throwIfAborted();
    }
    for (const segment of plan.video) {
      const asset = opened.get(segment.assetId)!;
      if (!asset.videoSink) throw new RenderError(`「${asset.name}」的影片格式這個瀏覽器解不開：請用 iPhone 的 Safari；還是不行就到「設定 > 相機 > 格式」改成「最相容」後重拍。`);
    }

    const withSound = plan.audio.filter((segment) => opened.get(segment.assetId)?.hasAudio);
    const audioSegments = withSound.filter((segment) => opened.get(segment.assetId)?.audioSink);
    let audioCodec: AudioCodec | null = null;
    if (audioSegments.length) {
      audioCodec = await getFirstEncodableAudioCodec(["aac", "opus"], { numberOfChannels: OUTPUT_CHANNELS, sampleRate: OUTPUT_SAMPLE_RATE, quality: new Quality({ bitrate: AUDIO_BITRATE }) });
    }
    // iOS 16.4～18 的 Safari 連聲音解碼都沒有（iOS 26 才同時加上解碼與編碼）：影片有聲音卻輸出不了，要講清楚原因。
    if (withSound.length && (!audioSegments.length || !audioCodec)) {
      notes.push("這支手機的瀏覽器還不能在網頁裡處理聲音（iOS 26 起的 Safari 才支援），所以這次輸出的影片沒有聲音。更新 iOS 後再輸出一次就會有聲音。");
    } else if (audioSegments.length < withSound.length) {
      const names = [...new Set(withSound.filter((segment) => !opened.get(segment.assetId)?.audioSink).map((segment) => opened.get(segment.assetId)!.name))];
      notes.push(`${names.join("、")} 的聲音格式這個瀏覽器解不開，那幾段會沒有聲音。`);
    }
    if (plan.missingAudio.length) notes.push(`沒連結的聲音素材不會出現在影片裡：${plan.missingAudio.map((asset) => asset.name).join("、")}。`);

    // 畫布不會等網頁字型：先把字幕用到的字型下載好，否則畫出來的是備援字型，而且使用者不會知道。
    let captionStyle = plan.captionStyle;
    const fontRequests = captionStyle ? captionFontRequests(captionStyle, plan.captions) : [];
    if (captionStyle && fontRequests.length) {
      options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0, stage: "fonts" });
      const report = await loadCaptionFonts(fontRequests, { timeoutMs: FONT_TIMEOUT_MS, signal, retryFailed: true });
      if (report.failed.length) captionStyle = withoutFamilies(captionStyle, report.failed);
      notes.push(...fontNotes(report));
      // 字型好了就換回「輸出中 0%」：第一秒的畫面做完才會再更新進度，不要讓「下載字型中」多掛一兩秒。
      options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0 });
    }

    disk = await openDisk();
    if (!disk) {
      const estimate = estimateBytes(plan, options.quality, Boolean(audioCodec));
      if (estimate > MEMORY_LIMIT_BYTES) {
        const limit = (MEMORY_LIMIT_BYTES / estimate) * plan.duration;
        throw new RenderError(`影片太長：這支手機的瀏覽器要把整支影片放在記憶體裡輸出，${options.quality} 最多約 ${minutes(limit)}（這支約 ${Math.round(estimate / 1024 / 1024)} MB）。可以改用 720p、把影片剪短，或更新到 iOS 26 再試。`);
      }
    }
    const writable = disk ? await disk.handle.createWritable() : null;
    const target = writable ? new StreamTarget(writable, { chunked: true, chunkSize: 4 * 1024 * 1024 }) : new BufferTarget();
    // 寫進暫存檔時影像索引放最後（不必整支留在記憶體）；放記憶體時移到最前面，相簿與播放器開得比較快。
    output = new Output({ format: new Mp4OutputFormat({ fastStart: writable ? false : "in-memory" }), target });

    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new RenderError("瀏覽器不讓網頁建立畫布：請關掉其他分頁、重新整理後再試。");
    const videoSource = new CanvasSource(canvas, { codec: "avc", quality: new Quality({ bitrate }), keyFrameInterval: 2 });
    output.addVideoTrack(videoSource, { frameRate: plan.fps });
    const audioSource = audioCodec ? new AudioSampleSource({ codec: audioCodec, quality: new Quality({ bitrate: AUDIO_BITRATE }) }) : null;
    if (audioSource) output.addAudioTrack(audioSource);
    await output.start();

    if (audioSource) {
      const placements = audioSegments.map((segment): AudioPlacement => ({
        start: segment.start,
        end: segment.end,
        offset: segment.sourceStart - segment.start + opened.get(segment.assetId)!.startTime,
        volume: segment.volume,
      }));
      mixer = new AudioMixer(placements, async (placement, index) => pcmSource(opened.get(audioSegments[index]!.assetId)!, placement));
    }

    const measure = (text: string, font: string) => {
      ctx.font = font;
      return ctx.measureText(text).width;
    };
    const framesPerWindow = Math.max(1, Math.round(plan.fps * WINDOW_SECONDS));
    const totalSamples = Math.round(plan.duration * OUTPUT_SAMPLE_RATE);
    const started = performance.now();
    let current = -1;
    let hint = 0;

    for (let windowStart = 0; windowStart < plan.frameCount; windowStart += framesPerWindow) {
      const windowEnd = Math.min(plan.frameCount, windowStart + framesPerWindow);
      for (let frame = windowStart; frame < windowEnd; frame += 1) {
        signal.throwIfAborted();
        const time = frame / plan.fps;
        const index = segmentIndexAt(plan.video, time, hint);
        if (index !== current) {
          await frames?.return(undefined);
          frames = null;
          current = index;
          if (index >= 0) {
            hint = index;
            const segment = plan.video[index]!;
            const asset = opened.get(segment.assetId)!;
            frames = asset.videoSink!.samplesAtTimestamps(frameTimestamps(segment, asset, plan.fps, frame, plan.frameCount));
          }
        }
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, size.width, size.height);
        if (frames) {
          const { value } = await frames.next();
          if (value) {
            // 依影片的旋轉資訊轉正、等比例縮放置中；比例不同時上下或左右留黑邊。
            value.drawWithFit(ctx, { fit: "contain" });
            value.close();
          }
        }
        const captions = activeCaptions(plan.captions, time);
        if (captions.length && captionStyle) {
          const layout = layoutCaptions(captions, captionStyle, size, plan.height, measure);
          if (layout) drawCaptionLayout(ctx, layout);
        }
        await videoSource.add(time, 1 / plan.fps);
      }
      if (mixer && audioSource) {
        const from = Math.round((windowStart / plan.fps) * OUTPUT_SAMPLE_RATE);
        const to = windowEnd === plan.frameCount ? totalSamples : Math.round((windowEnd / plan.fps) * OUTPUT_SAMPLE_RATE);
        if (to > from) {
          const channels = await mixer.render(from, to - from);
          const data = new Float32Array((to - from) * OUTPUT_CHANNELS);
          channels.forEach((channel, plane) => data.set(channel, plane * (to - from)));
          const sample = new AudioSample({ data, format: "f32-planar", numberOfChannels: OUTPUT_CHANNELS, sampleRate: OUTPUT_SAMPLE_RATE, timestamp: from / OUTPUT_SAMPLE_RATE });
          await audioSource.add(sample);
          sample.close();
        }
      }
      options.onProgress?.({ frame: windowEnd, frameCount: plan.frameCount, elapsedMs: performance.now() - started });
    }

    await frames?.return(undefined);
    frames = null;
    await mixer?.close();
    mixer = null;
    await output.finalize();
    const data: Blob = disk ? await disk.handle.getFile() : new Blob([(target as BufferTarget).buffer!], { type: "video/mp4" });
    return {
      // 用 File 包一層換成好認的檔名；不會複製內容（同一塊資料）。
      file: new File([data], options.fileName, { type: "video/mp4" }),
      width: size.width,
      height: size.height,
      duration: plan.frameCount / plan.fps,
      audioCodec,
      storage: disk ? "disk" : "memory",
      notes,
    };
  } catch (error) {
    await frames?.return(undefined).catch(() => undefined);
    if (output && output.state !== "finalized" && output.state !== "canceled") await output.cancel().catch(() => undefined);
    if (disk) await disk.root.removeEntry(DISK_FILE).catch(() => undefined);
    throw toUserError(error, interrupted, signal);
  } finally {
    document.removeEventListener("visibilitychange", onVisibility);
    await mixer?.close().catch(() => undefined);
    for (const asset of opened.values()) asset.input.dispose();
  }
}

/** 下一次輸出前、或使用者按「清除」時，把上一次的暫存影片刪掉，不佔手機空間。 */
export async function clearExportCache(): Promise<void> {
  const disk = await openDisk();
  await disk?.root.removeEntry(DISK_FILE).catch(() => undefined);
}

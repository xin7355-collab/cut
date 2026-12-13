import {
  AudioSample, AudioSampleSource, BufferTarget, CanvasSource, Mp4OutputFormat, Output,
  Quality, StreamTarget, canEncodeVideo, getFirstEncodableAudioCodec, type AudioCodec, type VideoSample,
} from "mediabunny";
import type { ColorValues } from "@cut/editor-core";
import { OUTPUT_CHANNELS, OUTPUT_SAMPLE_RATE } from "./audio";
import { activeCaptions, drawCaptionLayout, layoutCaptions } from "./captions";
import { gradeKey } from "./color";
import { FrameGrader } from "./colorGl";
import { openAsset, pcmSource, type OpenedAsset } from "./decode";
import { prepareExportAudio, type ExportAudio, type SoundMode } from "./exportAudio";
import { captionFontRequests, fontNotes, loadCaptionFonts, withoutFamilies } from "./fonts";
import { ImageError, rasterizeImage, releaseCanvas } from "./image";
import type { LinkedMedia } from "./library";
import { edgeFade, programFade } from "./mastering";
import { AUDIO_BITRATE, estimateBytes, outputSize, segmentIndexAt, videoBitrate, type QualityId, type RenderPlan, type Segment, type VisualSegment } from "./plan";
import { placementOf, type Size } from "./placement";
import { containRect, frameEffectAt, NO_EFFECT, type FrameEffect, type Rect } from "./transitions";
import { holdReload } from "../lib/updateGate";

/** 給使用者看的輸出錯誤（訊息裡有可以怎麼做）。 */
export class RenderError extends Error {
  override name = "RenderError";
}

export interface RenderProgress {
  frame: number;
  frameCount: number;
  elapsedMs: number;
  /** fonts：還在下載字幕字型；loudness：先把整支的聲音量一遍（拉平要先知道響度）。兩者都還沒開始做畫面。 */
  stage?: "fonts" | "loudness";
  /** loudness 階段的進度 0～1。 */
  fraction?: number;
}

export interface RenderOptions {
  plan: RenderPlan;
  media: ReadonlyMap<string, LinkedMedia>;
  quality: QualityId;
  fileName: string;
  signal: AbortSignal;
  onProgress?: (progress: RenderProgress) => void;
  /** 聲音後製（預設 level：和電腦版 Editkin 一樣拉平到 −18 LUFS）。 */
  sound?: SoundMode;
  /** 整支影片開頭結尾淡入淡出（畫面從黑、聲音從無）的秒數；0 或不給 = 不淡。 */
  fade?: number;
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
const CPU_GRADE_NOTE = "這支手機的瀏覽器不能用顯示晶片套濾鏡，改用 CPU 計算：顏色一樣，只是輸出比較慢。";

/** 這個片段從 firstFrame 起的每一格要用素材的哪個時間點（依序）。 */
function* frameTimestamps(segment: Segment, asset: OpenedAsset, fps: number, firstFrame: number, frameCount: number): Generator<number> {
  for (let frame = firstFrame; frame < frameCount; frame += 1) {
    const time = frame / fps;
    if (time >= segment.end - EPSILON) return;
    yield asset.startTime + segment.sourceStart + (time - segment.start) + SAMPLE_NUDGE;
  }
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
  if (error instanceof ImageError) return new RenderError(error.message);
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
    throw new RenderError(`還有 ${plan.missingVideo.length} 個影片或照片沒有連結：${plan.missingVideo.map((asset) => asset.name).join("、")}。請先到「專案」選它們。`);
  }
  const size = outputSize(plan.width, plan.height, options.quality);
  const bitrate = videoBitrate(size, plan.fps);
  if (!(await canEncodeVideo("avc", { width: size.width, height: size.height, quality: new Quality({ bitrate }) }))) {
    throw new RenderError(`這個瀏覽器不能在網頁裡編碼 ${size.width}×${size.height} 的 H.264 影片：請用 iPhone 的 Safari（iOS 16.4 以上），或改用 720p。`);
  }

  const opened = new Map<string, OpenedAsset>();
  const notes: string[] = [];
  let output: Output | null = null;
  let audio: ExportAudio | null = null;
  let frames: AsyncGenerator<VideoSample | null> | null = null;
  /** 正在用的照片（已縮放到輸出大小、套好濾鏡）；連續兩段是同一張照片、同一個濾鏡時不重解。 */
  let still: { key: string; canvas: HTMLCanvasElement; content: Rect } | null = null;
  /** 有片段套了濾鏡才建立（不用濾鏡的影片不必開 WebGL）。 */
  // 寫成 as：只在 graderFor 裡建立，TypeScript 看不到那邊的指定，finally 裡會誤以為一定是 null。
  let grader = null as FrameGrader | null;
  const graderFor = () => (grader ??= new FrameGrader(() => notes.push(CPU_GRADE_NOTE)));
  let disk: Awaited<ReturnType<typeof openDisk>> = null;
  let interrupted = false;
  const onVisibility = () => {
    if (document.visibilityState === "hidden") interrupted = true;
  };
  document.addEventListener("visibilitychange", onVisibility);
  // 輸出到一半換新版會整段白做：輸出完才換（見 updateGate）。
  const releaseUpdate = holdReload();

  try {
    // 照片不經過影音函式庫：畫到那一段時才用 <img> 解（rasterizeImage）。
    const used = new Set([
      ...plan.video.filter((segment) => segment.kind === "video").map((segment) => segment.assetId),
      ...plan.audio.map((segment) => segment.assetId),
    ]);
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
      if (segment.kind !== "video") continue;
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

    if (audioCodec) {
      // 拉平要先把整支的聲音量一遍：在開始寫檔之前做，中途取消不會留下半個檔案。
      audio = await prepareExportAudio({
        segments: audioSegments,
        startTimeOf: (segment) => opened.get(segment.assetId)!.startTime,
        open: async (segment, placement) => pcmSource(opened.get(segment.assetId)!, placement),
        duration: plan.duration,
        sound: options.sound ?? "level",
        fade: options.fade ?? 0,
        signal,
        onMeasure: (fraction) => options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0, stage: "loudness", fraction }),
        notes,
      });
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

    const measure = (text: string, font: string) => {
      ctx.font = font;
      return ctx.measureText(text).width;
    };
    const framesPerWindow = Math.max(1, Math.round(plan.fps * WINDOW_SECONDS));
    // 畫面和聲音用同一組淡入淡出（聲音在 exportAudio 的最後一段做）。
    const { fadeIn, fadeOut } = programFade(plan.duration, options.fade ?? 0);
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
          const segment = index >= 0 ? plan.video[index]! : null;
          if (still && still.key !== (segment?.kind === "image" ? stillKey(segment) : null)) {
            releaseCanvas(still.canvas);
            still = null;
          }
          if (segment) {
            hint = index;
            if (segment.kind === "image") {
              const linked = media.get(segment.assetId)!;
              if (!still) {
                const raster = await rasterizeImage(linked.file, linked.file.name, size);
                // 照片整段同一張：濾鏡只套一次，之後每格直接貼。
                if (segment.grade) gradeStill(raster.canvas, raster.content, segment.grade, graderFor());
                still = { key: stillKey(segment), ...raster };
              }
            } else {
              const asset = opened.get(segment.assetId)!;
              frames = asset.videoSink!.samplesAtTimestamps(frameTimestamps(segment, asset, plan.fps, frame, plan.frameCount));
            }
          }
        }
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, size.width, size.height);
        const segment = current >= 0 ? plan.video[current]! : null;
        const effect = segment ? frameEffectAt(segment.transitions, time - segment.start, segment.end - segment.start) : NO_EFFECT;
        const look: Look = { effect, transform: segment?.transform, size, project: plan };
        if (still) {
          const image = still;
          drawPlaced(ctx, look, image.content, () => ctx.drawImage(image.canvas, 0, 0));
        } else if (frames) {
          // 全黑的那幾格（淡出淡入的轉場點）也要把這一格取出來關掉，下一格才對得上。
          const { value } = await frames.next();
          if (value) {
            // 依影片的旋轉資訊轉正、等比例縮放置中；比例不同時上下或左右留黑邊。
            const content = containRect(value.displayWidth, value.displayHeight, size);
            if (segment?.grade && effect.alpha > 0 && (segment.transform?.opacity ?? 1) > 0) {
              // 濾鏡只套在畫面內容上（和 Editkin 一樣先調色再放進畫面），黑邊維持全黑；位置與轉場效果套在調好色的畫面上。
              const layer = graderFor().begin(Math.max(1, Math.round(content.width)), Math.max(1, Math.round(content.height)));
              value.drawWithFit(layer, { fit: "fill" });
              const graded = graderFor().finish(segment.grade);
              drawPlaced(ctx, look, content, () => ctx.drawImage(graded, content.x, content.y, content.width, content.height));
            } else {
              drawPlaced(ctx, look, content, () => value.drawWithFit(ctx, { fit: "contain" }));
            }
            value.close();
          }
        }
        const captions = activeCaptions(plan.captions, time);
        if (captions.length && captionStyle) {
          const layout = layoutCaptions(captions, captionStyle, size, plan.height, measure);
          if (layout) drawCaptionLayout(ctx, layout);
        }
        // 開頭從黑畫面淡入、結尾淡出到黑（字幕一起）：蓋一層半透明的黑。
        const visible = fadeIn > 0 || fadeOut > 0 ? edgeFade(time, plan.duration, fadeIn, fadeOut) : 1;
        if (visible < 1) {
          ctx.fillStyle = `rgba(0, 0, 0, ${1 - visible})`;
          ctx.fillRect(0, 0, size.width, size.height);
        }
        await videoSource.add(time, 1 / plan.fps);
      }
      if (audio && audioSource) {
        // 每一段緊接著上一段（reader 只能依序往後讀）：最後一段補到整支的長度。
        const from = Math.round((windowStart / plan.fps) * OUTPUT_SAMPLE_RATE);
        const to = windowEnd === plan.frameCount ? totalSamples : Math.round((windowEnd / plan.fps) * OUTPUT_SAMPLE_RATE);
        if (to > from) {
          const channels = await audio.reader.read(to - from);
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
    releaseCanvas(still?.canvas ?? null);
    still = null;
    await audio?.close();
    audio = null;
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
    releaseUpdate();
    releaseCanvas(still?.canvas ?? null);
    grader?.dispose();
    document.removeEventListener("visibilitychange", onVisibility);
    await audio?.close().catch(() => undefined);
    for (const asset of opened.values()) asset.input.dispose();
  }
}

/** 同一張照片、同一組濾鏡才能沿用已經縮放、套好色的畫布。 */
function stillKey(segment: VisualSegment): string {
  return `${segment.assetId}|${segment.grade ? gradeKey(segment.grade) : ""}`;
}

/**
 * 把照片畫布裡照片佔的範圍（不含黑邊）套上濾鏡、貼回原處。範圍取到整數像素：
 * 照片邊緣那一排是照片和黑邊混在一起的像素，套到也只差一點點，總比留一條沒調色的細線好。
 */
function gradeStill(canvas: HTMLCanvasElement, content: Rect, grade: ColorValues, grader: FrameGrader): void {
  const left = Math.max(0, Math.floor(content.x));
  const top = Math.max(0, Math.floor(content.y));
  const width = Math.min(canvas.width, Math.ceil(content.x + content.width)) - left;
  const height = Math.min(canvas.height, Math.ceil(content.y + content.height)) - top;
  if (width < 1 || height < 1) return;
  grader.begin(width, height).drawImage(canvas, left, top, width, height, 0, 0, width, height);
  const graded = grader.finish(grade);
  canvas.getContext("2d")!.drawImage(graded, 0, 0, width, height, left, top, width, height);
}

/** 這一格的畫法：轉場效果、片段的位置（專案像素）、輸出畫布大小，以及專案畫布大小（換算位置用）。 */
interface Look {
  effect: FrameEffect;
  transform: VisualSegment["transform"];
  size: Size;
  project: Size;
}

/**
 * 照片段的位置與轉場效果畫一格（底下已經塗黑）。照 Editkin 的做法（placement.ts）：片段畫面以輸出畫面中心縮放、
 * 順時針旋轉、位移，不透明度讓它在黑底上淡出淡入；閃白是把畫面內容（不含黑邊）的 RGB 加亮，再跟著不透明度一起變淡。
 */
function drawPlaced(ctx: CanvasRenderingContext2D, look: Look, content: Rect, draw: () => void): void {
  const placement = placementOf(look.effect, look.transform, look.size, look.project);
  if (!placement) {
    draw();
    return;
  }
  if (placement.alpha <= 0) return;
  const { effect } = look;
  ctx.save();
  try {
    ctx.globalAlpha = placement.alpha;
    ctx.setTransform(placement.a, placement.b, placement.c, placement.d, placement.e, placement.f);
    draw();
    if (effect.flash > 0) {
      // lighter = 把顏色加上去（不是蓋上一層白）：暗的地方也會變亮，和 Editkin 的加亮一樣。
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = `rgba(255, 255, 255, ${effect.flash})`;
      ctx.fillRect(content.x, content.y, content.width, content.height);
    }
  } finally {
    ctx.restore();
  }
}

/** 下一次輸出前、或使用者按「清除」時，把上一次的暫存影片刪掉，不佔手機空間。 */
export async function clearExportCache(): Promise<void> {
  const disk = await openDisk();
  await disk?.root.removeEntry(DISK_FILE).catch(() => undefined);
}

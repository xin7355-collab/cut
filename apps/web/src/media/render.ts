import { AudioSampleSource, CanvasSource, Mp4OutputFormat, Quality, canEncodeVideo, type AudioCodec } from "mediabunny";
import { isFrozen } from "@cut/project-adapter";
import { OUTPUT_SAMPLE_RATE } from "./audio";
import { activeCaptions, drawCaptionLayout, layoutCaptions } from "./captions";
import { gradeKey } from "./color";
import { FrameGrader } from "./colorGl";
import type { OpenedAsset } from "./decode";
import { prepareExportAudio, type ExportAudio } from "./exportAudio";
import {
  audibleSegments, encodableAudio, MEMORY_LIMIT_BYTES, minutes, NO_AUDIO_SUPPORT, openAssets, openOutputFile, RenderError, requireLinked, toUserError, watchInterruption, writeAudio,
  type ExportOptions, type OutputFile, type RenderResult,
} from "./exportFile";
import { captionFontRequests, fontNotes, loadCaptionFonts, withoutFamilies } from "./fonts";
import { forwardFrames, rasterizeFrame, rasterSource, reverseFrames, stillFrames, type FrameReader } from "./frames";
import { gradeRaster, rasterizeImage, releaseCanvas, type Raster } from "./image";
import { edgeFade, programFade } from "./mastering";
import { AUDIO_BITRATE, estimateBytes, outputSize, segmentIndexAt, sourceTimeAt, videoBitrate, type QualityId, type Segment, type VisualSegment } from "./plan";
import { Stage } from "./stage";
import { needsPrevious } from "./transitions";
import { holdReload } from "../lib/updateGate";

export interface RenderOptions extends ExportOptions {
  quality: QualityId;
}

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
    yield asset.startTime + sourceTimeAt(segment, time, 1 / fps) + SAMPLE_NUDGE;
  }
}

/** 依照輸出規劃，在手機上把影片逐格畫出來、混好聲音，編碼成 MP4。 */
export async function renderVideo(options: RenderOptions): Promise<RenderResult> {
  const { plan, media, signal } = options;
  requireLinked(plan);
  const size = outputSize(plan.width, plan.height, options.quality);
  const bitrate = videoBitrate(size, plan.fps);
  if (!(await canEncodeVideo("avc", { width: size.width, height: size.height, quality: new Quality({ bitrate }) }))) {
    throw new RenderError(`這個瀏覽器不能在網頁裡編碼 ${size.width}×${size.height} 的 H.264 影片：請用 iPhone 的 Safari（iOS 16.4 以上），或改用 720p。`);
  }

  const opened = new Map<string, OpenedAsset>();
  const notes: string[] = [];
  let target: OutputFile | null = null;
  let audio: ExportAudio | null = null;
  let reader: FrameReader | null = null;
  let stage: Stage | null = null;
  /** 正在用的靜止畫面（照片、定格：已縮放、套好濾鏡）；連續兩段是同一張、同一個濾鏡時不重解。 */
  // 寫成 as：只在 openReader 裡指定，理由同下面的 grader。
  let still = null as { key: string; raster: Raster } | null;
  /** 有片段套了濾鏡才建立（不用濾鏡的影片不必開 WebGL）。 */
  // 寫成 as：只在 graderFor 裡建立，TypeScript 看不到那邊的指定，finally 裡會誤以為一定是 null。
  let grader = null as FrameGrader | null;
  const graderFor = () => (grader ??= new FrameGrader(() => notes.push(CPU_GRADE_NOTE)));
  const watch = watchInterruption();
  // 輸出到一半換新版會整段白做：輸出完才換（見 updateGate）。
  const releaseUpdate = holdReload();

  try {
    // 照片不經過影音函式庫：畫到那一段時才用 <img> 解（rasterizeImage）。
    const used = new Set([
      ...plan.video.filter((segment) => segment.kind === "video").map((segment) => segment.assetId),
      ...plan.audio.map((segment) => segment.assetId),
    ]);
    await openAssets(used, media, signal, opened);
    for (const segment of plan.video) {
      if (segment.kind !== "video") continue;
      const asset = opened.get(segment.assetId)!;
      if (!asset.videoSink) throw new RenderError(`「${asset.name}」的影片格式這個瀏覽器解不開：請用 iPhone 的 Safari；還是不行就到「設定 > 相機 > 格式」改成「最相容」後重拍。`);
    }

    const { segments: audioSegments, hasSound } = audibleSegments(plan, opened, notes);
    const audioCodec: AudioCodec | null = audioSegments.length ? await encodableAudio(["aac", "opus"]) : null;
    // iOS 16.4～18 的 Safari 連聲音解碼都沒有（iOS 26 才同時加上解碼與編碼）：影片有聲音卻輸出不了，要講清楚原因。
    if (hasSound && !audioCodec) notes.push(`${NO_AUDIO_SUPPORT}，所以這次輸出的影片沒有聲音。更新 iOS 後再輸出一次就會有聲音。`);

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
        assetOf: (segment) => opened.get(segment.assetId)!,
        duration: plan.duration,
        sound: options.sound ?? "level",
        fade: options.fade ?? 0,
        signal,
        onMeasure: (fraction) => options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0, stage: "loudness", fraction }),
        notes,
      });
      options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0 });
    }

    // 寫進暫存檔時影像索引放最後（不必整支留在記憶體）；放記憶體時移到最前面，相簿與播放器開得比較快。
    target = await openOutputFile((toDisk) => new Mp4OutputFormat({ fastStart: toDisk ? false : "in-memory" }), () => {
      const estimate = estimateBytes(plan, options.quality, Boolean(audioCodec));
      if (estimate <= MEMORY_LIMIT_BYTES) return;
      const limit = (MEMORY_LIMIT_BYTES / estimate) * plan.duration;
      throw new RenderError(`影片太長：這支手機的瀏覽器要把整支影片放在記憶體裡輸出，${options.quality} 最多約 ${minutes(limit)}（這支約 ${Math.round(estimate / 1024 / 1024)} MB）。可以改用 720p、把影片剪短，或更新到 iOS 26 再試。`);
    });
    const { output } = target;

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
    stage = new Stage(size, plan, plan.fps, graderFor);
    let current = -1;
    let hint = 0;

    /** 從第 firstFrame 格開始讀這一段的畫面。 */
    const openReader = async (segment: VisualSegment, firstFrame: number): Promise<FrameReader> => {
      const { file, info } = media.get(segment.assetId)!;
      const zoom = segment.transform?.scale ?? 1;
      if (isStill(segment)) {
        if (!still) {
          const asset = opened.get(segment.assetId);
          const raster = segment.kind === "image"
            ? await rasterizeImage(file, file.name, size, zoom)
            : await rasterizeFrame(asset!.videoSink!, asset!.startTime + sourceTimeAt(segment, segment.start) + SAMPLE_NUDGE, size, zoom);
          if (raster) {
            still = { key: stillKey(segment), raster };
            if (segment.grade) gradeRaster(raster, segment.grade, graderFor());
          }
        }
        return stillFrames(still && rasterSource(still.raster, true));
      }
      const asset = opened.get(segment.assetId)!;
      const timestamps = frameTimestamps(segment, asset, plan.fps, firstFrame, plan.frameCount);
      if (!segment.timing?.reverse) return forwardFrames(asset.videoSink!, timestamps);
      return reverseFrames(asset.videoSink!, [...timestamps], { width: info.width ?? size.width, height: info.height ?? size.height }, size, zoom);
    };

    for (let windowStart = 0; windowStart < plan.frameCount; windowStart += framesPerWindow) {
      const windowEnd = Math.min(plan.frameCount, windowStart + framesPerWindow);
      for (let frame = windowStart; frame < windowEnd; frame += 1) {
        signal.throwIfAborted();
        const time = frame / plan.fps;
        const index = segmentIndexAt(plan.video, time, hint);
        if (index !== current) {
          await reader?.close();
          reader = null;
          current = index;
          const segment = index >= 0 ? plan.video[index]! : null;
          if (still && still.key !== (segment && isStill(segment) ? stillKey(segment) : null)) {
            releaseCanvas(still.raster.canvas);
            still = null;
          }
          if (segment) {
            hint = index;
            reader = await openReader(segment, frame);
          }
        }
        // 全黑的那幾格（淡出淡入的轉場點）也要把這一格讀掉，下一格才對得上。
        stage.draw(ctx, current >= 0 ? plan.video[current]! : null, reader ? await reader.next() : null, time);
        // 下一格就換段、而且下一段要和現在這一格合在一起轉場：趁還沒加字幕先留一份。
        const upcoming = segmentIndexAt(plan.video, (frame + 1) / plan.fps, hint);
        if (upcoming >= 0 && upcoming !== current && needsPrevious(plan.video[upcoming]!.transitions)) stage.hold(canvas);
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
        await writeAudio(audioSource, audio.reader, from, to);
      }
      options.onProgress?.({ frame: windowEnd, frameCount: plan.frameCount, elapsedMs: performance.now() - started });
    }

    await reader?.close();
    reader = null;
    releaseCanvas(still?.raster.canvas ?? null);
    still = null;
    stage.dispose();
    await audio?.close();
    audio = null;
    const file = await target.finish(`${options.fileStem}.mp4`, "video/mp4");
    return { file, size, duration: plan.frameCount / plan.fps, audioCodec, storage: target.storage, notes };
  } catch (error) {
    await reader?.close().catch(() => undefined);
    await target?.discard();
    throw toUserError(error, watch.interrupted(), signal);
  } finally {
    releaseUpdate();
    releaseCanvas(still?.raster.canvas ?? null);
    stage?.dispose();
    grader?.dispose();
    watch.stop();
    await audio?.close().catch(() => undefined);
    for (const asset of opened.values()) asset.input.dispose();
  }
}

/** 整段都是同一張畫面：照片，或影片的定格。 */
function isStill(segment: VisualSegment): boolean {
  return segment.kind === "image" || isFrozen(segment.timing ?? null);
}

/** 同一張畫面、同一個大小、同一組濾鏡才能沿用已經縮放、套好色的畫布。 */
function stillKey(segment: VisualSegment): string {
  return [segment.assetId, segment.kind === "image" ? "" : segment.sourceStart, segment.transform?.scale ?? 1, segment.grade ? gradeKey(segment.grade) : ""].join("|");
}

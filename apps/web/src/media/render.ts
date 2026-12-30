import { AudioSampleSource, CanvasSource, Mp4OutputFormat, Quality, canEncodeVideo, type AudioCodec } from "mediabunny";
import { OUTPUT_SAMPLE_RATE } from "./audio";
import { CaptionPainter } from "./captionPainter";
import { GraderPool } from "./colorGl";
import { looksForPeople } from "./cutoutFrames";
import type { OpenedAsset } from "./decode";
import { prepareExportAudio, type ExportAudio } from "./exportAudio";
import {
  audibleSegments, encodableAudio, MEMORY_LIMIT_BYTES, minutes, NO_AUDIO_SUPPORT, openAssets, openOutputFile, RenderError, requireLinked, toUserError, watchInterruption, writeAudio,
  type ExportOptions, type OutputFile, type RenderResult,
} from "./exportFile";
import { fontNotes, fontRequests, loadFonts, withoutFamilies } from "./fonts";
import { edgeFade, programFade } from "./mastering";
import { AUDIO_BITRATE, besideOf, estimateBytes, outputSize, videoBitrate, type QualityId } from "./plan";
import { labelFonts } from "./sidePicture";
import { Stage } from "./stage";
import { isUnder, TitlePainter, underAt } from "./titles";
import { TrackFrames } from "./trackFrames";
import { needsPrevious } from "./transitions";
import { onVisionStatus, prepareVision, VisionError, visionStatus } from "./vision";
import { measureVoice, voiceOf } from "./voiceMeter";
import { holdReload } from "../lib/updateGate";

export interface RenderOptions extends ExportOptions {
  quality: QualityId;
}

/** 影像與聲音以 1 秒為一段交錯送進封裝器：只送影像不送聲音的話，封裝器會把影像整段留在記憶體等聲音。 */
const WINDOW_SECONDS = 1;
/**
 * 等字型最多多久：一部片幾百個字約幾百 KB，4G 下幾秒內就好；超過就改用手機內建字型輸出並說明，
 * 不讓使用者在 0% 一直等下去。
 */
const FONT_TIMEOUT_MS = 20_000;
const CPU_GRADE_NOTE = "這支手機的瀏覽器不能用顯示晶片套濾鏡、去背，改用 CPU 計算：結果一樣，只是輸出比較慢。";

/** 依照輸出規劃，在手機上把影片逐格畫出來、混好聲音，編碼成 MP4。 */
export async function renderVideo(options: RenderOptions): Promise<RenderResult> {
  const { media, signal } = options;
  let { plan } = options;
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
  let stage: Stage | null = null;
  /** 疊在最上面的字卡；躲在人後面的。各用一個：TitlePainter 每次只留著這一次畫到的字。 */
  let titles: TitlePainter | null = null;
  let words: TitlePainter | null = null;
  /** 主畫面在第一個，後面是疊在上面的每一層。 */
  let tracks: TrackFrames[] = [];
  const graders = new GraderPool(() => notes.push(CPU_GRADE_NOTE));
  const watch = watchInterruption();
  // 輸出到一半換新版會整段白做：輸出完才換（見 updateGate）。
  const releaseUpdate = holdReload();

  try {
    // 照片不經過影音函式庫：畫到那一段時才用 <img> 解（rasterizeImage）。
    const pictures = [...plan.video, ...plan.overlays.flat()].flatMap((segment) => [segment, ...besideOf(segment)]);
    const videos = new Set(pictures.filter((segment) => segment.kind === "video").map((segment) => segment.assetId));
    await openAssets(new Set([...videos, ...plan.audio.map((segment) => segment.assetId)]), media, signal, opened);
    for (const assetId of videos) {
      const asset = opened.get(assetId)!;
      if (!asset.videoSink) throw new RenderError(`「${asset.name}」的影片格式這個瀏覽器解不開：請用 iPhone 的 Safari；還是不行就到「設定 > 相機 > 格式」改成「最相容」後重拍。`);
    }
    if (plan.missingOverlays.length) notes.push(`沒連結的疊加畫面不會出現在輸出的影片裡：${plan.missingOverlays.map((asset) => asset.name).join("、")}。`);

    const { segments: audioSegments, hasSound } = audibleSegments(plan, opened, notes);
    const audioCodec: AudioCodec | null = audioSegments.length ? await encodableAudio(["aac", "opus"]) : null;
    // iOS 16.4～18 的 Safari 連聲音解碼都沒有（iOS 26 才同時加上解碼與編碼）：影片有聲音卻輸出不了，要講清楚原因。
    if (hasSound && !audioCodec) notes.push(`${NO_AUDIO_SUPPORT}，所以這次輸出的影片沒有聲音。更新 iOS 後再輸出一次就會有聲音。`);

    // 畫布不會等網頁字型：先把字幕、字卡用到的字型下載好，否則畫出來的是備援字型，而且使用者不會知道。
    const fonts = fontRequests(plan.captionStyle, plan.captions, [...plan.graphics, ...labelFonts(plan.video)]);
    if (fonts.length) {
      options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0, stage: "fonts" });
      const report = await loadFonts(fonts, { timeoutMs: FONT_TIMEOUT_MS, signal, retryFailed: true });
      plan = withoutFamilies(plan, report.failed);
      notes.push(...fontNotes(report));
      // 字型好了就換回「輸出中 0%」：第一秒的畫面做完才會再更新進度，不要讓「下載字型中」多掛一兩秒。
      options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0 });
    }

    if (looksForPeople(plan)) {
      const report = () => {
        const status = visionStatus("segment");
        if (status.state === "loading") options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0, stage: "cutout", fraction: status.fraction });
      };
      const stopReports = onVisionStatus(report);
      try {
        await prepareVision("segment");
      } catch (error) {
        if (!plan.graphics.some(isUnder) || !(error instanceof VisionError)) throw error;
        throw new RenderError(`有字卡要躲在人後面，要先找出人在哪：${error.message} 趕時間的話，先把字卡的「躲在人後面」關掉再輸出。`);
      } finally {
        stopReports();
      }
      signal.throwIfAborted();
      options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0 });
    }

    if (plan.karaoke && plan.captionStyle && plan.captions.length) {
      const report = (fraction: number) => options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0, stage: "captions", fraction });
      await measureVoice(plan.audio, plan.captions, media, { signal, opened, onProgress: report });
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
        ...(options.batch ? { loudness: options.batch.loudness } : {}),
      });
      options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0 });
    }

    // 寫進暫存檔時影像索引放最後（不必整支留在記憶體）；放記憶體時移到最前面，相簿與播放器開得比較快。
    target = await openOutputFile((toDisk) => new Mp4OutputFormat({ fastStart: toDisk ? false : "in-memory" }), () => {
      const estimate = estimateBytes(plan, options.quality, Boolean(audioCodec));
      const held = options.batch?.held ?? 0;
      if (estimate + held <= MEMORY_LIMIT_BYTES) return;
      if (estimate <= MEMORY_LIMIT_BYTES) {
        throw new RenderError("這支手機的瀏覽器要把做好的影片都放在記憶體裡，放不下這麼多支。先把前面做好的存起來，再回來輸出這一支；更新到 iOS 26 就沒有這個限制。");
      }
      const limit = (MEMORY_LIMIT_BYTES / estimate) * plan.duration;
      throw new RenderError(`影片太長：這支手機的瀏覽器要把整支影片放在記憶體裡輸出，${options.quality} 最多約 ${minutes(limit)}（這支約 ${Math.round(estimate / 1024 / 1024)} MB）。可以改用 720p、把影片剪短，或更新到 iOS 26 再試。`);
    }, options.batch?.slot);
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

    const framesPerWindow = Math.max(1, Math.round(plan.fps * WINDOW_SECONDS));
    // 畫面和聲音用同一組淡入淡出（聲音在 exportAudio 的最後一段做）。
    const { fadeIn, fadeOut } = programFade(plan.duration, options.fade ?? 0);
    const totalSamples = Math.round(plan.duration * OUTPUT_SAMPLE_RATE);
    const started = performance.now();
    stage = new Stage(size, plan, graders);
    titles = new TitlePainter(size, plan);
    words = new TitlePainter(size, plan);
    const onTop = plan.graphics.filter((title) => !isUnder(title));
    const captions = new CaptionPainter(size, plan, { style: plan.captionStyle, karaoke: plan.karaoke, voice: voiceOf(plan.audio, media) });
    const context = { media, opened, graders, size, project: plan, fps: plan.fps, frameCount: plan.frameCount };
    const main = new TrackFrames(plan.video, context, "main");
    const overlays = plan.overlays.map((segments, level) => new TrackFrames(segments, context, `overlay-${level}`));
    tracks = [main, ...overlays];

    for (let windowStart = 0; windowStart < plan.frameCount; windowStart += framesPerWindow) {
      const windowEnd = Math.min(plan.frameCount, windowStart + framesPerWindow);
      for (let frame = windowStart; frame < windowEnd; frame += 1) {
        signal.throwIfAborted();
        const time = frame / plan.fps;
        const under = underAt(plan.graphics, time);
        const picture = await main.at(frame, under.length > 0);
        // 全黑的那幾格（淡出淡入的轉場點）也要把這一格讀掉（at 裡面做了），下一格才對得上。
        stage.draw(ctx, picture?.segment ?? null, picture?.source ?? null, time, under.length ? (to) => words!.draw(to, under, time) : undefined);
        if (!under.length) words.clear();
        // 下一格就換段、而且下一段要和現在這一格合在一起轉場：趁還沒疊上別的東西先留一份。
        if (needsPrevious(main.entering(frame + 1)?.transitions)) stage.hold(canvas);
        for (const [level, track] of overlays.entries()) {
          const layer = await track.at(frame);
          if (layer?.source) stage.overlay(ctx, layer.segment, layer.source, time, level);
        }
        captions.draw(ctx, plan.captions, time);
        titles.draw(ctx, onTop, time);
        // 開頭從黑畫面淡入、結尾淡出到黑（字幕、字卡一起）：蓋一層半透明的黑。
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

    for (const track of tracks) await track.close();
    stage.dispose();
    titles.clear();
    words.clear();
    await audio?.close();
    audio = null;
    const file = await target.finish(`${options.fileStem}.mp4`, "video/mp4");
    return { file, size, duration: plan.frameCount / plan.fps, audioCodec, storage: target.storage, notes };
  } catch (error) {
    await target?.discard();
    throw toUserError(error, watch.interrupted(), signal);
  } finally {
    releaseUpdate();
    for (const track of tracks) await track.close().catch(() => undefined);
    stage?.dispose();
    titles?.clear();
    words?.clear();
    graders.dispose();
    watch.stop();
    await audio?.close().catch(() => undefined);
    for (const asset of opened.values()) asset.input.dispose();
  }
}

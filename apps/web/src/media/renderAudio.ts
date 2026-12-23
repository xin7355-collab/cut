import { AudioSampleSource, Mp4OutputFormat, Quality, WavOutputFormat } from "mediabunny";
import { OUTPUT_CHANNELS, OUTPUT_SAMPLE_RATE } from "./audio";
import type { OpenedAsset } from "./decode";
import { prepareExportAudio, type ExportAudio } from "./exportAudio";
import {
  audibleSegments, encodableAudio, MEMORY_LIMIT_BYTES, minutes, NO_AUDIO_SUPPORT, openAssets, openOutputFile, RenderError, requireLinked, toUserError, watchInterruption, writeAudio,
  type ExportOptions, type OutputFile, type RenderResult,
} from "./exportFile";
import { AUDIO_BITRATE } from "./plan";
import { holdReload } from "../lib/updateGate";

const WAV_BYTES_PER_SECOND = OUTPUT_SAMPLE_RATE * OUTPUT_CHANNELS * 2;

/** 只輸出聲音：和影片裡的聲音同一套後製。能編 AAC 就存 M4A，不能就存不壓縮的 WAV（檔案大很多，但什麼都打得開）。 */
export async function renderAudio(options: ExportOptions): Promise<RenderResult> {
  const { plan, media, signal } = options;
  requireLinked(plan);
  const opened = new Map<string, OpenedAsset>();
  const notes: string[] = [];
  let audio: ExportAudio | null = null;
  let target: OutputFile | null = null;
  const watch = watchInterruption();
  // 輸出到一半換新版會整段白做：輸出完才換（見 updateGate）。
  const releaseUpdate = holdReload();
  try {
    await openAssets(new Set(plan.audio.map((segment) => segment.assetId)), media, signal, opened, { video: false });
    const { segments, hasSound } = audibleSegments(plan, opened, notes);
    if (!segments.length) throw new RenderError(hasSound ? `${NO_AUDIO_SUPPORT}：更新 iOS 後再輸出一次。` : "這支影片沒有聲音，沒有東西可以輸出。");
    const codec = await encodableAudio(["aac"]);
    audio = await prepareExportAudio({
      segments,
      assetOf: (segment) => opened.get(segment.assetId)!,
      duration: plan.duration,
      sound: options.sound ?? "level",
      fade: options.fade ?? 0,
      signal,
      onMeasure: (fraction) => options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0, stage: "loudness", fraction }),
      notes,
    });
    options.onProgress?.({ frame: 0, frameCount: plan.frameCount, elapsedMs: 0 });

    const bytesPerSecond = codec ? AUDIO_BITRATE / 8 : WAV_BYTES_PER_SECOND;
    target = await openOutputFile((toDisk) => (codec ? new Mp4OutputFormat({ fastStart: toDisk ? false : "in-memory" }) : new WavOutputFormat()), () => {
      if (bytesPerSecond * plan.duration > MEMORY_LIMIT_BYTES) {
        throw new RenderError(`聲音太長：這支手機的瀏覽器要把整個檔案放在記憶體裡輸出，最多約 ${minutes(MEMORY_LIMIT_BYTES / bytesPerSecond)}。更新到 iOS 26 就沒有這個限制。`);
      }
    });
    const source = new AudioSampleSource(codec ? { codec, quality: new Quality({ bitrate: AUDIO_BITRATE }) } : { codec: "pcm-s16" });
    target.output.addAudioTrack(source);
    await target.output.start();
    const total = Math.round(plan.duration * OUTPUT_SAMPLE_RATE);
    const started = performance.now();
    for (let from = 0; from < total; from += OUTPUT_SAMPLE_RATE) {
      signal.throwIfAborted();
      const to = Math.min(total, from + OUTPUT_SAMPLE_RATE);
      await writeAudio(source, audio.reader, from, to);
      options.onProgress?.({ frame: Math.round((to / total) * plan.frameCount), frameCount: plan.frameCount, elapsedMs: performance.now() - started });
    }
    if (!codec) notes.push("這個瀏覽器不能壓縮成 M4A，改存成 WAV：音質一樣，檔案大很多。");
    const file = codec
      ? await target.finish(`${options.fileStem}.m4a`, "audio/mp4")
      : await target.finish(`${options.fileStem}.wav`, "audio/wav");
    return { file, size: null, duration: plan.duration, audioCodec: codec ?? "pcm-s16", storage: target.storage, notes };
  } catch (error) {
    await target?.discard();
    throw toUserError(error, watch.interrupted(), signal);
  } finally {
    releaseUpdate();
    watch.stop();
    await audio?.close().catch(() => undefined);
    for (const asset of opened.values()) asset.input.dispose();
  }
}

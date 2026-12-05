import { AudioMixer, clampInPlace, OUTPUT_SAMPLE_RATE, type AudioPlacement } from "./audio";
import { openAsset, pcmSource, type OpenedAsset } from "./decode";
import type { LinkedMedia } from "./library";
import type { RenderPlan } from "./plan";
import { MAX_SPEECH_SECONDS, SpeechDownsampler, SpeechError, rms } from "./speech";

export interface SpeechAudio {
  /** 16 kHz 單聲道，從時間軸 0 秒開始（和字幕時間一致）。 */
  samples: Float32Array;
  seconds: number;
  /** 照樣辨識、但少了聲音的部分：給使用者看的說明。 */
  notes: string[];
}

/** 一次混 1 秒：和輸出影片一樣一小段一小段處理，長影片也不會整段放進記憶體。 */
const WINDOW_FRAMES = OUTPUT_SAMPLE_RATE;
/** 靜音門檻（均方根）：手機收音的環境音通常在 0.001 以上，比這還小就是沒聲音或解不出來。 */
const SILENCE_RMS = 1e-4;

function minutes(seconds: number): string {
  return seconds >= 90 ? `${Math.round(seconds / 60)} 分鐘` : `${Math.round(seconds)} 秒`;
}

/**
 * 把時間軸上「會出聲」的片段（主畫面軌＋聲音軌、照音量）混成一條 16 kHz 單聲道，給語音辨識用。
 * 和輸出影片用同一套混音，所以剪掉的段落、靜音的軌道不會被辨識。
 */
export async function extractSpeechAudio(
  plan: Pick<RenderPlan, "audio" | "duration" | "missingAudio">,
  media: ReadonlyMap<string, LinkedMedia>,
  options: { signal: AbortSignal; onProgress?: (fraction: number) => void },
): Promise<SpeechAudio> {
  const { signal } = options;
  if (plan.duration > MAX_SPEECH_SECONDS) {
    throw new SpeechError(`實驗版一次最多辨識 ${minutes(MAX_SPEECH_SECONDS)}的聲音（這部片約 ${minutes(plan.duration)}）。可以先剪短再試；正式版會改成分段處理。`);
  }
  if (!plan.audio.length) throw new SpeechError("時間軸上沒有會出聲的片段（都靜音或音量 0），沒有東西可以辨識。");

  const opened = new Map<string, OpenedAsset>();
  const notes: string[] = [];
  let mixer: AudioMixer | null = null;
  try {
    for (const assetId of new Set(plan.audio.map((segment) => segment.assetId))) {
      const linked = media.get(assetId);
      if (!linked) continue;
      try {
        // 只要聲音：不建影片解碼器，省記憶體。
        opened.set(assetId, await openAsset(linked, { video: false }));
      } catch (error) {
        throw new SpeechError(`讀不到「${linked.file.name}」（${error instanceof Error ? error.message : String(error)}）：請到「專案」重新選擇這支影片。`);
      }
      signal.throwIfAborted();
    }
    const withSound = plan.audio.filter((segment) => opened.get(segment.assetId)?.hasAudio);
    const decodable = withSound.filter((segment) => opened.get(segment.assetId)?.audioSink);
    if (!opened.size) throw new SpeechError("要辨識的影片還沒連結：請先到「專案」選擇手機裡的影片。");
    if (!withSound.length) throw new SpeechError("這幾支影片沒有聲音軌，沒有東西可以辨識。");
    if (!decodable.length) {
      throw new SpeechError("這支手機的瀏覽器還不能在網頁裡處理聲音（iOS 26 起的 Safari 才支援），所以沒辦法自動字幕。更新 iOS 後再試一次。");
    }
    if (decodable.length < withSound.length) {
      const names = [...new Set(withSound.filter((segment) => !opened.get(segment.assetId)?.audioSink).map((segment) => opened.get(segment.assetId)!.name))];
      notes.push(`${names.join("、")} 的聲音格式這個瀏覽器解不開，那幾段不會有字幕。`);
    }
    if (plan.missingAudio.length) notes.push(`沒連結的聲音素材不會辨識：${plan.missingAudio.map((asset) => asset.name).join("、")}。`);

    const placements = decodable.map((segment): AudioPlacement => ({
      start: segment.start,
      end: segment.end,
      offset: segment.sourceStart - segment.start + opened.get(segment.assetId)!.startTime,
      volume: segment.volume,
    }));
    mixer = new AudioMixer(placements, async (placement, index) => pcmSource(opened.get(decodable[index]!.assetId)!, placement));
    const totalFrames = Math.round(plan.duration * OUTPUT_SAMPLE_RATE);
    const samples = new Float32Array(Math.ceil(totalFrames / 3));
    const downsampler = new SpeechDownsampler();
    let written = 0;
    for (let from = 0; from < totalFrames; from += WINDOW_FRAMES) {
      signal.throwIfAborted();
      const frames = Math.min(WINDOW_FRAMES, totalFrames - from);
      const mixed = await mixer.render(from, frames);
      // 混音器不削峰（交給輸出的限幅器）；辨識只要不爆掉的波形。
      clampInPlace(mixed);
      const out = downsampler.process(mixed);
      samples.set(out.subarray(0, samples.length - written), written);
      written += out.length;
      options.onProgress?.((from + frames) / totalFrames);
      // 每混幾秒讓畫面喘口氣（更新進度條、回應「取消」）。
      if ((from / WINDOW_FRAMES) % 5 === 4) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (rms(samples) < SILENCE_RMS) {
      throw new SpeechError("時間軸上的聲音幾乎是無聲（或這支手機解不出這段聲音），沒有東西可以辨識。");
    }
    return { samples, seconds: plan.duration, notes };
  } finally {
    await mixer?.close().catch(() => undefined);
    for (const asset of opened.values()) asset.input.dispose();
  }
}

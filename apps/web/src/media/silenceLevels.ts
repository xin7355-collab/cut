import type { ProjectView } from "@cut/project-adapter";
import { AudioMixer, OUTPUT_SAMPLE_RATE, type AudioPlacement } from "./audio";
import { openAsset, pcmSource, type OpenedAsset } from "./decode";
import type { LinkedMedia } from "./library";
import { accumulatePeaks, type SilenceLevels, type SilenceTarget, type SkipReason } from "./silence";

/** 量不到任何聲音時的說明：要讓使用者知道能做什麼。 */
export class SilenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SilenceError";
  }
}

/** 一次混 1 秒：和輸出影片、自動字幕一樣一小段一小段處理，長影片也不會整段放進記憶體。 */
const WINDOW_FRAMES = OUTPUT_SAMPLE_RATE;

/**
 * 量主畫面軌每一格的最大振幅。用和輸出影片同一套解碼＋混音（時間對應完全一致），但只開聲音解碼器、音量一律 100%。
 * 只處理第一個到最後一個要量的片段之間；記憶體只多一個「每格一個數字」的陣列（1 小時 30 fps 約 430 KB）。
 */
export async function measureSilenceLevels(
  view: ProjectView,
  media: ReadonlyMap<string, LinkedMedia>,
  targets: readonly SilenceTarget[],
  options: { signal: AbortSignal; onProgress?: (fraction: number) => void },
): Promise<SilenceLevels> {
  const { signal } = options;
  const fps = view.fps;
  const candidates = targets.filter((target) => !target.skip).map((target) => target.clip);
  if (!candidates.length) throw new SilenceError("主畫面軌沒有可以剪的片段（原因列在下面）。");

  const opened = new Map<string, OpenedAsset>();
  const unmeasured = new Map<string, SkipReason>();
  let mixer: AudioMixer | null = null;
  try {
    for (const assetId of new Set(candidates.map((clip) => clip.assetId))) {
      const linked = media.get(assetId);
      if (!linked) continue;
      try {
        opened.set(assetId, await openAsset(linked, { video: false }));
      } catch (error) {
        throw new SilenceError(`讀不到「${linked.file.name}」（${error instanceof Error ? error.message : String(error)}）：請到「專案」重新選擇這支影片。`);
      }
      signal.throwIfAborted();
    }
    const measurable = candidates.filter((clip) => {
      const asset = opened.get(clip.assetId);
      const reason: SkipReason | null = !asset ? "missing" : !asset.hasAudio ? "no-audio" : !asset.audioSink ? "undecodable" : null;
      if (reason) unmeasured.set(clip.id, reason);
      return reason === null;
    });
    if (!measurable.length) {
      const reasons = new Set(unmeasured.values());
      if (reasons.has("undecodable")) {
        throw new SilenceError("這支手機的瀏覽器還不能在網頁裡處理聲音（iOS 26 起的 Safari 才支援），所以沒辦法自動找空白。更新 iOS 後再試一次。");
      }
      if (reasons.has("missing")) throw new SilenceError("影片還沒連結：請先到「專案」選擇手機裡的影片。");
      throw new SilenceError("這幾支影片沒有聲音軌，沒有東西可以判斷哪裡沒講話。");
    }

    const placements = measurable.map((clip): AudioPlacement => ({
      start: clip.start,
      end: clip.end,
      offset: clip.sourceStart - clip.start + opened.get(clip.assetId)!.startTime,
      volume: 1,
    }));
    mixer = new AudioMixer(placements, async (placement, index) => pcmSource(opened.get(measurable[index]!.assetId)!, placement));
    const peaks = new Float32Array(Math.ceil(view.duration * fps) + 1);
    const from = Math.floor(Math.min(...measurable.map((clip) => clip.start)) * OUTPUT_SAMPLE_RATE);
    const to = Math.ceil(Math.max(...measurable.map((clip) => clip.end)) * OUTPUT_SAMPLE_RATE);
    for (let position = from, step = 0; position < to; position += WINDOW_FRAMES, step += 1) {
      signal.throwIfAborted();
      const frames = Math.min(WINDOW_FRAMES, to - position);
      accumulatePeaks(peaks, await mixer.render(position, frames), position, fps, OUTPUT_SAMPLE_RATE);
      options.onProgress?.((position + frames - from) / Math.max(1, to - from));
      // 每量幾秒讓畫面喘口氣（更新進度條、回應「取消」）。
      if (step % 5 === 4) await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return { fps, peaks, unmeasured };
  } finally {
    await mixer?.close().catch(() => undefined);
    for (const asset of opened.values()) asset.input.dispose();
  }
}

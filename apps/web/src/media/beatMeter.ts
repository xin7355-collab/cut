import type { AudioSample } from "mediabunny";
import { findBeats, OnsetMeter, type SongBeats } from "./beats";
import { openAsset } from "./decode";
import type { LinkedMedia } from "./library";
import type { TimeRange } from "./silence";

/**
 * 聽一首音樂、找出拍子（解碼的部分；規則在 beats.ts）。一小塊一小塊解、只留每 10 毫秒兩個數字，長的歌也不會整首放進記憶體。
 */

/** 每聽幾秒休息一下。 */
const REST_SECONDS = 5;
/** 片子很短時也多聽一點：聽得越久，速度算得越準。 */
const LEAST_SECONDS = 45;
/** 用到的範圍前後多聽幾秒：「跳過前奏」改一點點不用重聽。 */
const MARGIN_SECONDS = 5;

export class BeatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BeatError";
  }
}

interface Heard {
  from: number;
  to: number;
  song: SongBeats | null;
}

/** 跟著檔案走：檔案沒人用了，聽過的結果也一起清掉。 */
const heard = new WeakMap<File, Heard>();

/** 已經聽過、而且涵蓋用到的範圍的結果；null 是聽過但找不到拍子。 */
export function knownBeats(file: File | undefined, used: TimeRange): SongBeats | null | undefined {
  const entry = file && heard.get(file);
  return entry && entry.from <= used.start && entry.to >= used.end - 0.05 ? entry.song : undefined;
}

/** 聽 used 這一段（素材的秒數），回傳的拍點也是素材的秒數。找不到拍子回傳 null。 */
export async function measureBeats(linked: LinkedMedia, used: TimeRange, options: { signal: AbortSignal; onProgress?: (fraction: number) => void }): Promise<SongBeats | null> {
  const known = knownBeats(linked.file, used);
  if (known !== undefined) return known;
  const { signal } = options;
  const asset = await openAsset(linked, { video: false }).catch((error: unknown) => {
    throw new BeatError(`讀不到「${linked.file.name}」（${error instanceof Error ? error.message : String(error)}）：請到「專案」重新選擇這個音樂檔。`);
  });
  try {
    if (!asset.hasAudio) throw new BeatError(`「${linked.file.name}」沒有聲音，請換一首音樂。`);
    if (!asset.audioSink) throw new BeatError("這支手機的瀏覽器還不能在網頁裡處理聲音（iOS 26 起的 Safari 才支援），所以沒辦法找拍子。更新 iOS 後再試一次。");
    const total = linked.info.duration;
    const from = Math.max(0, used.start - MARGIN_SECONDS);
    const to = Math.min(total, Math.max(used.end + MARGIN_SECONDS, from + LEAST_SECONDS));
    let meter: OnsetMeter | null = null;
    let rate = 0;
    /** 已經餵進去幾個取樣。 */
    let position = 0;
    let rested = 0;
    for await (const sample of asset.audioSink.samples(asset.startTime + from, asset.startTime + to)) {
      let at: number;
      try {
        signal.throwIfAborted();
        at = sample.timestamp - asset.startTime - from;
        if (!meter) {
          rate = sample.sampleRate;
          meter = new OnsetMeter(rate);
        }
        const offset = Math.round(at * rate);
        // 開頭那一塊可能從更早的地方開始；中間有壞掉的地方就補空白：時間要對得上，不然後面的拍子會整個跑掉。
        if (offset > position) {
          meter.push(new Float32Array(offset - position));
          position = offset;
        }
        const fresh = monoOf(sample).subarray(Math.min(sample.numberOfFrames, position - offset));
        meter.push(fresh);
        position += fresh.length;
      } finally {
        sample.close();
      }
      if (at - rested < REST_SECONDS) continue;
      rested = at;
      options.onProgress?.(at / (to - from));
      // 讓畫面喘口氣：更新進度、回應「取消」。
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    signal.throwIfAborted();
    const found = meter ? findBeats(meter.finish()) : null;
    const song = found && { ...found, beats: found.beats.map((time) => time + from) };
    // 聽到檔案最後了就當成全部涵蓋：素材記的長度和用到的範圍可能差不到一格。
    heard.set(linked.file, { from, to: to >= total ? Infinity : to, song });
    return song;
  } finally {
    asset.input.dispose();
  }
}

function monoOf(sample: AudioSample): Float32Array {
  const [left, right] = Array.from({ length: Math.min(2, sample.numberOfChannels) }, (_, planeIndex) => {
    const data = new Float32Array(sample.numberOfFrames);
    sample.copyTo(data, { planeIndex, format: "f32-planar" });
    return data;
  });
  return right ? left!.map((value, index) => (value + right[index]!) / 2) : left!;
}

import { formatClock } from "@cut/project-adapter";
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, VideoSampleSink } from "mediabunny";
import type { AudioPlacement, PcmSource } from "./audio";
import type { LinkedMedia } from "./library";
import type { AudioSegment, Segment } from "./plan";
import { stretchedSource, stretchRange } from "./timeStretch";
import { unreadable } from "./unreadable";

/** 打開的一支素材：輸出影片與自動字幕共用（兩邊都要「照時間軸把聲音解出來」）。 */
export interface OpenedAsset {
  name: string;
  input: Input;
  startTime: number;
  videoSink: VideoSampleSink | null;
  /** 檔案裡有聲音軌（不一定解得開）：用來分辨「影片本來就沒聲音」和「這個瀏覽器處理不了聲音」。 */
  hasAudio: boolean;
  audioSink: AudioSampleSink | null;
}

export async function openAsset(linked: LinkedMedia, { video = true }: { video?: boolean } = {}): Promise<OpenedAsset> {
  const input = new Input({ source: new BlobSource(linked.file), formats: ALL_FORMATS });
  try {
    const videoTrack = video ? await input.getPrimaryVideoTrack() : null;
    const audio = await input.getPrimaryAudioTrack();
    return {
      name: linked.file.name,
      input,
      startTime: linked.info.startTime,
      videoSink: videoTrack && (await videoTrack.canDecode()) ? new VideoSampleSink(videoTrack) : null,
      hasAudio: audio !== null,
      audioSink: audio && (await audio.canDecode()) ? new AudioSampleSink(audio) : null,
    };
  } catch (error) {
    input.dispose();
    throw error;
  }
}

/** 前後多抓一點（秒）：片段頭尾的內插才有資料，解碼器本身也需要一點前導。 */
const MARGIN_SECONDS = 0.05;

/**
 * 片段在時間軸上怎麼出聲（輸出、量空白、自動字幕共用，三邊的時間才會完全一致）。
 * 變速的片段由 clipSound 先換算成「從片段開頭算起的時間軸時間」，所以時間差只有片段的位置。
 */
export function clipPlacement(segment: Segment & Pick<AudioSegment, "ducks">, startTime: number, volume: number, fade = 0): AudioPlacement {
  const offset = segment.timing ? -segment.start : segment.sourceStart - segment.start + startTime;
  return { start: segment.start, end: segment.end, offset, volume, ...(fade > 0 ? { fade } : {}), ...(segment.ducks ? { ducks: segment.ducks } : {}) };
}

/** 片段的聲音，一塊一塊解碼（不整段放進記憶體）；變速的片段先拉長或縮短（timeStretch.ts）。 */
export function clipSound(asset: OpenedAsset, segment: Segment): PcmSource {
  const sourceStart = asset.startTime + segment.sourceStart;
  const duration = segment.end - segment.start;
  const { start, offset } = clipPlacement(segment, asset.startTime, 1);
  if (!segment.timing) return located(pcmSource(asset, sourceStart - MARGIN_SECONDS, sourceStart + duration + MARGIN_SECONDS), asset.name, start, offset);
  const options = { timing: segment.timing, duration, sourceStart };
  const range = stretchRange(options);
  return located(stretchedSource(pcmSource(asset, range.from, range.to), options), asset.name, start, offset);
}

/** 解到一半失敗時，說得出是哪一支、時間軸第幾秒。 */
export function located(source: PcmSource, name: string, start: number, offset: number): PcmSource {
  let reached = start;
  return {
    async next() {
      try {
        const chunk = await source.next();
        if (chunk) reached = Math.max(start, chunk.timestamp + chunk.channels[0]!.length / chunk.sampleRate - offset);
        return chunk;
      } catch (error) {
        throw unreadable(error, name, `的聲音在時間軸 ${formatClock(reached)} 附近`, true);
      }
    },
    close: () => source.close(),
  };
}

function pcmSource(asset: OpenedAsset, from: number, to: number): PcmSource {
  const iterator = asset.audioSink!.samples(Math.max(0, from), to);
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

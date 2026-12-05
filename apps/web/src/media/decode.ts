import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, VideoSampleSink } from "mediabunny";
import type { AudioPlacement, PcmSource } from "./audio";
import type { LinkedMedia } from "./library";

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

/** 素材在時間軸上這一段的聲音，一塊一塊解碼（不整段放進記憶體）。 */
export function pcmSource(asset: OpenedAsset, placement: AudioPlacement): PcmSource {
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

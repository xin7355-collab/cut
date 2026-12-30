import type { VoiceKind } from "@cut/project-adapter";
import { voiceEffect, type VoiceEffect } from "./voiceChange";

/**
 * 預覽的變聲，跑在瀏覽器的聲音執行緒（speaker.ts 接上去的）：一次 128 個取樣，畫面再忙聲音也不會斷。
 * 收到 null 是不變聲：接上之後就一直接著，換片段時才不用拆掉重接。
 */
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

class VoiceProcessor extends AudioWorkletProcessor {
  private effect: VoiceEffect | null = null;

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<VoiceKind | null>) => {
      this.effect = data && voiceEffect(data, sampleRate);
    };
  }

  process([input]: Float32Array[][], [output]: Float32Array[][]): boolean {
    const left = output![0]!;
    const right = output![1] ?? left;
    // 播放器停住時沒有輸入：當成安靜的，裡面還沒放完的才會放完。
    const from = input?.[0];
    if (from) {
      left.set(from);
      right.set(input[1] ?? from);
    }
    this.effect?.processInPlace(left, right);
    return true;
  }
}

registerProcessor("voice-change", VoiceProcessor);

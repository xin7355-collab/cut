/**
 * 聲音混音：每個片段的聲音各自解碼、換成輸出取樣率（線性內插）、乘上音量（與淡入淡出）後加總。
 * 一次只處理一小段（例如 1 秒），每個片段只留住「這一段需要的」原始取樣，長影片也不會把整段聲音放進記憶體。
 * 混完不削峰：輸出影片時交給最後的拉平與限幅（audioChain.ts），先削掉會留下破音，後面再怎麼調小都救不回來。
 */
import { duckGain, edgeFade, type DuckWindow } from "./mastering";

export const OUTPUT_SAMPLE_RATE = 48_000;
export const OUTPUT_CHANNELS = 2;

/** 解碼後的一塊聲音：每個聲道一個 Float32Array（planar），timestamp 是素材時間（秒）。 */
export interface PcmChunk {
  timestamp: number;
  sampleRate: number;
  channels: Float32Array[];
}

export interface PcmSource {
  next(): Promise<PcmChunk | null>;
  close(): Promise<void> | void;
}

export interface AudioPlacement {
  /** 時間軸上的開始、結束（秒）。 */
  start: number;
  end: number;
  /** 時間軸時間 + offset = 素材時間（秒）：sourceStart − start，再加上素材本身的起始時間。 */
  offset: number;
  volume: number;
  /** 頭尾各淡入、淡出幾秒（背景音樂用，照 Editkin 0.15；沒有或 0 = 不淡）。 */
  fade?: number;
  /** 旁白講話的時間：這段聲音要讓開（變小聲）。 */
  ducks?: readonly DuckWindow[];
}

/** 容許的時間戳誤差（取樣數）：容器時間戳四捨五入造成的 1～2 個取樣差，不當成空隙或重疊。 */
const SLACK = 2;

/**
 * 依序解碼的聲音，留住「還用得到的那一段」原始取樣（雙聲道），用過的丟掉。
 * 位置一律是素材的絕對取樣編號（時間戳 × 取樣率）：掉一塊就補靜音、重複送就略過，後面的聲音才不會錯位。
 */
export class PcmBuffer {
  sampleRate = 0;
  /** channels[*][0] 對應的取樣編號。 */
  start = 0;
  length = 0;
  ended = false;
  channels: [Float32Array, Float32Array] = [new Float32Array(0), new Float32Array(0)];

  constructor(private readonly source: PcmSource) {}

  /** 讀到知道取樣率為止；沒有任何聲音是 false。 */
  async open(): Promise<boolean> {
    while (!this.sampleRate && !this.ended) await this.pull();
    return this.sampleRate > 0;
  }

  /** 讀到第 position 個取樣（含）為止，或沒有更多聲音。 */
  async fill(position: number): Promise<void> {
    while (!this.ended && this.start + this.length <= position) await this.pull();
  }

  discardBefore(position: number): void {
    const drop = Math.min(this.length, position - this.start);
    if (drop <= 0) return;
    for (const channel of this.channels) channel.copyWithin(0, drop, this.length);
    this.start += drop;
    this.length -= drop;
  }

  async close(): Promise<void> {
    this.ended = true;
    this.channels = [new Float32Array(0), new Float32Array(0)];
    this.length = 0;
    await this.source.close();
  }

  private async pull(): Promise<void> {
    const chunk = await this.source.next();
    if (!chunk) {
      this.ended = true;
      return;
    }
    const frames = chunk.channels[0]?.length ?? 0;
    if (!frames || chunk.sampleRate <= 0) return;
    if (!this.sampleRate) {
      this.sampleRate = chunk.sampleRate;
      this.start = Math.round(chunk.timestamp * this.sampleRate);
    }
    const left = chunk.channels[0]!;
    // 單聲道兩邊一樣；超過兩聲道只取前兩個（手機影片是單聲道或立體聲）。
    const right = chunk.channels[1] ?? left;
    const expected = this.start + this.length;
    const actual = Math.round(chunk.timestamp * this.sampleRate);
    let skip = 0;
    if (actual > expected + SLACK) this.append(new Float32Array(actual - expected), new Float32Array(actual - expected));
    else if (actual < expected - SLACK) skip = Math.min(frames, expected - actual);
    if (skip < frames) this.append(left.subarray(skip), right.subarray(skip));
  }

  private append(left: Float32Array, right: Float32Array): void {
    const needed = this.length + left.length;
    if (needed > this.channels[0].length) {
      const capacity = Math.max(needed, this.channels[0].length * 2, 4096);
      const grow = (channel: Float32Array) => {
        const grown = new Float32Array(capacity);
        grown.set(channel.subarray(0, this.length));
        return grown;
      };
      this.channels = [grow(this.channels[0]), grow(this.channels[1])];
    }
    this.channels[0].set(left, this.length);
    this.channels[1].set(right, this.length);
    this.length = needed;
  }
}

export class ClipAudio {
  private readonly buffer: PcmBuffer;

  constructor(source: PcmSource, readonly placement: AudioPlacement) {
    this.buffer = new PcmBuffer(source);
  }

  /** 輸出取樣編號（48 kHz 時間軸）範圍。 */
  get firstFrame(): number {
    return Math.round(this.placement.start * OUTPUT_SAMPLE_RATE);
  }

  get endFrame(): number {
    return Math.round(this.placement.end * OUTPUT_SAMPLE_RATE);
  }

  /** 把 [windowStart, windowStart + out[0].length) 這段輸出時間軸的聲音加進 out。 */
  async mixInto(out: Float32Array[], windowStart: number): Promise<void> {
    const windowEnd = windowStart + out[0]!.length;
    const from = Math.max(windowStart, this.firstFrame);
    const to = Math.min(windowEnd, this.endFrame);
    if (to <= from) return;
    const { buffer } = this;
    if (!(await buffer.open())) return;
    const lastPosition = this.position(to - 1);
    await buffer.fill(Math.floor(lastPosition) + 1);

    const { volume, start, end, fade = 0, ducks = [] } = this.placement;
    const [left, right] = buffer.channels;
    const outLeft = out[0]!;
    const outRight = out[1] ?? out[0]!;
    for (let frame = from; frame < to; frame += 1) {
      const position = this.position(frame) - buffer.start;
      const index = Math.floor(position);
      if (index < 0 || index >= buffer.length) continue;
      const fraction = position - index;
      const next = index + 1 < buffer.length ? index + 1 : index;
      const target = frame - windowStart;
      const time = frame / OUTPUT_SAMPLE_RATE;
      let gain = fade > 0 ? volume * edgeFade(time - start, end - start, fade, fade) : volume;
      if (ducks.length) gain *= duckGain(ducks, time);
      outLeft[target]! += (left[index]! + (left[next]! - left[index]!) * fraction) * gain;
      if (outRight !== outLeft) outRight[target]! += (right[index]! + (right[next]! - right[index]!) * fraction) * gain;
    }
    // 用過的舊取樣丟掉，只留下一段內插需要的最後一個。
    buffer.discardBefore(Math.floor(lastPosition));
  }

  close(): Promise<void> {
    return this.buffer.close();
  }

  /** 輸出取樣 → 素材取樣位置（可以有小數，給內插用）。 */
  private position(outputFrame: number): number {
    return (outputFrame / OUTPUT_SAMPLE_RATE + this.placement.offset) * this.buffer.sampleRate;
  }
}

/** 限制在 −1～1（不經過限幅器的用途，例如送去辨識字幕）：幾段大音量疊在一起時，超出的部分削掉。 */
export function clampInPlace(channels: Float32Array[]): void {
  for (const channel of channels) {
    for (let index = 0; index < channel.length; index += 1) {
      const value = channel[index]!;
      if (value > 1) channel[index] = 1;
      else if (value < -1) channel[index] = -1;
    }
  }
}

/**
 * 依時間順序把所有片段的聲音混成一段一段的輸出。片段在第一次用到時才開始解碼，用完立刻關掉，
 * 同一時間只會開著「正在出聲」的那幾段的解碼器。
 */
export class AudioMixer {
  private active: ClipAudio[] = [];
  private nextIndex = 0;
  /** 依開始時間排好的索引：呼叫端給的順序不一定照時間（例如先列畫面軌再列聲音軌）。 */
  private readonly order: number[];

  constructor(
    private readonly placements: readonly AudioPlacement[],
    private readonly open: (placement: AudioPlacement, index: number) => Promise<PcmSource | null>,
  ) {
    this.order = placements.map((_, index) => index).sort((a, b) => placements[a]!.start - placements[b]!.start);
  }

  async render(windowStart: number, frames: number): Promise<Float32Array[]> {
    const out = Array.from({ length: OUTPUT_CHANNELS }, () => new Float32Array(frames));
    const windowEnd = windowStart + frames;
    while (this.nextIndex < this.order.length && Math.round(this.placements[this.order[this.nextIndex]!]!.start * OUTPUT_SAMPLE_RATE) < windowEnd) {
      const index = this.order[this.nextIndex]!;
      const placement = this.placements[index]!;
      this.nextIndex += 1;
      const source = await this.open(placement, index);
      if (source) this.active.push(new ClipAudio(source, placement));
    }
    for (const clip of this.active) await clip.mixInto(out, windowStart);
    const finished = this.active.filter((clip) => clip.endFrame <= windowEnd);
    this.active = this.active.filter((clip) => clip.endFrame > windowEnd);
    for (const clip of finished) await clip.close();
    return out;
  }

  async close(): Promise<void> {
    const open = this.active;
    this.active = [];
    for (const clip of open) await clip.close();
  }
}

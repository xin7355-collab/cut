import { sourceOffsetAt, type ClipTiming } from "@cut/project-adapter";
import { PcmBuffer, type PcmChunk, type PcmSource } from "./audio";

/**
 * 變速片段的聲音：把原本的取樣換成「在時間軸上播出來」的取樣，之後和一般片段走同一套混音（audio.ts）。
 * - 跟著變快變慢（tape）：照素材位置重新取樣，像錄音帶快轉，快了變尖、慢了變低。
 * - 維持音高（keep）：WSOLA（波形相似疊接）——切成一小段一小段（40 毫秒）重新排列，排的時候前後挪一點點，
 *   對到波形最像的位置再接，聽起來才不會一顆一顆的。自己實作：現成的不是要另外的執行緒，就是授權不能用（docs/DECISIONS.md）。
 */

/** 一小段多長：太短低音會抖，太長快的地方聽得出重複。 */
const FRAME_SECONDS = 0.04;
/** 前後最多挪多少找最像的位置：要大於一個低音週期（男聲約 10 毫秒）。 */
const SEARCH_SECONDS = 0.01;
/** 先用每 4 點取 1 點粗找，再在附近 1 點 1 點細找：快 16 倍，結果幾乎一樣。 */
const COARSE = 4;
/** 一次輸出這麼多取樣（約 0.1 秒）。 */
const CHUNK = 4800;

export interface StretchOptions {
  timing: ClipTiming;
  /** 在時間軸上多長（秒）。 */
  duration: number;
  /** 片段用到的素材從檔案的第幾秒開始（來源的時間戳用同一個起點）。 */
  sourceStart: number;
}

/** 回傳的時間戳從 0 開始，是片段在時間軸上的時間。source 要涵蓋 stretchRange 的範圍。 */
export function stretchedSource(source: PcmSource, options: StretchOptions): PcmSource {
  const reader = options.timing.sound === "tape" ? new TapeReader(source, options) : new PitchKeeper(source, options);
  return { next: () => reader.next(), close: () => reader.close() };
}

/** 要從素材解碼的範圍（秒）：頭尾多一點，找相似波形和內插才有資料。 */
export function stretchRange(options: StretchOptions): { from: number; to: number } {
  const margin = FRAME_SECONDS + SEARCH_SECONDS;
  return { from: Math.max(0, options.sourceStart - margin), to: options.sourceStart + options.timing.source + margin };
}

abstract class Reader {
  protected readonly buffer: PcmBuffer;
  /** 已經輸出幾個取樣。 */
  protected written = 0;
  protected total = 0;

  constructor(source: PcmSource, protected readonly options: StretchOptions) {
    this.buffer = new PcmBuffer(source);
  }

  async next(): Promise<PcmChunk | null> {
    if (!(await this.buffer.open())) return null;
    const rate = this.buffer.sampleRate;
    this.total = Math.round(this.options.duration * rate);
    const count = Math.min(CHUNK, this.total - this.written);
    if (count <= 0) return null;
    const out: [Float32Array, Float32Array] = [new Float32Array(count), new Float32Array(count)];
    await this.render(out, this.written, count);
    const timestamp = this.written / rate;
    this.written += count;
    return { timestamp, sampleRate: rate, channels: out };
  }

  close(): Promise<void> {
    return this.buffer.close();
  }

  /** 時間軸第幾個取樣 → 素材第幾個取樣（可以有小數）。 */
  protected position(output: number): number {
    const rate = this.buffer.sampleRate;
    return (this.options.sourceStart + sourceOffsetAt(this.options.timing, this.options.duration, output / rate)) * rate;
  }

  protected abstract render(out: [Float32Array, Float32Array], from: number, count: number): Promise<void>;
}

class TapeReader extends Reader {
  protected async render(out: [Float32Array, Float32Array], from: number, count: number): Promise<void> {
    const { buffer } = this;
    await buffer.fill(Math.ceil(this.position(from + count)) + 1);
    let start = this.position(from);
    for (let index = 0; index < count; index += 1) {
      const end = this.position(from + index + 1);
      for (const channel of [0, 1] as const) out[channel][index] = average(buffer, channel, start, end);
      start = end;
    }
    buffer.discardBefore(Math.floor(start) - 1);
  }
}

/** 素材第 from～to 個取樣的代表值：慢的時候在兩點之間內插；快的時候把跳過的取樣平均起來，不然高音會折成刺耳的雜音。 */
function average(buffer: PcmBuffer, channel: 0 | 1, from: number, to: number): number {
  const data = buffer.channels[channel];
  const at = (position: number) => {
    const index = position - buffer.start;
    return index >= 0 && index < buffer.length ? data[index]! : 0;
  };
  const span = to - from;
  if (span <= 1) {
    const base = Math.floor(from);
    const fraction = from - base;
    return at(base) + (at(base + 1) - at(base)) * fraction;
  }
  let sum = 0;
  const first = Math.floor(from);
  const last = Math.ceil(to);
  for (let position = first; position < last; position += 1) {
    const weight = Math.min(to, position + 1) - Math.max(from, position);
    if (weight > 0) sum += at(position) * weight;
  }
  return sum / span;
}

class PitchKeeper extends Reader {
  private hop = 0;
  private window = new Float32Array(0);
  private search = 0;
  /** 已經疊好、還沒輸出的取樣：前半段已經完整，後半段等下一小段疊上來。 */
  private tail: [Float32Array, Float32Array] = [new Float32Array(0), new Float32Array(0)];
  /** 下一小段是第幾段（從 −1 開始：它的後半段蓋住開頭，第一個取樣才不會從 0 淡進來）。 */
  private index = -1;
  /** 上一小段從素材的哪裡取的。 */
  private previous: number | null = null;
  /** ready 裡還有多少取樣可以拿。 */
  private ready: [Float32Array, Float32Array] = [new Float32Array(0), new Float32Array(0)];
  private readyFrom = 0;

  protected async render(out: [Float32Array, Float32Array], _from: number, count: number): Promise<void> {
    if (!this.hop) this.prepare();
    let filled = 0;
    while (filled < count) {
      if (this.readyFrom >= this.ready[0].length) await this.step();
      const take = Math.min(count - filled, this.ready[0].length - this.readyFrom);
      for (const channel of [0, 1] as const) out[channel].set(this.ready[channel].subarray(this.readyFrom, this.readyFrom + take), filled);
      this.readyFrom += take;
      filled += take;
    }
  }

  private prepare(): void {
    const rate = this.buffer.sampleRate;
    this.hop = Math.round((FRAME_SECONDS * rate) / 2);
    const size = this.hop * 2;
    // 週期性的 Hann 窗：重疊一半時兩段加起來剛好是 1，音量不會忽大忽小。
    this.window = Float32Array.from({ length: size }, (_, index) => 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / size));
    this.search = Math.round(SEARCH_SECONDS * rate);
    this.tail = [new Float32Array(this.hop), new Float32Array(this.hop)];
  }

  /** 疊上下一小段，做好 hop 個取樣放進 ready。 */
  private async step(): Promise<void> {
    const { buffer, hop } = this;
    const size = hop * 2;
    // 這一小段的中心在時間軸的哪裡，就取素材對應位置附近的聲音。
    const center = Math.min(this.total, Math.max(0, (this.index + 1) * hop));
    const target = Math.round(this.position(center)) - hop;
    await buffer.fill(target + this.search + size);
    const natural = this.previous === null ? null : this.previous + hop;
    const chosen = natural === null ? target : this.bestMatch(natural, target);
    const ready: [Float32Array, Float32Array] = [new Float32Array(hop), new Float32Array(hop)];
    const tail: [Float32Array, Float32Array] = [new Float32Array(hop), new Float32Array(hop)];
    for (const channel of [0, 1] as const) {
      const data = buffer.channels[channel];
      const base = chosen - buffer.start;
      for (let index = 0; index < hop; index += 1) {
        const first = base + index;
        const second = first + hop;
        const early = first >= 0 && first < buffer.length ? data[first]! : 0;
        const late = second >= 0 && second < buffer.length ? data[second]! : 0;
        ready[channel][index] = this.tail[channel][index]! + early * this.window[index]!;
        tail[channel][index] = late * this.window[index + hop]!;
      }
    }
    // 第 −1 小段的前半段在片段開頭之前，丟掉。
    const before = this.index < 0;
    this.ready = before ? [new Float32Array(0), new Float32Array(0)] : ready;
    this.readyFrom = 0;
    this.tail = tail;
    this.previous = chosen;
    this.index += 1;
    // 下一小段最早會用到：自然接下去的位置，和下一個目標往前找的範圍。
    const nextCenter = Math.min(this.total, Math.max(0, (this.index + 1) * hop));
    buffer.discardBefore(Math.min(chosen + hop, Math.round(this.position(nextCenter)) - hop - this.search) - 1);
    if (before) await this.step();
  }

  /**
   * 目標位置前後 search 個取樣裡，找和「上一小段自然接下去」最像的位置（正規化的相關係數）。
   * 原速（或很接近）時自然接下去的位置就在範圍裡、而且完全一樣，聲音就會原封不動。
   */
  private bestMatch(natural: number, target: number): number {
    if (Math.abs(natural - target) <= 1) return natural;
    let best = target;
    let bestScore = -Infinity;
    for (let offset = -this.search; offset <= this.search; offset += COARSE) {
      const score = this.similarity(natural, target + offset, COARSE);
      if (score > bestScore) [best, bestScore] = [target + offset, score];
    }
    const coarse = best;
    bestScore = -Infinity;
    for (let candidate = coarse - COARSE + 1; candidate < coarse + COARSE; candidate += 1) {
      const score = this.similarity(natural, candidate, 1);
      if (score > bestScore) [best, bestScore] = [candidate, score];
    }
    return best;
  }

  private similarity(natural: number, candidate: number, step: number): number {
    const { buffer, hop } = this;
    const [left, right] = buffer.channels;
    const a = natural - buffer.start;
    const b = candidate - buffer.start;
    let product = 0;
    let energy = 1e-9;
    for (let index = 0; index < hop; index += step) {
      const i = a + index;
      const j = b + index;
      if (i < 0 || j < 0 || i >= buffer.length || j >= buffer.length) continue;
      const wanted = left[i]! + right[i]!;
      const found = left[j]! + right[j]!;
      product += wanted * found;
      energy += found * found;
    }
    return product / Math.sqrt(energy);
  }
}

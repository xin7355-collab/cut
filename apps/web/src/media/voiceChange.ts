import type { VoiceKind } from "@cut/project-adapter";
import type { DelayedProcessor } from "./audioChain";
import { fft } from "./fft";

/**
 * 變聲：低沉、可愛（變高）、電話、機器人。預覽（voiceWorklet.ts）和輸出（exportAudio.ts）用同一份，聽到的就是輸出的。
 * 一個一個取樣算，不管一次給幾個結果都一樣；輸出比輸入晚 latency 個取樣。自己寫的原因見 docs/DECISIONS.md。
 */
export interface VoiceEffect extends DelayedProcessor {
  /** 直接改這兩個聲道。 */
  processInPlace(left: Float32Array, right: Float32Array): void;
}

/** 低沉、可愛：音高變成幾倍。再低一點、再高一點，實測語音辨識就開始聽錯字。 */
const PITCH = { deep: 0.78, cute: 1.4 } as const;

export function voiceEffect(kind: VoiceKind, sampleRate: number): VoiceEffect {
  if (kind === "phone") return new Phone(sampleRate);
  return kind === "robot" ? new Robot(sampleRate) : new PitchShift(PITCH[kind], sampleRate);
}

abstract class Effect implements VoiceEffect {
  abstract readonly latency: number;
  abstract processInPlace(left: Float32Array, right: Float32Array): void;

  process(input: readonly Float32Array[]): Float32Array[] {
    const left = input[0]!.slice();
    const right = (input[1] ?? input[0]!).slice();
    this.processInPlace(left, right);
    return [left, right];
  }
}

/** 2 的次方：用位元運算繞圈，不用每次取餘數。 */
const roundUp = (size: number) => 2 ** Math.ceil(Math.log2(size));

/** 一小段多長（秒）：兩段各疊一半。 */
const HOP_SECONDS = 0.02;
/** 前後最多挪多少找最像的位置：要大於一個低音週期（男聲約 10 毫秒）。 */
const SEARCH_SECONDS = 0.01;
/** 先每 4 點取 1 點粗找，再在附近一點一點細找。 */
const COARSE = 4;

/**
 * 變高、變低，長度不變：聲音切成一小段一小段，每一段照 ratio 倍的速度讀（音高就變了），
 * 段和段之間挪到波形最像的地方接（和 timeStretch.ts 一樣的道理），才不會一顆一顆的。
 */
class PitchShift extends Effect {
  readonly latency: number;
  private readonly hop: number;
  private readonly search: number;
  private readonly mask: number;
  private readonly data: readonly [Float32Array, Float32Array];
  private readonly rise: Float32Array;
  private written = 0;
  /** 現在輸出的是第幾個取樣（輸入的編號，開頭是負的）。 */
  private position: number;
  /** 現在這一段、上一段的中心在輸出的哪裡（相差 hop），和各自從輸入的哪裡讀。 */
  private center: number;
  private current: number;
  private previous: number;

  constructor(private readonly ratio: number, sampleRate: number) {
    super();
    this.hop = Math.round(HOP_SECONDS * sampleRate);
    this.search = Math.round(SEARCH_SECONDS * sampleRate);
    // 找相似時最遠會看到中心後面 search；讀的時候中心後面最遠是 hop × ratio。內插再多看兩點。
    this.latency = this.search + Math.ceil(Math.max(1, ratio) * this.hop) + 4;
    const size = roundUp(this.latency + 2 * (Math.ceil(Math.max(1, ratio) * this.hop) + this.search) + 4);
    this.mask = size - 1;
    this.data = [new Float32Array(size), new Float32Array(size)];
    // 上一段淡出、這一段淡入，兩個加起來永遠是 1。
    this.rise = Float32Array.from({ length: this.hop }, (_, index) => 0.5 - 0.5 * Math.cos((Math.PI * index) / this.hop));
    this.position = -this.latency;
    this.center = this.current = this.previous = this.position;
  }

  processInPlace(left: Float32Array, right: Float32Array): void {
    const { data, mask, hop, ratio, rise } = this;
    for (let index = 0; index < left.length; index += 1) {
      const slot = this.written & mask;
      data[0][slot] = left[index]!;
      data[1][slot] = right[index]!;
      this.written += 1;
      if (this.position >= this.center) this.next();
      const into = this.position - (this.center - hop);
      const fade = rise[into]!;
      const older = this.previous + ratio * into;
      const newer = this.current + ratio * (into - hop);
      left[index] = between(data[0], mask, older) * (1 - fade) + between(data[0], mask, newer) * fade;
      right[index] = between(data[1], mask, older) * (1 - fade) + between(data[1], mask, newer) * fade;
      this.position += 1;
    }
  }

  private next(): void {
    this.previous = this.current;
    this.center += this.hop;
    this.current = this.closest(this.previous + this.ratio * this.hop, this.center);
  }

  /** target 前後 search 個取樣裡，和「上一段自然接下去」（natural）最像的位置。 */
  private closest(natural: number, target: number): number {
    let [best, most] = [target, -Infinity];
    for (let offset = -this.search; offset <= this.search; offset += COARSE) {
      const score = this.likeness(natural, target + offset, COARSE);
      if (score > most) [best, most] = [target + offset, score];
    }
    const near = best;
    most = -Infinity;
    for (let candidate = near - COARSE + 1; candidate < near + COARSE; candidate += 1) {
      const score = this.likeness(natural, candidate, 1);
      if (score > most) [best, most] = [candidate, score];
    }
    return best;
  }

  /** 交疊的那半段有多像（正規化的相關係數）。 */
  private likeness(natural: number, candidate: number, step: number): number {
    const { mask, hop, ratio } = this;
    const [left, right] = this.data;
    let product = 0;
    let energy = 1e-9;
    for (let back = hop; back > 0; back -= step) {
      const reach = ratio * back;
      const a = Math.round(natural - reach) & mask;
      const b = Math.round(candidate - reach) & mask;
      const wanted = left[a]! + right[a]!;
      const found = left[b]! + right[b]!;
      product += wanted * found;
      energy += found * found;
    }
    return product / Math.sqrt(energy);
  }
}

/** 兩個取樣中間的值：看前後四點（Hermite）。只看兩點的話，高音會悶掉。 */
function between(data: Float32Array, mask: number, position: number): number {
  const base = Math.floor(position);
  const t = position - base;
  const a = data[(base - 1) & mask]!;
  const b = data[base & mask]!;
  const c = data[(base + 1) & mask]!;
  const d = data[(base + 2) & mask]!;
  const slope = 0.5 * (c - a);
  const bend = a - 2.5 * b + 2 * c - 0.5 * d;
  const twist = 0.5 * (d - a) + 1.5 * (b - c);
  return ((twist * t + bend) * t + slope) * t + b;
}

/** 機器人的音高（Hz）：每秒 100 個脈衝，像低沉的合成語音。 */
const ROBOT_PITCH = 100;
/** 一次至少看多長（秒），往上取到 2 的次方：要接近兩個脈衝的間隔，太長的話字會糊在一起。 */
const ROBOT_WINDOW_SECONDS = 0.018;
/**
 * 一個脈衝從低音到高音攤開幾秒，攤到幾 Hz 為止（人聲大聲的都在這以下）。
 * 全部擠在同一刻的話，瞬間會比原本大聲 7 dB，預覽會爆音；攤開之後差 2 dB 以內，一樣聽得懂。
 */
const ROBOT_SPREAD = { seconds: 0.008, top: 4000 } as const;
/** 變完平均小聲 3.5 dB，補回來。 */
const ROBOT_GAIN = 1.5;

/**
 * 機器人：每 1/100 秒看一次「每個頻率多大聲」，照固定的先後疊成一個脈衝。
 * 字是由「每個頻率多大聲」決定的，所以聽得懂；音高固定成一條直線，就像機器人。
 */
class Robot extends Effect {
  readonly latency: number;
  private readonly hop: number;
  private readonly mask: number;
  private readonly data: Float32Array;
  private readonly out: Float32Array;
  private readonly window: Float32Array;
  private readonly re: Float32Array;
  private readonly im: Float32Array;
  /** 每個頻率轉多少角度才會錯開（低音先、高音後）。 */
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  private written = 0;
  private due: number;

  constructor(sampleRate: number) {
    super();
    const size = roundUp(ROBOT_WINDOW_SECONDS * sampleRate);
    this.latency = this.due = size;
    this.hop = Math.round(sampleRate / ROBOT_PITCH);
    this.mask = 2 * size - 1;
    this.data = new Float32Array(2 * size);
    this.out = new Float32Array(2 * size);
    this.window = Float32Array.from({ length: size }, (_, index) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (index + 0.5)) / size));
    this.re = new Float32Array(size);
    this.im = new Float32Array(size);
    this.cos = new Float32Array(size).fill(1);
    this.sin = new Float32Array(size);
    for (let bin = 1; bin < size / 2; bin += 1) {
      const angle = spreadAngle((bin * sampleRate) / size);
      this.cos[bin] = this.cos[size - bin] = Math.cos(angle);
      this.sin[bin] = Math.sin(angle);
      this.sin[size - bin] = -this.sin[bin]!;
    }
  }

  processInPlace(left: Float32Array, right: Float32Array): void {
    const { data, out, mask, latency } = this;
    for (let index = 0; index < left.length; index += 1) {
      data[this.written & mask] = (left[index]! + right[index]!) / 2;
      this.written += 1;
      if (this.written === this.due) {
        this.pulse(this.written - latency);
        this.due += this.hop;
      }
      const slot = (this.written - 1 - latency) & mask;
      left[index] = right[index] = out[slot]! * ROBOT_GAIN;
      out[slot] = 0;
    }
  }

  private pulse(from: number): void {
    const { data, out, mask, window, re, im, cos, sin } = this;
    const size = window.length;
    for (let index = 0; index < size; index += 1) re[index] = data[(from + index) & mask]! * window[index]!;
    im.fill(0);
    fft(re, im);
    for (let index = 0; index < size; index += 1) {
      const level = Math.hypot(re[index]!, im[index]!) / size;
      re[index] = level * cos[index]!;
      im[index] = level * sin[index]!;
    }
    // 角度左右相反、大小左右一樣：再轉一次就是轉回來。中心在第 0 個，挪到正中間。
    fft(re, im);
    for (let index = 0; index < size; index += 1) out[(from + index) & mask]! += re[(index + size / 2) % size]! * window[index]!;
  }
}

/** 這個頻率要晚多少（和正中間比：低音早 seconds 的一半，高音晚一半）換成角度：把「晚多少」從 0 Hz 加到這裡。 */
function spreadAngle(frequency: number): number {
  const { seconds, top } = ROBOT_SPREAD;
  const inside = Math.min(frequency, top);
  return 2 * Math.PI * seconds * (inside ** 2 / (2 * top) - inside / 2 + (frequency - inside) / 2);
}

/** 電話聽得到的聲音：300～3400 Hz（傳統電話線的頻寬）。 */
const PHONE_BAND = { low: 300, high: 3400 } as const;
/** 四階 Butterworth 拆成兩級，各自的 Q。 */
const BUTTERWORTH = [0.5412, 1.3066] as const;
/** 大聲的地方壓扁一點，像小喇叭。 */
const PHONE_DRIVE = 3;
/** 低音拿掉後平均小聲 4 dB，補回來。 */
const PHONE_GAIN = 1.6;

class Phone extends Effect {
  readonly latency = 0;
  private readonly filters: readonly Biquad[];

  constructor(sampleRate: number) {
    super();
    this.filters = BUTTERWORTH.flatMap((q) => [new Biquad("high", PHONE_BAND.low, q, sampleRate), new Biquad("low", PHONE_BAND.high, q, sampleRate)]);
  }

  processInPlace(left: Float32Array, right: Float32Array): void {
    for (let index = 0; index < left.length; index += 1) {
      let value = (left[index]! + right[index]!) / 2;
      for (const filter of this.filters) value = filter.run(value);
      left[index] = right[index] = (Math.tanh(value * PHONE_DRIVE) / PHONE_DRIVE) * PHONE_GAIN;
    }
  }
}

/** 二階的高通、低通（公式照 W3C 收錄的 Audio EQ Cookbook）。 */
class Biquad {
  private readonly b0: number;
  private readonly b1: number;
  private readonly a1: number;
  private readonly a2: number;
  private x = 0;
  private y = 0;

  constructor(kind: "low" | "high", frequency: number, q: number, sampleRate: number) {
    const turn = (2 * Math.PI * frequency) / sampleRate;
    const alpha = Math.sin(turn) / (2 * q);
    const cos = Math.cos(turn);
    const scale = 1 / (1 + alpha);
    this.b0 = ((kind === "low" ? 1 - cos : 1 + cos) / 2) * scale;
    this.b1 = (kind === "low" ? 2 : -2) * this.b0;
    this.a1 = -2 * cos * scale;
    this.a2 = (1 - alpha) * scale;
  }

  run(value: number): number {
    const out = this.b0 * value + this.x;
    this.x = this.b1 * value - this.a1 * out + this.y;
    this.y = this.b0 * value - this.a2 * out;
    return out;
  }
}

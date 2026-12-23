/**
 * 輸出影片時的聲音後製（純計算，Node 可測，不碰瀏覽器 API）。
 *
 * 照 Editkin 0.15 輸出的聲音鏈自己實作（GPL 原始碼只拿來對照數值與做法，程式是自己寫的）：
 * 1. 背景音樂（素材 role 是 background-music）每段頭尾各淡入淡出 min(1.2 秒, 片段長 ÷ 5)，再乘音量（render/ffmpeg.ts 的 afade）。
 * 2. 有人聲的專案，背景音樂會被人聲「壓低」（FFmpeg sidechaincompress，threshold 0.025、ratio 8、attack 25 ms、release 360 ms）。
 * 3. 整支調到同樣響度：−18 LUFS、響度範圍 11 LU、真實峰值 −3 dBTP（render/ffmpegMedia.ts 的 loudnorm）。
 *
 * FFmpeg 的 loudnorm 是邊播邊算（往後看 3 秒）；手機上先把整支的聲音量過一遍再輸出，看得到全片，
 * 做法是同一個概念：整體拉到目標響度；和整體差超過 ±5.5 LU 的段落往中間拉；停頓、環境聲不跟著放大。
 * 另外補了 loudnorm 會出錯的情況：短短一下很大聲（拍手、一小段音樂）不會讓整段講話被當成「停頓」一起壓小（見 levelingGains）。
 */

/** 所有計算都以 48 kHz 進行（輸出混音的取樣率）：K 加權濾波器的係數只對 48 kHz 成立。 */
export const MASTER_SAMPLE_RATE = 48_000;
/** 100 毫秒一小塊：BS.1770 的 400 毫秒量測區塊每 100 毫秒前進一格，3 秒短期響度 = 30 小塊。 */
export const LOUDNESS_BLOCK = MASTER_SAMPLE_RATE / 10;

/** Editkin 0.15 輸出整支影片時的響度設定（loudnorm=I=-18:LRA=11:TP=-3）。 */
export const EDITKIN_LOUDNESS = { target: -18, range: 11, truePeak: -3 } as const;
/** 選「原音」時只防爆音：真實峰值壓在 −1 dBTP（AAC 編碼後峰值還會多一點點，留 1 dB 給它）。 */
export const PLAIN_TRUE_PEAK = -1;
/** 拉平時最多放大或縮小多少 dB：避免幾乎沒聲音的影片（只有環境聲）被放大成一片噪音之外，數值也不會失控。 */
export const MAX_LEVELING_DB = 30;

export function dbToGain(db: number): number {
  return 10 ** (db / 20);
}

// ───────────── 淡入淡出 ─────────────

/** Editkin 0.15：背景音樂每段的淡入、淡出秒數。 */
export function musicFadeSeconds(clipDuration: number): number {
  return Math.max(0, Math.min(1.2, clipDuration / 5));
}

/**
 * 一段長 length 秒的東西，在第 position 秒的音量倍數：開頭 fadeIn 秒從 0 線性升到 1、結尾 fadeOut 秒線性降到 0
 * （FFmpeg afade 預設的直線，背景音樂與整支影片的淡入淡出共用）。fade 是 0 表示那一頭不淡。
 */
export function edgeFade(position: number, length: number, fadeIn: number, fadeOut: number): number {
  let gain = 1;
  if (fadeIn > 0) gain *= Math.min(1, Math.max(0, position / fadeIn));
  if (fadeOut > 0) gain *= Math.min(1, Math.max(0, (length - position) / fadeOut));
  return gain;
}

/** 旁白講話的一段時間：影片本身的聲音剩 level 倍。 */
export interface DuckWindow {
  start: number;
  end: number;
  level: number;
}

/** 講話前多久開始慢慢變小、講完後多久慢慢回來：直接切換會聽到「啵」一聲，也很突兀。 */
const DUCK_IN_SECONDS = 0.25;
const DUCK_OUT_SECONDS = 0.4;

/** 影片本身的聲音在這一刻的倍數；好幾段旁白靠在一起時取最小聲的。 */
export function duckGain(windows: readonly DuckWindow[], time: number): number {
  let gain = 1;
  for (const { start, end, level } of windows) {
    const away = time < start ? (start - time) / DUCK_IN_SECONDS : time > end ? (time - end) / DUCK_OUT_SECONDS : 0;
    if (away < 1) gain = Math.min(gain, level + (1 - level) * away);
  }
  return gain;
}

/** 整支影片開頭結尾的淡入淡出：太短的影片每一頭最多佔一半，淡入淡出不會互相蓋掉。 */
export function programFade(duration: number, seconds: number): { fadeIn: number; fadeOut: number } {
  const each = Math.max(0, Math.min(seconds, duration / 2));
  return { fadeIn: each, fadeOut: each };
}

// ───────────── 響度量測（ITU-R BS.1770-4）─────────────

/** K 加權（48 kHz）：第一級高頻架、第二級 RLB 高通，係數照 BS.1770 附錄。 */
const SHELF = { b0: 1.53512485958697, b1: -2.69169618940638, b2: 1.19839281085285, a1: -1.69065929318241, a2: 0.73248077421585 };
const HIGHPASS = { b0: 1, b1: -2, b2: 1, a1: -1.99004745483398, a2: 0.99007225036621 };

export function loudnessOf(energy: number): number {
  return energy > 0 ? -0.691 + 10 * Math.log10(energy) : Number.NEGATIVE_INFINITY;
}

function energyOf(loudness: number): number {
  return 10 ** ((loudness + 0.691) / 10);
}

/** −70 LUFS：比這小的區塊當作沒聲音，不算進整體響度。 */
const ABSOLUTE_GATE = energyOf(-70);

/**
 * 邊收聲音邊算每 100 毫秒的 K 加權能量（各聲道均方值相加）。只留每塊一個數字：1 小時約 36,000 個，記憶體很小。
 * 單聲道輸入當成兩個聲道一樣（輸出時就是這樣放的）。
 */
export class LoudnessMeter {
  /** 每個聲道兩級濾波器的狀態（轉置直接型 II，各兩個）。 */
  private readonly state: Float64Array;
  private blocks = new Float64Array(1024);
  private count = 0;
  private sum = 0;
  private filled = 0;

  constructor(private readonly channels = 2) {
    this.state = new Float64Array(channels * 4);
  }

  push(input: readonly Float32Array[]): void {
    const frames = input[0]?.length ?? 0;
    let offset = 0;
    while (offset < frames) {
      const take = Math.min(frames - offset, LOUDNESS_BLOCK - this.filled);
      for (let channel = 0; channel < this.channels; channel += 1) this.sum += this.weighted(input[channel] ?? input[0]!, offset, take, channel);
      offset += take;
      this.filled += take;
      if (this.filled === LOUDNESS_BLOCK) {
        if (this.count === this.blocks.length) {
          const grown = new Float64Array(this.blocks.length * 2);
          grown.set(this.blocks);
          this.blocks = grown;
        }
        this.blocks[this.count] = this.sum / LOUDNESS_BLOCK;
        this.count += 1;
        this.sum = 0;
        this.filled = 0;
      }
    }
  }

  /** 收完的每 100 毫秒能量（最後不滿 100 毫秒的零頭不算，和 BS.1770 只用完整區塊一致）。 */
  energies(): Float64Array {
    return this.blocks.slice(0, this.count);
  }

  private weighted(data: Float32Array, offset: number, frames: number, channel: number): number {
    const at = channel * 4;
    let z1 = this.state[at]!;
    let z2 = this.state[at + 1]!;
    let w1 = this.state[at + 2]!;
    let w2 = this.state[at + 3]!;
    let energy = 0;
    for (let index = offset; index < offset + frames; index += 1) {
      const x = data[index]!;
      const shelf = SHELF.b0 * x + z1;
      z1 = SHELF.b1 * x - SHELF.a1 * shelf + z2;
      z2 = SHELF.b2 * x - SHELF.a2 * shelf;
      const y = HIGHPASS.b0 * shelf + w1;
      w1 = HIGHPASS.b1 * shelf - HIGHPASS.a1 * y + w2;
      w2 = HIGHPASS.b2 * shelf - HIGHPASS.a2 * y;
      energy += y * y;
    }
    // 數值極小時歸零：濾波器的尾巴拖在非正規浮點數裡會讓迴圈慢上百倍。
    this.state[at] = Math.abs(z1) < 1e-30 ? 0 : z1;
    this.state[at + 1] = Math.abs(z2) < 1e-30 ? 0 : z2;
    this.state[at + 2] = Math.abs(w1) < 1e-30 ? 0 : w1;
    this.state[at + 3] = Math.abs(w2) < 1e-30 ? 0 : w2;
    return energy;
  }
}

/**
 * 由每 100 毫秒能量算整體響度（LUFS）：400 毫秒區塊、−70 LUFS 絕對門檻、−10 LU 相對門檻（BS.1770-4）。
 * 全片安靜或短於 400 毫秒時是 −Infinity。檢查輸出結果用（拉平本身用 levelingGains 裡比較不怕「突然大聲」的算法）。
 */
export function programLoudness(energies: ArrayLike<number>): number {
  const blocks: number[] = [];
  for (let start = 0; start + 4 <= energies.length; start += 1) {
    const energy = (energies[start]! + energies[start + 1]! + energies[start + 2]! + energies[start + 3]!) / 4;
    if (energy > ABSOLUTE_GATE) blocks.push(energy);
  }
  if (!blocks.length) return Number.NEGATIVE_INFINITY;
  const relative = (blocks.reduce((total, value) => total + value, 0) / blocks.length) * 0.1;
  const kept = blocks.filter((value) => value > relative);
  return loudnessOf(kept.reduce((total, value) => total + value, 0) / kept.length);
}

// ───────────── 拉平 ─────────────

/** 短期響度用 3 秒（30 小塊），以那一小塊為中心。 */
const SHORT_TERM_BLOCKS = 30;
/** 增益變化用高斯平滑（σ = 3.5 小塊、21 點，和 loudnorm 的平滑一樣寬）：不會一頓一頓地忽大忽小。 */
const SMOOTHING = (() => {
  const weights = Array.from({ length: 21 }, (_, index) => Math.exp(-((index - 10) ** 2) / (2 * 3.5 ** 2)));
  const total = weights.reduce((sum, value) => sum + value, 0);
  return weights.map((value) => value / total);
})();
/**
 * 判斷「有內容」時，依時間長短算的門檻不低於 −45 LUFS：手機錄到的室內環境聲大約 −65～−50，
 * 講話大約 −35～−20。比 −45 小又比整體能量門檻小的，當作環境聲。
 */
const NOISE_FLOOR = -45;
/** 「突然很大聲」：比前後 1.5 秒內有內容的區塊的中位數大 8 LU 以上（講話本身的起伏很少超過 +6）。 */
const BURST_RADIUS = 15;
const BURST_LU = 8;

export interface LevelingOptions {
  /** 目標整體響度（LUFS）。 */
  target: number;
  /** 容許的響度範圍（LU）：短期響度和整體差在 ±range/2 以內的段落只做整體的固定增益。 */
  range: number;
}

function mean(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function median(values: number[]): number {
  values.sort((a, b) => a - b);
  const middle = values.length >> 1;
  return values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2;
}

/**
 * 哪些 400 毫秒區塊算「有內容」（講話、音樂），哪些算停頓、環境聲：回傳能量門檻，全片安靜時回傳 null。
 * BS.1770 的相對門檻（能量平均 −10 LU）會被短短一下的大聲拉高：小聲講話 5 秒＋拍手 0.3 秒，拍手的能量就佔了大半，
 * 講話全部低於門檻、被當成停頓。所以另外用「依時間長短」的平均（dB 平均，兩段式先排除停頓）再 −10 LU，兩個取比較寬的；
 * 但依時間算的門檻不低於 NOISE_FLOOR，不然大部分是環境聲的影片會把環境聲當成內容放大。
 */
function contentGate(blockEnergies: Float64Array): number | null {
  const loudness: number[] = [];
  let energy = 0;
  for (const value of blockEnergies) {
    if (value <= ABSOLUTE_GATE) continue;
    loudness.push(loudnessOf(value));
    energy += value;
  }
  if (!loudness.length) return null;
  const byEnergy = (energy / loudness.length) * 0.1;
  const first = mean(loudness);
  const typical = mean(loudness.filter((value) => value > first - 10));
  const byDuration = energyOf(Math.max(typical - 10, NOISE_FLOOR));
  return Math.max(ABSOLUTE_GATE, Math.min(byEnergy, byDuration));
}

/**
 * 拉平用的區塊能量：沒內容的區塊是 0（不算），突然很大聲的區塊壓到「附近中位數 + 8 LU」。
 * 只影響「算增益」用的數字，不改聲音本身：短短一下的大聲交給限幅器，不會讓前後 1.5 秒的講話跟著被壓小。
 * 持續 1.5 秒以上的大聲（一段音樂）在中位數裡佔多數，不算突然，照一般規則處理。
 */
function cappedContent(blockEnergies: Float64Array, gate: number): Float64Array {
  const content = Array.from(blockEnergies, (value) => (value > gate ? loudnessOf(value) : null));
  const capped = new Float64Array(blockEnergies.length);
  const nearby: number[] = [];
  for (let block = 0; block < blockEnergies.length; block += 1) {
    const own = content[block];
    if (own === null || own === undefined) continue;
    nearby.length = 0;
    for (let other = Math.max(0, block - BURST_RADIUS); other <= Math.min(blockEnergies.length - 1, block + BURST_RADIUS); other += 1) {
      const value = content[other];
      if (value !== null && value !== undefined) nearby.push(value);
    }
    capped[block] = Math.min(blockEnergies[block]!, energyOf(median(nearby) + BURST_LU));
  }
  return capped;
}

/**
 * 每 100 毫秒一個的增益倍數（輸出時在塊與塊的中心之間內插）。全片安靜（量不到）時回傳 null：不調整。
 * 規則（loudnorm 的動態模式，改成看得到全片）：
 * - 短期響度和整體差在 ±range/2 以內：增益 = 目標 − 整體（整支一樣的固定增益，保留原本的起伏）；
 * - 超出範圍：拉回到「目標 ± range/2」的邊上（太大聲的壓、太小聲的抬）；
 * - 停頓、環境聲（3 秒內沒有「有內容」的區塊）：沿用前一段的增益，不把安靜的地方放大成噪音。
 * 和 loudnorm 不同的地方：
 * - 短期響度只用 3 秒內有內容的區塊算。loudnorm 連停頓一起平均，講話接停頓的交界會被當成「變小聲」而一路放大，
 *   停頓沿用的就是放大過頭的增益（實測多 6 dB）；這裡停頓沿用的是講話時的增益。
 * - 「有內容」的門檻與「突然很大聲」的處理見 contentGate、cappedContent：一下子的大聲不會把整段講話拖下去。
 */
export function levelingGains(energies: ArrayLike<number>, options: LevelingOptions = EDITKIN_LOUDNESS): Float32Array | null {
  const count = energies.length;
  // 第 j 個 400 毫秒區塊涵蓋第 j～j+3 個 100 毫秒。
  const blocks = Math.max(0, count - 3);
  const blockEnergies = new Float64Array(blocks);
  for (let block = 0; block < blocks; block += 1) {
    blockEnergies[block] = (energies[block]! + energies[block + 1]! + energies[block + 2]! + energies[block + 3]!) / 4;
  }
  const gate = contentGate(blockEnergies);
  if (gate === null) return null;
  const capped = cappedContent(blockEnergies, gate);
  // 累計和：算任一段範圍的平均只要 O(1)。
  const sums = new Float64Array(blocks + 1);
  const kept = new Float64Array(blocks + 1);
  for (let block = 0; block < blocks; block += 1) {
    sums[block + 1] = sums[block]! + capped[block]!;
    kept[block + 1] = kept[block]! + (capped[block]! > 0 ? 1 : 0);
  }
  const integrated = loudnessOf(sums[blocks]! / kept[blocks]!);
  const half = SHORT_TERM_BLOCKS / 2;
  const limit = options.range / 2;
  const decibels = new Float64Array(count);
  let previous = options.target - integrated;
  for (let index = 0; index < count; index += 1) {
    // 以這 100 毫秒為中心的 3 秒裡，完整落在裡面的 400 毫秒區塊。
    const from = Math.min(blocks, Math.max(0, index - half));
    const to = Math.min(blocks, Math.max(0, index + half - 3));
    const loudBlocks = kept[to]! - kept[from]!;
    if (loudBlocks > 0) {
      const shortTerm = loudnessOf((sums[to]! - sums[from]!) / loudBlocks);
      const deviation = Math.min(limit, Math.max(-limit, shortTerm - integrated));
      previous = options.target - shortTerm + deviation;
    }
    decibels[index] = Math.min(MAX_LEVELING_DB, Math.max(-MAX_LEVELING_DB, previous));
  }
  const gains = new Float32Array(count);
  const offset = (SMOOTHING.length - 1) / 2;
  for (let index = 0; index < count; index += 1) {
    let total = 0;
    for (let tap = 0; tap < SMOOTHING.length; tap += 1) {
      const at = Math.min(count - 1, Math.max(0, index + tap - offset));
      total += SMOOTHING[tap]! * dbToGain(decibels[at]!);
    }
    gains[index] = total;
  }
  return gains;
}

/** 依時間套用拉平的增益：每 100 毫秒一個值，在塊的中心之間線性內插，增益平順地變。 */
export class GainCurve {
  constructor(readonly gains: Float32Array) {}

  /** 從影片開頭算第 sample 個取樣的增益。 */
  at(sample: number): number {
    const last = this.gains.length - 1;
    if (last < 0) return 1;
    const position = (sample + 0.5) / LOUDNESS_BLOCK - 0.5;
    const index = Math.floor(position);
    if (index < 0) return this.gains[0]!;
    if (index >= last) return this.gains[last]!;
    const fraction = position - index;
    return this.gains[index]! + (this.gains[index + 1]! - this.gains[index]!) * fraction;
  }

  applyInPlace(channels: readonly Float32Array[], start: number): void {
    const frames = channels[0]?.length ?? 0;
    for (let index = 0; index < frames; index += 1) {
      const gain = this.at(start + index);
      for (const channel of channels) channel[index]! *= gain;
    }
  }
}

// ───────────── 背景音樂閃避（人聲出現時壓低音樂）─────────────

/** Editkin 0.15 的參數；knee、偵測方式（RMS）、聲道連動（平均）是 FFmpeg sidechaincompress 的預設值。 */
export const EDITKIN_DUCKING = { threshold: 0.025, ratio: 8, attackMs: 25, releaseMs: 360, makeup: 1, knee: 2.82843 } as const;

/**
 * 以人聲（key）控制背景音樂的音量：照 FFmpeg sidechaincompress 的算法自己實作，
 * 人聲的 RMS 包絡超過門檻（−32 dBFS）就依 8:1 壓低音樂，門檻附近用柔和的膝部曲線過渡。
 */
export class Ducker {
  private slope = 0;
  private readonly attack: number;
  private readonly release: number;
  private readonly threshold: number;
  private readonly ratio: number;
  private readonly makeup: number;
  private readonly kneeStart: number;
  private readonly kneeStop: number;
  private readonly kneeStartPower: number;
  private readonly compressedKneeStop: number;
  private readonly hasKnee: boolean;

  constructor(params: { threshold: number; ratio: number; attackMs: number; releaseMs: number; makeup: number; knee: number } = EDITKIN_DUCKING, sampleRate = MASTER_SAMPLE_RATE) {
    this.attack = Math.min(1, 4000 / (params.attackMs * sampleRate));
    this.release = Math.min(1, 4000 / (params.releaseMs * sampleRate));
    this.threshold = Math.log(params.threshold);
    this.ratio = params.ratio;
    this.makeup = params.makeup;
    this.hasKnee = params.knee > 1;
    const kneeStart = params.threshold / Math.sqrt(params.knee);
    const kneeStop = params.threshold * Math.sqrt(params.knee);
    this.kneeStart = Math.log(kneeStart);
    this.kneeStop = Math.log(kneeStop);
    this.kneeStartPower = kneeStart * kneeStart;
    this.compressedKneeStop = (this.kneeStop - this.threshold) / this.ratio + this.threshold;
  }

  /** 依 key 的包絡壓低 music（直接改 music）。兩邊長度一樣、時間對齊。 */
  processInPlace(music: readonly Float32Array[], key: readonly Float32Array[]): void {
    const frames = music[0]?.length ?? 0;
    const keys = key.length;
    for (let index = 0; index < frames; index += 1) {
      let level = 0;
      for (let channel = 0; channel < keys; channel += 1) level += Math.abs(key[channel]![index]!);
      level /= keys;
      level *= level;
      this.slope += (level - this.slope) * (level > this.slope ? this.attack : this.release);
      const gain = (this.slope > this.kneeStartPower ? this.gainFor(this.slope) : 1) * this.makeup;
      if (gain !== 1) for (const channel of music) channel[index]! *= gain;
    }
    if (this.slope < 1e-30) this.slope = 0;
  }

  /** 包絡（均方值）→ 音量倍數。對數域：門檻以上斜率 1/ratio，膝部用三次埃爾米特曲線接起來。 */
  gainFor(power: number): number {
    const input = Math.log(power) / 2;
    let output = (input - this.threshold) / this.ratio + this.threshold;
    if (this.hasKnee && input < this.kneeStop) {
      output = hermite(input, this.kneeStart, this.kneeStop, this.kneeStart, this.compressedKneeStop, 1, 1 / this.ratio);
    }
    return Math.exp(output - input);
  }
}

function hermite(x: number, x0: number, x1: number, p0: number, p1: number, m0: number, m1: number): number {
  const width = x1 - x0;
  const t = (x - x0) / width;
  const t2 = t * t;
  const t3 = t2 * t;
  const slope0 = m0 * width;
  const slope1 = m1 * width;
  return (2 * p0 + slope0 - 2 * p1 + slope1) * t3 + (-3 * p0 - 2 * slope0 + 3 * p1 - slope1) * t2 + slope0 * t + p0;
}

// ───────────── 真實峰值限幅 ─────────────

/** 4 倍超取樣找取樣點之間的峰值（BS.1770 的真實峰值）：每個插值點用 12 點加窗 sinc。 */
const OVERSAMPLE = 4;
const FIR_TAPS = 12;
/** 插值用到目前樣本之後 6 個樣本：偵測比輸入晚 6 個樣本。 */
const FIR_AHEAD = 6;
const PHASES: readonly Float64Array[] = Array.from({ length: OVERSAMPLE - 1 }, (_, phase) => {
  const point = (phase + 1) / OVERSAMPLE;
  const taps = new Float64Array(FIR_TAPS);
  let total = 0;
  for (let tap = 0; tap < FIR_TAPS; tap += 1) {
    const distance = point - (tap - (FIR_AHEAD - 1));
    const sinc = Math.sin(Math.PI * distance) / (Math.PI * distance);
    const window = 0.5 * (1 + Math.cos((Math.PI * distance) / (FIR_AHEAD + 0.5)));
    taps[tap] = sinc * window;
    total += taps[tap]!;
  }
  for (let tap = 0; tap < FIR_TAPS; tap += 1) taps[tap]! /= total;
  return taps;
});

/** 一串樣本裡最大的真實峰值（線性值），給測試與檢查用。 */
export function truePeak(channels: readonly Float32Array[]): number {
  let peak = 0;
  for (const data of channels) {
    for (let index = 0; index < data.length; index += 1) {
      peak = Math.max(peak, Math.abs(data[index]!));
      for (const taps of PHASES) {
        let value = 0;
        for (let tap = 0; tap < FIR_TAPS; tap += 1) {
          const at = index + tap - (FIR_AHEAD - 1);
          if (at >= 0 && at < data.length) value += taps[tap]! * data[at]!;
        }
        peak = Math.max(peak, Math.abs(value));
      }
    }
  }
  return peak;
}

/**
 * 往前看 5 毫秒的真實峰值限幅器：峰值快超過上限時提早、平順地把音量降下來（不是硬切，硬切會破音），
 * 過了之後 100 毫秒慢慢回復。輸出比輸入晚 latency 個樣本（由呼叫端補回對齊）。
 * 保證：每個輸出樣本與它前後的插值點都不超過上限（只差插值誤差，約 0.1 dB 內）。
 */
export class TruePeakLimiter {
  readonly latency: number;
  private readonly ceiling: number;
  private readonly lookahead: number;
  private readonly releaseCoeff: number;
  private readonly channels: number;
  private readonly history: Float64Array[];
  private historyAt = 0;
  private previousInterval = 0;
  /** 單調遞增的佇列：往前看的範圍裡「需要的增益」最小值（索引、值）。 */
  private readonly queueIndex: Float64Array;
  private readonly queueValue: Float64Array;
  private queueHead = 0;
  private queueTail = 0;
  private released = 1;
  private readonly box: Float64Array;
  private boxAt = 0;
  private boxSum: number;
  private readonly delay: Float32Array[];
  private delayAt = 0;
  private index = 0;

  constructor(ceilingDb: number, options: { lookahead?: number; releaseMs?: number; channels?: number } = {}) {
    this.ceiling = dbToGain(ceilingDb);
    this.lookahead = options.lookahead ?? Math.round(MASTER_SAMPLE_RATE * 0.005);
    this.releaseCoeff = 1 - Math.exp(-1 / (((options.releaseMs ?? 100) / 1000) * MASTER_SAMPLE_RATE));
    this.channels = options.channels ?? 2;
    this.latency = this.lookahead + FIR_AHEAD;
    this.history = Array.from({ length: this.channels }, () => new Float64Array(FIR_TAPS));
    const queueSize = this.lookahead + 2;
    this.queueIndex = new Float64Array(queueSize);
    this.queueValue = new Float64Array(queueSize);
    this.box = new Float64Array(this.lookahead + 1).fill(1);
    this.boxSum = this.lookahead + 1;
    this.delay = Array.from({ length: this.channels }, () => new Float32Array(this.latency + 1));
    // 先吃一段靜音：一開頭就很大聲時，平滑用的「前一段」也要能提早降下來（否則前 5 毫秒壓不住）。
    // 輸出的延遲不變：這段靜音的輸出在呼叫端看到第一個樣本之前就已經丟掉了。
    this.process(Array.from({ length: this.channels }, () => new Float32Array(this.lookahead)));
  }

  /** 處理一段（各聲道一樣長），回傳一樣長、晚 latency 個樣本的輸出。 */
  process(input: readonly Float32Array[]): Float32Array[] {
    const frames = input[0]?.length ?? 0;
    const output = Array.from({ length: this.channels }, () => new Float32Array(frames));
    const queueSize = this.queueIndex.length;
    const boxSize = this.box.length;
    const delaySize = this.latency + 1;
    for (let frame = 0; frame < frames; frame += 1) {
      // 1. 新樣本放進插值用的歷史與延遲線。
      this.historyAt = (this.historyAt + 1) % FIR_TAPS;
      for (let channel = 0; channel < this.channels; channel += 1) {
        const value = (input[channel] ?? input[0]!)[frame]!;
        this.history[channel]![this.historyAt] = value;
        this.delay[channel]![this.delayAt] = value;
      }
      // 2. 偵測第 index − 6 個樣本：它自己、以及它和下一個樣本之間的插值點；前一段的插值點也算在它身上。
      let sample = 0;
      let interval = 0;
      for (let channel = 0; channel < this.channels; channel += 1) {
        const history = this.history[channel]!;
        // history 由舊到新是 historyAt+1 … historyAt；被偵測的樣本在倒數第 7 個（FIR 的第 5 個點）。
        sample = Math.max(sample, Math.abs(history[(this.historyAt + 1 + FIR_AHEAD - 1) % FIR_TAPS]!));
        for (const taps of PHASES) {
          let value = 0;
          for (let tap = 0; tap < FIR_TAPS; tap += 1) value += taps[tap]! * history[(this.historyAt + 1 + tap) % FIR_TAPS]!;
          interval = Math.max(interval, Math.abs(value));
        }
      }
      const peak = Math.max(sample, interval, this.previousInterval);
      this.previousInterval = interval;
      const needed = peak > this.ceiling ? this.ceiling / peak : 1;
      // 3. 往前看 lookahead 個樣本內最小的需要增益（單調佇列，每個樣本平均 O(1)）。
      const detected = this.index - FIR_AHEAD;
      while (this.queueTail !== this.queueHead && this.queueValue[(this.queueTail - 1 + queueSize) % queueSize]! >= needed) {
        this.queueTail = (this.queueTail - 1 + queueSize) % queueSize;
      }
      this.queueIndex[this.queueTail] = detected;
      this.queueValue[this.queueTail] = needed;
      this.queueTail = (this.queueTail + 1) % queueSize;
      while (this.queueIndex[this.queueHead]! < detected - this.lookahead) this.queueHead = (this.queueHead + 1) % queueSize;
      const target = this.queueValue[this.queueHead]!;
      // 4. 往下立刻跟上，往上慢慢回復（不會比需要的大）。
      this.released = target < this.released ? target : this.released + (target - this.released) * this.releaseCoeff;
      // 5. 對最近 lookahead+1 個值取平均：降下來的過程是一段平滑的斜坡，峰值到的時候剛好降到位。
      this.boxSum += this.released - this.box[this.boxAt]!;
      this.box[this.boxAt] = this.released;
      this.boxAt = (this.boxAt + 1) % boxSize;
      if (this.boxAt === 0) this.boxSum = this.box.reduce((total, value) => total + value, 0);
      const gain = Math.min(1, this.boxSum / boxSize);
      // 6. 輸出 latency 個樣本前的那一個。
      const from = (this.delayAt + 1) % delaySize;
      for (let channel = 0; channel < this.channels; channel += 1) output[channel]![frame] = this.delay[channel]![from]! * gain;
      this.delayAt = (this.delayAt + 1) % delaySize;
      this.index += 1;
    }
    return output;
  }
}

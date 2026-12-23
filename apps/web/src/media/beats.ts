/**
 * 找音樂的拍子（規則，Node 可測；解碼在 beatMeter.ts）。做法照 Ellis 2007〈Beat Tracking by Dynamic Programming〉自己寫：
 * 1. 每 10 毫秒看一次「聲音突然變多」的程度（起音強度）：鼓、撥弦、鋼琴落鍵都會跳一下。
 * 2. 起音強度和自己錯開多久最像，那就是一拍多長。
 * 3. 用動態規劃挑一串拍點：盡量踩在起音上，又盡量等距。
 * 4. 錄音室做的歌速度幾乎不變：等距的格子踩得一樣準的話就用格子（比每 10 毫秒一格更準，前奏安靜的地方也補得上）；
 *    現場演奏忽快忽慢，格子踩不準，用第 3 步的。
 */

/** 起音強度一秒幾格。 */
export const ONSET_RATE = 100;
/** 頻譜一次看多少取樣（約 24 kHz 下 43 毫秒）：短到分得出相鄰的鼓點，長到分得出低音。 */
const WINDOW = 1024;
const ANALYSIS_RATE = 24_000;
const BANDS = 26;
const LOWEST_HZ = 40;
const HIGHEST_HZ = 9_000;
/** 大鼓、貝斯在這個頻率以下：一小節的第一拍通常最重。 */
const BASS_HZ = 160;
/** 和幾格前比：視窗比一格長，只和前一格比的話，一個鼓點會被攤成好幾格小小的變化。 */
const FLUX_LAG = 2;

export interface Onsets {
  /** 每一格的起音強度。 */
  all: Float32Array;
  /** 只看低音的起音強度。 */
  bass: Float32Array;
}

/** 就地做的快速傅立葉轉換（長度是 2 的次方）。 */
function fft(re: Float32Array, im: Float32Array): void {
  const size = re.length;
  for (let index = 1, swap = 0; index < size; index += 1) {
    let bit = size >> 1;
    for (; swap & bit; bit >>= 1) swap ^= bit;
    swap ^= bit;
    if (index < swap) {
      [re[index], re[swap]] = [re[swap]!, re[index]!];
      [im[index], im[swap]] = [im[swap]!, im[index]!];
    }
  }
  for (let length = 2; length <= size; length <<= 1) {
    const half = length >> 1;
    const stepRe = Math.cos((2 * Math.PI) / length);
    const stepIm = -Math.sin((2 * Math.PI) / length);
    for (let start = 0; start < size; start += length) {
      let [turnRe, turnIm] = [1, 0];
      for (let index = start; index < start + half; index += 1) {
        const other = index + half;
        const oddRe = re[other]! * turnRe - im[other]! * turnIm;
        const oddIm = re[other]! * turnIm + im[other]! * turnRe;
        re[other] = re[index]! - oddRe;
        im[other] = im[index]! - oddIm;
        re[index]! += oddRe;
        im[index]! += oddIm;
        [turnRe, turnIm] = [turnRe * stepRe - turnIm * stepIm, turnRe * stepIm + turnIm * stepRe];
      }
    }
  }
}

/** 一段一段餵聲音進來，算起音強度；只留每 10 毫秒兩個數字，五分鐘的歌約 240 KB。 */
export class OnsetMeter {
  private readonly rate: number;
  private readonly shrink: number;
  private readonly taper = Float32Array.from({ length: WINDOW }, (_, index) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (index + 0.5)) / WINDOW));
  /** 每個頻帶從第幾個頻率格到第幾個。 */
  private readonly edges: number[];
  private readonly bassBands: number;
  /** 還沒算到的取樣；history 的第 0 個是降頻後的第 origin 個取樣。前面先補半個視窗的空白，第 0 格的中心才會是第 0 秒。 */
  private history = new Float32Array(WINDOW * 8);
  private filled = WINDOW / 2;
  private origin = -WINDOW / 2;
  private carry = 0;
  private carried = 0;
  private frame = 0;
  private readonly levels: Float32Array[] = [];
  private readonly all: number[] = [];
  private readonly bass: number[] = [];

  constructor(sampleRate: number) {
    this.shrink = Math.max(1, Math.round(sampleRate / ANALYSIS_RATE));
    this.rate = sampleRate / this.shrink;
    const bin = this.rate / WINDOW;
    const top = Math.min(HIGHEST_HZ, this.rate / 2 - bin);
    const edges = Array.from({ length: BANDS + 1 }, (_, index) => Math.round((LOWEST_HZ * (top / LOWEST_HZ) ** (index / BANDS)) / bin));
    // 低頻的頻帶比一個頻率格還窄：併在一起，不要重複算同一格。
    this.edges = edges.filter((edge, index) => index === 0 || edge > edges[index - 1]!);
    this.bassBands = Math.max(1, this.edges.filter((edge) => edge * bin <= BASS_HZ).length - 1);
  }

  /** 單聲道的取樣，接著上一次的後面。 */
  push(samples: Float32Array): void {
    for (const sample of samples) {
      this.carry += sample;
      this.carried += 1;
      if (this.carried < this.shrink) continue;
      if (this.filled === this.history.length) this.drain();
      this.history[this.filled] = this.carry / this.shrink;
      this.filled += 1;
      this.carry = 0;
      this.carried = 0;
    }
  }

  finish(): Onsets {
    // 最後半個視窗補空白，結尾的拍子才算得到。
    this.push(new Float32Array((WINDOW / 2) * this.shrink));
    this.drain();
    return { all: Float32Array.from(this.all), bass: Float32Array.from(this.bass) };
  }

  /** 把湊得滿視窗的格子都算掉，用不到的取樣丟掉。 */
  private drain(): void {
    for (;;) {
      const start = Math.round((this.frame * this.rate) / ONSET_RATE) - WINDOW / 2 - this.origin;
      if (start + WINDOW > this.filled) {
        const keep = Math.max(0, Math.min(this.filled, start));
        this.history.copyWithin(0, keep, this.filled);
        this.filled -= keep;
        this.origin += keep;
        return;
      }
      this.measure(start);
      this.frame += 1;
    }
  }

  private measure(start: number): void {
    const re = new Float32Array(WINDOW);
    for (let index = 0; index < WINDOW; index += 1) re[index] = this.history[start + index]! * this.taper[index]!;
    const im = new Float32Array(WINDOW);
    fft(re, im);
    const levels = new Float32Array(this.edges.length - 1);
    for (let band = 0; band < levels.length; band += 1) {
      let energy = 0;
      for (let bin = this.edges[band]!; bin < this.edges[band + 1]!; bin += 1) energy += re[bin]! ** 2 + im[bin]! ** 2;
      // 取對數：小聲的樂器起音也看得到，大聲的鼓不會蓋掉全部。1e-3 大約是 −70 dB，更小的當成沒聲音。
      levels[band] = Math.log10(1e-3 + energy / (this.edges[band + 1]! - this.edges[band]!));
    }
    const before = this.levels.length >= FLUX_LAG ? this.levels.shift()! : null;
    let all = 0;
    let bass = 0;
    if (before) {
      levels.forEach((level, band) => {
        const rise = Math.max(0, level - before[band]!);
        all += rise;
        if (band < this.bassBands) bass += rise;
      });
    }
    this.levels.push(levels);
    this.all.push(all / levels.length);
    this.bass.push(bass / this.bassBands);
  }
}

export interface SongBeats {
  bpm: number;
  /** 每一拍在第幾秒（從量的地方算起）。 */
  beats: number[];
  /** 第幾拍是小節的第一拍（0～3，照四拍一小節猜的）。 */
  downbeat: number;
  /** 拍子有多明顯（0～1）。 */
  strength: number;
  /** 速度固定（錄音室做的歌多半是）；忽快忽慢的是 false。 */
  steady: boolean;
}

/** strength 到這裡以上，拍子才算明顯（講話、鯨魚叫都在 0.1 以下，有鼓的歌在 0.3 以上）。 */
export const CLEAR_BEAT = 0.15;
const FASTEST_BPM = 200;
const SLOWEST_BPM = 55;
/** 分不出是 70 還是 140 時，偏向接近這個速度的。 */
const USUAL_BPM = 120;
/** 速度的偏好有多強：幾個八度算一個標準差。 */
const TEMPO_SPREAD = 0.9;
/** 拍點等距的要求有多嚴（Ellis 論文的 α）。 */
const TIGHTNESS = 100;
/**
 * 等距的格子踩到的起音，至少要有動態規劃的幾成，才當成速度固定的歌。寧可訂高：固定的歌沒認出來，拍點只差十幾毫秒
 * （不到一格）；忽快忽慢的歌硬套格子，拍點會越差越多。
 */
const STEADY_SHARE = 0.9;
/** 固定速度的格子，速度在估計值的前後多少比例裡找。 */
const GRID_SEARCH = 0.015;
/** 比這長的（十分鐘的混音帶）不試等距的格子：要試的組合隨長度平方增加，手機會卡住；那種音樂中間也會換速度。 */
const GRID_LONGEST_SECONDS = 600;

/** 扣掉附近的平均、除以標準差：副歌比較大聲時，前奏的拍子還是看得到。 */
function normalized(values: Float32Array): Float32Array {
  const reach = Math.round(0.8 * ONSET_RATE);
  const sums = new Float64Array(values.length + 1);
  values.forEach((value, index) => {
    sums[index + 1] = sums[index]! + value;
  });
  const result = values.map((value, index) => {
    const from = Math.max(0, index - reach);
    const to = Math.min(values.length, index + reach + 1);
    return Math.max(0, value - (sums[to]! - sums[from]!) / (to - from));
  });
  const deviation = Math.sqrt(result.reduce((sum, value) => sum + value * value, 0) / Math.max(1, result.length));
  return deviation > 0 ? result.map((value) => value / deviation) : result;
}

/** 起音強度錯開 lag 格之後和自己有多像（0～1）。 */
function selfSimilarity(values: Float32Array, longest: number): Float32Array {
  const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  const centred = values.map((value) => value - mean);
  const power = centred.reduce((sum, value) => sum + value * value, 0) / Math.max(1, centred.length);
  return Float32Array.from({ length: longest + 1 }, (_, lag) => {
    let sum = 0;
    for (let index = lag; index < centred.length; index += 1) sum += centred[index]! * centred[index - lag]!;
    return power > 0 && centred.length > lag ? sum / (centred.length - lag) / power : 0;
  });
}

function valueAt(values: Float32Array, position: number): number {
  const low = Math.floor(position);
  if (low < 0 || low + 1 >= values.length) return 0;
  return values[low]! + (values[low + 1]! - values[low]!) * (position - low);
}

/** 一拍幾格，和有多確定。 */
function findPeriod(values: Float32Array): { period: number; strength: number } {
  const slowest = (60 / SLOWEST_BPM) * ONSET_RATE;
  const similarity = selfSimilarity(values, Math.min(values.length - 1, Math.ceil(slowest * 4) + 2));
  let best = { period: 0, score: -Infinity, strength: 0 };
  for (let bpm = SLOWEST_BPM; bpm <= FASTEST_BPM; bpm *= 1.003) {
    const period = (60 / bpm) * ONSET_RATE;
    // 真的拍子，隔兩拍、三拍、四拍也會像；只有一拍像的多半是附點或三連音。
    const echoes = [1, 2, 3, 4].map((times) => valueAt(similarity, period * times));
    const strength = (echoes[0]! + echoes[1]! + 0.5 * echoes[2]! + echoes[3]!) / 3.5;
    const score = strength * Math.exp(-0.5 * (Math.log2(bpm / USUAL_BPM) / TEMPO_SPREAD) ** 2);
    if (score > best.score) best = { period, score, strength };
  }
  return { period: best.period, strength: Math.max(0, Math.min(1, best.strength)) };
}

/** 把起音抹開一點點：拍點差一兩格也算踩到。 */
function smoothed(values: Float32Array, spread: number): Float32Array {
  const reach = Math.ceil(spread * 3);
  const weights = Array.from({ length: reach * 2 + 1 }, (_, index) => Math.exp(-0.5 * ((index - reach) / spread) ** 2));
  return values.map((_, index) => {
    let sum = 0;
    for (let offset = -reach; offset <= reach; offset += 1) sum += (values[index + offset] ?? 0) * weights[offset + reach]!;
    return sum;
  });
}

/** 動態規劃挑拍點（第幾格）。 */
function trackBeats(local: Float32Array, period: number): number[] {
  const total = new Float64Array(local.length);
  const from = new Int32Array(local.length).fill(-1);
  const [nearest, farthest] = [Math.round(period / 2), Math.round(period * 2)];
  const cost = Array.from({ length: farthest + 1 }, (_, gap) => (gap >= nearest ? -TIGHTNESS * Math.log(gap / period) ** 2 : -Infinity));
  for (let index = 0; index < local.length; index += 1) {
    let best = 0;
    for (let gap = nearest; gap <= farthest && gap <= index; gap += 1) {
      const score = total[index - gap]! + cost[gap]!;
      if (score > best) {
        best = score;
        from[index] = index - gap;
      }
    }
    total[index] = local[index]! + best;
  }
  // 從最後一拍的範圍裡分數最高的地方往回走。
  let last = Math.max(0, total.length - farthest);
  for (let index = last; index < total.length; index += 1) if (total[index]! > total[last]!) last = index;
  const beats: number[] = [];
  for (let index = last; index >= 0; index = from[index]!) beats.push(index);
  return beats.reverse();
}

const meanAt = (local: Float32Array, frames: readonly number[]) => frames.reduce((sum, frame) => sum + valueAt(local, frame), 0) / Math.max(1, frames.length);

/** 等距的格子：試各種速度和起點，挑踩到最多起音的（第幾格，可以有小數）。 */
function steadyGrid(local: Float32Array, period: number): number[] {
  const count = Math.floor(local.length / period);
  // 速度差一點點，到歌的最後會差很多：間隔細到最後一拍只差半格。
  const fine = 0.5 / count;
  let best = { score: -1, start: 0, step: period };
  for (let step = period * (1 - GRID_SEARCH); step <= period * (1 + GRID_SEARCH); step += fine) {
    for (let start = 0; start < step; start += 1) {
      let score = 0;
      for (let frame = start; frame < local.length; frame += step) score += local[Math.round(frame)] ?? 0;
      if (score > best.score) best = { score, start, step };
    }
  }
  const { step } = best;
  // 起點再細找到 0.1 格。
  const frames = (start: number) => Array.from({ length: Math.floor((local.length - 1 - start) / step) + 1 }, (_, index) => start + index * step);
  const starts = Array.from({ length: 21 }, (_, index) => best.start - 1 + index / 10).map((start) => (start < 0 ? start + step : start));
  return starts.map(frames).reduce((a, b) => (meanAt(local, b) > meanAt(local, a) ? b : a));
}

/** 至少要這麼多拍才談得上「拍子」。 */
const MIN_BEATS = 8;

/** 從起音強度找拍子；聲音太短、完全沒有起音是 null。 */
export function findBeats({ all, bass }: Onsets): SongBeats | null {
  const values = normalized(all);
  const seconds = values.length / ONSET_RATE;
  if (!values.some((value) => value > 0) || seconds < (MIN_BEATS * 60) / FASTEST_BPM) return null;
  const { period, strength } = findPeriod(values);
  if (period <= 0) return null;
  const local = smoothed(values, period / 32);
  const tracked = trackBeats(local, period);
  if (tracked.length < MIN_BEATS) return null;
  const grid = seconds <= GRID_LONGEST_SECONDS ? steadyGrid(local, period) : null;
  const steady = grid !== null && meanAt(local, grid) >= STEADY_SHARE * meanAt(local, tracked);
  const frames = steady ? grid : tracked;
  const weights = [0, 0, 0, 0];
  frames.forEach((frame, index) => {
    weights[index % 4]! += Math.max(...[-1, 0, 1].map((offset) => bass[Math.round(frame) + offset] ?? 0));
  });
  return {
    bpm: (60 * ONSET_RATE * (frames.length - 1)) / (frames.at(-1)! - frames[0]!),
    beats: frames.map((frame) => frame / ONSET_RATE),
    downbeat: weights.indexOf(Math.max(...weights)),
    strength,
    steady,
  };
}

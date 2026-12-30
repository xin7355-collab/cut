/**
 * 輸出時的聲音串流：人聲（→ 降噪）＋音效、背景音樂各自混好 → 依人聲壓低音樂 → 相加 → 拉平 → 限幅 → 開頭結尾淡入淡出。
 * 每一段都是「依序讀下一小段」，一次只處理約 1 秒，長影片也不會把整段聲音放進記憶體。
 * 有延遲的處理（降噪、限幅）由 alignedReader 補回：一開始多讀幾個樣本、丟掉對應的輸出，讀到的每個樣本都和時間軸對齊。
 * 純計算，Node 可測（混音器、降噪都可以換成假的）。
 */
import { Ducker, edgeFade, GainCurve, LoudnessMeter, TruePeakLimiter } from "./mastering";

/** 依序讀時間軸上的聲音（雙聲道、48 kHz）：每次讀「接下來」frames 個樣本，回傳新的陣列（呼叫端可以直接改）。 */
export interface AudioReader {
  read(frames: number): Promise<Float32Array[]>;
}

/** 混音器（AudioMixer）的介面：依時間軸位置混出一段。 */
export interface MixSource {
  render(windowStart: number, frames: number): Promise<Float32Array[]>;
}

/** 非數字（NaN、無限大）歸零：後面的處理都有狀態（降噪、閃避、限幅），一個壞樣本就會讓之後整段都壞掉。 */
export function sanitizeInPlace(channels: readonly Float32Array[]): void {
  for (const channel of channels) {
    for (let index = 0; index < channel.length; index += 1) {
      if (!Number.isFinite(channel[index]!)) channel[index] = 0;
    }
  }
}

export function mixReader(mixer: MixSource): AudioReader {
  let position = 0;
  return {
    async read(frames) {
      const out = await mixer.render(position, frames);
      position += frames;
      sanitizeInPlace(out);
      return out;
    },
  };
}

/** 輸出比輸入固定晚 latency 個樣本的處理（降噪、限幅）。輸入幾個樣本就輸出幾個。 */
export interface DelayedProcessor {
  readonly latency: number;
  process(input: readonly Float32Array[]): Float32Array[];
}

/** 補回處理的延遲：第一次讀之前先多餵 latency 個樣本、丟掉它們的輸出（那是處理器初始的靜音）。 */
export function alignedReader(source: AudioReader, processor: DelayedProcessor): AudioReader {
  let primed = false;
  return {
    async read(frames) {
      if (!primed) {
        primed = true;
        if (processor.latency > 0) processor.process(await source.read(processor.latency));
      }
      return processor.process(await source.read(frames));
    },
  };
}

/** 兩路直接相加（人聲＋音效）；少一路就是另一路，都沒有是 null。 */
export function sumReader(a: AudioReader | null, b: AudioReader | null): AudioReader | null {
  if (!a || !b) return a ?? b;
  return {
    async read(frames) {
      const out = await a.read(frames);
      addInPlace(out, await b.read(frames));
      return out;
    },
  };
}

function addInPlace(target: readonly Float32Array[], source: readonly Float32Array[]): void {
  target.forEach((channel, index) => {
    const from = source[index] ?? source[0]!;
    for (let sample = 0; sample < channel.length; sample += 1) channel[sample]! += from[sample]!;
  });
}

function silence(frames: number): Float32Array[] {
  return [new Float32Array(frames), new Float32Array(frames)];
}

/**
 * 人聲＋背景音樂。兩路都有時，背景音樂先依人聲壓低（ducker）。只有音樂、只有人聲，或都沒有（靜音）也可以。
 */
export function premixReader(voice: AudioReader | null, music: AudioReader | null, ducker: Ducker | null): AudioReader {
  return {
    async read(frames) {
      const speech = voice ? await voice.read(frames) : null;
      const bed = music ? await music.read(frames) : null;
      if (!speech) return bed ?? silence(frames);
      if (!bed) return speech;
      if (ducker) ducker.processInPlace(bed, speech);
      addInPlace(speech, bed);
      return speech;
    },
  };
}

export interface MasterOptions {
  /** 拉平的增益（null：不拉平，只限幅）。 */
  leveling: GainCurve | null;
  limiter: TruePeakLimiter;
  /** 整支影片開頭、結尾淡入淡出的秒數（0 = 不淡）。 */
  fadeIn: number;
  fadeOut: number;
  /** 影片總長（秒）：算淡出從哪裡開始。 */
  duration: number;
  sampleRate: number;
}

/**
 * 最後一段：拉平 → 真實峰值限幅 → 開頭結尾淡入淡出 → 保險（限制在 ±1）。
 * 拉平在限幅之前：先把整體調到目標響度，峰值超出的部分由限幅器平順地壓下來。
 */
export function masterReader(premix: AudioReader, options: MasterOptions): AudioReader {
  let leveledAt = 0;
  const leveled: AudioReader = options.leveling
    ? {
        async read(frames) {
          const out = await premix.read(frames);
          options.leveling!.applyInPlace(out, leveledAt);
          leveledAt += frames;
          return out;
        },
      }
    : premix;
  const limited = alignedReader(leveled, options.limiter);
  let position = 0;
  return {
    async read(frames) {
      const out = await limited.read(frames);
      const fading = options.fadeIn > 0 || options.fadeOut > 0;
      for (let index = 0; index < frames; index += 1) {
        const gain = fading ? edgeFade((position + index) / options.sampleRate, options.duration, options.fadeIn, options.fadeOut) : 1;
        for (const channel of out) {
          // 限幅器已經把峰值壓在上限以下；這裡是送進編碼器前最後一道保險。
          const value = channel[index]! * gain;
          channel[index] = value > 1 ? 1 : value < -1 ? -1 : value;
        }
      }
      position += frames;
      return out;
    },
  };
}

export interface MeasureOptions {
  sampleRate: number;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
}

/** 一次處理 1 秒，每隔幾秒讓畫面喘口氣（更新進度、回應取消）。 */
async function everySecond(totalSamples: number, { sampleRate, signal, onProgress }: MeasureOptions, step: (frames: number) => Promise<void>): Promise<void> {
  for (let position = 0, count = 0; position < totalSamples; position += sampleRate, count += 1) {
    signal?.throwIfAborted();
    const frames = Math.min(sampleRate, totalSamples - position);
    await step(frames);
    onProgress?.((position + frames) / totalSamples);
    if (count % 5 === 4) await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** 先把整支的聲音量一遍（不輸出）：拉平要先知道全片的響度。只留每 100 毫秒一個數字。 */
export async function measureProgram(premix: AudioReader, totalSamples: number, options: MeasureOptions): Promise<Float64Array> {
  const meter = new LoudnessMeter();
  await everySecond(totalSamples, options, async (frames) => meter.push(await premix.read(frames)));
  return meter.energies();
}

/** 還沒混在一起的三路；沒有的是 null。 */
export interface SoundParts {
  voice: AudioReader | null;
  effects: AudioReader | null;
  music: AudioReader | null;
}

/** 每 100 毫秒的能量：前景（影片本身的聲音、旁白、音效）、照輸出的做法壓低過的背景音樂。 */
export interface PartLevels {
  front: Float64Array;
  music: Float64Array;
}

/** 輸出前檢查用：前景和背景音樂分開量，才知道音樂會不會蓋過講話。onVoice：每一秒的人聲（還沒加音效）。 */
export async function measureParts({ voice, effects, music }: SoundParts, totalSamples: number, options: MeasureOptions & { onVoice?: (channels: Float32Array[]) => void }): Promise<PartLevels> {
  const [frontMeter, musicMeter] = [new LoudnessMeter(), new LoudnessMeter()];
  const ducker = (voice || effects) && music ? new Ducker() : null;
  await everySecond(totalSamples, options, async (frames) => {
    const front = voice ? await voice.read(frames) : silence(frames);
    if (voice) options.onVoice?.(front);
    if (effects) addInPlace(front, await effects.read(frames));
    const bed = music ? await music.read(frames) : silence(frames);
    ducker?.processInPlace(bed, front);
    frontMeter.push(front);
    musicMeter.push(bed);
  });
  return { front: frontMeter.energies(), music: musicMeter.energies() };
}

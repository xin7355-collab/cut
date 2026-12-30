import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import type { AudioReader } from "./audioChain";
import { denoisedReader, DenoiseError, Denoiser } from "./denoise";

const RATE = 48_000;
let denoiser: Denoiser;

beforeAll(async () => {
  // 和網頁用的是同一個檔案（node_modules 裡的 rnnoise_simd.wasm），只是改從硬碟讀。
  const file = createRequire(import.meta.url).resolve("@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm");
  denoiser = await Denoiser.create(await WebAssembly.compile(readFileSync(file)));
});

/** 像人聲的訊號：基頻 120～220 Hz 慢慢變、20 個諧波、每 0.6 秒一個音節的起伏。 */
function voice(seconds: number): Float32Array {
  const data = new Float32Array(seconds * RATE);
  let phase = 0;
  for (let index = 0; index < data.length; index += 1) {
    const time = index / RATE;
    phase += (2 * Math.PI * (170 + 50 * Math.sin(2 * Math.PI * 1.3 * time))) / RATE;
    let value = 0;
    for (let harmonic = 1; harmonic <= 20; harmonic += 1) value += (Math.sin(harmonic * phase) / harmonic) * (harmonic < 6 ? 1 : 0.5);
    data[index] = 0.15 * value * Math.max(0, Math.sin((2 * Math.PI * time) / 0.6)) ** 0.5;
  }
  return data;
}

/** 白噪音（固定種子，每次一樣）。 */
function noise(seconds: number, amplitude: number): Float32Array {
  let seed = 1;
  return Float32Array.from({ length: seconds * RATE }, () => {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
    return amplitude * ((seed / 0x7fffffff) * 2 - 1);
  });
}

function reader(channels: Float32Array[]): AudioReader {
  let position = 0;
  return {
    async read(frames) {
      const out = channels.map((channel) => {
        const piece = new Float32Array(frames);
        piece.set(channel.subarray(Math.min(position, channel.length), Math.min(position + frames, channel.length)));
        return piece;
      });
      position += frames;
      return out;
    },
  };
}

/** programFrames：影片長度（決定暖身多久，最多 5 秒）；不給就是這段訊號的長度。 */
async function denoise(channels: Float32Array[], sizes = [4800], programFrames = channels[0]!.length): Promise<Float32Array[]> {
  const processor = denoiser.createProcessor();
  const aligned = denoisedReader(reader(channels), processor, programFrames);
  const total = channels[0]!.length;
  const out = [new Float32Array(total), new Float32Array(total)];
  for (let position = 0, step = 0; position < total; step += 1) {
    const frames = Math.min(sizes[step % sizes.length]!, total - position);
    const piece = await aligned.read(frames);
    out[0]!.set(piece[0]!, position);
    out[1]!.set(piece[1]!, position);
    position += frames;
  }
  processor.close();
  return out;
}

function rms(data: Float32Array, from = RATE, to = data.length): number {
  let energy = 0;
  for (let index = from; index < to; index += 1) energy += data[index]! ** 2;
  return Math.sqrt(energy / (to - from));
}

const decibels = (value: number) => 20 * Math.log10(value);

describe("人聲降噪（RNNoise）", () => {
  it("只有噪音的地方：先暖身，從第一秒起就小 18 dB 以上（沒暖身時一開始只小 2 dB）", async () => {
    const hiss = noise(6, 0.03);
    const [out] = await denoise([hiss, hiss]);
    for (let second = 0; second < 6; second += 1) {
      expect(decibels(rms(out!, second * RATE, (second + 1) * RATE) / rms(hiss, second * RATE, (second + 1) * RATE))).toBeLessThan(-18);
    }
    const [cold] = await denoise([hiss, hiss], [4800], 0);
    expect(decibels(rms(cold!, 0, RATE) / rms(hiss, 0, RATE))).toBeGreaterThan(-6);
  });

  it("講話＋噪音：字與字之間的噪音小 15 dB 以上、講話本身幾乎不變，而且和原本的時間對齊", async () => {
    const clean = voice(4);
    const hiss = noise(4, 0.03);
    const mixed = clean.map((value, index) => value + hiss[index]!);
    const [out] = await denoise([mixed, mixed]);
    // 講話的空檔（音節之間沒聲音的地方）與講話中，分開看。
    let gapNoise = 0;
    let gapOut = 0;
    let speech = 0;
    let speechOut = 0;
    let cross = 0;
    for (let index = RATE; index < 4 * RATE; index += 1) {
      if (clean[index] === 0) {
        gapNoise += hiss[index]! ** 2;
        gapOut += out![index]! ** 2;
      } else {
        speech += clean[index]! ** 2;
        speechOut += out![index]! ** 2;
      }
      cross += out![index]! * clean[index]!;
    }
    expect(10 * Math.log10(gapOut / gapNoise)).toBeLessThan(-15);
    expect(Math.abs(10 * Math.log10(speechOut / speech))).toBeLessThan(1.5);
    expect(cross / Math.sqrt((gapOut + speechOut) * speech)).toBeGreaterThan(0.95);
    // 交叉相關最大的位置在 0 附近：降噪的 960 個樣本延遲已經補回來。RNNoise 的濾波會讓諧波的相位偏一點點
    // （實測寬頻訊號剛好 0，這種有顫音的諧波 1～2 個樣本），沒補對的話會差到 480 以上。
    let best = 0;
    let bestLag = Number.NaN;
    for (let lag = -1000; lag <= 1000; lag += 1) {
      let sum = 0;
      for (let index = RATE; index < 3 * RATE; index += 7) sum += out![index + lag]! * clean[index]!;
      if (sum > best) {
        best = sum;
        bestLag = lag;
      }
    }
    expect(Math.abs(bestLag)).toBeLessThanOrEqual(2);
  });

  it("切成不規則的小段處理，結果和一次一秒處理完全一樣；兩邊聲道一樣（先混成單聲道）", async () => {
    const clean = voice(2);
    const right = noise(2, 0.02);
    const whole = await denoise([clean, right], [RATE]);
    const pieces = await denoise([clean, right], [100, 479, 481, 4800, 7]);
    // 暖身長度不是 480 的倍數也一樣對齊（交叉相關最大在 0）。
    const odd = await denoise([clean, right], [RATE], 12_345);
    let atZero = 0;
    let atOne = 0;
    for (let index = RATE / 2; index < 2 * RATE - 1; index += 1) {
      atZero += odd[0]![index]! * whole[0]![index]!;
      atOne += odd[0]![index + 1]! * whole[0]![index]!;
    }
    expect(atZero).toBeGreaterThan(atOne);
    expect(Array.from(pieces[0]!)).toEqual(Array.from(whole[0]!));
    expect(Array.from(whole[1]!)).toEqual(Array.from(whole[0]!));
  });

  it("同一個模組開兩條降噪互不影響（先量響度、再輸出各用一條，結果一模一樣）", async () => {
    const hiss = noise(1, 0.01);
    const mixed = voice(1).map((value, index) => value + hiss[index]!);
    const first = denoiser.createProcessor();
    const second = denoiser.createProcessor();
    const a = first.process([mixed, mixed])[0]!;
    second.process([new Float32Array(RATE), new Float32Array(RATE)]);
    second.close();
    const again = denoiser.createProcessor();
    const b = again.process([mixed, mixed])[0]!;
    expect(Array.from(b)).toEqual(Array.from(a));
    first.close();
    again.close();
  });

  it("順便回報像不像在講話：每 10 毫秒一次，聽不聽回報聲音都一樣；安靜的時候說不像", () => {
    const talk = voice(2);
    const chances: number[] = [];
    const listening = denoiser.createProcessor((chance) => chances.push(chance));
    const plain = denoiser.createProcessor();
    const heard = listening.process([talk, talk])[0]!;
    expect(Array.from(heard)).toEqual(Array.from(plain.process([talk, talk])[0]!));
    expect(chances).toHaveLength(200);
    expect(chances.every((chance) => chance >= 0 && chance <= 1)).toBe(true);
    const quiet: number[] = [];
    const silent = denoiser.createProcessor((chance) => quiet.push(chance));
    silent.process([new Float32Array(RATE), new Float32Array(RATE)]);
    expect(Math.max(...quiet)).toBeLessThan(0.1);
    [listening, plain, silent].forEach((processor) => processor.close());
  });

  it("關掉之後再用會說清楚，重複關不會出錯", () => {
    const processor = denoiser.createProcessor();
    processor.close();
    processor.close();
    expect(() => processor.process([new Float32Array(10)])).toThrow(DenoiseError);
  });
});

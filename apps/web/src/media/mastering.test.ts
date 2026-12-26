import { describe, expect, it } from "vitest";
import { fixtureText } from "@cut/project-adapter/testing";
import {
  dbToGain, Ducker, edgeFade, EDITKIN_LOUDNESS, GainCurve, levelingGains, LOUDNESS_BLOCK, LoudnessMeter, MAX_LEVELING_DB, musicFadeSeconds,
  programFade, programLoudness, truePeak, TruePeakLimiter,
} from "./mastering";

interface Tone {
  frequency: number;
  amplitude: number;
  phase?: number;
}
interface SignalSpec {
  segments: { seconds: number; tones: Tone[] }[];
  left?: boolean;
}
interface Reference {
  sampleRate: number;
  loudness: { name: string; signal: SignalSpec; integrated: number; truePeak: number }[];
  ducking: { music: SignalSpec; results: { key: SignalSpec; rms: { from: number; to: number; value: number }[] }[] };
  leveling: { program: SignalSpec; sections: { from: number; to: number; integrated: number }[]; integrated: number };
}

/** tests/fixtures/audio-reference.json：真的 ffmpeg 用 Editkin 0.15 的參數算出來的數字（npm run audio:reference 重產）。 */
const reference = JSON.parse(fixtureText("audio-reference.json")) as Reference;
const RATE = reference.sampleRate;

/** 和產生器（ffmpeg aevalsrc）同一個公式：t = n ÷ 取樣率，第一個「t 小於這段結尾」的段落。 */
function generate(spec: SignalSpec): Float32Array[] {
  const ends: number[] = [];
  let end = 0;
  for (const segment of spec.segments) ends.push((end += segment.seconds));
  const total = Math.round(end * RATE);
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  let segment = 0;
  for (let index = 0; index < total; index += 1) {
    const time = index / RATE;
    while (segment < ends.length - 1 && time >= ends[segment]!) segment += 1;
    let value = 0;
    for (const tone of spec.segments[segment]!.tones) value += tone.amplitude * Math.sin(2 * Math.PI * tone.frequency * time + (tone.phase ?? 0));
    left[index] = value;
    right[index] = spec.left ? 0 : value;
  }
  return [left, right];
}

function integrated(channels: Float32Array[]): number {
  const meter = new LoudnessMeter();
  meter.push(channels);
  return programLoudness(meter.energies());
}

function slice(channels: Float32Array[], from: number, to: number): Float32Array[] {
  return channels.map((channel) => channel.slice(Math.round(from * RATE), Math.round(to * RATE)));
}

function rms(data: Float32Array, from: number, to: number): number {
  let energy = 0;
  const start = Math.round(from * RATE);
  const end = Math.round(to * RATE);
  for (let index = start; index < end; index += 1) energy += data[index]! * data[index]!;
  return Math.sqrt(energy / (end - start));
}

const decibels = (value: number) => 20 * Math.log10(value);

describe("響度量測（和 ffmpeg ebur128 比）", () => {
  for (const item of reference.loudness) {
    it(item.name, () => {
      const signal = generate(item.signal);
      // ffmpeg 只印到小數一位。
      expect(integrated(signal)).toBeCloseTo(item.integrated, 1);
    });
  }

  it("真實峰值：取樣點之間的峰值也抓得到（12 kHz 相位 45°：取樣值只有 0.354，真正的峰值是 0.5）", () => {
    const signal = generate(reference.loudness.find((item) => item.name.startsWith("12 kHz"))!.signal);
    let samplePeak = 0;
    for (const value of signal[0]!) samplePeak = Math.max(samplePeak, Math.abs(value));
    expect(decibels(samplePeak)).toBeLessThan(-8.9);
    // 理論值 −6.02 dB；ffmpeg 自己的插值濾波器在這個頻率多報約 0.6 dB（−5.4），這裡和理論值比。
    expect(Math.abs(decibels(truePeak(signal)) - decibels(0.5))).toBeLessThan(0.25);
  });

  // 一個案例一項：全部放在同一項要算三秒多，機器忙的時候會超過一項 5 秒的上限。
  for (const item of reference.loudness.filter((entry) => !entry.name.startsWith("12 kHz"))) {
    it(`低頻的真實峰值就是取樣峰值（和 ffmpeg 一樣）：${item.name}`, () => {
      expect(Math.abs(decibels(truePeak(generate(item.signal))) - item.truePeak)).toBeLessThan(0.1);
    });
  }

  it("單聲道輸入當成兩邊一樣；不滿 100 毫秒的零頭不算", () => {
    const tone = generate({ segments: [{ seconds: 1.05, tones: [{ frequency: 1000, amplitude: 0.1 }] }] });
    const mono = new LoudnessMeter();
    mono.push([tone[0]!]);
    const stereo = new LoudnessMeter();
    stereo.push(tone);
    expect(mono.energies()).toEqual(stereo.energies());
    expect(mono.energies().length).toBe(10);
  });

  it("分很多小段送進去，結果和一次送完一樣", () => {
    const signal = generate(reference.loudness[4]!.signal);
    const once = new LoudnessMeter();
    once.push(signal);
    const pieces = new LoudnessMeter();
    for (let start = 0, size = 1; start < signal[0]!.length; start += size, size = (size * 7 + 13) % 7001 + 1) {
      pieces.push(signal.map((channel) => channel.subarray(start, start + size)));
    }
    const a = once.energies();
    const b = pieces.energies();
    expect(b.length).toBe(a.length);
    for (let index = 0; index < a.length; index += 1) expect(b[index]).toBeCloseTo(a[index]!, 12);
  });

  it("全片安靜、或短於 400 毫秒：量不到", () => {
    expect(programLoudness(new Float64Array(100))).toBe(Number.NEGATIVE_INFINITY);
    expect(programLoudness(new Float64Array([0.1, 0.1, 0.1]))).toBe(Number.NEGATIVE_INFINITY);
  });
});

describe("背景音樂閃避（和 ffmpeg sidechaincompress 比，Editkin 0.15 的參數）", () => {
  for (const result of reference.ducking.results) {
    const label = result.key.segments.map((segment) => `${segment.seconds} 秒 ${segment.tones[0]?.amplitude ?? "靜音"}`).join("＋");
    it(`人聲 ${label}`, () => {
      const music = generate(reference.ducking.music);
      const key = generate(result.key);
      // 分不規則的小段處理：狀態要能跨段延續。
      const ducker = new Ducker();
      for (let start = 0, size = 480; start < music[0]!.length; start += size, size = size === 480 ? 4801 : 480) {
        ducker.processInPlace(music.map((channel) => channel.subarray(start, start + size)), key.map((channel) => channel.subarray(start, start + size)));
      }
      for (const window of result.rms) {
        expect(rms(music[0]!, window.from, window.to), `${window.from}～${window.to} 秒`).toBeCloseTo(window.value, 5);
      }
    });
  }

  it("沒有人聲時音樂原封不動", () => {
    const music = generate(reference.ducking.music);
    const before = music[0]!.slice();
    new Ducker().processInPlace(music, [new Float32Array(music[0]!.length), new Float32Array(music[0]!.length)]);
    expect(music[0]).toEqual(before);
  });

  it("壓縮曲線：門檻以下 1 倍、膝部連續、門檻以上 8:1", () => {
    const ducker = new Ducker();
    expect(ducker.gainFor(0.0149 ** 2)).toBeCloseTo(1, 2);
    // 遠高於門檻：人聲每大 8 dB，音樂只少 7 dB 的「多出來的部分」→ 輸出 = 門檻 + (輸入 − 門檻)/8。
    const loud = 0.5;
    const expected = Math.exp((Math.log(loud) - Math.log(0.025)) / 8 + Math.log(0.025) - Math.log(loud));
    expect(ducker.gainFor(loud ** 2)).toBeCloseTo(expected, 6);
    let previous = 1;
    for (let level = 0.015; level < 0.05; level += 0.0005) {
      const gain = ducker.gainFor(level ** 2);
      expect(gain).toBeLessThanOrEqual(previous + 1e-9);
      expect(previous - gain).toBeLessThan(0.02);
      previous = gain;
    }
  });
});

describe("拉平（Editkin 的 loudnorm：−18 LUFS、範圍 11 LU）", () => {
  it("大聲、小 9 LU、大聲三段：和 ffmpeg loudnorm 的結果接近", () => {
    const program = generate(reference.leveling.program);
    const meter = new LoudnessMeter();
    meter.push(program);
    const gains = levelingGains(meter.energies())!;
    new GainCurve(gains).applyInPlace(program, 0);
    const [first, quiet, last] = reference.leveling.sections;
    expect(Math.abs(integrated(slice(program, quiet!.from, quiet!.to)) - quiet!.integrated)).toBeLessThan(0.3);
    // ffmpeg 是邊播邊算：最後一段已經穩定，和它比 0.5 LU；第一段 ffmpeg 還在用前 3 秒估的值（偏小），差距放寬到 1.5 LU。
    expect(Math.abs(integrated(slice(program, last!.from, last!.to)) - last!.integrated)).toBeLessThan(0.5);
    expect(Math.abs(integrated(slice(program, first!.from, first!.to)) - first!.integrated)).toBeLessThan(1.5);
    expect(Math.abs(integrated(program) - reference.leveling.integrated)).toBeLessThan(0.5);
  });

  it("響度一致的影片：整支同一個固定增益，拉到 −18 LUFS", () => {
    const program = generate({ segments: [{ seconds: 6, tones: [{ frequency: 1000, amplitude: 0.05 }] }] });
    const meter = new LoudnessMeter();
    meter.push(program);
    const gains = levelingGains(meter.energies())!;
    const expected = dbToGain(EDITKIN_LOUDNESS.target - integrated(program));
    for (const gain of gains) expect(gain).toBeCloseTo(expected, 4);
    new GainCurve(gains).applyInPlace(program, 0);
    expect(integrated(program)).toBeCloseTo(-18, 1);
  });

  it("停頓、環境聲（比整體小 10 LU 以上）不跟著放大：沿用前面講話的增益", () => {
    const program = generate({
      segments: [
        { seconds: 5, tones: [{ frequency: 1000, amplitude: 0.1 }] },
        { seconds: 5, tones: [{ frequency: 1000, amplitude: 0.003 }] },
        { seconds: 5, tones: [{ frequency: 1000, amplitude: 0.1 }] },
      ],
    });
    const meter = new LoudnessMeter();
    meter.push(program);
    const gains = levelingGains(meter.energies())!;
    const speech = gains[20]!;
    // 交界那幾個 400 毫秒區塊一半講話一半停頓，會讓沿用的增益多一點點（0.4 dB 左右）；只照 loudnorm 的做法會多 6 dB。
    expect(Math.abs(decibels(gains[75]! / speech))).toBeLessThan(0.5);
    expect(Math.abs(decibels(gains[140]! / speech))).toBeLessThan(0.5);
  });

  it("小聲講話中間突然很大聲一下（拍手）：講話照樣拉到 −18 附近，拍手附近的講話也不會被壓小（大聲那下交給限幅器）", () => {
    const speech = { frequency: 1000, amplitude: 0.05 };
    const program = generate({ segments: [{ seconds: 3, tones: [speech] }, { seconds: 0.3, tones: [{ frequency: 1000, amplitude: 1 }] }, { seconds: 2.7, tones: [speech] }] });
    const meter = new LoudnessMeter();
    meter.push(program);
    const gains = levelingGains(meter.energies())!;
    expect(Math.abs(decibels(gains[26]! / gains[5]!))).toBeLessThan(1);
    new GainCurve(gains).applyInPlace(program, 0);
    // 只看能量的做法：拍手佔了大半能量，講話全低於門檻，整支被壓 14 dB（講話剩 −40 LUFS）。
    // 這裡拍手壓到「附近 +8 LU」後還是算一點：6 秒的影片裡佔 1/10，講話在 −20 左右（40 秒的影片是 −18.3）。
    for (const [from, to] of [[0.5, 2.5], [4, 5.5]] as const) {
      expect(integrated(slice(program, from, to))).toBeGreaterThan(-20.5);
      expect(integrated(slice(program, from, to))).toBeLessThan(-17.5);
    }
  });

  it("一大段小聲講話＋一段 5 秒的大聲音樂：講話不會被當成停頓（拉到範圍下緣 −23.5），音樂不超過上緣 −12.5", () => {
    const program = generate({ segments: [{ seconds: 20, tones: [{ frequency: 1000, amplitude: 0.0316 }] }, { seconds: 5, tones: [{ frequency: 1000, amplitude: 0.4 }] }] });
    const meter = new LoudnessMeter();
    meter.push(program);
    const gains = levelingGains(meter.energies())!;
    new GainCurve(gains).applyInPlace(program, 0);
    // 只看能量的做法：講話低於門檻，沿用音樂的增益（−10 dB），講話剩 −40 LUFS。
    expect(integrated(slice(program, 2, 15))).toBeGreaterThan(-24);
    expect(integrated(slice(program, 21.5, 24))).toBeLessThan(-12);
  });

  it("大部分是環境聲、只講幾秒：環境聲不會被當成內容放大（沿用講話的增益）", () => {
    const voice = { frequency: 1000, amplitude: 0.056 };
    const noise = { frequency: 1000, amplitude: 0.0018 };
    const program = generate({ segments: [{ seconds: 10, tones: [noise] }, { seconds: 3, tones: [voice] }, { seconds: 10, tones: [noise] }] });
    const meter = new LoudnessMeter();
    meter.push(program);
    const gains = levelingGains(meter.energies())!;
    const speech = gains[115]!;
    expect(decibels(speech)).toBeCloseTo(-18 - integrated(generate({ segments: [{ seconds: 3, tones: [voice] }] })), 0);
    expect(Math.abs(decibels(gains[30]! / speech))).toBeLessThan(1);
    expect(Math.abs(decibels(gains[200]! / speech))).toBeLessThan(1);
  });

  it("全片沒有聲音：不調整（回傳 null）", () => {
    expect(levelingGains(new Float64Array(200))).toBeNull();
  });

  it(`幾乎沒聲音的影片最多放大 ${MAX_LEVELING_DB} dB`, () => {
    const program = generate({ segments: [{ seconds: 3, tones: [{ frequency: 1000, amplitude: 0.0005 }] }] });
    const meter = new LoudnessMeter();
    meter.push(program);
    const gains = levelingGains(meter.energies())!;
    for (const gain of gains) expect(gain).toBeCloseTo(dbToGain(MAX_LEVELING_DB), 3);
  });

  it("增益在每 100 毫秒的中心之間線性內插，不會一階一階地跳", () => {
    const curve = new GainCurve(new Float32Array([1, 2, 4]));
    expect(curve.at(LOUDNESS_BLOCK / 2 - 0.5)).toBeCloseTo(1, 6);
    expect(curve.at(LOUDNESS_BLOCK - 0.5)).toBeCloseTo(1.5, 6);
    expect(curve.at(LOUDNESS_BLOCK * 1.5 - 0.5)).toBeCloseTo(2, 6);
    expect(curve.at(-100)).toBe(1);
    expect(curve.at(1e9)).toBe(4);
    let previous = curve.at(0);
    for (let sample = 1; sample < LOUDNESS_BLOCK * 3; sample += 1) {
      const gain = curve.at(sample);
      expect(Math.abs(gain - previous)).toBeLessThan(0.001);
      previous = gain;
    }
  });
});

describe("真實峰值限幅器", () => {
  const ceiling = -3;

  function run(limiter: TruePeakLimiter, input: Float32Array[], sizes: number[] = [input[0]!.length]): Float32Array[] {
    const output = input.map((channel) => new Float32Array(channel.length));
    let start = 0;
    let turn = 0;
    while (start < input[0]!.length) {
      const size = Math.min(sizes[turn++ % sizes.length]!, input[0]!.length - start);
      const piece = limiter.process(input.map((channel) => channel.subarray(start, start + size)));
      piece.forEach((channel, index) => output[index]!.set(channel, start));
      start += size;
    }
    return output;
  }

  it("沒超過上限：原封不動，只是晚 latency 個樣本", () => {
    const input = generate({ segments: [{ seconds: 0.5, tones: [{ frequency: 440, amplitude: 0.5 }] }] });
    const limiter = new TruePeakLimiter(ceiling);
    const output = run(limiter, input);
    for (let index = limiter.latency; index < input[0]!.length; index += 1) expect(output[0]![index]).toBe(input[0]![index - limiter.latency]);
    for (let index = 0; index < limiter.latency; index += 1) expect(output[0]![index]).toBe(0);
  });

  it("超過上限：真實峰值壓在上限以內（含取樣點之間）", () => {
    const input = generate({
      segments: [
        { seconds: 0.3, tones: [{ frequency: 440, amplitude: 0.2 }] },
        { seconds: 0.3, tones: [{ frequency: 440, amplitude: 1.6 }, { frequency: 11000, amplitude: 0.4, phase: 1 }] },
        { seconds: 0.3, tones: [{ frequency: 9000, amplitude: 1.2, phase: 0.7 }] },
      ],
    });
    // 尖峰：一個樣本突然很大（打擊聲）。
    input[0]![12345] = 2;
    input[1]![12345] = -2;
    const limiter = new TruePeakLimiter(ceiling);
    // 尾巴補一段靜音讓限幅器把最後的樣本吐完：量測時陣列從中間截斷，插值會在斷點算出假的峰值。
    const padded = input.map((channel) => {
      const longer = new Float32Array(channel.length + limiter.latency + 64);
      longer.set(channel);
      return longer;
    });
    const output = run(limiter, padded);
    expect(decibels(truePeak(output))).toBeLessThan(ceiling + 0.1);
  });

  it("一開頭就很大聲：開頭幾毫秒也壓得住", () => {
    const tone = generate({ segments: [{ seconds: 0.2, tones: [{ frequency: 9000, amplitude: 1.2, phase: 0.7 }] }] });
    const limiter = new TruePeakLimiter(ceiling);
    const input = tone.map((channel) => {
      const longer = new Float32Array(channel.length + limiter.latency + 64);
      longer.set(channel);
      return longer;
    });
    const output = run(limiter, input);
    expect(decibels(truePeak(output))).toBeLessThan(ceiling + 0.1);
  });

  it("增益變化平順：相鄰樣本的增益差不超過 1/(往前看的長度+1)（不會喀一聲）", () => {
    const total = RATE;
    const input = [new Float32Array(total).fill(0.1), new Float32Array(total).fill(0.1)];
    for (let index = total / 2; index < total; index += 1) {
      input[0]![index] = 1.5;
      input[1]![index] = 1.5;
    }
    const limiter = new TruePeakLimiter(ceiling);
    const output = run(limiter, input);
    let previous = 1;
    for (let index = limiter.latency; index < total; index += 1) {
      const gain = output[0]![index]! / input[0]![index - limiter.latency]!;
      expect(Math.abs(gain - previous)).toBeLessThanOrEqual(1 / 241 + 1e-6);
      previous = gain;
    }
    expect(previous).toBeCloseTo(dbToGain(ceiling) / 1.5, 3);
  });

  it("大聲過後慢慢回復（約 100 毫秒），不是馬上彈回來", () => {
    const total = RATE;
    const input = [new Float32Array(total).fill(0.5), new Float32Array(total).fill(0.5)];
    for (let index = 0; index < RATE / 4; index += 1) {
      input[0]![index] = 1.5;
      input[1]![index] = 1.5;
    }
    const limiter = new TruePeakLimiter(ceiling);
    const output = run(limiter, input);
    const gainAt = (seconds: number) => output[0]![Math.round(seconds * RATE) + limiter.latency]! / 0.5;
    expect(gainAt(0.26)).toBeLessThan(0.7);
    expect(gainAt(0.35)).toBeGreaterThan(gainAt(0.26));
    expect(gainAt(0.8)).toBeGreaterThan(0.99);
  });

  it("分成不規則的小段處理，結果和一次處理完全一樣", () => {
    const input = generate({ segments: [{ seconds: 0.5, tones: [{ frequency: 440, amplitude: 1.4 }, { frequency: 7000, amplitude: 0.3 }] }] });
    const once = run(new TruePeakLimiter(ceiling), input);
    const pieces = run(new TruePeakLimiter(ceiling), input, [1, 7, 480, 4800, 13, 999]);
    expect(pieces[0]).toEqual(once[0]);
    expect(pieces[1]).toEqual(once[1]);
  });
});

describe("淡入淡出", () => {
  it("背景音樂：每頭最多 1.2 秒，短的音樂用長度的 1/5（Editkin 0.15）", () => {
    expect(musicFadeSeconds(30)).toBe(1.2);
    expect(musicFadeSeconds(5)).toBe(1);
    expect(musicFadeSeconds(2)).toBeCloseTo(0.4, 9);
    expect(musicFadeSeconds(0)).toBe(0);
  });

  it("直線上升、下降；淡入淡出是 0 的那頭不淡", () => {
    expect(edgeFade(0, 10, 1, 1)).toBe(0);
    expect(edgeFade(0.25, 10, 1, 1)).toBeCloseTo(0.25, 9);
    expect(edgeFade(5, 10, 1, 1)).toBe(1);
    expect(edgeFade(9.5, 10, 1, 1)).toBeCloseTo(0.5, 9);
    expect(edgeFade(10, 10, 1, 1)).toBe(0);
    expect(edgeFade(0, 10, 0, 0)).toBe(1);
    expect(edgeFade(-1, 10, 1, 0)).toBe(0);
  });

  it("整支影片的淡入淡出：太短的影片每頭最多一半", () => {
    expect(programFade(10, 1)).toEqual({ fadeIn: 1, fadeOut: 1 });
    expect(programFade(1.5, 1)).toEqual({ fadeIn: 0.75, fadeOut: 0.75 });
    expect(programFade(10, 0)).toEqual({ fadeIn: 0, fadeOut: 0 });
  });
});

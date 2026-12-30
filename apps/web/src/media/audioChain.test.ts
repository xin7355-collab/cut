import { describe, expect, it } from "vitest";
import { alignedReader, masterReader, measureParts, measureProgram, mixReader, premixReader, sanitizeInPlace, sumReader, type AudioReader, type DelayedProcessor } from "./audioChain";
import { Ducker, EDITKIN_LOUDNESS, GainCurve, levelingGains, LoudnessMeter, programLoudness, truePeak, TruePeakLimiter } from "./mastering";

const RATE = 48_000;

/** 從整段陣列依序讀；讀過頭補靜音（和混音器一樣：片段都結束後就是無聲）。 */
function arrayReader(channels: Float32Array[]): AudioReader & { readCount: number } {
  let position = 0;
  const state = {
    readCount: 0,
    async read(frames: number) {
      state.readCount += 1;
      const out = channels.map((channel) => {
        const piece = new Float32Array(frames);
        piece.set(channel.subarray(Math.min(position, channel.length), Math.min(position + frames, channel.length)));
        return piece;
      });
      position += frames;
      return out;
    },
  };
  return state;
}

/** 依不規則的大小一直讀，接成一整段（測試「切法不影響結果」）。 */
async function readAll(reader: AudioReader, total: number, sizes = [4800]): Promise<Float32Array[]> {
  const out = [new Float32Array(total), new Float32Array(total)];
  for (let position = 0, step = 0; position < total; step += 1) {
    const frames = Math.min(sizes[step % sizes.length]!, total - position);
    const piece = await reader.read(frames);
    out[0]!.set(piece[0]!, position);
    out[1]!.set(piece[1] ?? piece[0]!, position);
    position += frames;
  }
  return out;
}

function tone(seconds: number, frequency: number, amplitude: number): Float32Array[] {
  const data = Float32Array.from({ length: Math.round(seconds * RATE) }, (_, index) => amplitude * Math.sin((2 * Math.PI * frequency * index) / RATE));
  return [data, data.slice()];
}

/** 純延遲的假處理器（像降噪：輸出比輸入晚 latency 個樣本）。 */
class Delay implements DelayedProcessor {
  private readonly history: Float32Array[];
  constructor(readonly latency: number) {
    this.history = [new Float32Array(latency), new Float32Array(latency)];
  }
  process(input: readonly Float32Array[]): Float32Array[] {
    return input.map((channel, index) => {
      const joined = new Float32Array(this.latency + channel.length);
      joined.set(this.history[index]!);
      joined.set(channel, this.latency);
      this.history[index] = joined.slice(channel.length);
      return joined.slice(0, channel.length);
    });
  }
}

function rms(data: Float32Array, from: number, to: number): number {
  let energy = 0;
  for (let index = from; index < to; index += 1) energy += data[index]! * data[index]!;
  return Math.sqrt(energy / (to - from));
}

function loudness(channels: Float32Array[]): number {
  const meter = new LoudnessMeter();
  meter.push(channels);
  return programLoudness(meter.energies());
}

describe("sumReader（人聲＋音效）", () => {
  it("兩路相加；少一路就是另一路，都沒有是 null；單聲道的那路兩邊都加", async () => {
    const voice = () => arrayReader([new Float32Array(4).fill(0.25), new Float32Array(4).fill(0.5)]);
    const effect = () => arrayReader([new Float32Array(2).fill(0.125)]);
    expect((await sumReader(voice(), effect())!.read(4)).map((channel) => [...channel])).toEqual([[0.375, 0.375, 0.25, 0.25], [0.625, 0.625, 0.5, 0.5]]);
    const only = voice();
    expect(sumReader(only, null)).toBe(only);
    expect(sumReader(null, only)).toBe(only);
    expect(sumReader(null, null)).toBeNull();
  });
});

describe("mixReader", () => {
  it("依序向混音器要下一段；非數字歸零（不讓一個壞樣本弄壞後面有狀態的處理）", async () => {
    const asked: [number, number][] = [];
    const reader = mixReader({
      async render(start, frames) {
        asked.push([start, frames]);
        const left = new Float32Array(frames).fill(0.5);
        left[0] = Number.NaN;
        left[1] = Number.POSITIVE_INFINITY;
        return [left, new Float32Array(frames).fill(-2)];
      },
    });
    const first = await reader.read(10);
    await reader.read(7);
    expect(asked).toEqual([[0, 10], [10, 7]]);
    expect(Array.from(first[0]!.subarray(0, 3))).toEqual([0, 0, 0.5]);
    // 超過 1 不在這裡削：交給最後的限幅器。
    expect(first[1]![0]).toBe(-2);
  });

  it("sanitizeInPlace 只動非數字", () => {
    const channel = Float32Array.from([Number.NaN, -3, 0.25, Number.NEGATIVE_INFINITY]);
    sanitizeInPlace([channel]);
    expect(Array.from(channel)).toEqual([0, -3, 0.25, 0]);
  });
});

describe("alignedReader（補回處理延遲）", () => {
  it("純延遲的處理：讀到的每個樣本都和原本的時間對齊，切法不影響", async () => {
    const source = tone(1, 440, 0.3);
    source[0]![1000] = 0.9;
    const aligned = await readAll(alignedReader(arrayReader(source), new Delay(960)), RATE, [480, 1000, 333]);
    expect(Array.from(aligned[0]!)).toEqual(Array.from(source[0]!));
    expect(Array.from(aligned[1]!)).toEqual(Array.from(source[1]!));
  });

  it("沒有延遲的處理不多讀", async () => {
    const source = arrayReader(tone(0.1, 440, 0.3));
    const reader = alignedReader(source, new Delay(0));
    await reader.read(100);
    expect(source.readCount).toBe(1);
  });

  it("真的限幅器：沒超過上限時原封不動、時間對齊", async () => {
    const source = tone(1, 1000, 0.1);
    source[0]![2000] = 0.3;
    const out = await readAll(alignedReader(arrayReader(source), new TruePeakLimiter(-3)), RATE, [4800, 777]);
    for (let index = 0; index < RATE; index += 97) expect(out[0]![index]).toBeCloseTo(source[0]![index]!, 6);
    expect(out[0]![2000]).toBeCloseTo(0.3, 6);
  });
});

describe("premixReader（人聲＋背景音樂）", () => {
  it("有人聲時音樂被壓低（和直接用 Ducker 一樣），再和人聲相加", async () => {
    const voice = tone(2, 300, 0.2);
    const music = tone(2, 2000, 0.0625);
    const mixed = await readAll(premixReader(arrayReader(voice), arrayReader(music), new Ducker()), 2 * RATE, [4800, 1234]);
    const expectedMusic = tone(2, 2000, 0.0625);
    new Ducker().processInPlace(expectedMusic, voice);
    for (let index = 0; index < 2 * RATE; index += 101) expect(mixed[0]![index]).toBeCloseTo(voice[0]![index]! + expectedMusic[0]![index]!, 6);
    // 後半段的音樂明顯比原本小（人聲一直在講）。
    const musicOnly = mixed[0]!.map((value, index) => value - voice[0]![index]!);
    expect(rms(musicOnly, RATE, 2 * RATE)).toBeLessThan(0.5 * rms(music[0]!, RATE, 2 * RATE));
  });

  it("只有音樂、只有人聲、都沒有（靜音）", async () => {
    const music = tone(0.5, 2000, 0.1);
    const onlyMusic = await readAll(premixReader(null, arrayReader(music), new Ducker()), RATE / 2);
    expect(Array.from(onlyMusic[0]!)).toEqual(Array.from(music[0]!));
    const voice = tone(0.5, 300, 0.1);
    const onlyVoice = await readAll(premixReader(arrayReader(voice), null, null), RATE / 2);
    expect(Array.from(onlyVoice[0]!)).toEqual(Array.from(voice[0]!));
    const nothing = await readAll(premixReader(null, null, null), RATE / 2);
    expect(nothing[0]!.every((value) => value === 0) && nothing[1]!.every((value) => value === 0)).toBe(true);
  });

  it("沒有閃避（ducker 是 null）時直接相加", async () => {
    const mixed = await readAll(premixReader(arrayReader(tone(0.2, 300, 0.2)), arrayReader(tone(0.2, 300, 0.2)), null), RATE / 5);
    expect(mixed[0]![1000]).toBeCloseTo(2 * tone(0.2, 300, 0.2)[0]![1000]!, 6);
  });
});

describe("masterReader（拉平 → 限幅 → 淡入淡出）", () => {
  it("整條鏈：先量再輸出，整支調到 −18 LUFS，切法不影響結果", async () => {
    const seconds = 8;
    const source = tone(seconds, 1000, 0.03);
    const energies = await measureProgram(arrayReader(source), seconds * RATE, { sampleRate: RATE });
    const gains = levelingGains(energies)!;
    const build = () =>
      masterReader(arrayReader(source), { leveling: new GainCurve(gains), limiter: new TruePeakLimiter(EDITKIN_LOUDNESS.truePeak), fadeIn: 0, fadeOut: 0, duration: seconds, sampleRate: RATE });
    const out = await readAll(build(), seconds * RATE, [4800]);
    const again = await readAll(build(), seconds * RATE, [1000, 7777, 48000]);
    expect(Array.from(again[0]!)).toEqual(Array.from(out[0]!));
    expect(loudness(out)).toBeCloseTo(-18, 1);
  });

  it("突然很大聲的地方被限幅器壓在 −3 dBTP 以下，不是削成方波", async () => {
    const seconds = 6;
    const source = tone(seconds, 440, 0.05);
    // 中間 0.3 秒突然大 20 倍（拍手、碰到麥克風）。
    for (let index = 3 * RATE; index < 3.3 * RATE; index += 1) {
      source[0]![index]! *= 20;
      source[1]![index]! *= 20;
    }
    const energies = await measureProgram(arrayReader(source), seconds * RATE, { sampleRate: RATE });
    const out = await readAll(
      masterReader(arrayReader(source), { leveling: new GainCurve(levelingGains(energies)!), limiter: new TruePeakLimiter(-3), fadeIn: 0, fadeOut: 0, duration: seconds, sampleRate: RATE }),
      seconds * RATE,
    );
    expect(20 * Math.log10(truePeak(out))).toBeLessThanOrEqual(-3 + 0.1);
    // 拉平沒有因為這一下大聲把整段壓小：前後的講話照樣在 −18 附近（短影片約 −20，見 mastering.test.ts），大聲那下是限幅器壓的。
    expect(loudness(out.map((channel) => channel.slice(0.5 * RATE, 2.5 * RATE)))).toBeGreaterThan(-20.5);
    // 限幅是平順的增益，不是削掉：峰值附近沒有一整排一樣的值。
    let flat = 0;
    for (let index = 3 * RATE + 1; index < 3.3 * RATE; index += 1) if (out[0]![index] === out[0]![index - 1] && Math.abs(out[0]![index]!) > 0.5) flat += 1;
    expect(flat).toBe(0);
  });

  it("不拉平（原音）時只限幅：沒超過上限的聲音原封不動", async () => {
    const source = tone(1, 500, 0.2);
    const out = await readAll(masterReader(arrayReader(source), { leveling: null, limiter: new TruePeakLimiter(-1), fadeIn: 0, fadeOut: 0, duration: 1, sampleRate: RATE }), RATE);
    for (let index = 0; index < RATE; index += 89) expect(out[0]![index]).toBeCloseTo(source[0]![index]!, 6);
  });

  it("開頭結尾淡入淡出（直線）", async () => {
    const constant = [new Float32Array(2 * RATE).fill(0.25), new Float32Array(2 * RATE).fill(0.25)];
    const out = await readAll(masterReader(arrayReader(constant), { leveling: null, limiter: new TruePeakLimiter(-1), fadeIn: 0.5, fadeOut: 0.5, duration: 2, sampleRate: RATE }), 2 * RATE, [1000]);
    expect(out[0]![0]).toBe(0);
    expect(out[0]![RATE / 4]).toBeCloseTo(0.125, 5);
    expect(out[1]![RATE]).toBeCloseTo(0.25, 5);
    expect(out[0]![2 * RATE - RATE / 4]).toBeCloseTo(0.125, 5);
    expect(out[0]![2 * RATE - 1]).toBeLessThan(0.0001);
  });
});

describe("measureProgram", () => {
  it("一秒一秒量的結果和一次量完一樣；進度到 1；可以取消", async () => {
    const source = tone(3.25, 700, 0.1);
    const progress: number[] = [];
    const energies = await measureProgram(arrayReader(source), source[0]!.length, { sampleRate: RATE, onProgress: (fraction) => progress.push(fraction) });
    const meter = new LoudnessMeter();
    meter.push(source);
    expect(Array.from(energies)).toEqual(Array.from(meter.energies()));
    expect(progress.at(-1)).toBe(1);
    expect(progress.length).toBe(4);

    const controller = new AbortController();
    controller.abort();
    await expect(measureProgram(arrayReader(source), source[0]!.length, { sampleRate: RATE, signal: controller.signal })).rejects.toThrow();
  });
});

describe("measureParts（輸出前檢查）", () => {
  const energies = (channels: Float32Array[]) => {
    const meter = new LoudnessMeter();
    meter.push(channels);
    return meter.energies();
  };
  const closeTo = (actual: Float64Array, expected: Float64Array) => {
    expect(actual.length).toBe(expected.length);
    actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index]!, 9));
  };

  it("前景是人聲加音效，音樂照輸出的做法壓低過；人聲在加上音效之前先交出來", async () => {
    const [voice, effects, music] = [tone(2.5, 440, 0.2), tone(1.2, 990, 0.1), tone(2.5, 150, 0.1)];
    const total = Math.round(2.5 * RATE);
    const heard: number[] = [];
    const parts = await measureParts({ voice: arrayReader(voice), effects: arrayReader(effects), music: arrayReader(music) }, total, { sampleRate: RATE, onVoice: ([left]) => heard.push(...left!.slice(0, 3)) });
    const front = voice.map((channel) => channel.map((value, index) => value + (effects[0]![index] ?? 0)));
    const bed = music.map((channel) => channel.slice());
    new Ducker().processInPlace(bed, front);
    closeTo(parts.front, energies(front));
    closeTo(parts.music, energies(bed));
    expect(programLoudness(parts.music), "講話時音樂壓低了").toBeLessThan(loudness(music) - 3);
    expect(heard, "每一秒的開頭都還沒加音效").toEqual([0, 1, 2].flatMap((second) => [...voice[0]!.slice(second * RATE, second * RATE + 3)]));
  });

  it("只有音樂時不壓低；少的那一路是無聲；進度到 1；可以取消", async () => {
    const music = tone(1.5, 150, 0.1);
    const progress: number[] = [];
    const only = await measureParts({ voice: null, effects: null, music: arrayReader(music) }, music[0]!.length, { sampleRate: RATE, onProgress: (fraction) => progress.push(fraction) });
    closeTo(only.music, energies(music));
    expect([...only.front].every((energy) => energy === 0)).toBe(true);
    expect(progress.at(-1)).toBe(1);
    const talk = await measureParts({ voice: arrayReader(music), effects: null, music: null }, music[0]!.length, { sampleRate: RATE });
    closeTo(talk.front, energies(music));
    expect([...talk.music].every((energy) => energy === 0)).toBe(true);
    await expect(measureParts({ voice: null, effects: null, music: null }, RATE, { sampleRate: RATE, signal: AbortSignal.abort() })).rejects.toThrow();
  });
});

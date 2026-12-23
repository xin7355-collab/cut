import { describe, expect, it } from "vitest";
import { timedDuration, type ClipTiming, type SpeedPoint } from "@cut/project-adapter";
import { AudioMixer, OUTPUT_SAMPLE_RATE, type PcmChunk, type PcmSource } from "./audio";
import { stretchedSource, stretchRange } from "./timeStretch";

const FPS = 30;
const timing = (patch: Partial<ClipTiming>): ClipTiming => ({ source: 4, rate: 1, curve: null, reverse: false, sound: "keep", ...patch });

/** 像解碼器一樣，一塊一塊送 from～to 秒的聲音；記下送了多少塊。 */
function decoder(signal: (seconds: number) => number, rate: number, from: number, to: number): PcmSource & { maxHeld: number } {
  let position = Math.round(from * rate);
  const end = Math.round(to * rate);
  return {
    maxHeld: 0,
    async next(): Promise<PcmChunk | null> {
      if (position >= end) return null;
      const count = Math.min(1024, end - position);
      const start = position;
      position += count;
      return { timestamp: start / rate, sampleRate: rate, channels: [Float32Array.from({ length: count }, (_, index) => signal((start + index) / rate))] };
    },
    close: () => undefined,
  };
}

/** 變速後的聲音（48 kHz、整段接起來）。片段用素材的第 1 秒開始。 */
async function stretch(signal: (seconds: number) => number, value: ClipTiming, rate = 44_100): Promise<Float32Array> {
  const duration = timedDuration(value, FPS);
  const options = { timing: value, duration, sourceStart: 1 };
  const range = stretchRange(options);
  const mixer = new AudioMixer([{ start: 0, end: duration, offset: 0, volume: 1 }], async () => stretchedSource(decoder(signal, rate, range.from, range.to), options));
  const total = Math.round(duration * OUTPUT_SAMPLE_RATE);
  const out = new Float32Array(total);
  for (let start = 0; start < total; start += OUTPUT_SAMPLE_RATE) {
    out.set((await mixer.render(start, Math.min(OUTPUT_SAMPLE_RATE, total - start)))[0]!, start);
  }
  await mixer.close();
  return out;
}

/** 某個頻率在 from～to 秒有多大（正弦波的振幅）。 */
function level(data: Float32Array, frequency: number, from: number, to: number): number {
  const start = Math.round(from * OUTPUT_SAMPLE_RATE);
  const end = Math.round(to * OUTPUT_SAMPLE_RATE);
  let real = 0;
  let imaginary = 0;
  for (let index = start; index < end; index += 1) {
    const angle = (2 * Math.PI * frequency * index) / OUTPUT_SAMPLE_RATE;
    real += data[index]! * Math.cos(angle);
    imaginary += data[index]! * Math.sin(angle);
  }
  return (2 * Math.hypot(real, imaginary)) / (end - start);
}

const sine = (frequency: number, amplitude = 0.5) => (seconds: number) => amplitude * Math.sin(2 * Math.PI * frequency * seconds);

describe("變速後的聲音", () => {
  it("維持音高：快 2 倍、慢一半，440 Hz 還是 440 Hz、一樣大聲", async () => {
    for (const rate of [2, 0.5, 1.5, 0.75]) {
      const out = await stretch(sine(440), timing({ rate }));
      const length = out.length / OUTPUT_SAMPLE_RATE;
      expect(length).toBeCloseTo(4 / rate, 1);
      expect(level(out, 440, 0.2, length - 0.2), `${rate} 倍`).toBeGreaterThan(0.45);
      expect(level(out, 440, 0.2, length - 0.2), `${rate} 倍`).toBeLessThan(0.55);
      expect(level(out, 440 * rate, 0.2, length - 0.2)).toBeLessThan(0.05);
    }
  });

  it("跟著變快變慢：快 2 倍變 880 Hz，慢一半變 220 Hz", async () => {
    for (const [rate, expected] of [[2, 880], [0.5, 220]] as const) {
      const out = await stretch(sine(440), timing({ rate, sound: "tape" }));
      const length = out.length / OUTPUT_SAMPLE_RATE;
      expect(level(out, expected, 0.1, length - 0.1)).toBeGreaterThan(0.45);
      expect(level(out, 440, 0.1, length - 0.1)).toBeLessThan(0.05);
    }
  });

  it("快轉時超過人耳範圍的高音不會折成低音雜訊", async () => {
    // 15 kHz 快 4 倍是 60 kHz：取樣率 44.1 kHz 放不下，直接抽樣會折成 15.9 kHz。平均後要小很多。
    const out = await stretch(sine(15_000), timing({ rate: 4, sound: "tape" }));
    expect(level(out, 15_900, 0.1, 0.9)).toBeLessThan(0.1);
  });

  it("聲音和畫面對得上：素材第 2 秒的一聲，2 倍速時在第 1 秒、曲線變速時在算出來的位置", async () => {
    // 片段從素材第 1 秒開始：素材的第 3 秒 = 片段用掉 2 秒素材。
    const click = (seconds: number) => (Math.abs(seconds - 3) < 0.01 ? 0.8 * Math.sin(2 * Math.PI * 1000 * seconds) : 0);
    const curve: SpeedPoint[] = [[0, 0.5], [1, 1.5]];
    // 曲線平均 1 倍、從慢到快：用掉一半素材的位置 u 滿足 0.5u + 0.5u² = 0.5 → u = 0.618。
    for (const [value, expected] of [[timing({ rate: 2 }), 1], [timing({ rate: 0.5 }), 4], [timing({ curve }), 4 * 0.618]] as const) {
      for (const sound of ["keep", "tape"] as const) {
        const out = await stretch(click, { ...value, sound });
        let peak = 0;
        out.forEach((sample, index) => {
          if (Math.abs(sample) > Math.abs(out[peak]!)) peak = index;
        });
        expect(peak / OUTPUT_SAMPLE_RATE, `${sound} ${JSON.stringify(value)}`).toBeGreaterThan(expected - 0.04);
        expect(peak / OUTPUT_SAMPLE_RATE, `${sound} ${JSON.stringify(value)}`).toBeLessThan(expected + 0.04);
      }
    }
  });

  it("維持音高但速度剛好 1 倍的地方：聲音原封不動，開頭也不會淡入", async () => {
    const noise = (seconds: number) => 0.3 * Math.sin(seconds * 1234.5) + 0.2 * Math.sin(seconds * 9876.5 + 1);
    const out = await stretch(noise, timing({ rate: 1 }), OUTPUT_SAMPLE_RATE);
    for (const index of [0, 1, 500, 959, 960, 50_000, out.length - 1]) expect(out[index]!).toBeCloseTo(noise(1 + index / OUTPUT_SAMPLE_RATE), 4);
  });

  it("素材比片段短（檔案尾巴沒有聲音）、完全沒有聲音：補靜音，不會卡住", async () => {
    const options = { timing: timing({ rate: 2 }), duration: 2, sourceStart: 1 };
    const short = stretchedSource(decoder(sine(440), 44_100, 0.95, 2), options);
    let count = 0;
    for (let chunk = await short.next(); chunk; chunk = await short.next()) count += chunk.channels[0]!.length;
    expect(count).toBe(2 * 44_100);
    const empty = stretchedSource({ next: async () => null, close: () => undefined }, options);
    expect(await empty.next()).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import { AudioMixer, ClipAudio, clampInPlace, OUTPUT_SAMPLE_RATE, type AudioPlacement, type PcmChunk, type PcmSource } from "./audio";

const RATE = OUTPUT_SAMPLE_RATE;

function source(chunks: PcmChunk[]): PcmSource & { closed: boolean; pulled: number } {
  let index = 0;
  const state = {
    closed: false,
    pulled: 0,
    async next() {
      state.pulled += 1;
      return chunks[index++] ?? null;
    },
    close() {
      state.closed = true;
    },
  };
  return state;
}

/** 像解碼器一樣把連續訊號切成一塊一塊（預設 1024 個取樣一塊，和 AAC 相同）。 */
function chunked(signal: (index: number) => number, rate: number, startSeconds: number, seconds: number, options: { size?: number; channels?: number } = {}): PcmChunk[] {
  const size = options.size ?? 1024;
  const channels = options.channels ?? 1;
  const first = Math.round(startSeconds * rate);
  const total = Math.round(seconds * rate);
  const chunks: PcmChunk[] = [];
  for (let offset = 0; offset < total; offset += size) {
    const count = Math.min(size, total - offset);
    chunks.push({
      timestamp: (first + offset) / rate,
      sampleRate: rate,
      channels: Array.from({ length: channels }, (_, channel) => Float32Array.from({ length: count }, (_, k) => signal(first + offset + k) * (channel === 1 ? -1 : 1))),
    });
  }
  return chunks;
}

const ramp = (index: number) => (index % 1000) / 1000;
const placement = (overrides: Partial<AudioPlacement> = {}): AudioPlacement => ({ start: 0, end: 1, offset: 0, volume: 1, ...overrides });

async function renderAll(placements: AudioPlacement[], sources: PcmChunk[][], totalFrames: number, windowSize: number): Promise<Float32Array[]> {
  const mixer = new AudioMixer(placements, async (_, index) => source(sources[index]!));
  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);
  for (let start = 0; start < totalFrames; start += windowSize) {
    const frames = Math.min(windowSize, totalFrames - start);
    const [l, r] = await mixer.render(start, frames);
    left.set(l!, start);
    right.set(r!, start);
  }
  await mixer.close();
  return [left, right];
}

describe("ClipAudio", () => {
  it("48 kHz、從頭開始：輸出就是原聲；單聲道兩邊一樣", async () => {
    const clip = new ClipAudio(source(chunked(ramp, RATE, 0, 1)), placement());
    const out = [new Float32Array(RATE), new Float32Array(RATE)];
    await clip.mixInto(out, 0);
    for (const index of [0, 1, 999, 1000, 12_345, RATE - 1]) {
      expect(out[0]![index]).toBeCloseTo(ramp(index), 6);
      expect(out[1]![index]).toBeCloseTo(ramp(index), 6);
    }
  });

  it("片段從時間軸 1 秒開始、用素材的 0.5 秒起：位置對得上，片段之前是靜音", async () => {
    const rampAll = (index: number) => index / (3 * RATE);
    const [left] = await renderAll([placement({ start: 1, end: 2, offset: -0.5 })], [chunked(rampAll, RATE, 0, 3)], 3 * RATE, RATE);
    expect(left![RATE - 1]).toBe(0);
    expect(left![RATE]).toBeCloseTo(rampAll(RATE / 2), 6);
    expect(left![RATE + 1234]).toBeCloseTo(rampAll(RATE / 2 + 1234), 6);
    expect(left![2 * RATE]).toBe(0);
  });

  it("44.1 kHz 換成 48 kHz：1 kHz 正弦波的誤差小於 1%", async () => {
    const rate = 44_100;
    const sine = (index: number) => Math.sin((2 * Math.PI * 1000 * index) / rate);
    const [left] = await renderAll([placement({ end: 1 })], [chunked(sine, rate, 0, 1.1)], RATE, RATE);
    let worst = 0;
    for (let index = 0; index < RATE - 1; index += 1) worst = Math.max(worst, Math.abs(left![index]! - Math.sin((2 * Math.PI * 1000 * index) / RATE)));
    expect(worst).toBeLessThan(0.01);
  });

  it("切成多大的段落處理，結果都一模一樣（不會在段落接縫產生雜音）", async () => {
    const rate = 44_100;
    const sine = (index: number) => 0.8 * Math.sin((2 * Math.PI * 440 * index) / rate);
    const placements = [placement({ start: 0.3, end: 2.7, offset: 1.2 })];
    const input = () => [chunked(sine, rate, 1.4, 2.6, { size: 997, channels: 2 })];
    const whole = await renderAll(placements, input(), 3 * RATE, 3 * RATE);
    for (const windowSize of [RATE, 10_007, 4096]) {
      const pieces = await renderAll(placements, input(), 3 * RATE, windowSize);
      expect(pieces[0]).toEqual(whole[0]);
      expect(pieces[1]).toEqual(whole[1]);
    }
    // 立體聲：測試訊號的右聲道是左聲道反相。
    expect(whole[1]![RATE]).toBeCloseTo(-whole[0]![RATE]!, 6);
    expect(Math.abs(whole[0]![RATE]!)).toBeGreaterThan(0);
  });

  it("時間戳跳號（掉了一塊）補靜音，後面的聲音仍在原本的時間點", async () => {
    const chunks = chunked(ramp, RATE, 0, 1, { size: 4800 });
    chunks.splice(3, 1);
    const [left] = await renderAll([placement()], [chunks], RATE, RATE);
    expect(left![3 * 4800 + 10]).toBe(0);
    expect(left![4 * 4800 + 10]).toBeCloseTo(ramp(4 * 4800 + 10), 6);
  });

  it("同一塊重複送兩次不會變兩倍、也不會讓後面錯位", async () => {
    const chunks = chunked(ramp, RATE, 0, 1, { size: 4800 });
    chunks.splice(2, 0, chunks[2]!);
    const [left] = await renderAll([placement()], [chunks], RATE, RATE);
    expect(left![2 * 4800 + 10]).toBeCloseTo(ramp(2 * 4800 + 10), 6);
    expect(left![5 * 4800 + 10]).toBeCloseTo(ramp(5 * 4800 + 10), 6);
  });

  it("片段在段落中間結束、從段落中間開始", async () => {
    const one = () => 1;
    const [left] = await renderAll([placement({ start: 0.25, end: 0.5, offset: -0.25, volume: 0.5 })], [chunked(one, RATE, 0, 1)], RATE, RATE);
    expect(left![RATE / 4 - 1]).toBe(0);
    expect(left![RATE / 4]).toBeCloseTo(0.5, 6);
    expect(left![RATE / 2 - 1]).toBeCloseTo(0.5, 6);
    expect(left![RATE / 2]).toBe(0);
  });
});

describe("AudioMixer", () => {
  it("重疊的片段相加、乘上各自音量；超過 1 也不削（交給輸出的限幅器，先削會破音）", async () => {
    const constant = (value: number) => () => value;
    const [left] = await renderAll(
      [placement({ end: 1 }), placement({ start: 0.5, end: 1, offset: -0.5 }), placement({ start: 0, end: 0.25, volume: 0.5 })],
      [chunked(constant(0.6), RATE, 0, 1), chunked(constant(0.6), RATE, 0, 1), chunked(constant(0.4), RATE, 0, 1)],
      RATE,
      RATE / 4,
    );
    expect(left![100]).toBeCloseTo(0.8, 6);
    expect(left![RATE / 4 + 100]).toBeCloseTo(0.6, 6);
    expect(left![RATE / 2 + 100]).toBeCloseTo(1.2, 6);
  });

  it("背景音樂頭尾淡入淡出（直線），乘在音量上；切成幾塊混結果一樣", async () => {
    const one = () => 1;
    const music = placement({ start: 1, end: 3, offset: -1, volume: 0.5, fade: 0.4 });
    const [whole] = await renderAll([music], [chunked(one, RATE, 0, 2)], 4 * RATE, 4 * RATE);
    const [pieces] = await renderAll([music], [chunked(one, RATE, 0, 2)], 4 * RATE, 1234);
    expect(Array.from(pieces!)).toEqual(Array.from(whole!));
    expect(whole![RATE - 1]).toBe(0);
    expect(whole![RATE]).toBe(0);
    expect(whole![RATE + 0.2 * RATE]).toBeCloseTo(0.25, 6);
    expect(whole![RATE + 0.4 * RATE]).toBeCloseTo(0.5, 6);
    expect(whole![2 * RATE]).toBeCloseTo(0.5, 6);
    expect(whole![3 * RATE - 0.2 * RATE]).toBeCloseTo(0.25, 6);
    expect(whole![3 * RATE - 1]).toBeLessThan(0.001);
    expect(whole![3 * RATE]).toBe(0);
  });

  it("片段第一次用到才開解碼器、用完就關；沒有聲音的片段（open 回傳 null）略過", async () => {
    const sources = [source(chunked(ramp, RATE, 0, 1)), source(chunked(ramp, RATE, 0, 1))];
    const opened: number[] = [];
    const mixer = new AudioMixer([placement({ end: 0.5 }), placement({ start: 0.6, end: 0.9, offset: -0.6 }), placement({ start: 2, end: 3 })], async (_, index) => {
      opened.push(index);
      return index === 2 ? null : sources[index]!;
    });
    await mixer.render(0, RATE / 4);
    expect(opened).toEqual([0]);
    await mixer.render(RATE / 4, RATE / 4);
    expect(sources[0]!.closed).toBe(true);
    await mixer.render(RATE / 2, RATE / 2);
    expect(opened).toEqual([0, 1]);
    expect(sources[1]!.closed).toBe(true);
    const silent = await mixer.render(2 * RATE, RATE);
    expect(opened).toEqual([0, 1, 2]);
    expect(silent[0]!.every((value) => value === 0)).toBe(true);
    await mixer.close();
  });
});

describe("clampInPlace", () => {
  it("只動超出範圍的值", () => {
    const channel = Float32Array.from([-2, -1, -0.5, 0, 0.5, 1, 3]);
    clampInPlace([channel]);
    expect(Array.from(channel)).toEqual([-1, -1, -0.5, 0, 0.5, 1, 1]);
  });
});

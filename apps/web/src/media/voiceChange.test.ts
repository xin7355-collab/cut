import type { VoiceKind } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { alignedReader } from "./audioChain";
import { voiceEffect } from "./voiceChange";

const RATE = 48_000;
const KINDS = ["deep", "cute", "phone", "robot"] as const;

const signal = (seconds: number, at: (time: number) => number, rate = RATE) => Float32Array.from({ length: Math.round(seconds * rate) }, (_, index) => at(index / rate));
const sine = (frequency: number, level = 0.3) => (time: number) => level * Math.sin(2 * Math.PI * frequency * time);
/** 像人聲：很多倍頻疊起來，每 0.3 秒一個音節。 */
const talk = (pitch: number) => (time: number) => {
  let value = 0;
  for (let harmonic = 1; harmonic <= 15; harmonic += 1) value += Math.sin(2 * Math.PI * pitch * harmonic * time) / harmonic;
  return 0.2 * value * Math.abs(Math.sin((Math.PI * time) / 0.3)) ** 0.5;
};

/** 變聲，並照輸出的做法補回延遲。sizes：一次給幾個取樣，輪流用。 */
async function change(kind: VoiceKind, left: Float32Array, { right = left, sizes = [4800], rate = RATE }: { right?: Float32Array; sizes?: readonly number[]; rate?: number } = {}): Promise<Float32Array[]> {
  let read = 0;
  const source = alignedReader({
    async read(frames) {
      const piece = [left, right].map((channel) => {
        const out = new Float32Array(frames);
        out.set(channel.subarray(Math.min(read, channel.length), Math.min(read + frames, channel.length)));
        return out;
      });
      read += frames;
      return piece;
    },
  }, voiceEffect(kind, rate));
  const out = [new Float32Array(left.length), new Float32Array(left.length)];
  for (let at = 0, turn = 0; at < left.length; turn += 1) {
    const frames = Math.min(sizes[turn % sizes.length]!, left.length - at);
    (await source.read(frames)).forEach((channel, index) => out[index]!.set(channel, at));
    at += frames;
  }
  return out;
}

const rms = (data: Float32Array, from = 0, to = data.length) => Math.sqrt(data.subarray(from, to).reduce((sum, value) => sum + value * value, 0) / (to - from));
/** 這個頻率有多大聲（跳過頭尾 0.2 秒）。 */
function band(data: Float32Array, frequency: number, rate = RATE): number {
  const [from, to] = [Math.round(0.2 * rate), data.length - Math.round(0.2 * rate)];
  let [real, imaginary] = [0, 0];
  for (let index = from; index < to; index += 1) {
    real += data[index]! * Math.cos((2 * Math.PI * frequency * index) / rate);
    imaginary += data[index]! * Math.sin((2 * Math.PI * frequency * index) / rate);
  }
  return (2 * Math.hypot(real, imaginary)) / (to - from);
}
/** 音高（Hz）：和自己錯開多久最像。 */
function pitchOf(data: Float32Array, rate = RATE): number {
  const [from, length] = [Math.round(0.5 * rate), Math.round(0.1 * rate)];
  let [best, most] = [0, 0];
  for (let lag = Math.round(rate / 500); lag <= rate / 60; lag += 1) {
    let [product, energy] = [0, 1e-9];
    for (let index = from; index < from + length; index += 1) {
      product += data[index]! * data[index + lag]!;
      energy += data[index + lag]! ** 2;
    }
    const score = product / Math.sqrt(energy);
    // 錯開兩倍、三倍也一樣像：要多像一點點才換。
    if (score > most * 1.02) [best, most] = [lag, score];
  }
  return rate / best;
}

describe("變聲", () => {
  it.each([[RATE, "deep", 0.78], [RATE, "cute", 1.4], [44_100, "deep", 0.78], [44_100, "cute", 1.4]] as const)("%i Hz、%s：音高變成 %d 倍，長度不變", async (rate, kind, ratio) => {
    for (const pitch of [110, 220, 300]) {
      const [out] = await change(kind, signal(1.2, talk(pitch), rate), { rate });
      expect(out!.length).toBe(Math.round(1.2 * rate));
      expect(Math.abs(pitchOf(out!, rate) / pitch / ratio - 1), `${pitch} Hz`).toBeLessThan(0.02);
    }
    const [tone] = await change(kind, signal(1.5, sine(440), rate), { rate });
    expect(band(tone!, 440 * ratio, rate)).toBeGreaterThan(0.24);
    expect(band(tone!, 440, rate)).toBeLessThan(0.03);
  });

  it("機器人：原本高的、低的都變成同一個音高（每秒 100 下）", async () => {
    for (const pitch of [130, 230]) {
      const [out] = await change("robot", signal(1.2, talk(pitch)));
      expect(pitchOf(out!), `${pitch} Hz`).toBeCloseTo(100, 0);
    }
  });

  it("電話：低音、高音聽不到，中間照舊", async () => {
    const heard = async (frequency: number) => band((await change("phone", signal(1, sine(frequency, 0.1))))[0]!, frequency) / 0.1;
    expect(await heard(1000)).toBeGreaterThan(1.3);
    for (const frequency of [100, 8000]) expect(await heard(frequency), `${frequency} Hz`).toBeLessThan(0.08);
  });

  it.each(KINDS)("%s：時間對得上，嘴型不會慢半拍", async (kind) => {
    const burst = signal(1.5, (time) => (time > 0.6 && time < 0.9 ? talk(180)(time - 0.6) : 0));
    const [out] = await change(kind, burst);
    const centre = (data: Float32Array) => data.reduce((sum, value, index) => sum + value * value * index, 0) / data.reduce((sum, value) => sum + value * value, 0) / RATE;
    expect(Math.abs(centre(out!) - centre(burst))).toBeLessThan(0.012);
    // 講話以外的時候還是安靜的。
    expect(rms(out!, 0, 0.55 * RATE) + rms(out!, 0.96 * RATE)).toBeLessThan(1e-4);
  });

  it.each(KINDS)("%s：大小聲差不多，瞬間最大聲也差不多（預覽沒有限幅器，差太多會爆音）", async (kind) => {
    const input = signal(3, talk(170));
    const [out] = await change(kind, input);
    const louder = (measure: (data: Float32Array) => number) => 20 * Math.log10(measure(out!) / measure(input));
    expect(Math.abs(louder(rms))).toBeLessThan(2.5);
    expect(louder((data) => data.reduce((most, value) => Math.max(most, Math.abs(value)), 0))).toBeLessThan(4);
  });

  it.each(KINDS)("%s：一次給幾個取樣都一樣（預覽一次 128 個，輸出一次一秒）", async (kind) => {
    const input = signal(0.6, talk(200));
    const whole = await change(kind, input, { sizes: [input.length] });
    for (const sizes of [[128], [1, 999, 37]]) expect((await change(kind, input, { sizes }))[0], String(sizes)).toEqual(whole[0]);
  });

  it("低沉、可愛保留左右；左右不一樣的聲音不會跑到另一邊", async () => {
    for (const kind of ["deep", "cute"] as const) {
      const [left, right] = await change(kind, signal(1, talk(200)), { right: new Float32Array(RATE) });
      expect(rms(left!)).toBeGreaterThan(0.05);
      expect(rms(right!)).toBe(0);
    }
  });

  it.each([["deep", 0.78], ["cute", 1.4]] as const)("%s：一小段一小段接起來，接的地方聽不到喀喀聲", async (kind, ratio) => {
    // 三個湊不成同一個音的聲音：每次接都對不齊，要靠一段淡出、一段淡入蓋過去。
    const parts = [170, 437, 1231];
    const [out] = await change(kind, signal(2, (time) => parts.reduce((sum, frequency) => sum + sine(frequency, 0.2)(time), 0)));
    const steps = out!.slice(1).map((value, index) => Math.abs(value - out![index]!));
    const steepest = parts.reduce((sum, frequency) => sum + (0.2 * 2 * Math.PI * frequency * ratio) / RATE, 0);
    expect(steps.reduce((most, step) => Math.max(most, step), 0)).toBeLessThan(1.15 * steepest);
  });

  it("不會改到傳進來的聲音", () => {
    for (const kind of KINDS) {
      const input = signal(0.1, talk(200));
      const before = input.slice();
      voiceEffect(kind, RATE).process([input]);
      expect(input, kind).toEqual(before);
    }
  });

  it.each(KINDS)("%s：沒有聲音的地方還是沒有聲音", async (kind) => {
    expect((await change(kind, new Float32Array(RATE)))[0]!.every((value) => value === 0)).toBe(true);
  });
});

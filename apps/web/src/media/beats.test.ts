import { describe, expect, it } from "vitest";
import { CLEAR_BEAT, findBeats, OnsetMeter, ONSET_RATE, type SongBeats } from "./beats";

const RATE = 48_000;

/** 固定種子的亂數（−1～1，mulberry32）：每次測試都是同一首歌。用 Math.imul 才不會掉位數、變成一直重複的「噪音」。 */
function dice(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 31 - 1;
  };
}

/** 從 at 秒開始加一個聲音：wave(從開頭算起的秒數) → 振幅。 */
function play(out: Float32Array, rate: number, at: number, seconds: number, wave: (time: number) => number): void {
  const from = Math.round(at * rate);
  for (let index = 0; index < seconds * rate && from + index < out.length; index += 1) out[from + index]! += wave(index / rate);
}

type Style = "rock" | "four" | "piano" | "waltz";

/** 合成一首歌：第 index 拍在 beatAt(index) 秒。 */
function song(style: Style, beatAt: (index: number) => number, seconds: number, rate = RATE): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  const random = dice(7);
  const kick = (at: number, gain: number) => play(out, rate, at, 0.25, (time) => gain * Math.sin(2 * Math.PI * (50 * time + (100 / 30) * (1 - Math.exp(-30 * time)))) * Math.exp(-14 * time));
  const noise = (at: number, gain: number, decay: number) => play(out, rate, at, 0.2, (time) => gain * random() * Math.exp(-decay * time));
  const note = (at: number, hz: number, gain: number) => play(out, rate, at, 0.6, (time) => gain * Math.min(1, time / 0.004) * Math.exp(-5 * time) * (Math.sin(2 * Math.PI * hz * time) + 0.4 * Math.sin(4 * Math.PI * hz * time)));
  const scale = [261.6, 329.6, 392, 523.3, 440, 349.2];
  for (let index = 0; beatAt(index) < seconds; index += 1) {
    const at = beatAt(index);
    const half = (at + beatAt(index + 1)) / 2;
    if (style === "rock") {
      if (index % 4 === 0) kick(at, 0.8);
      if (index % 2 === 1) noise(at, 0.4, 25);
      noise(at, 0.12, 80);
      noise(half, 0.12, 80);
    } else if (style === "four") {
      kick(at, 0.8);
      noise(half, 0.2, 60);
    } else if (style === "piano") {
      if (index % 4 === 0) note(at, 130.8, 0.25);
      note(at, scale[Math.floor((random() + 1) * 2.99)]!, 0.2);
      if (random() < 0) note(half, scale[Math.floor((random() + 1) * 2.99)]!, 0.15);
    } else {
      if (index % 3 === 0) kick(at, 0.6);
      note(at, index % 3 === 0 ? 130.8 : 329.6, 0.2);
    }
  }
  return out.map((value) => value + 0.003 * random());
}

function listen(samples: Float32Array, rate = RATE, chunk = 100_000): SongBeats | null {
  const meter = new OnsetMeter(rate);
  for (let at = 0; at < samples.length; at += chunk) meter.push(samples.subarray(at, at + chunk));
  return findBeats(meter.finish());
}

const steady = (bpm: number, first: number) => (index: number) => first + (index * 60) / bpm;

/** 每個找到的拍子離最近的真拍子多遠（毫秒），回傳最大的。 */
function worstError(found: readonly number[], beatAt: (index: number) => number, from: number): number {
  const truth = Array.from({ length: 2000 }, (_, index) => beatAt(index));
  return 1000 * Math.max(...found.filter((time) => time > from - 0.05).map((time) => Math.min(...truth.map((beat) => Math.abs(beat - time)))));
}

describe("findBeats：從聲音找拍子", () => {
  it.each([
    ["rock", 92.5, 0.4], ["rock", 128, 1.3], ["four", 120, 0.23], ["four", 140, 0.9], ["piano", 100, 0.6], ["piano", 128, 1.1],
  ] as const)("%s %d BPM：速度差不到 0.1、每一拍都差不到 15 毫秒", (style, bpm, first) => {
    const beatAt = steady(bpm, first);
    const result = listen(song(style, beatAt, 20))!;
    expect(Math.abs(result.bpm - bpm)).toBeLessThan(0.1);
    expect(worstError(result.beats, beatAt, first)).toBeLessThan(15);
    expect(result.strength).toBeGreaterThan(0.5);
    expect(result.steady).toBe(true);
    // 從第一拍一路到結尾都有，中間沒有漏掉。
    expect(result.beats.filter((time) => time > first - 0.05).length).toBeGreaterThanOrEqual(Math.floor(((20 - first) * bpm) / 60));
  });

  it("很慢、很快的歌可能算成兩倍或一半的速度：還是都踩在拍子（或反拍）上", () => {
    const fast = listen(song("four", steady(174, 0.5), 20))!;
    expect(fast.bpm).toBeCloseTo(87, 0);
    expect(worstError(fast.beats, steady(174, 0.5), 0.5)).toBeLessThan(15);
    const slow = listen(song("rock", steady(70, 0.5), 20))!;
    expect(slow.bpm).toBeCloseTo(140, 0);
    expect(worstError(slow.beats, steady(140, 0.5), 0.5)).toBeLessThan(15);
  });

  it("小節的第一拍：大鼓最重的那一拍", () => {
    const beatAt = steady(120, 0.75);
    const result = listen(song("rock", beatAt, 30))!;
    const downbeat = Math.round((result.beats[result.downbeat]! - 0.75) / 0.5);
    expect(((downbeat % 4) + 4) % 4).toBe(0);
  });

  it("44.1 kHz、22.05 kHz 的檔案一樣準；一次餵多少取樣，結果完全一樣", () => {
    const beatAt = steady(110, 0.5);
    for (const rate of [44_100, 22_050]) {
      const result = listen(song("rock", beatAt, 25, rate), rate)!;
      expect(Math.abs(result.bpm - 110)).toBeLessThan(0.1);
      expect(worstError(result.beats, beatAt, 0.5)).toBeLessThan(15);
    }
    const samples = song("piano", beatAt, 20);
    expect(listen(samples, RATE, 1024)).toEqual(listen(samples, RATE, 777_777));
  });

  it("現場演奏越彈越快：不硬套固定速度，跟著走", () => {
    // 100 BPM 每拍快千分之三，30 秒後快到 115 BPM 左右。
    const times = [0.5];
    for (let gap = 0.6; times.at(-1)! < 31; gap *= 0.997) times.push(times.at(-1)! + gap);
    const beatAt = (index: number) => times[index] ?? times.at(-1)! + index;
    const result = listen(song("rock", beatAt, 30))!;
    expect(result.steady).toBe(false);
    const gaps = result.beats.map((time) => Math.min(...times.map((beat) => Math.abs(beat - time)))).sort((a, b) => a - b);
    // 九成的拍子差不到 40 毫秒（一格多一點）。
    expect(gaps[Math.floor(gaps.length * 0.9)]!).toBeLessThan(0.04);
  });

  it("完全沒聲音、太短：沒有拍子；雜音、時間亂敲的聲音：拍子不明顯", () => {
    expect(listen(new Float32Array(RATE * 20))).toBeNull();
    expect(listen(song("four", steady(120, 0.1), 2))).toBeNull();
    const random = dice(3);
    const hiss = listen(Float32Array.from({ length: RATE * 30 }, () => 0.2 * random()));
    expect(hiss!.strength).toBeLessThan(CLEAR_BEAT);
    // 時間完全隨機的敲擊聲。
    const knocks = new Float32Array(RATE * 30);
    for (let at = 0.2; at < 29; at += 0.15 + 0.5 * (random() + 1)) play(knocks, RATE, at, 0.1, (time) => 0.5 * Math.sin(2 * Math.PI * 900 * time) * Math.exp(-40 * time));
    expect(listen(knocks)!.strength).toBeLessThan(CLEAR_BEAT);
  });
});

describe("OnsetMeter：起音強度", () => {
  it("第 n 格就是第 n ÷ 100 秒：單獨一聲鼓的最高點落在它開始的那一刻前後 2 格內", () => {
    const samples = new Float32Array(RATE * 3);
    play(samples, RATE, 1.5, 0.3, (time) => 0.8 * Math.sin(2 * Math.PI * 80 * time) * Math.exp(-14 * time));
    const meter = new OnsetMeter(RATE);
    meter.push(samples);
    const { all, bass } = meter.finish();
    expect(Math.abs(all.indexOf(Math.max(...all)) / ONSET_RATE - 1.5)).toBeLessThanOrEqual(0.02);
    expect(all.length).toBeGreaterThanOrEqual(3 * ONSET_RATE);
    // 低音鼓：低音那一路比整體明顯。
    expect(Math.max(...bass)).toBeGreaterThan(Math.max(...all));
  });
});

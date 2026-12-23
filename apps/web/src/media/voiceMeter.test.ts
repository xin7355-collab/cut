import { describe, expect, it } from "vitest";
import type { CaptionView } from "@cut/project-adapter";
import { VOICE_STEP } from "./captionWords";
import type { AudioSegment } from "./plan";
import { addEnergy, toLevels, voiceChunks, voiceOf } from "./voiceMeter";

const segment = (assetId: string, start: number, end: number, sourceStart: number, more: Partial<AudioSegment> = {}): AudioSegment => ({
  clipId: `clip-${assetId}-${start}`, assetId, start, end, sourceStart, volume: 1, role: "voice", ...more,
});
const caption = (start: number, end: number) => ({ start, end, duration: end - start, text: "字" }) as CaptionView;
const listed = (map: Map<string, Set<number>>) => Object.fromEntries([...map].map(([id, chunks]) => [id, [...chunks].sort((a, b) => a - b)]));

describe("要量哪幾塊", () => {
  it("只量字幕底下的素材，一塊 10 秒；背景音樂不算", () => {
    const segments = [segment("a", 0, 60, 100), segment("song", 0, 60, 0, { role: "music" })];
    expect(listed(voiceChunks(segments, [caption(2, 5), caption(25, 31)]))).toEqual({ a: [10, 12, 13] });
    expect(listed(voiceChunks(segments, []))).toEqual({});
  });

  it("字幕跨兩段素材：兩段都量，各自換算成素材的時間", () => {
    const segments = [segment("a", 0, 4, 38), segment("b", 4, 10, 0)];
    expect(listed(voiceChunks(segments, [caption(3, 6)]))).toEqual({ a: [4], b: [0] });
  });

  it("加快兩倍的片段用到兩倍長的素材", () => {
    const segments = [segment("a", 0, 10, 0, { timing: { source: 20, rate: 2, curve: null, reverse: false, sound: "keep" } })];
    expect(listed(voiceChunks(segments, [caption(0, 9)]))).toEqual({ a: [0, 1] });
  });
});

describe("音量換成分貝", () => {
  it("滿格 1 秒 → 100 分貝刻度；十分之一的音量小 20 分貝；沒聲音是 0", () => {
    const energy = new Float64Array(150);
    const counts = new Uint32Array(150);
    const rate = 8000;
    addEnergy(energy, counts, new Float32Array(rate).fill(1), 0, rate);
    addEnergy(energy, counts, new Float32Array(rate).fill(0.1), 1, rate);
    const levels = toLevels(energy, counts);
    expect([levels[0], levels[49], levels[50], levels[99], levels[100]]).toEqual([100, 100, 80, 80, 0]);
  });

  it("超出這一塊的部分不算（解碼器會多給前後一點點）", () => {
    const energy = new Float64Array(2);
    const counts = new Uint32Array(2);
    addEnergy(energy, counts, new Float32Array(100).fill(0.5), -0.02, 1000);
    expect([...counts]).toEqual([VOICE_STEP * 1000, VOICE_STEP * 1000]);
  });
});

describe("時間軸某一刻的人聲", () => {
  it("沒有片段的空隙是 0（安靜）；還沒量過的回 undefined，呼叫端就照字數平均", () => {
    const voice = voiceOf([segment("a", 0, 5, 0)], new Map());
    expect(voice(6)).toBe(0);
    expect(voice(2)).toBeUndefined();
  });
});

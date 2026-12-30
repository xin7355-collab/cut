import type { VoiceKind } from "@cut/project-adapter";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { voiceEffect } from "./voiceChange";

const RATE = 48_000;
/** 聲音執行緒一次固定給 128 個取樣。 */
const BLOCK = 128;

interface Processor {
  port: { onmessage: ((event: { data: VoiceKind | null }) => void) | null };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

describe("預覽的變聲（聲音執行緒裡那一支）", () => {
  let Changer: new () => Processor;
  let node: Processor;
  const choose = (voice: VoiceKind | null) => node.port.onmessage!({ data: voice });
  /** 跑幾塊；inputs 是每一塊的輸入（null 是播放器停住，瀏覽器不給輸入）。channels：喇叭有幾個聲道。 */
  const run = (blocks: ReadonlyArray<Float32Array[] | null>, channels = 2): Float32Array[][] => blocks.map((input) => {
    const output = Array.from({ length: channels }, () => new Float32Array(BLOCK));
    expect(node.process([input ?? []], [output]), "回 false 瀏覽器會把它拆掉").toBe(true);
    return output;
  });
  const wave = (block: number, frequency: number) => Float32Array.from({ length: BLOCK }, (_, index) => 0.3 * Math.sin((2 * Math.PI * frequency * (block * BLOCK + index)) / RATE));

  beforeAll(async () => {
    vi.stubGlobal("sampleRate", RATE);
    vi.stubGlobal("AudioWorkletProcessor", class {
      port = { onmessage: null };
    });
    vi.stubGlobal("registerProcessor", (name: string, processor: new () => Processor) => {
      expect(name, "speaker.ts 用這個名字找它").toBe("voice-change");
      Changer = processor;
    });
    await import("./voiceWorklet");
  });
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(() => {
    node = new Changer();
  });

  it("還沒選、選回原本的：左右一個取樣都不動；單聲道的影片兩邊都有聲音", () => {
    const [left, right] = [wave(0, 440), wave(0, 700)];
    expect(run([[left, right]])).toEqual([[left, right]]);
    expect(run([[left]])).toEqual([[left, left]]);
    choose("robot");
    run([[left, right]]);
    choose(null);
    expect(run([[left, right]])).toEqual([[left, right]]);
  });

  it("選了就變，和輸出用的是同一份；換一種從頭開始，不會混到上一種的", () => {
    const sound = Array.from({ length: 40 }, (_, block) => [wave(block, 440), wave(block, 700)]);
    for (const voice of ["deep", "phone"] as const) {
      choose(voice);
      const effect = voiceEffect(voice, RATE);
      const wanted = sound.map((block) => effect.process(block));
      expect(run(sound), voice).toEqual(wanted);
    }
  });

  it("播放器停住（沒有輸入）：把還沒放完的放完，之後就是安靜的", () => {
    choose("deep");
    run(Array.from({ length: 40 }, (_, block) => [wave(block, 440)]));
    const after = run(Array.from({ length: 40 }, () => null));
    expect(after[0]![0]!.some((value) => Math.abs(value) > 0.01), "剛停住還有一點").toBe(true);
    expect(after.at(-1)!.every((channel) => channel.every((value) => value === 0))).toBe(true);
  });

  it("只有一個喇叭的裝置：不會因為少一個聲道就停掉", () => {
    choose("cute");
    const heard = run(Array.from({ length: 60 }, (_, block) => [wave(block, 440), wave(block, 440)]), 1);
    expect(heard.at(-1)![0]!.some((value) => Math.abs(value) > 0.1)).toBe(true);
  });
});

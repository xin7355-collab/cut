import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { OUTPUT_SAMPLE_RATE as RATE } from "./audio";
import type { OpenedAsset } from "./decode";
import { Denoiser } from "./denoise";
import { measureSound, prepareExportAudio, type SoundMode } from "./exportAudio";
import type { AudioSegment } from "./plan";

type Sound = (time: number) => number;
const sine = (frequency: number, level = 0.2): Sound => (time) => level * Math.sin(2 * Math.PI * frequency * time);

/** 一支假素材：聲音是算出來的，一塊 0.1 秒交出來（和解碼器一樣）。 */
function asset(name: string, sound: Sound): OpenedAsset {
  return {
    name, input: null, startTime: 0, videoSink: null, hasAudio: true,
    audioSink: {
      async *samples(from: number, to: number) {
        const size = RATE / 10;
        for (let at = Math.floor((from * RATE) / size) * size; at < to * RATE; at += size) {
          const data = Float32Array.from({ length: size }, (_, index) => sound((at + index) / RATE));
          yield { timestamp: at / RATE, sampleRate: RATE, numberOfChannels: 1, numberOfFrames: size, copyTo: (into: Float32Array) => into.set(data), close: () => undefined };
        }
      },
    },
  } as unknown as OpenedAsset;
}

interface Part extends Partial<AudioSegment> {
  start: number;
  end: number;
  sound: Sound;
}

function film(parts: readonly Part[]) {
  const segments = parts.map(({ sound: _, ...part }, index): AudioSegment => ({ clipId: `clip-${index}`, assetId: `asset-${index}`, sourceStart: 0, volume: 1, role: "voice", ...part }));
  const opened = new Map(parts.map((part, index) => [`asset-${index}`, asset(`${index}.mp4`, part.sound)]));
  return { segments, assetOf: ({ assetId }: AudioSegment) => opened.get(assetId)!, duration: Math.max(...parts.map(({ end }) => end)), signal: new AbortController().signal };
}

/** 照輸出的做法跑一遍，回傳左聲道。 */
async function play(parts: readonly Part[], sound: SoundMode = "original"): Promise<Float32Array> {
  const made = film(parts);
  const { reader, close } = await prepareExportAudio({ ...made, sound, fade: 0, notes: [] });
  const out = new Float32Array(Math.round(made.duration * RATE));
  for (let at = 0; at < out.length; at += RATE) out.set((await reader.read(Math.min(RATE, out.length - at)))[0]!, at);
  await close();
  return out;
}

/** 從第幾秒到第幾秒，這個頻率有多大聲。 */
function band(data: Float32Array, from: number, to: number, frequency: number): number {
  let [real, imaginary] = [0, 0];
  for (let index = Math.round(from * RATE); index < to * RATE; index += 1) {
    real += data[index]! * Math.cos((2 * Math.PI * frequency * index) / RATE);
    imaginary += data[index]! * Math.sin((2 * Math.PI * frequency * index) / RATE);
  }
  return (2 * Math.hypot(real, imaginary)) / ((to - from) * RATE);
}
const rms = (data: Float32Array, from: number, to: number) => {
  const part = data.subarray(Math.round(from * RATE), Math.round(to * RATE));
  return Math.sqrt(part.reduce((sum, value) => sum + value * value, 0) / part.length);
};

describe("變聲的輸出", () => {
  it("只有選了變聲的那一段會變，前後一個取樣都沒動", async () => {
    const parts: Part[] = [{ start: 0, end: 1.5, sound: sine(440) }, { start: 1.5, end: 3, sound: sine(440), voice: "deep" }, { start: 3, end: 4, sound: sine(440) }];
    const [plain, changed] = [await play(parts.map((part) => ({ ...part, voice: undefined }) as Part)), await play(parts)];
    // 低沉是 0.78 倍：440 → 343。
    expect(band(changed, 1.7, 2.8, 343.2)).toBeGreaterThan(0.17);
    expect(band(changed, 1.7, 2.8, 440)).toBeLessThan(0.02);
    expect(band(plain, 1.7, 2.8, 440)).toBeGreaterThan(0.19);
    expect(changed.subarray(0, 1.45 * RATE)).toEqual(plain.subarray(0, 1.45 * RATE));
    expect(changed.subarray(3.05 * RATE)).toEqual(plain.subarray(3.05 * RATE));
  });

  it("旁白變了、影片本身沒變：疊在一起也不會一起變；兩種變聲可以同時用", async () => {
    const heard = await play([{ start: 0, end: 2, sound: sine(440) }, { start: 0, end: 2, sound: sine(600), voice: "cute" }, { start: 0, end: 2, sound: sine(1000), voice: "deep" }]);
    for (const [frequency, there] of [[440, true], [840, true], [780, true], [600, false], [616, false], [343.2, false], [1000, false]] as const) {
      const level = band(heard, 0.3, 1.8, frequency);
      if (there) expect(level, `${frequency} Hz`).toBeGreaterThan(0.15);
      else expect(level, `${frequency} Hz`).toBeLessThan(0.02);
    }
  });

  it("輸出前檢查量的是原本的聲音：變成機器人就認不出哪裡有人在講話", async () => {
    const heard: Float32Array[] = [];
    await measureSound({ ...film([{ start: 0, end: 2, sound: sine(440), voice: "robot" }]), onProgress: () => undefined, onVoice: ([left]) => heard.push(left!.slice()) });
    expect(band(heard[0]!, 0.2, 0.9, 440)).toBeGreaterThan(0.19);
  });
});

describe("變聲＋人聲降噪", () => {
  let build: () => Promise<Denoiser>;
  beforeAll(async () => {
    // 和網頁用的是同一個檔案，只是改從硬碟讀。
    const rnnoise = await WebAssembly.compile(readFileSync(createRequire(import.meta.url).resolve("@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm")));
    const create = Denoiser.create.bind(Denoiser);
    build = () => create(rnnoise);
  });
  afterEach(() => vi.restoreAllMocks());

  /** 冷氣一樣一直都在的底噪（每次都一樣）。 */
  const hiss: Sound = (time) => {
    const wave = Math.sin(Math.round(time * RATE) * 12.9898) * 43758.5453;
    return 0.02 * (wave - Math.floor(wave)) - 0.01;
  };
  /** 像人聲：很多倍頻、一個字 0.3 秒；第 3 秒才開始講。 */
  const talk: Sound = (time) => {
    if (time < 3) return 0;
    let value = 0;
    for (let harmonic = 1; harmonic <= 15; harmonic += 1) value += Math.sin(2 * Math.PI * 180 * harmonic * time) / harmonic;
    return 0.2 * value * Math.abs(Math.sin((Math.PI * time) / 0.3)) ** 0.5;
  };
  const noisy: Sound = (time) => hiss(time) + talk(time);

  it("先降噪再變聲：輪到變聲的那一段時，底噪不會先冒出來（還沒聽過聲音的降噪要好幾秒才認得出底噪）", async () => {
    vi.spyOn(Denoiser, "create").mockImplementation(build);
    const parts: Part[] = [{ start: 0, end: 6, sound: noisy }, { start: 6, end: 11, sound: noisy, voice: "deep" }, { start: 11, end: 16, sound: noisy }];
    const heard = await play(parts, "level-denoise");
    // 三段都是前 3 秒沒人講話，只有底噪；第一段的開頭是整支的開頭，本來就要一點時間認。
    for (const from of [1, 6.1, 11.1]) expect(20 * Math.log10(rms(heard, from, from + 1.5) + 1e-9), `第 ${from} 秒`).toBeLessThan(-60);
    // 講話的地方還在，而且變低了：180 → 140.4。
    expect(rms(heard, 9.2, 10.8)).toBeGreaterThan(0.05);
    expect(band(heard, 9.3, 10.8, 140.4)).toBeGreaterThan(4 * band(heard, 9.3, 10.8, 180));
  });

  it("旁白和影片的聲音疊在一起：各自降噪、各自變聲，每一個都只聽到一次；用過的降噪都有關掉", async () => {
    // 假的降噪：什麼都不做，才量得出哪個聲音跑到哪一路。
    const close = vi.fn();
    const opened = vi.fn(() => ({ latency: 0, process: (channels: readonly Float32Array[]) => channels.map((channel) => channel.slice()), close }));
    vi.spyOn(Denoiser, "create").mockResolvedValue({ createProcessor: opened } as unknown as Denoiser);
    const heard = await play([{ start: 0, end: 5, sound: sine(440, 0.1) }, { start: 1.5, end: 3, sound: sine(600, 0.1), voice: "deep" }], "level-denoise");
    // 旁白講話的時候：影片的 440 照舊、旁白 600 → 468；沒有 440 變低的 343，也沒有原本的 600。
    const [film, talking] = [band(heard, 1.8, 2.8, 440), band(heard, 1.8, 2.8, 468)];
    expect(talking / film).toBeGreaterThan(0.85);
    expect(talking / film).toBeLessThan(1.15);
    for (const frequency of [343.2, 600]) expect(band(heard, 1.8, 2.8, frequency) / film, `${frequency} Hz`).toBeLessThan(0.05);
    // 旁白講完：又只剩影片的聲音，不會多一份變低的。
    expect(band(heard, 3.5, 4.8, 440)).toBeGreaterThan(0.09);
    expect(band(heard, 3.5, 4.8, 343.2)).toBeLessThan(0.005);
    expect(opened.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(close).toHaveBeenCalledTimes(opened.mock.calls.length);
  });

  it("降噪的程式載不起來：照樣變聲，說沒有降噪", async () => {
    vi.spyOn(Denoiser, "create").mockRejectedValue(new Error("offline"));
    const notes: string[] = [];
    const { reader, close } = await prepareExportAudio({ ...film([{ start: 0, end: 2, sound: sine(440), voice: "deep" }]), sound: "level-denoise", fade: 0, notes });
    const [left] = await reader.read(2 * RATE);
    await close();
    expect(band(left!, 0.3, 1.8, 343.2)).toBeGreaterThan(5 * band(left!, 0.3, 1.8, 440));
    expect(notes.join()).toContain("沒有降噪");
  });
});

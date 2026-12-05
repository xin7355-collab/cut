import { describe, expect, it } from "vitest";
import { alignTime } from "@cut/project-adapter";
import {
  ASR_JSON_FILES, ASR_MODELS, CAPTION_MAX_UNITS, SpeechDownsampler, approxBytes, approxDownload, asrDownloadFiles, asrDtypes, asrFileUrl, asrModel, asrModelFiles,
  chunksToCaptions, realTimeFactor, recoveryAfterCrash, rms, speechReport, speechWindowCount, splitCaptionText, textUnits,
  type CrashRecord, type SpeechChunk, type SpeechMetrics,
} from "./speech";
import { toTaiwanTraditional } from "./zhConvert";

const IN_RATE = 48_000;
/** 濾波器 95 階 ÷ 3：前面這幾個輸出還在「暖機」（混到開頭補的靜音），不拿來比振幅。 */
const WARMUP = 40;

function tone(frequency: number, seconds: number, amplitude = 1): Float32Array {
  return Float32Array.from({ length: Math.round(IN_RATE * seconds) }, (_, index) => amplitude * Math.sin((2 * Math.PI * frequency * index) / IN_RATE));
}

/** 正弦波的振幅（rms × √2）：取樣點不一定剛好落在波峰，用最大值會低估。 */
function amplitude(samples: Float32Array): number {
  return rms(samples.subarray(WARMUP)) * Math.SQRT2;
}

function peak(samples: Float32Array, from = WARMUP): number {
  let max = 0;
  for (let index = from; index < samples.length; index += 1) max = Math.max(max, Math.abs(samples[index]!));
  return max;
}

function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

describe("SpeechDownsampler：48 kHz 立體聲 → 16 kHz 單聲道", () => {
  it("長度剛好三分之一；直流（音量）不變", () => {
    const ones = new Float32Array(IN_RATE).fill(1);
    const out = new SpeechDownsampler().process([ones, ones]);
    expect(out.length).toBe(16_000);
    for (let index = WARMUP; index < out.length; index += 1) expect(Math.abs(out[index]! - 1)).toBeLessThan(1e-3);
  });

  it("人聲頻段（1 kHz、4 kHz）幾乎不衰減；12 kHz 這種會折回來的高頻被壓掉", () => {
    expect(amplitude(new SpeechDownsampler().process([tone(1000, 1)]))).toBeGreaterThan(0.98);
    expect(amplitude(new SpeechDownsampler().process([tone(1000, 1)]))).toBeLessThan(1.02);
    expect(amplitude(new SpeechDownsampler().process([tone(4000, 1)]))).toBeGreaterThan(0.97);
    expect(amplitude(new SpeechDownsampler().process([tone(4000, 1)]))).toBeLessThan(1.02);
    // 沒濾波的話 12 kHz 會變成 4 kHz 的雜音、振幅不變。
    expect(peak(new SpeechDownsampler().process([tone(12_000, 1)]))).toBeLessThan(0.01);
    expect(peak(new SpeechDownsampler().process([tone(9_000, 1)]))).toBeLessThan(0.02);
  });

  it("左右聲道取平均；只有一個聲道也可以", () => {
    const left = tone(500, 0.5);
    const right = left.map((value) => -value);
    expect(peak(new SpeechDownsampler().process([left, right]), 0)).toBeLessThan(1e-6);
    expect(new SpeechDownsampler().process([left]).length).toBe(8000);
    expect(new SpeechDownsampler().process([]).length).toBe(0);
    expect(new SpeechDownsampler().process([new Float32Array(0)]).length).toBe(0);
  });

  it("切成大小不一的幾塊處理，結果和一次處理完全一樣（長影片一秒一秒送）", () => {
    const signal = tone(700, 1.3, 0.5).map((value, index) => value + 0.3 * Math.sin(index / 7));
    const whole = new SpeechDownsampler().process([signal]);
    const streamed = new SpeechDownsampler();
    const parts: Float32Array[] = [];
    for (const [from, to] of [[0, 1], [1, 2], [2, 1000], [1000, 1007], [1007, 48_000], [48_000, signal.length]] as const) {
      parts.push(streamed.process([signal.subarray(from, to)]));
    }
    const joined = concat(parts);
    expect(joined.length).toBe(whole.length);
    for (let index = 0; index < whole.length; index += 1) expect(Math.abs(joined[index]! - whole[index]!)).toBeLessThan(1e-6);
  });
});

describe("rms 與視窗數", () => {
  it("rms：靜音是 0、滿格方波是 1", () => {
    expect(rms(new Float32Array(0))).toBe(0);
    expect(rms(new Float32Array(100))).toBe(0);
    expect(rms(Float32Array.from({ length: 100 }, (_, index) => (index % 2 ? 1 : -1)))).toBeCloseTo(1, 6);
  });

  it("視窗數和 transformers.js 的切法（30 秒視窗、前後各重疊 5 秒）一致", () => {
    const simulate = (length: number) => {
      const window = 16_000 * 30;
      const jump = window - 2 * 16_000 * 5;
      let count = 0;
      for (let offset = 0; ; offset += jump) {
        count += 1;
        if (offset + window >= length) return count;
      }
    };
    for (const length of [0, 1, 16_000 * 30 - 1, 16_000 * 30, 16_000 * 30 + 1, 16_000 * 50, 16_000 * 50 + 1, 16_000 * 70, 16_000 * 600]) {
      expect(speechWindowCount(length), `${length} 個取樣`).toBe(simulate(length));
    }
  });
});

describe("模型與精度", () => {
  it("WebGPU：解碼器 q4；支援 fp16 時編碼器一律 fp16（省一半），不支援用 fp32；CPU 全部 q8", () => {
    for (const id of ["tiny", "base", "small"] as const) {
      expect(asrDtypes(id, "webgpu", true)).toEqual({ encoder_model: "fp16", decoder_model_merged: "q4" });
      expect(asrDtypes(id, "webgpu", false)).toEqual({ encoder_model: "fp32", decoder_model_merged: "q4" });
    }
    expect(asrDtypes("tiny", "wasm", true)).toEqual({ encoder_model: "q8", decoder_model_merged: "q8" });
  });

  it("檔名照 transformers.js 的規則（用來判斷手機裡有沒有下載過）", () => {
    expect(asrModelFiles(asrDtypes("base", "webgpu", false))).toEqual(["onnx/encoder_model.onnx", "onnx/decoder_model_merged_q4.onnx"]);
    expect(asrModelFiles(asrDtypes("small", "webgpu", true))).toEqual(["onnx/encoder_model_fp16.onnx", "onnx/decoder_model_merged_q4.onnx"]);
    expect(asrModelFiles(asrDtypes("tiny", "wasm", false))).toEqual(["onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"]);
  });

  it("模型清單：名稱不重複、都是 onnx-community 的 Whisper；不認得的 id 用 base", () => {
    expect(new Set(ASR_MODELS.map((model) => model.id)).size).toBe(ASR_MODELS.length);
    for (const model of ASR_MODELS) expect(model.repo).toMatch(/^onnx-community\/whisper-[a-z]+$/);
    expect(asrModel("nope").id).toBe("base");
    expect(asrModel("small").repo).toBe("onnx-community/whisper-small");
    // 選單上的下載量：只用 CPU 顯示 CPU 版；自動（先用顯示晶片）時依支不支援 fp16 顯示範圍。
    expect(approxDownload(asrModel("base"), "wasm")).toBe(`約 ${asrModel("base").approxMB.wasm} MB`);
    expect(approxDownload(asrModel("base"), "auto")).toBe(`約 ${asrModel("base").approxMB.webgpuFp16}～${asrModel("base").approxMB.webgpu} MB`);
    for (const model of ASR_MODELS) {
      expect(model.approxMB.wasm).toBeLessThan(model.approxMB.webgpuFp16);
      expect(model.approxMB.webgpuFp16).toBeLessThan(model.approxMB.webgpu);
      expect(approxBytes(model, "webgpu", true)).toBe(model.approxMB.webgpuFp16 * 1024 * 1024);
      expect(approxBytes(model, "wasm", true)).toBe(model.approxMB.wasm * 1024 * 1024);
    }
  });

  it("下載清單：設定檔在前、模型檔在後；網址就是 transformers.js 快取用的鑰匙", () => {
    expect(asrDownloadFiles(asrDtypes("tiny", "wasm", false))).toEqual([...ASR_JSON_FILES, "onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"]);
    expect(asrFileUrl("onnx-community/whisper-tiny", "onnx/encoder_model_fp16.onnx")).toBe("https://huggingface.co/onnx-community/whisper-tiny/resolve/main/onnx/encoder_model_fp16.onnx");
  });
});

describe("中斷後的自動調整", () => {
  const crash = (patch: Partial<CrashRecord>): CrashRecord => ({ model: "base", choice: "auto", device: "webgpu", stage: "load", hidden: false, ...patch });

  it("在畫面上被關掉：先換 tiny（顯示晶片照用），tiny 也不行改只用 CPU，都試過就沒有更省的", () => {
    expect(recoveryAfterCrash(crash({}))).toMatchObject({ model: "tiny", device: "auto" });
    expect(recoveryAfterCrash(crash({ model: "small", stage: "recognize" }))).toMatchObject({ model: "tiny", device: "auto" });
    expect(recoveryAfterCrash(crash({ model: "tiny" }))).toMatchObject({ model: "tiny", device: "wasm" });
    expect(recoveryAfterCrash(crash({ model: "base", device: "wasm" }))).toMatchObject({ model: "tiny", device: "wasm" });
    expect(recoveryAfterCrash(crash({ model: "tiny", device: "wasm" }))).toBeNull();
  });

  it("還沒決定運算方式就被關掉：照選單的選擇判斷；切到背景被關掉的不改設定", () => {
    expect(recoveryAfterCrash(crash({ device: null, choice: "wasm", stage: "download" }))).toMatchObject({ model: "tiny", device: "wasm" });
    expect(recoveryAfterCrash(crash({ device: null, choice: "auto", stage: "audio" }))).toMatchObject({ model: "tiny", device: "auto" });
    expect(recoveryAfterCrash(crash({ hidden: true }))).toBeNull();
  });
});

describe("字幕斷句", () => {
  it("中文字算 1、英數字算半個字寬", () => {
    expect(textUnits("你好")).toBe(2);
    expect(textUnits("OK")).toBe(1);
    expect(textUnits("iPhone 很好用")).toBe(6.5);
  });

  it("短句不動；長句在標點處斷，每句不超過上限、長度接近", () => {
    expect(splitCaptionText("今天天氣很好")).toEqual(["今天天氣很好"]);
    const pieces = splitCaptionText("今天天氣很好，我們一起去公園散步，然後再去吃飯好不好");
    expect(pieces).toEqual(["今天天氣很好，我們一起去公園散步，", "然後再去吃飯好不好"]);
    for (const piece of pieces) expect(textUnits(piece)).toBeLessThanOrEqual(CAPTION_MAX_UNITS);
  });

  it("沒有標點的長句平均切開，字一個都不少", () => {
    const text = "這是一段完全沒有標點符號的很長很長的句子大概有四十個字左右吧真的很長很長很長很長";
    const pieces = splitCaptionText(text);
    expect(pieces.length).toBe(Math.ceil(textUnits(text) / CAPTION_MAX_UNITS));
    expect(pieces.join("")).toBe(text);
    const lengths = pieces.map(textUnits);
    for (const length of lengths) expect(length).toBeLessThanOrEqual(CAPTION_MAX_UNITS);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(2);
  });

  it("英文在空白處斷、單字不切開；超長單字整個保留", () => {
    const text = "this is a fairly long english sentence that should be split at spaces only";
    const pieces = splitCaptionText(text);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join(" ")).toBe(text);
    for (const piece of pieces) expect(textUnits(piece)).toBeLessThanOrEqual(CAPTION_MAX_UNITS);
    const word = "supercalifragilisticexpialidocious-extra-long";
    expect(splitCaptionText(word)).toEqual([word]);
  });
});

function chunk(text: string, start: number | null, end: number | null): SpeechChunk {
  return { text, timestamp: [start, end] };
}

/** 加進專案前一定要成立的條件：對齊影格、至少 1 格、照時間排、不重疊、不超出影片（最後一格四捨五入）。 */
function expectValid(captions: { start: number; duration: number; text: string }[], fps: number, duration: number) {
  let previousEnd = 0;
  const lastFrame = Math.round(duration * fps) / fps;
  for (const caption of captions) {
    expect(caption.text.trim()).not.toBe("");
    expect(alignTime(caption.start, fps)).toBeCloseTo(caption.start, 9);
    expect(alignTime(caption.duration, fps)).toBeGreaterThanOrEqual(1 / fps - 1e-9);
    expect(caption.start).toBeGreaterThanOrEqual(previousEnd - 1e-9);
    expect(caption.start + caption.duration).toBeLessThanOrEqual(lastFrame + 1e-9);
    previousEnd = caption.start + caption.duration;
  }
}

describe("chunksToCaptions：辨識結果 → 字幕", () => {
  it("照辨識的時間建立字幕，去掉前後空白", () => {
    const result = chunksToCaptions([chunk(" 你好", 0, 1.5), chunk("世界 ", 1.5, 3)], { duration: 10, fps: 30 });
    expect(result).toEqual({ captions: [{ text: "你好", start: 0, duration: 1.5 }, { text: "世界", start: 1.5, duration: 1.5 }], skipped: 0 });
  });

  it("最後一段沒有結束時間：照字數估，不超出影片、不壓到下一句", () => {
    expect(chunksToCaptions([chunk("再見", 5, null)], { duration: 10, fps: 30 }).captions).toEqual([{ text: "再見", start: 5, duration: 1 }]);
    expect(chunksToCaptions([chunk("這句話講到一半聲音就結束了", 9.5, null)], { duration: 10, fps: 30 }).captions).toEqual([{ text: "這句話講到一半聲音就結束了", start: 9.5, duration: 0.5 }]);
    const squeezed = chunksToCaptions([chunk("這是一個比較長的句子", 0, null), chunk("下一句", 0.5, 2)], { duration: 10, fps: 30 }).captions;
    expect(squeezed[0]).toEqual({ text: "這是一個比較長的句子", start: 0, duration: 0.5 });
    expect(squeezed[1]!.start).toBe(0.5);
  });

  it("前後重疊時後一句往後挪；超出影片的截掉或丟掉；沒有開始時間就接在前一句後面", () => {
    const result = chunksToCaptions([
      chunk("第一句", 0, 2), chunk("第二句", 1.5, 3), chunk("第三句", null, 4), chunk("超出", 9.5, 12), chunk("在影片外", 11, 12),
    ], { duration: 10, fps: 30 });
    expect(result.captions).toEqual([
      { text: "第一句", start: 0, duration: 2 },
      { text: "第二句", start: 2, duration: 1 },
      { text: "第三句", start: 3, duration: 1 },
      { text: "超出", start: 9.5, duration: 0.5 },
    ]);
  });

  it("空白、只有標點的段落不要；句尾的逗號句號拿掉，問號驚嘆號留著", () => {
    const result = chunksToCaptions([chunk("  ", 0, 1), chunk("。", 1, 2), chunk("你好。", 2, 3), chunk("真的嗎？", 3, 4), chunk("，好啊，", 4, 5)], { duration: 10, fps: 30 });
    expect(result.captions.map((caption) => caption.text)).toEqual(["你好", "真的嗎？", "好啊"]);
  });

  it("Whisper 常見的幻聽句子略過並計數；真的對白不誤刪", () => {
    const result = chunksToCaptions([
      chunk("字幕由Amara.org社区提供", 0, 2), chunk("請不吝點贊 訂閱 轉發 打賞支持明鏡與點點欄目", 2, 4), chunk("謝謝大家收看", 4, 5), chunk("這部字幕做得很好", 5, 6),
    ], { duration: 10, fps: 30 });
    expect(result.skipped).toBe(2);
    expect(result.captions.map((caption) => caption.text)).toEqual(["謝謝大家收看", "這部字幕做得很好"]);
  });

  it("接縫處重複的同一句併成一句", () => {
    const result = chunksToCaptions([chunk("好", 0, 1), chunk("好", 1.2, 2), chunk("好", 5, 6)], { duration: 10, fps: 30 });
    expect(result.captions).toEqual([{ text: "好", start: 0, duration: 2 }, { text: "好", start: 5, duration: 1 }]);
  });

  it("太長的一段拆成幾句，時間照字數分配、首尾相接", () => {
    const text = "今天天氣很好，我們一起去公園散步，然後再去吃飯好不好";
    const result = chunksToCaptions([chunk(text, 0, 6)], { duration: 10, fps: 30 });
    expect(result.captions.map((caption) => caption.text)).toEqual(["今天天氣很好，我們一起去公園散步", "然後再去吃飯好不好"]);
    expect(result.captions[0]!.start).toBe(0);
    expect(result.captions[1]!.start).toBeCloseTo(result.captions[0]!.duration, 9);
    expect(result.captions[1]!.start + result.captions[1]!.duration).toBeCloseTo(6, 9);
    expect(result.captions[0]!.duration).toBeGreaterThan(result.captions[1]!.duration);
  });

  it("極短的一段至少 1 格；29.97 fps 也對齊影格", () => {
    expect(chunksToCaptions([chunk("嗯", 1, 1.001)], { duration: 10, fps: 30 }).captions).toEqual([{ text: "嗯", start: 1, duration: 1 / 30 }]);
    const ntsc = chunksToCaptions([chunk("你好", 0.51, 1.77), chunk("世界", 1.77, 2.9)], { duration: 5, fps: 29.97 }).captions;
    expectValid(ntsc, 29.97, 5);
  });

  it("隨機輸入（亂序、重疊、缺時間、超出範圍）一律產生合法字幕", () => {
    let seed = 12345;
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const words = ["你好", "今天天氣很好，我們一起去公園散步，然後再去吃飯好不好", "OK", "  ", "。", "hello world this is a long english caption text", "嗯"];
    for (let round = 0; round < 200; round += 1) {
      const fps = [24, 25, 29.97, 30, 60][round % 5]!;
      const duration = 1 + random() * 30;
      const chunks: SpeechChunk[] = Array.from({ length: Math.floor(random() * 12) }, () => {
        const start = random() < 0.1 ? null : random() * duration * 1.2 - 1;
        const end = random() < 0.15 ? null : (start ?? 0) + random() * 6 - 0.5;
        return chunk(words[Math.floor(random() * words.length)]!, start, end);
      });
      expectValid(chunksToCaptions(chunks, { duration, fps }).captions, fps, duration);
    }
  });
});

describe("繁體轉換與測試報告", () => {
  it("簡體轉成台灣繁體與用語", () => {
    expect(toTaiwanTraditional("我们用软件处理视频，内存不够，头发很干")).toBe("我們用軟體處理影片，記憶體不夠，頭髮很乾");
    // 本來就是繁體的不會被改壞
    expect(toTaiwanTraditional("我們用軟體剪影片")).toBe("我們用軟體剪影片");
  });

  it("即時倍率與報告內容", () => {
    expect(realTimeFactor(30_000, 60)).toBe(0.5);
    expect(realTimeFactor(1000, 0)).toBe(0);
    const metrics: SpeechMetrics = {
      appVersion: "0.3.0+abc", userAgent: "UA", model: "base", dtypes: asrDtypes("base", "webgpu", true), device: "webgpu", gpu: "apple", fp16: true,
      cached: false, downloadedBytes: 150 * 1024 * 1024, downloadMs: 41_000, extractMs: 2000, loadMs: 12_000, warmupMs: 3000, recognizeMs: 30_000, audioSeconds: 60, windows: 3,
      captions: 2, skipped: 1, language: "zh",
    };
    const report = speechReport(metrics, [{ text: "你好", start: 0 }, { text: "世界", start: 61.25 }]);
    expect(report).toContain("whisper-base（編碼器 fp16、解碼器 q4）");
    expect(report).toContain("WebGPU（顯示晶片）");
    expect(report).toContain("下載 150.0 MB，花了 41.0 秒");
    expect(report).toContain("載入模型到記憶體：12.0 秒；準備顯示晶片 3.0 秒");
    expect(report).toContain("是聲音長度的 0.50 倍，比影片快 2.0 倍");
    expect(report).toContain("略過 1 句");
    expect(report).toContain("0:00.0 你好");
    expect(report).toContain("1:01.3 世界");
    const fallback = speechReport({ ...metrics, device: "wasm", fallbackReason: "沒有 WebGPU", cached: true, warmupMs: 0, gpu: undefined }, []);
    expect(fallback).toContain("WASM（CPU）；WebGPU 沒用上：沒有 WebGPU");
    expect(fallback).toContain("手機裡已經有（沒下載）");
    expect(fallback).not.toContain("顯示晶片：");
  });
});

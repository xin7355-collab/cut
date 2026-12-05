/**
 * 自動字幕（語音辨識）的純計算：48 kHz → 16 kHz 降頻、視窗數、辨識結果 → 字幕、測試報告。
 * 不碰瀏覽器 API，單元測試可以直接跑；真正跑模型的在 speechWorker.ts。
 */

/** 給使用者看的自動字幕錯誤（訊息裡有可以怎麼做）。 */
export class SpeechError extends Error {
  override name = "SpeechError";
}

/** Whisper 只吃 16 kHz 單聲道。 */
export const SPEECH_SAMPLE_RATE = 16_000;
/**
 * 實驗版一次最多辨識多長（秒）：10 分鐘的 16 kHz 單聲道約 38 MB，加上模型與每個視窗的頻譜，
 * 舊 iPhone 也撐得住；更長的片要等正式版改成分段處理。
 */
export const MAX_SPEECH_SECONDS = 600;
/** 和 transformers.js 的長音訊切法一致：30 秒一個視窗、前後各重疊 5 秒，接縫的字由兩邊比對後接起來。 */
export const SPEECH_CHUNK_SECONDS = 30;
export const SPEECH_STRIDE_SECONDS = 5;

// ---------------------------------------------------------------- 降頻

const DECIMATION = 3;
/**
 * 低通濾波（加 Blackman 窗的 sinc）：直接每 3 個取 1 個的話，8 kHz 以上的聲音會折回人聲的頻段變成雜音。
 * 95 階在 8.4 kHz 以上壓掉約 70 dB；延遲 47 個取樣（約 1 毫秒），對字幕時間沒有影響。
 */
const TAPS = lowpassTaps(95, 7_200 / 48_000);

function lowpassTaps(count: number, cutoff: number): Float32Array {
  const taps = new Float64Array(count);
  const middle = (count - 1) / 2;
  let sum = 0;
  for (let index = 0; index < count; index += 1) {
    const x = index - middle;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const window = 0.42 - 0.5 * Math.cos((2 * Math.PI * index) / (count - 1)) + 0.08 * Math.cos((4 * Math.PI * index) / (count - 1));
    taps[index] = sinc * window;
    sum += taps[index]!;
  }
  // 直流增益正好是 1：降頻前後音量一樣。
  return Float32Array.from(taps, (value) => value / sum);
}

/**
 * 48 kHz（混音器的輸出）→ 16 kHz 單聲道，一塊一塊送進來：記得上一塊的尾巴，
 * 切成幾塊處理的結果和一次處理完全相同，長影片不必整段放進記憶體。
 */
export class SpeechDownsampler {
  private history = new Float32Array(TAPS.length - 1);
  /** 下一個要輸出的取樣，在下一塊裡的位置（0～2）。 */
  private offset = 0;

  /** channels：48 kHz、一或兩個聲道（planar）。回傳 16 kHz 單聲道。 */
  process(channels: readonly Float32Array[]): Float32Array {
    const left = channels[0];
    const frames = left?.length ?? 0;
    if (!left || !frames) return new Float32Array(0);
    const right = channels[1] ?? left;
    const keep = this.history.length;
    const buffer = new Float32Array(keep + frames);
    buffer.set(this.history);
    for (let index = 0; index < frames; index += 1) buffer[keep + index] = (left[index]! + right[index]!) / 2;
    const count = this.offset < frames ? Math.floor((frames - 1 - this.offset) / DECIMATION) + 1 : 0;
    const out = new Float32Array(count);
    for (let k = 0; k < count; k += 1) {
      const newest = keep + this.offset + DECIMATION * k;
      let acc = 0;
      for (let tap = 0; tap < TAPS.length; tap += 1) acc += TAPS[tap]! * buffer[newest - tap]!;
      out[k] = acc;
    }
    this.offset += DECIMATION * count - frames;
    this.history = buffer.slice(buffer.length - keep);
    return out;
  }
}

/** 聲音的大小（均方根）：幾乎是 0 代表靜音或解不出聲音，送去辨識只會得到 Whisper 編出來的句子。 */
export function rms(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) sum += samples[index]! * samples[index]!;
  return Math.sqrt(sum / samples.length);
}

/** transformers.js 會把聲音切成幾個視窗（同一套算法），用來顯示「辨識中 3／10 段」。 */
export function speechWindowCount(samples: number, chunkSeconds = SPEECH_CHUNK_SECONDS, strideSeconds = SPEECH_STRIDE_SECONDS, sampleRate = SPEECH_SAMPLE_RATE): number {
  const window = sampleRate * chunkSeconds;
  const jump = window - 2 * sampleRate * strideSeconds;
  if (samples <= window) return 1;
  return 1 + Math.ceil((samples - window) / jump);
}

// ---------------------------------------------------------------- 模型

export type AsrDevice = "webgpu" | "wasm";
export type AsrDtype = "fp32" | "fp16" | "q8" | "q4";
export type AsrModelId = "tiny" | "base" | "small";
/** 選單上的「運算方式」：auto 先試顯示晶片（WebGPU），不行再用 CPU。 */
export type AsrDeviceChoice = "auto" | "wasm";

export interface AsrModel {
  id: AsrModelId;
  label: string;
  /** Hugging Face 上的模型（transformers.js 官方轉好的 ONNX 版）。下架或改名時只改這裡。 */
  repo: string;
  /**
   * 下載量（MB），用來事先提醒、也當下載進度的分母。數字照 CI 的模型檢查（npm run asr:check）實際查到的大小；
   * 和實際差超過三成，檢查結果會提醒改。webgpuFp16：顯示晶片支援 fp16 時的下載量（編碼器換成 fp16，見 asrDtypes）。
   */
  approxMB: { webgpu: number; wasm: number; webgpuFp16: number };
}

export const ASR_MODELS: readonly AsrModel[] = [
  { id: "tiny", label: "tiny：最快、最省記憶體、最不準", repo: "onnx-community/whisper-tiny", approxMB: { webgpu: 117, webgpuFp16: 100, wasm: 42 } },
  { id: "base", label: "base：先試這個", repo: "onnx-community/whisper-base", approxMB: { webgpu: 199, webgpuFp16: 158, wasm: 76 } },
  { id: "small", label: "small：比較準，很吃記憶體", repo: "onnx-community/whisper-small", approxMB: { webgpu: 561, webgpuFp16: 393, wasm: 240 } },
];

/**
 * 選單上顯示的大約下載量。「自動」先用顯示晶片，依支不支援 fp16 下載不同的檔，所以顯示範圍；
 * 背景執行緒用不了顯示晶片時會改下載比較小的 CPU 版，寧可說多不說少。
 */
export function approxDownload(model: AsrModel, device: AsrDeviceChoice): string {
  if (device === "wasm") return `約 ${model.approxMB.wasm} MB`;
  const { webgpu, webgpuFp16 } = model.approxMB;
  return `約 ${webgpuFp16}～${webgpu} MB`;
}

/** 某個組合實際要下載的大約位元組數（下載進度的分母；伺服器沒說檔案多大時也有個數字可以比）。 */
export function approxBytes(model: AsrModel, device: AsrDevice, fp16: boolean): number {
  const mb = device === "wasm" ? model.approxMB.wasm : fp16 ? model.approxMB.webgpuFp16 : model.approxMB.webgpu;
  return mb * 1024 * 1024;
}

export function asrModel(id: string): AsrModel {
  return ASR_MODELS.find((model) => model.id === id) ?? ASR_MODELS[1]!;
}

export interface AsrDtypes {
  encoder_model: AsrDtype;
  decoder_model_merged: AsrDtype;
}

/**
 * 每種運算方式用的精度，照 transformers.js 官方 Whisper WebGPU 範例：
 * 解碼器用 q4（官方註明 fp16 會壞掉）；編碼器官方用 fp32、註明 fp16 也可以——
 * 手機記憶體是瓶頸（iPhone 會直接把吃太多記憶體的網頁關掉），所以顯示晶片支援 fp16 時編碼器一律用 fp16（檔案小一半）。
 * CPU（WASM）全部用 q8：檔案最小。
 */
export function asrDtypes(_model: AsrModelId, device: AsrDevice, fp16: boolean): AsrDtypes {
  if (device === "wasm") return { encoder_model: "q8", decoder_model_merged: "q8" };
  return { encoder_model: fp16 ? "fp16" : "fp32", decoder_model_merged: "q4" };
}

/** transformers.js 存檔名的規則（onnx/<模組><後綴>.onnx）。 */
const DTYPE_SUFFIX: Record<AsrDtype, string> = { fp32: "", fp16: "_fp16", q8: "_quantized", q4: "_q4" };

export function asrModelFiles(dtypes: AsrDtypes): string[] {
  return (Object.entries(dtypes) as [keyof AsrDtypes, AsrDtype][]).map(([module, dtype]) => `onnx/${module}${DTYPE_SUFFIX[dtype]}.onnx`);
}

/**
 * transformers.js 建立 Whisper 辨識器時一定會抓的設定檔（用真的模型實測請求清單得到）。
 * generation_config.json 在 transformers.js 裡算選用，但 Whisper 指定語言、時間戳記要靠它，少了就不能用，所以也當必要檔。
 */
export const ASR_JSON_FILES = ["config.json", "generation_config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json"] as const;

/** 某個組合要下載的全部檔案：設定檔在前（小、快），模型檔在後。 */
export function asrDownloadFiles(dtypes: AsrDtypes): string[] {
  return [...ASR_JSON_FILES, ...asrModelFiles(dtypes)];
}

/**
 * 檔案在 Hugging Face 上的網址。也是 transformers.js 存進瀏覽器快取（Cache API）時用的鑰匙：
 * 我們先下載好存進去，transformers.js 就直接從快取拿，不會再下載一次。
 */
export function asrFileUrl(repo: string, file: string): string {
  return `https://huggingface.co/${repo}/resolve/main/${file}`;
}

/** transformers.js 的快取名稱（env.cacheKey 的預設值）：要和它一致，它才找得到我們先下載好的檔案。 */
export const ASR_CACHE_NAME = "transformers-cache";

// ---------------------------------------------------------------- 中斷後怎麼辦

/** 自動字幕跑到哪一段。iPhone 記憶體不夠時會直接把網頁關掉，網頁自己來不及說什麼：靠這個知道上次停在哪。 */
export type SpeechStage = "audio" | "download" | "load" | "warmup" | "recognize";

export const STAGE_NAMES: Record<SpeechStage, string> = {
  audio: "讀取聲音",
  download: "下載模型",
  load: "載入模型到記憶體",
  warmup: "準備顯示晶片",
  recognize: "辨識",
};

export interface CrashRecord {
  model: AsrModelId;
  /** 選單上選的運算方式。 */
  choice: AsrDeviceChoice;
  /** 實際在用的運算方式；還沒決定（例如還在讀聲音）是 null。 */
  device: AsrDevice | null;
  stage: SpeechStage;
  /** 中斷時網頁在背景（使用者切到別的 App）：多半是被系統收掉，不是記憶體不夠。 */
  hidden: boolean;
}

export interface Recovery {
  model: AsrModelId;
  device: AsrDeviceChoice;
  /** 給使用者看的：改了什麼、為什麼。 */
  note: string;
}

/**
 * 在畫面上被系統關掉（多半是記憶體不夠）之後，下一次自動改成比較省記憶體的組合：
 * 先換小模型（顯示晶片照用：辨識時最吃記憶體的運算放在顯示晶片，網頁本身比較不會被關），
 * 已經是 tiny 再改成只用 CPU（不同的程式路徑，排除顯示晶片的問題）；都試過就沒有更省的了，回傳 null。
 * 在背景被關掉的不改設定：那是切到別的 App，不是設定的問題。
 */
export function recoveryAfterCrash(crash: CrashRecord): Recovery | null {
  if (crash.hidden) return null;
  const onCpu = crash.device === "wasm" || (crash.device === null && crash.choice === "wasm");
  if (crash.model !== "tiny") {
    return { model: "tiny", device: onCpu ? "wasm" : "auto", note: `已改用 tiny（最省記憶體的模型）${onCpu ? "、只用 CPU" : ""}` };
  }
  if (!onCpu) return { model: "tiny", device: "wasm", note: "已改成 tiny、只用 CPU（換一條程式路徑）" };
  return null;
}

/** Whisper 的語言代碼；zh 辨識完再轉成台灣繁體（Whisper 的中文大多寫成簡體）。 */
export const SPEECH_LANGUAGES = [["zh", "中文（轉成台灣繁體）"], ["en", "英文"], ["ja", "日文"], ["ko", "韓文"]] as const;
export type SpeechLanguage = (typeof SPEECH_LANGUAGES)[number][0];

// ---------------------------------------------------------------- 辨識結果 → 字幕

/** transformers.js 的輸出：每段有開始、結束（秒）；最後一段可能沒有結束時間（聲音在講到一半時結束）。 */
export interface SpeechChunk {
  text: string;
  timestamp: readonly [number | null, number | null];
}

export interface CaptionDraft {
  text: string;
  start: number;
  duration: number;
}

export interface CaptionDraftResult {
  captions: CaptionDraft[];
  /** 被當成 Whisper 幻聽（沒人講卻冒出來的固定句子）而略過的段數。 */
  skipped: number;
}

/**
 * Whisper 遇到靜音或音樂時常冒出的固定句子（來自訓練資料裡的字幕署名、片尾招呼）。
 * 只列幾乎不可能真的有人講的，寧可漏刪也不要刪掉真的對白。
 */
const HALLUCINATIONS = [
  /amara\.org/i,
  /^(中文)?字幕(由|製作|制作|提供|志願者|志愿者)/,
  /請不吝點贊|请不吝点赞|點贊.*訂閱.*轉發|点赞.*订阅.*转发/,
  /明鏡與點點|明镜与点点/,
  /優優獨播劇場|优优独播剧场|yoyo television series/i,
];

/** 手機直式畫面一行大約放得下 16～18 個中文字；英數字算半個字寬。 */
export const CAPTION_MAX_UNITS = 18;
const SECONDS_PER_UNIT = 0.25;
const BREAK_AFTER = /[，。！？、；：,.!?;:…]/;
const TRIM_EDGES = /^[，。、；：,.;:\s]+|[，。、；：,.;:\s]+$/g;

export function textUnits(text: string): number {
  let units = 0;
  for (const char of text) units += char.codePointAt(0)! <= 0x024f ? 0.5 : 1;
  return units;
}

/**
 * 太長的一段拆成幾句：只在標點、空白處斷（斷不開的長句才平均切），
 * 句數越少越好，句數一樣時讓最長的那句盡量短。
 */
export function splitCaptionText(text: string, maxUnits = CAPTION_MAX_UNITS): string[] {
  if (textUnits(text) <= maxUnits) return [text];
  // 斷點：標點後面、空白處（空白本身丟掉，接回同一句時再補一個）。
  const fragments: { text: string; space: boolean; units: number }[] = [];
  const push = (part: string, space: boolean) => {
    hardSplit(part, maxUnits).forEach((piece, index) => fragments.push({ text: piece, space: space && index === 0, units: textUnits(piece) }));
  };
  let current = "";
  let space = false;
  for (const char of text) {
    if (/\s/.test(char)) {
      if (current) push(current, space);
      current = "";
      space = true;
      continue;
    }
    current += char;
    if (BREAK_AFTER.test(char)) {
      push(current, space);
      current = "";
      space = false;
    }
  }
  if (current) push(current, space);

  // 動態規劃：best[i] 是前 i 個片段最好的斷法。片段數很少（一段話幾十個），平方時間沒問題。
  const best: { count: number; longest: number; from: number }[] = [{ count: 0, longest: 0, from: -1 }];
  for (let end = 1; end <= fragments.length; end += 1) {
    let choice: { count: number; longest: number; from: number } | null = null;
    let units = 0;
    for (let from = end - 1; from >= 0; from -= 1) {
      units += fragments[from]!.units + (from < end - 1 && fragments[from + 1]!.space ? 0.5 : 0);
      if (units > maxUnits && from < end - 1) break;
      const previous = best[from]!;
      const candidate = { count: previous.count + 1, longest: Math.max(previous.longest, units), from };
      if (!choice || candidate.count < choice.count || (candidate.count === choice.count && candidate.longest < choice.longest)) choice = candidate;
    }
    best.push(choice!);
  }
  const pieces: string[] = [];
  for (let end = fragments.length; end > 0; end = best[end]!.from) {
    const from = best[end]!.from;
    pieces.unshift(fragments.slice(from, end).map((fragment, index) => `${index && fragment.space ? " " : ""}${fragment.text}`).join(""));
  }
  return pieces;
}

/** 沒有標點可斷的長句：平均切成幾段（英文單字不切開）。 */
function hardSplit(text: string, limit: number): string[] {
  const units = textUnits(text);
  if (units <= limit || /^[\u0000-\u024f]+$/.test(text)) return [text];
  const count = Math.ceil(units / limit);
  const target = units / count;
  const out: string[] = [];
  let current = "";
  for (const char of text) {
    if (current && textUnits(current + char) > target + 0.5 && out.length < count - 1) {
      out.push(current);
      current = "";
    }
    current += char;
  }
  if (current) out.push(current);
  return out;
}

interface Timed {
  text: string;
  start: number;
  end: number | null;
}

/**
 * 辨識結果 → 可以直接加進專案的字幕：去掉空白與幻聽句、補上缺的結束時間、太長的拆開、
 * 對齊影格（每句至少 1 格）、前後不重疊、不超出影片長度。
 */
export function chunksToCaptions(chunks: readonly SpeechChunk[], options: { duration: number; fps: number; maxUnits?: number }): CaptionDraftResult {
  const { duration, fps } = options;
  const maxUnits = options.maxUnits ?? CAPTION_MAX_UNITS;
  let skipped = 0;
  const timed: Timed[] = [];
  for (const chunk of chunks) {
    const text = chunk.text.replace(/\s+/g, " ").trim();
    if (!text || !text.replace(TRIM_EDGES, "")) continue;
    if (HALLUCINATIONS.some((pattern) => pattern.test(text))) {
      skipped += 1;
      continue;
    }
    const previous = timed.at(-1);
    const [rawStart, rawEnd] = chunk.timestamp;
    const start = Number.isFinite(rawStart) ? Math.max(0, rawStart as number) : previous ? (previous.end ?? previous.start) : 0;
    const end = Number.isFinite(rawEnd) && (rawEnd as number) > start ? (rawEnd as number) : null;
    // 視窗接縫或 Whisper 卡住重複同一句：接在前一句後面，不要變成兩句一樣的字幕。
    if (previous && previous.text === text && start - (previous.end ?? previous.start) < 1) {
      previous.end = end ?? previous.end;
      continue;
    }
    timed.push({ text, start, end });
  }

  const totalFrames = Math.round(duration * fps);
  const captions: CaptionDraft[] = [];
  let previousEnd = 0;
  timed.forEach((item, index) => {
    const nextStart = timed[index + 1]?.start ?? duration;
    // 沒有結束時間（講到一半聲音就結束）：照字數估，但不壓到下一句。
    const guess = Math.min(8, Math.max(1, textUnits(item.text) * SECONDS_PER_UNIT));
    const end = Math.min(duration, item.end ?? Math.max(Math.min(item.start + guess, nextStart), item.start + 1 / fps));
    const start = Math.min(item.start, duration);
    if (end <= start) return;
    const pieces = splitCaptionText(item.text, maxUnits)
      .map((piece) => piece.replace(TRIM_EDGES, ""))
      .filter(Boolean);
    const weights = pieces.map((piece) => Math.max(1, textUnits(piece)));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    let cursor = start;
    pieces.forEach((piece, pieceIndex) => {
      const pieceEnd = pieceIndex === pieces.length - 1 ? end : cursor + ((end - start) * weights[pieceIndex]!) / totalWeight;
      const startFrame = Math.max(Math.round(cursor * fps), previousEnd);
      const endFrame = Math.min(totalFrames, Math.max(Math.round(pieceEnd * fps), startFrame + 1));
      cursor = pieceEnd;
      if (endFrame <= startFrame) return;
      captions.push({ text: piece, start: startFrame / fps, duration: (endFrame - startFrame) / fps });
      previousEnd = endFrame;
    });
  });
  return { captions, skipped };
}

// ---------------------------------------------------------------- 測試報告

export interface SpeechMetrics {
  appVersion: string;
  userAgent: string;
  model: AsrModelId;
  dtypes: AsrDtypes;
  device: AsrDevice;
  /** WebGPU 用不了、改用 CPU 的原因。 */
  fallbackReason?: string;
  gpu?: string;
  fp16?: boolean;
  /** 開始前手機裡已經有這個模型（不用下載）。 */
  cached: boolean;
  downloadedBytes: number;
  downloadMs: number;
  extractMs: number;
  loadMs: number;
  warmupMs: number;
  recognizeMs: number;
  audioSeconds: number;
  windows: number;
  captions: number;
  skipped: number;
  language: SpeechLanguage;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} 秒`;
}

export function formatMB(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 辨識花的時間是聲音長度的幾倍：小於 1 代表比影片長度快。 */
export function realTimeFactor(recognizeMs: number, audioSeconds: number): number {
  return audioSeconds > 0 ? recognizeMs / 1000 / audioSeconds : 0;
}

/** 「複製測試結果」的內容：給開發者判斷要不要正式做、用哪個模型。 */
export function speechReport(metrics: SpeechMetrics, captions: readonly Pick<CaptionDraft, "text" | "start">[]): string {
  const factor = realTimeFactor(metrics.recognizeMs, metrics.audioSeconds);
  const lines = [
    `接力剪 自動字幕測試（${metrics.appVersion}）`,
    `瀏覽器：${metrics.userAgent}`,
    `模型：whisper-${metrics.model}（編碼器 ${metrics.dtypes.encoder_model}、解碼器 ${metrics.dtypes.decoder_model_merged}）`,
    `運算：${metrics.device === "webgpu" ? "WebGPU（顯示晶片）" : "WASM（CPU）"}${metrics.fallbackReason ? `；WebGPU 沒用上：${metrics.fallbackReason}` : ""}`,
    ...(metrics.gpu ? [`顯示晶片：${metrics.gpu}${metrics.fp16 === undefined ? "" : metrics.fp16 ? "（支援 fp16）" : "（不支援 fp16）"}`] : []),
    `模型來源：${metrics.cached ? "手機裡已經有（沒下載）" : `下載 ${formatMB(metrics.downloadedBytes)}，花了 ${seconds(metrics.downloadMs)}`}`,
    `讀取聲音：${seconds(metrics.extractMs)}（聲音 ${metrics.audioSeconds.toFixed(1)} 秒、${metrics.windows} 段）`,
    `載入模型到記憶體：${seconds(metrics.loadMs)}${metrics.warmupMs ? `；準備顯示晶片 ${seconds(metrics.warmupMs)}` : ""}`,
    `辨識：${seconds(metrics.recognizeMs)}（是聲音長度的 ${factor.toFixed(2)} 倍${factor > 0 && factor < 1 ? `，比影片快 ${(1 / factor).toFixed(1)} 倍` : ""}）`,
    `字幕：${metrics.captions} 句${metrics.skipped ? `（略過 ${metrics.skipped} 句常見的幻聽句子）` : ""}；語言 ${metrics.language}`,
    "",
    "辨識出的文字：",
    ...captions.map((caption) => `${clock(caption.start)} ${caption.text}`),
  ];
  return lines.join("\n");
}

function clock(value: number): string {
  const minutes = Math.floor(value / 60);
  return `${minutes}:${(value - minutes * 60).toFixed(1).padStart(4, "0")}`;
}

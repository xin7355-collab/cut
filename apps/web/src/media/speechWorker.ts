/**
 * 自動字幕的背景執行緒：下載 Whisper 模型、載入、在手機上辨識，結果傳回主畫面。
 *
 * 分兩步：先「準備」（決定運算方式 → 下載 → 載入 → 顯示晶片暖機），準備好了主畫面才把聲音交過來辨識。
 * 聲音最晚交出：載入模型是記憶體最高的時候，那時候聲音還在主畫面，不在這裡多佔一份。
 *
 * 一個背景執行緒只試一種運算方式：顯示晶片失敗要改用 CPU 時，主畫面關掉這個、開新的。
 * WebAssembly 的記憶體只會長不會縮，在同一個執行緒裡重來，等於在已經吃滿的記憶體上再載一次模型。
 *
 * 聲音只在這支手機上處理；對外連線只有下載模型（Hugging Face），不上傳任何東西。
 */
import { env, pipeline } from "@huggingface/transformers";
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import {
  ASR_CACHE_NAME, SPEECH_CHUNK_SECONDS, SPEECH_STRIDE_SECONDS, approxBytes, asrDownloadFiles, asrDtypes, asrFileUrl, asrModel, speechWindowCount,
  type AsrDevice, type AsrDeviceChoice, type AsrDtypes, type AsrModelId, type SpeechChunk, type SpeechLanguage,
} from "./speech";
import { ModelFileMissingError, StorageFullError, downloadModelFiles } from "./speechDownload";

export interface SpeechPrepare {
  type: "prepare";
  model: AsrModelId;
  language: SpeechLanguage;
  /** auto：先試 WebGPU（顯示晶片），不行再用 CPU；wasm：只用 CPU。 */
  device: AsrDeviceChoice;
  /** 主畫面有沒有 WebGPU：背景執行緒沒有時，用來說明是 Safari 的限制還是手機本身不支援。 */
  pageHasGpu: boolean;
}

export type SpeechWorkerRequest = SpeechPrepare | { type: "recognize"; audio: Float32Array };

export interface SpeechRunInfo {
  device: AsrDevice;
  dtypes: AsrDtypes;
  fallbackReason?: string;
  gpu?: string;
  fp16?: boolean;
  /** 開始前手機裡已經有全部的模型檔（不用下載）。 */
  cached: boolean;
  downloadedBytes: number;
  downloadMs: number;
  loadMs: number;
  warmupMs: number;
  recognizeMs: number;
  windows: number;
}

export type SpeechWorkerEvent =
  | { type: "device"; device: AsrDevice; dtypes: AsrDtypes; fallbackReason?: string; gpu?: string; fp16?: boolean }
  | { type: "download"; loaded: number; total: number; file: number; files: number }
  | { type: "stage"; stage: "load" | "warmup" | "recognize"; cached?: boolean }
  | { type: "ready" }
  | { type: "window"; done: number; total: number }
  | { type: "result"; chunks: SpeechChunk[]; info: SpeechRunInfo }
  | {
      type: "error";
      message: string;
      /** 顯示晶片這條路失敗、換 CPU 可能會好（下載不到、空間不足這種換了也一樣的不算）。 */
      retryOnCpu: boolean;
      /** 原始錯誤，給「改用 CPU 的原因」用。 */
      cause: string;
      /** 已經交過來的聲音還回去，主畫面改用 CPU 重來時不必重新讀一次。 */
      audio?: Float32Array;
    };

interface WorkerScope {
  postMessage(message: SpeechWorkerEvent, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent<SpeechWorkerRequest>) => void): void;
}

const scope = globalThis as unknown as WorkerScope;

// 只從 Hugging Face 下載，不去這個網站的 /models/ 找（找不到也要多等一輪 404）。
env.allowLocalModels = false;
// 要和下面先下載好的快取同一個名字，transformers.js 才會直接從快取拿。
env.cacheKey = ASR_CACHE_NAME;
// ONNX Runtime 的 wasm（約 27 MB）放在自己的網站，不從 jsDelivr 抓：少一個外部依賴，
// 版本也一定和打包進來的程式一致；沒給 mjs 時 ONNX Runtime 用打包內建的那份。
const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown } };
if (onnx.wasm) onnx.wasm.wasmPaths = { wasm: new URL(ortWasmUrl, location.href).href };

/** WebGPU 型別（TypeScript 的 DOM 型別還沒有，只宣告用到的）。 */
interface GpuAdapterLike {
  features: { has(name: string): boolean };
  info?: { vendor?: string; architecture?: string; description?: string };
}
interface GpuLike {
  requestAdapter(options?: { powerPreference?: string }): Promise<GpuAdapterLike | null>;
}

async function probeGpu(): Promise<{ ok: boolean; reason?: string; name?: string; fp16?: boolean }> {
  const gpu = (navigator as Navigator & { gpu?: GpuLike }).gpu;
  if (!gpu) return { ok: false, reason: "背景執行緒沒有 WebGPU" };
  try {
    const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) return { ok: false, reason: "瀏覽器拿不到顯示晶片（requestAdapter 回傳空的）" };
    const info = adapter.info;
    const name = [info?.vendor, info?.architecture, info?.description].filter(Boolean).join(" ") || "（瀏覽器沒提供名稱）";
    return { ok: true, name, fp16: adapter.features.has("shader-f16") };
  } catch (error) {
    return { ok: false, reason: `取得顯示晶片失敗：${messageOf(error)}` };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 錯誤翻成使用者能處理的說法（原始訊息附在後面，回報時開發者看得懂）。 */
function friendly(error: unknown, stage: string): string {
  const raw = messageOf(error);
  const name = error instanceof Error ? error.name : "";
  if (error instanceof StorageFullError || /^下載模型失敗|不讓網頁存模型/.test(raw)) return raw;
  if (error instanceof ModelFileMissingError || name === "ModelFileNotFoundError" || /\b404\b|not found/i.test(raw)) {
    return `模型檔找不到（可能被下架或改名）：請先改選別的模型，並把這段訊息回報給開發者。（${raw}）`;
  }
  if (/load failed|failed to fetch|networkerror|network error/i.test(raw)) {
    return `下載模型失敗：網路中斷或連不到 Hugging Face。請連上 Wi-Fi 後再試一次（已經下載完的檔案會留在手機上）。（${raw}）`;
  }
  if (name === "RangeError" || /out of memory|allocation failed|memory access out of bounds|could not allocate/i.test(raw)) {
    return `手機記憶體不夠${stage}：請改用 tiny，或關掉其他 App 後再試。（${raw}）`;
  }
  return `${stage}時出錯：${raw}。可以改用別的模型或「只用 CPU」再試；還是不行，請按「複製錯誤資訊」回報給開發者。`;
}

type Transcriber = ((audio: Float32Array, options: Record<string, unknown>) => Promise<{ text: string; chunks?: SpeechChunk[] }>) & { dispose(): Promise<void> };

interface Prepared {
  job: SpeechPrepare;
  transcriber: Transcriber;
  info: Omit<SpeechRunInfo, "recognizeMs" | "windows">;
}

/** 這個背景執行緒目前的狀態：準備好的辨識器、實際用的運算方式、正在做什麼（錯誤訊息用）。 */
let prepared: Prepared | null = null;
let device: AsrDevice | null = null;
let stage = "準備辨識";

async function prepare(job: SpeechPrepare): Promise<void> {
  const model = asrModel(job.model);
  let fallbackReason: string | undefined;
  let gpu: Awaited<ReturnType<typeof probeGpu>> | null = null;
  if (job.device === "auto") {
    gpu = await probeGpu();
    if (!gpu.ok) fallbackReason = job.pageHasGpu && gpu.reason === "背景執行緒沒有 WebGPU" ? "主畫面有 WebGPU，但背景執行緒沒有（瀏覽器限制）" : gpu.reason;
  } else {
    fallbackReason = "選了「只用 CPU」";
  }
  device = job.device === "auto" && gpu?.ok ? "webgpu" : "wasm";
  const fp16 = device === "webgpu" && Boolean(gpu?.fp16);
  const dtypes = asrDtypes(model.id, device, fp16);
  scope.postMessage({ type: "device", device, dtypes, fallbackReason, gpu: gpu?.name, fp16: gpu?.fp16 });

  stage = "下載模型";
  const files = asrDownloadFiles(dtypes).map((file) => ({ url: asrFileUrl(model.repo, file), name: file }));
  // 分母用 CI 實測過的大約大小：伺服器不一定讓網頁看到每個檔多大。
  const expected = approxBytes(model, device, fp16);
  let lastPost = 0;
  let lastFile = 0;
  const downloadStart = performance.now();
  let cache: Cache;
  try {
    cache = await caches.open(ASR_CACHE_NAME);
  } catch (error) {
    throw new Error(`這個瀏覽器不讓網頁存模型檔（可能是私密瀏覽）：請改用一般瀏覽模式再試。（${messageOf(error)}）`, { cause: error });
  }
  const { downloadedBytes, cachedFiles } = await downloadModelFiles(
    files,
    { fetch: (url, init) => fetch(url, init), cache, sleep: (ms) => new Promise((done) => setTimeout(done, ms)) },
    (progress) => {
      // 進度最多每 0.2 秒傳一次（換檔時馬上傳）：每收到一小塊就傳，主畫面會忙著重畫。
      const now = performance.now();
      if (progress.file === lastFile && now - lastPost < 200) return;
      lastPost = now;
      lastFile = progress.file;
      scope.postMessage({ type: "download", ...progress, total: Math.max(expected, progress.loaded) });
    },
  );
  const downloadMs = performance.now() - downloadStart;
  const cached = cachedFiles === files.length;

  stage = "載入模型";
  scope.postMessage({ type: "stage", stage: "load", cached });
  const loadStart = performance.now();
  // 不給 progress_callback：給了 transformers.js 會用另一種方式讀檔（先配好整個陣列再一塊一塊抄），
  // 而且我們存進快取的檔沒有 content-length，那條路會變成每收到一小塊就重新配置一次。檔案都已經在快取裡了，不需要它的進度。
  const transcriber = (await pipeline("automatic-speech-recognition", model.repo, { device, dtype: { ...dtypes } })) as unknown as Transcriber;
  const loadMs = performance.now() - loadStart;

  // 顯示晶片第一次跑要先編譯，先用 1 秒靜音跑一次（官方範例的作法），辨識時間才不會把這段算進去。
  let warmupMs = 0;
  if (device === "webgpu") {
    stage = "準備顯示晶片";
    scope.postMessage({ type: "stage", stage: "warmup" });
    const warmStart = performance.now();
    await transcriber(new Float32Array(16_000), { language: job.language, task: "transcribe" });
    warmupMs = performance.now() - warmStart;
  }
  prepared = {
    job,
    transcriber,
    info: { device, dtypes, fallbackReason, gpu: gpu?.name, fp16: gpu?.fp16, cached, downloadedBytes, downloadMs, loadMs, warmupMs },
  };
  scope.postMessage({ type: "ready" });
}

async function recognize(audio: Float32Array): Promise<void> {
  if (!prepared) throw new Error("模型還沒準備好");
  const { job, transcriber, info } = prepared;
  const windows = speechWindowCount(audio.length);
  scope.postMessage({ type: "stage", stage: "recognize" });
  scope.postMessage({ type: "window", done: 0, total: windows });
  let done = 0;
  const recognizeStart = performance.now();
  const output = await transcriber(audio, {
    language: job.language,
    task: "transcribe",
    return_timestamps: true,
    chunk_length_s: SPEECH_CHUNK_SECONDS,
    stride_length_s: SPEECH_STRIDE_SECONDS,
    // 每辨識完一個 30 秒視窗，transformers.js 會呼叫一次 end()：拿來顯示進度。
    streamer: {
      put() {},
      end() {
        done += 1;
        scope.postMessage({ type: "window", done: Math.min(done, windows), total: windows });
      },
    },
  });
  const recognizeMs = performance.now() - recognizeStart;
  const chunks = (output.chunks ?? (output.text.trim() ? [{ text: output.text, timestamp: [0, null] as const }] : [])).map((chunk) => ({
    text: chunk.text,
    timestamp: [chunk.timestamp[0], chunk.timestamp[1]] as const,
  }));
  scope.postMessage({ type: "result", chunks, info: { ...info, recognizeMs, windows } });
}

scope.addEventListener("message", (event) => {
  const request = event.data;
  const audio = request.type === "recognize" ? request.audio : undefined;
  stage = request.type === "prepare" ? "準備辨識" : "辨識";
  const work = request.type === "prepare" ? prepare(request) : recognize(request.audio);
  work.catch((error: unknown) => {
    // 下載不到、空間不足：換成 CPU 也一樣，不必重來。
    const sameOnCpu = error instanceof StorageFullError || /^下載模型失敗|不讓網頁存模型/.test(messageOf(error));
    const message: SpeechWorkerEvent = { type: "error", message: friendly(error, stage), retryOnCpu: device === "webgpu" && !sameOnCpu, cause: messageOf(error) };
    if (audio) scope.postMessage({ ...message, audio }, [audio.buffer]);
    else scope.postMessage(message);
  });
});

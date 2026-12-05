/**
 * 自動字幕的背景執行緒：下載 Whisper 模型、在手機上辨識，結果傳回主畫面。
 * 放在 Worker 裡：辨識時畫面照樣能捲動、能按「取消」；取消或做完就整個關掉，模型佔的記憶體一次還給手機。
 * 聲音只在這支手機上處理；對外連線只有下載模型（Hugging Face），不上傳任何東西。
 */
import { env, pipeline } from "@huggingface/transformers";
import ortWasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import {
  SPEECH_CHUNK_SECONDS, SPEECH_STRIDE_SECONDS, asrDtypes, asrModel, asrModelFiles, speechWindowCount,
  type AsrDevice, type AsrDtypes, type AsrModelId, type SpeechChunk, type SpeechLanguage,
} from "./speech";

export interface SpeechJob {
  audio: Float32Array;
  model: AsrModelId;
  language: SpeechLanguage;
  /** auto：先試 WebGPU（顯示晶片），不行再用 CPU；wasm：只用 CPU（比較用）。 */
  device: "auto" | "wasm";
  /** 主畫面有沒有 WebGPU：背景執行緒沒有時，用來說明是 Safari 的限制還是手機本身不支援。 */
  pageHasGpu: boolean;
}

export interface SpeechRunInfo {
  device: AsrDevice;
  dtypes: AsrDtypes;
  fallbackReason?: string;
  gpu?: string;
  fp16?: boolean;
  cached: boolean;
  downloadedBytes: number;
  loadMs: number;
  warmupMs: number;
  recognizeMs: number;
  windows: number;
}

export type SpeechWorkerEvent =
  | { type: "stage"; stage: "load" | "warmup" | "recognize"; device: AsrDevice; cached?: boolean }
  | { type: "download"; loaded: number; total: number }
  | { type: "window"; done: number; total: number }
  | { type: "result"; chunks: SpeechChunk[]; info: SpeechRunInfo }
  | { type: "error"; message: string };

interface WorkerScope {
  postMessage(message: SpeechWorkerEvent): void;
  addEventListener(type: "message", listener: (event: MessageEvent<SpeechJob>) => void): void;
}

const scope = globalThis as unknown as WorkerScope;

// 只從 Hugging Face 下載，不去這個網站的 /models/ 找（找不到也要多等一輪 404）。
env.allowLocalModels = false;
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
  if (name === "ModelFileNotFoundError" || /\b404\b|not found/i.test(raw)) {
    return `模型檔找不到（可能被下架或改名）：請先改選別的模型，並把這段訊息回報給開發者。（${raw}）`;
  }
  if (/load failed|failed to fetch|networkerror|network error/i.test(raw)) {
    return `下載模型失敗：網路中斷或連不到 Hugging Face。請連上 Wi-Fi 後再試一次（已經下載完的檔案會留在手機上）。（${raw}）`;
  }
  if (name === "RangeError" || /out of memory|allocation failed|memory access out of bounds|could not allocate/i.test(raw)) {
    return `手機記憶體不夠${stage}：請改用比較小的模型（tiny 或 base），或關掉其他 App 後再試。（${raw}）`;
  }
  return `${stage}時出錯：${raw}。可以改用別的模型或「只用 CPU」再試；還是不行，請按「複製測試結果」回報給開發者。`;
}

async function cachedAlready(repo: string, files: string[]): Promise<boolean> {
  try {
    const cache = await caches.open(env.cacheKey);
    for (const file of files) {
      if (!(await cache.match(`https://huggingface.co/${repo}/resolve/main/${file}`))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

type Transcriber = ((audio: Float32Array, options: Record<string, unknown>) => Promise<{ text: string; chunks?: SpeechChunk[] }>) & { dispose(): Promise<void> };

async function run(job: SpeechJob): Promise<void> {
  const model = asrModel(job.model);
  const windows = speechWindowCount(job.audio.length);
  let fallbackReason: string | undefined;
  let gpu: Awaited<ReturnType<typeof probeGpu>> | null = null;
  if (job.device === "auto") {
    gpu = await probeGpu();
    if (!gpu.ok) fallbackReason = job.pageHasGpu && gpu.reason === "背景執行緒沒有 WebGPU" ? "主畫面有 WebGPU，但背景執行緒沒有（瀏覽器限制）" : gpu.reason;
  } else {
    fallbackReason = "選了「只用 CPU」";
  }

  const attempt = async (device: AsrDevice): Promise<SpeechRunInfo & { chunks: SpeechChunk[] }> => {
    const dtypes = asrDtypes(model.id, device, Boolean(gpu?.fp16));
    const cached = await cachedAlready(model.repo, asrModelFiles(dtypes));
    scope.postMessage({ type: "stage", stage: "load", device, cached });
    const files = new Map<string, { loaded: number; total: number }>();
    let lastPost = 0;
    const loadStart = performance.now();
    let stage = "載入模型";
    let transcriber: Transcriber | null = null;
    try {
      transcriber = (await pipeline("automatic-speech-recognition", model.repo, {
        device,
        dtype: { ...dtypes },
        progress_callback: (info: { status: string; file?: string; loaded?: number; total?: number }) => {
          if (info.status !== "progress" || !info.file) return;
          files.set(info.file, { loaded: info.loaded ?? 0, total: info.total ?? 0 });
          const now = performance.now();
          // 進度最多每 0.2 秒傳一次：每收到一小塊就傳，主畫面會忙著重畫。
          if (now - lastPost < 200 && (info.loaded ?? 0) < (info.total ?? 1)) return;
          lastPost = now;
          let loaded = 0;
          let total = 0;
          for (const file of files.values()) {
            loaded += file.loaded;
            total += file.total;
          }
          scope.postMessage({ type: "download", loaded, total });
        },
      })) as unknown as Transcriber;
      const loadMs = performance.now() - loadStart;
      let downloadedBytes = 0;
      for (const file of files.values()) downloadedBytes += file.total;

      // 顯示晶片第一次跑要先編譯，先用 1 秒靜音跑一次（官方範例的作法），辨識時間才不會把這段算進去。
      let warmupMs = 0;
      if (device === "webgpu") {
        stage = "準備顯示晶片";
        scope.postMessage({ type: "stage", stage: "warmup", device });
        const warmStart = performance.now();
        await transcriber(new Float32Array(16_000), { language: job.language, task: "transcribe" });
        warmupMs = performance.now() - warmStart;
      }

      stage = "辨識";
      scope.postMessage({ type: "stage", stage: "recognize", device });
      scope.postMessage({ type: "window", done: 0, total: windows });
      let done = 0;
      const recognizeStart = performance.now();
      const output = await transcriber(job.audio, {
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
      return {
        chunks, device, dtypes, fallbackReason, gpu: gpu?.name, fp16: gpu?.fp16, cached, downloadedBytes: cached ? 0 : downloadedBytes,
        loadMs, warmupMs, recognizeMs, windows,
      };
    } catch (error) {
      // 失敗時先放掉模型（顯示晶片與 wasm 的記憶體），改用 CPU 重來才不會因為記憶體不夠又失敗。
      await transcriber?.dispose().catch(() => undefined);
      throw new Error(friendly(error, stage), { cause: error });
    }
  };

  let result: SpeechRunInfo & { chunks: SpeechChunk[] };
  if (job.device === "auto" && gpu?.ok) {
    try {
      result = await attempt("webgpu");
    } catch (error) {
      // 顯示晶片那條路壞了（記憶體、驅動、不支援的運算）就改用 CPU 重來，並記下原因。
      const cause = (error as Error).cause;
      fallbackReason = `WebGPU 失敗：${messageOf(cause ?? error)}`;
      result = await attempt("wasm");
    }
  } else {
    result = await attempt("wasm");
  }
  const { chunks, ...info } = result;
  scope.postMessage({ type: "result", chunks, info: { ...info, fallbackReason } });
}

scope.addEventListener("message", (event) => {
  run(event.data).catch((error: unknown) => scope.postMessage({ type: "error", message: messageOf(error) }));
});

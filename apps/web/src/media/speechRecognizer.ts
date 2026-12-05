import { SpeechError, type AsrDevice, type AsrDeviceChoice, type AsrModelId, type SpeechChunk, type SpeechLanguage } from "./speech";
import type { SpeechRunInfo, SpeechWorkerEvent, SpeechWorkerRequest } from "./speechWorker";

export interface SpeechJob {
  audio: Float32Array;
  model: AsrModelId;
  language: SpeechLanguage;
  device: AsrDeviceChoice;
  pageHasGpu: boolean;
}

export type RecognizeProgress =
  | { stage: "download"; device: AsrDevice; loaded: number; total: number; file: number; files: number }
  | { stage: "load"; device: AsrDevice; cached: boolean }
  | { stage: "warmup"; device: AsrDevice }
  | { stage: "recognize"; device: AsrDevice; done: number; total: number };

export interface RecognizeResult {
  chunks: SpeechChunk[];
  info: SpeechRunInfo;
}

/**
 * E2E 專用的接縫：測試環境不能下載真的模型，測試用 addInitScript 放一個假的辨識器在這裡，
 * 介面、取消、加字幕的流程照樣走一遍。正式網頁沒有人會設這個變數。
 */
type FakeRecognizer = (audio: Float32Array, job: Omit<SpeechJob, "audio">, onProgress: (progress: RecognizeProgress) => void) => Promise<RecognizeResult>;

declare global {
  var __CUT_E2E_FAKE_SPEECH__: FakeRecognizer | undefined;
}

function aborted(): DOMException {
  return new DOMException("已取消自動字幕", "AbortError");
}

/** 顯示晶片那條路失敗、可以換 CPU 重來；帶著還回來的聲音（交給背景執行緒後，這邊的陣列就空了）。 */
class GpuAttemptFailed extends Error {
  constructor(message: string, readonly reason: string, readonly audio: Float32Array | null) {
    super(message);
  }
}

/**
 * 開一個背景執行緒跑一次：準備（下載、載入、暖機）→ 交出聲音 → 辨識。做完、失敗或取消都把執行緒整個關掉：
 * 模型（可能幾百 MB）佔的記憶體馬上還給手機。
 */
function runWorker(
  request: Omit<SpeechJob, "audio">,
  audio: Float32Array,
  options: { signal: AbortSignal; onProgress: (progress: RecognizeProgress) => void },
): Promise<RecognizeResult> {
  const { signal, onProgress } = options;
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./speechWorker.ts", import.meta.url), { type: "module", name: "auto-captions" });
    let device: AsrDevice = "wasm";
    let cached = false;
    const finish = () => {
      worker.terminate();
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      finish();
      reject(aborted());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const send = (message: SpeechWorkerRequest, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
    worker.onmessage = (event: MessageEvent<SpeechWorkerEvent>) => {
      const message = event.data;
      switch (message.type) {
        case "device":
          device = message.device;
          break;
        case "download":
          onProgress({ stage: "download", device, loaded: message.loaded, total: message.total, file: message.file, files: message.files });
          break;
        case "stage":
          if (message.stage === "load") {
            cached = Boolean(message.cached);
            onProgress({ stage: "load", device, cached });
          } else if (message.stage === "warmup") {
            onProgress({ stage: "warmup", device });
          }
          break;
        case "ready":
          // 聲音最晚交出去：載入模型是記憶體最高的時候，那時聲音還在這邊，背景執行緒不必多佔一份。
          send({ type: "recognize", audio }, [audio.buffer]);
          break;
        case "window":
          onProgress({ stage: "recognize", device, done: message.done, total: message.total });
          break;
        case "result":
          finish();
          resolve({ chunks: message.chunks, info: message.info });
          break;
        case "error": {
          finish();
          // 還沒交出去的聲音還在這邊；交出去了就用背景執行緒還回來的那份。
          const returned = message.audio ?? (audio.byteLength ? audio : null);
          reject(message.retryOnCpu ? new GpuAttemptFailed(message.message, message.cause, returned) : new SpeechError(message.message));
          break;
        }
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      finish();
      reject(new SpeechError(`自動字幕的程式沒辦法啟動（${event.message || "背景執行緒載入失敗"}）：請重新整理頁面後再試；網站剛更新時偶爾會這樣。`));
    };
    send({ type: "prepare", ...request });
  });
}

/**
 * 在背景執行緒辨識一段 16 kHz 聲音。「自動」先用顯示晶片；那條路失敗（記憶體、驅動、不支援的運算）
 * 就關掉那個執行緒、開一個新的改用 CPU，並在結果裡記下原因。
 * 會把 job.audio 的記憶體交給背景執行緒（呼叫後這邊的陣列就空了）。
 */
export async function recognizeSpeech(job: SpeechJob, options: { signal: AbortSignal; onProgress: (progress: RecognizeProgress) => void }): Promise<RecognizeResult> {
  const { signal } = options;
  if (signal.aborted) throw aborted();
  const { audio, ...request } = job;
  const fake = globalThis.__CUT_E2E_FAKE_SPEECH__;
  if (fake) {
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(aborted()), { once: true });
      fake(audio, request, options.onProgress).then(resolve, reject);
    });
  }
  try {
    return await runWorker(request, audio, options);
  } catch (error) {
    if (!(error instanceof GpuAttemptFailed) || signal.aborted) throw error;
    if (!error.audio) throw new SpeechError(error.message);
    const result = await runWorker({ ...request, device: "wasm" }, error.audio, options);
    return { ...result, info: { ...result.info, fallbackReason: `WebGPU 失敗：${error.reason}` } };
  }
}

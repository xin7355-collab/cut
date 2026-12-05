import { SpeechError, type AsrDevice, type SpeechChunk } from "./speech";
import type { SpeechJob, SpeechRunInfo, SpeechWorkerEvent } from "./speechWorker";

export type RecognizeProgress =
  | { stage: "load"; device: AsrDevice; cached: boolean; loaded: number; total: number }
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

/**
 * 在背景執行緒辨識一段 16 kHz 聲音。取消或做完就把執行緒整個關掉：
 * 模型（可能幾百 MB）佔的記憶體馬上還給手機，不會留著拖慢剪輯或輸出。
 * 會把 job.audio 的記憶體交給背景執行緒（呼叫後這邊的陣列就空了）。
 */
export function recognizeSpeech(job: SpeechJob, options: { signal: AbortSignal; onProgress: (progress: RecognizeProgress) => void }): Promise<RecognizeResult> {
  const { signal, onProgress } = options;
  if (signal.aborted) return Promise.reject(aborted());
  const fake = globalThis.__CUT_E2E_FAKE_SPEECH__;
  if (fake) {
    const { audio, ...rest } = job;
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(aborted()), { once: true });
      fake(audio, rest, onProgress).then(resolve, reject);
    });
  }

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
    worker.onmessage = (event: MessageEvent<SpeechWorkerEvent>) => {
      const message = event.data;
      switch (message.type) {
        case "stage":
          device = message.device;
          if (message.stage === "load") {
            cached = Boolean(message.cached);
            onProgress({ stage: "load", device, cached, loaded: 0, total: 0 });
          } else if (message.stage === "warmup") {
            onProgress({ stage: "warmup", device });
          }
          break;
        case "download":
          onProgress({ stage: "load", device, cached, loaded: message.loaded, total: message.total });
          break;
        case "window":
          onProgress({ stage: "recognize", device, done: message.done, total: message.total });
          break;
        case "result":
          finish();
          resolve({ chunks: message.chunks, info: message.info });
          break;
        case "error":
          finish();
          reject(new SpeechError(message.message));
          break;
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      finish();
      reject(new SpeechError(`自動字幕的程式沒辦法啟動（${event.message || "背景執行緒載入失敗"}）：請重新整理頁面後再試；網站剛更新時偶爾會這樣。`));
    };
    worker.postMessage(job, [job.audio.buffer]);
  });
}

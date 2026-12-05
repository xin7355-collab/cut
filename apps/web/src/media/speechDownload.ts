/**
 * 自動字幕模型檔的下載：一個接一個、邊下載邊存進瀏覽器快取（Cache API），記憶體裡不留整份檔案。
 *
 * 為什麼不交給 transformers.js 自己下載（0.3.x 的作法，iPhone 上會在「下載到一半」時整頁被關掉）：
 * - 它同時下載編碼器和解碼器，先下載完的那個馬上載入記憶體：下載和載入兩段的記憶體疊在一起；
 * - 它把整個檔案讀進記憶體後，再整份複製一次存進快取；
 * - 伺服器沒說檔案多大時，它每收到一小塊就重新配置一次整個陣列。
 * 先由這裡存好，transformers.js 就只會從快取讀，同一個檔案在記憶體裡只有一份。
 * 下載完一個存一個：網頁中途被關掉，下次只補還沒下載完的檔案。
 */

export interface DownloadDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  cache: Pick<Cache, "match" | "put" | "delete">;
  sleep: (ms: number) => Promise<void>;
  /** 失敗後最多再試幾次（間隔 1、2、4、8 秒…；伺服器給 Retry-After 就照它，最多等 60 秒）。 */
  retries?: number;
}

export interface DownloadFile {
  url: string;
  /** 給人看的檔名（錯誤訊息、進度）。 */
  name: string;
}

export interface DownloadProgress {
  /** 正在下載第幾個檔（從 1 開始）／共幾個。 */
  file: number;
  files: number;
  /** 這次已經下載的位元組（原本就在快取裡的檔案不算）。 */
  loaded: number;
}

export interface DownloadResult {
  downloadedBytes: number;
  /** 原本就在快取裡、這次不用下載的檔案數。 */
  cachedFiles: number;
}

/** 模型檔不在 Hugging Face 上（被下架或改名）：重試也沒用。 */
export class ModelFileMissingError extends Error {
  override name = "ModelFileMissingError";
}

/** 手機的網站空間不夠存模型：重試也沒用，要使用者清空間。 */
export class StorageFullError extends Error {
  override name = "StorageFullError";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isQuotaError(error: unknown): boolean {
  return error instanceof DOMException ? error.name === "QuotaExceededError" : /quota/i.test(messageOf(error));
}

const RETRYABLE = (status: number) => status === 429 || status >= 500;

/** 下載一個檔案並存進快取，回傳下載的位元組數。網路斷掉、檔案不完整、伺服器忙都重試；找不到檔、空間不足直接放棄。 */
async function downloadOne(file: DownloadFile, deps: DownloadDeps, onBytes: (loaded: number) => void): Promise<number> {
  const retries = deps.retries ?? 4;
  for (let attempt = 0; ; attempt += 1) {
    let waitMs = 1000 * 2 ** attempt;
    let problem: string;
    try {
      // no-store：瀏覽器的 HTTP 快取不要再存一份（模型檔動輒上百 MB，手機空間會被吃兩次）。
      const response = await deps.fetch(file.url, { cache: "no-store" });
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        throw new ModelFileMissingError(`模型檔找不到：${file.name}（HTTP 404，可能被下架或改名）`);
      }
      if (RETRYABLE(response.status)) {
        await response.body?.cancel().catch(() => undefined);
        const retryAfter = Number(response.headers.get("retry-after"));
        if (retryAfter > 0) waitMs = Math.min(retryAfter, 60) * 1000;
        problem = `HTTP ${response.status}`;
      } else if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error(`下載 ${file.name} 失敗：HTTP ${response.status}`);
      } else {
        // 只能當「至少要這麼大」來檢查：伺服器有壓縮時這是壓縮後的大小，解開後會比較大。
        const expected = Number(response.headers.get("content-length")) || null;
        let loaded = 0;
        const counted = response.body.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              loaded += chunk.byteLength;
              onBytes(loaded);
              controller.enqueue(chunk);
            },
          }),
        );
        // 不寫 content-length：上面說的壓縮問題會讓它不準；transformers.js 不給進度回呼時也用不到它。
        const headers = new Headers({ "content-type": response.headers.get("content-type") ?? "application/octet-stream" });
        try {
          await deps.cache.put(file.url, new Response(counted, { status: 200, headers }));
        } catch (error) {
          if (isQuotaError(error)) {
            throw new StorageFullError(`手機空間不夠存模型檔（${file.name}）：請刪掉一些照片或 App，或改用比較小的模型（tiny）。`);
          }
          throw error;
        }
        if (expected !== null && loaded < expected) {
          // 連線被切斷卻沒報錯：不完整的檔案不能留在快取裡，下次會被當成下載好了。
          await deps.cache.delete(file.url).catch(() => false);
          problem = `檔案不完整（只收到 ${loaded}／${expected} 位元組）`;
        } else {
          return loaded;
        }
      }
    } catch (error) {
      if (error instanceof ModelFileMissingError || error instanceof StorageFullError) throw error;
      problem = messageOf(error);
    }
    if (attempt >= retries) {
      throw new Error(
        `下載模型失敗：網路中斷或連不到 Hugging Face（${file.name}，重試 ${retries} 次仍失敗：${problem}）。` +
          "請連上 Wi-Fi 後再試一次；已經下載完的檔案會留在手機上，不用重新下載。",
      );
    }
    await deps.sleep(waitMs);
  }
}

/** 照順序下載（不併發）；已經在快取裡的跳過。 */
export async function downloadModelFiles(files: readonly DownloadFile[], deps: DownloadDeps, onProgress: (progress: DownloadProgress) => void): Promise<DownloadResult> {
  let downloadedBytes = 0;
  let cachedFiles = 0;
  for (const [index, file] of files.entries()) {
    if (await deps.cache.match(file.url)) {
      cachedFiles += 1;
      continue;
    }
    const before = downloadedBytes;
    onProgress({ file: index + 1, files: files.length, loaded: before });
    downloadedBytes += await downloadOne(file, deps, (loaded) => onProgress({ file: index + 1, files: files.length, loaded: before + loaded }));
  }
  return { downloadedBytes, cachedFiles };
}

/**
 * 抓掌鏡自己網站上的檔案（內建音效、去背與找人用的引擎和模型）：用到才下載，下載過由背景程式留在手機上（sw.ts），沒網路也能用。
 */

/** 連線斷掉、網站暫時忙的時候，等多久再試（指數退避）。 */
export const RETRY_MS = [1_000, 2_000, 4_000] as const;
/** 這麼久都沒收到新的資料就當成斷線：不看總共多久，慢的網路慢慢下載也會好。 */
const STALL_MS = 20_000;

export interface DownloadHost {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  online: () => boolean;
}

const browser: DownloadHost = {
  fetch: (url, init) => fetch(url, init),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  online: () => navigator.onLine,
};

export interface DownloadOptions {
  /** 「這個聲音」：放進錯誤訊息。 */
  what: string;
  /** 檔案應該多大（位元組）：收到的不一樣就是不完整，會重抓。 */
  size?: number;
  /** 這個檔案已經收到多少。 */
  onBytes?: (loaded: number) => void;
  host?: DownloadHost;
}

/** 大檔直接收進一塊剛好大小的記憶體：先收一堆小塊再合併，同一份資料會同時佔兩倍。 */
async function bytesOf(response: Response, size: number | undefined, onBytes: (loaded: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  if (size === undefined || !response.body) return new Uint8Array(await response.arrayBuffer());
  const bytes = new Uint8Array(size);
  const reader = response.body.getReader();
  let loaded = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    if (loaded + part.value.length > size) break;
    bytes.set(part.value, loaded);
    loaded += part.value.length;
    onBytes(loaded);
  }
  if (loaded !== size) throw new Error(`檔案不完整（${loaded}／${size}）`);
  return bytes;
}

export async function downloadFile(url: string, { what, size, onBytes, host = browser }: DownloadOptions): Promise<Uint8Array<ArrayBuffer>> {
  for (let attempt = 0; ; attempt += 1) {
    let status = 0;
    const stalled = new AbortController();
    let timer = setTimeout(() => stalled.abort(), STALL_MS);
    try {
      const response = await host.fetch(url, { signal: stalled.signal });
      if (response.ok) {
        return await bytesOf(response, size, (loaded) => {
          clearTimeout(timer);
          timer = setTimeout(() => stalled.abort(), STALL_MS);
          onBytes?.(loaded);
        });
      }
      status = response.status;
    } catch (error) {
      // 沒網路時重試沒有意義：下載過的會從手機上的快取拿到，走到這裡代表沒下載過。
      if (!host.online()) throw new Error(`現在沒有網路，而且${what}還沒下載過：連上網路後再試一次。`, { cause: error });
    } finally {
      clearTimeout(timer);
    }
    const problem = status ? `網站回應 ${status}` : "連線中斷";
    // 找不到、不給拿：再試也一樣，不要讓使用者多等七秒。
    if (status && status < 500 && status !== 429) throw new Error(`${what}下載不下來（${problem}）：請重新整理後再試一次。`);
    const wait = RETRY_MS[attempt];
    if (wait === undefined) throw new Error(`${what}下載不下來（${problem}，試了 ${attempt + 1} 次）：等一下再試一次。`);
    await host.sleep(wait);
  }
}

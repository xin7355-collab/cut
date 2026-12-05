/**
 * 把使用者選的影片一塊一塊抄進網站自己的檔案空間（OPFS）。在背景執行緒做，因為：
 * ① Safari 26 以前，網頁只能在背景執行緒寫 OPFS（createSyncAccessHandle；主畫面的 createWritable 是 Safari 26 才有）；
 * ② 一次只拿一小塊，幾 GB 的影片也不會整支讀進記憶體（iPhone 一次配太多記憶體會直接被系統關掉）。
 */

export interface CopyRequest {
  file: File;
  dir: string;
  fileKey: string;
}

export type CopyEvent =
  | { type: "progress"; bytes: number }
  | { type: "done"; bytes: number }
  | { type: "error"; name: string; message: string };

/** iOS 15.2～16.3 的 Safari 這幾個方法回傳 Promise，之後的版本是同步的：一律 await，兩種都對。 */
interface SyncAccessHandle {
  write(buffer: ArrayBufferView, options?: { at?: number }): number | Promise<number>;
  truncate(size: number): void | Promise<void>;
  flush(): void | Promise<void>;
  close(): void | Promise<void>;
}

interface WorkerScope {
  postMessage(message: CopyEvent): void;
  addEventListener(type: "message", listener: (event: MessageEvent<CopyRequest>) => void): void;
}

const scope = globalThis as unknown as WorkerScope;
const PROGRESS_EVERY_MS = 250;

async function copy({ file, dir, fileKey }: CopyRequest): Promise<number> {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(dir, { create: true });
  const handle = await folder.getFileHandle(fileKey, { create: true });
  const open = (handle as unknown as { createSyncAccessHandle?: () => Promise<SyncAccessHandle> }).createSyncAccessHandle;
  if (!open) throw new DOMException("這個瀏覽器不能在網站裡寫檔", "NotSupportedError");
  const access = await open.call(handle);
  let at = 0;
  try {
    await access.truncate(0);
    const reader = file.stream().getReader();
    let lastPost = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let offset = 0;
      while (offset < value.byteLength) {
        const written = await access.write(value.subarray(offset), { at: at + offset });
        if (!(written > 0)) throw new DOMException("寫不進去：手機空間可能滿了", "QuotaExceededError");
        offset += written;
      }
      at += value.byteLength;
      const now = performance.now();
      if (now - lastPost >= PROGRESS_EVERY_MS) {
        lastPost = now;
        scope.postMessage({ type: "progress", bytes: at });
      }
    }
    await access.flush();
  } finally {
    await access.close();
  }
  return at;
}

scope.addEventListener("message", (event) => {
  copy(event.data).then(
    (bytes) => scope.postMessage({ type: "done", bytes }),
    (error: unknown) => {
      const name = error instanceof Error || error instanceof DOMException ? error.name : "Error";
      const message = error instanceof Error || error instanceof DOMException ? error.message : String(error);
      scope.postMessage({ type: "error", name, message });
    },
  );
});

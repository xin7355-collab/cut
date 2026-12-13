/**
 * 把使用者選的影片一塊一塊抄進網站自己的檔案空間（OPFS）。在背景執行緒做，因為：
 * ① Safari 26 以前，網頁只能在背景執行緒寫 OPFS（createSyncAccessHandle；主畫面的 createWritable 是 Safari 26 才有）；
 * ② 一次只讀一小塊、寫完才讀下一塊，幾 GB 的影片也不會整支讀進記憶體（iPhone 一次配太多記憶體會直接被系統關掉）。
 *
 * 不用 file.stream()：Safari（WebKit）的 Blob.stream() 一開始就把整支檔一直讀進佇列，不等人消化
 * （WebKit 原始碼 Blob.cpp 的 BlobStreamSource 沒有背壓）。寫得比讀得慢時，3 GB 的影片會把記憶體撐爆、網頁被系統關掉
 * （使用者回報：3.2 GB 的影片存到 512 MB 就跳掉，重選接著存也跳掉）。Chromium 的 stream 會等人消化，所以電腦上的測試測不出來。
 * Mediabunny 在 WebKit 上讀檔也改用 slice().arrayBuffer()（它的 issue 184：iOS 記憶體累積、一直重新載入）。
 *
 * 可以從中間接著寫：每寫 flushEvery 位元組就 flush 一次，回報「確定寫進儲存到哪裡」（durable）。
 * 網頁被關掉或出錯時，下次從最後一次確定的位置接著寫；flush 之後才寫的那一點不算數（可能沒真的寫進去）。
 */

export interface CopyRequest {
  file: File;
  dir: string;
  fileKey: string;
  /** 從第幾個位元組接著寫（前面的上次已經確定寫好、比對過）；網站空間裡的檔比這短就從頭寫。 */
  start: number;
  /** 每寫多少位元組確定寫進儲存一次（flush）。 */
  flushEvery: number;
}

export type CopyEvent =
  | { type: "progress"; bytes: number; durable: number }
  | { type: "done"; bytes: number }
  | { type: "error"; name: string; message: string; durable: number };

/** iOS 15.2～16.3 的 Safari 這幾個方法回傳 Promise，之後的版本是同步的：一律 await，兩種都對。 */
interface SyncAccessHandle {
  write(buffer: ArrayBufferView, options?: { at?: number }): number | Promise<number>;
  truncate(size: number): void | Promise<void>;
  getSize(): number | Promise<number>;
  flush(): void | Promise<void>;
  close(): void | Promise<void>;
}

interface WorkerScope {
  postMessage(message: CopyEvent): void;
  addEventListener(type: "message", listener: (event: MessageEvent<CopyRequest>) => void): void;
}

const scope = globalThis as unknown as WorkerScope;
const PROGRESS_EVERY_MS = 250;
/** 一次讀多少：寫完這塊才讀下一塊，所以記憶體最多多用這麼多（和 Mediabunny 預設的快取一樣大）。 */
const READ_BYTES = 8 * 1024 * 1024;

async function copy({ file, dir, fileKey, start, flushEvery }: CopyRequest, progress: { durable: number }): Promise<number> {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(dir, { create: true });
  const handle = await folder.getFileHandle(fileKey, { create: true });
  const open = (handle as unknown as { createSyncAccessHandle?: () => Promise<SyncAccessHandle> }).createSyncAccessHandle;
  if (!open) throw new DOMException("這個瀏覽器不能在網站裡寫檔", "NotSupportedError");
  const access = await open.call(handle);
  let at = 0;
  try {
    const existing = await access.getSize();
    // 網站空間裡真的有這麼多才接著寫；不然從頭寫，不會拼出前後不一致的檔。
    at = start > 0 && start <= existing && start <= file.size ? start : 0;
    progress.durable = at;
    // 砍掉上次確定之後才寫的部分：那段不一定完整。
    await access.truncate(at);
    let lastPost = 0;
    while (at < file.size) {
      const value = new Uint8Array(await file.slice(at, Math.min(file.size, at + READ_BYTES)).arrayBuffer());
      // 讀到 0 個位元組卻還沒到結尾：原檔被手機清掉或變短了，不要原地空轉。
      if (!value.byteLength) throw new DOMException("讀不到這支影片後面的部分", "NotReadableError");
      let offset = 0;
      while (offset < value.byteLength) {
        const written = await access.write(value.subarray(offset), { at: at + offset });
        if (!(written > 0)) throw new DOMException("寫不進去：手機空間可能滿了", "QuotaExceededError");
        offset += written;
      }
      at += value.byteLength;
      const now = performance.now();
      if (at - progress.durable >= flushEvery) {
        await access.flush();
        progress.durable = at;
        lastPost = now;
        scope.postMessage({ type: "progress", bytes: at, durable: at });
      } else if (now - lastPost >= PROGRESS_EVERY_MS) {
        lastPost = now;
        scope.postMessage({ type: "progress", bytes: at, durable: progress.durable });
      }
    }
    await access.flush();
    progress.durable = at;
  } catch (error) {
    // 讀不到原檔、空間滿了：已經寫進去的先確定寫好，下次從這裡接著寫。確定不了就退回上一次確定的位置。
    try {
      await access.flush();
      progress.durable = at;
    } catch {
      // 保留上一次確定的位置。
    }
    throw error;
  } finally {
    await access.close();
  }
  return at;
}

scope.addEventListener("message", (event) => {
  const progress = { durable: 0 };
  copy(event.data, progress).then(
    (bytes) => scope.postMessage({ type: "done", bytes }),
    (error: unknown) => {
      const name = error instanceof Error || error instanceof DOMException ? error.name : "Error";
      const message = error instanceof Error || error instanceof DOMException ? error.message : String(error);
      scope.postMessage({ type: "error", name, message, durable: progress.durable });
    },
  );
});

import type { Page } from "@playwright/test";

/**
 * 模擬手機系統的行為（只在測試裡換掉瀏覽器的東西，不動 App 的程式）：
 * - 存副本的背景執行緒：記下每次從哪裡開始寫；可以先擋住；可以讓下一次只寫一部分就停住、不回報寫完
 *   （像寫到一半網頁被關掉：接著用 page.reload() 真的把網頁關掉）；可以量「讀的比寫的多多少」
 *   （背景執行緒裡換成 WebKit 那種不等人消化的 Blob.stream、寫得比讀得慢）。
 * - 螢幕鎖：照 WebKit 原始碼 WakeLock.cpp 的規則假裝一個（第一次要剛點過畫面、同一頁給過一次再要就不用；
 *   頁面在背景時不給，切到背景時全部放開）。Chromium 自己的螢幕鎖不需要點畫面，測不出 Safari 的問題。
 *   「剛點過畫面」自己記，不看 navigator.userActivation：Playwright 的 page.evaluate 在 Chromium 會被當成使用者手勢，
 *   測試一讀狀態就變成「剛點過」，什麼都測不出來。
 * - 切到背景／回到前景。
 */

export interface CopyPlan {
  /** 只寫原檔前面這個比例，然後停住、不回報寫完。 */
  keep: number;
  /** 寫進去的換成別的位元組：測「存到一半的和重選的不是同一個檔」。 */
  different?: boolean;
  /** 每寫多少確定寫進儲存一次：測試檔只有幾 MB，改小才會在中途確定寫入。 */
  flushEvery: number;
}

/** 背景執行緒讀了多少、寫了多少，讀的最多超前寫的多少（＝讀進記憶體還沒寫出去的量）。 */
export interface CopyReads {
  read: number;
  written: number;
  ahead: number;
}

interface CopyControl {
  reads: CopyReads;
  starts: number[];
  /** 照 CopyPlan 停住的次數（攔下「寫完了」時加一）。 */
  stopped: number;
  next: CopyPlan | null;
  gate: Promise<void> | null;
  open: (() => void) | null;
}

interface ScreenState {
  requests: number;
  granted: number;
  denied: number;
  active: number;
}

type Probe = Window & { __copies: CopyControl; __screen: ScreenState };

/**
 * 背景執行緒裡換掉的東西（照 WebKit 原始碼 Blob.cpp：BlobStreamSource 一開始就一直讀進佇列，沒有背壓），
 * 並記下讀寫的量。寫入改成多等一下才完成：iPhone 寫進儲存比讀得慢時，WebKit 的 stream 會越讀越多。
 */
const READ_PROBE = (slowWriteMs: number) => `
  const channel = new BroadcastChannel("cut-e2e-copy-reads");
  let read = 0, written = 0, ahead = 0;
  const note = () => {
    ahead = Math.max(ahead, read - written);
    channel.postMessage({ read, written, ahead });
  };
  const realArrayBuffer = Blob.prototype.arrayBuffer;
  Blob.prototype.arrayBuffer = async function () {
    const buffer = await realArrayBuffer.call(this);
    read += buffer.byteLength;
    note();
    return buffer;
  };
  const realStream = Blob.prototype.stream;
  Blob.prototype.stream = function () {
    const source = realStream.call(this).getReader();
    const queue = [];
    let done = false, wake = null;
    (async () => {
      for (;;) {
        const next = await source.read();
        if (next.done) break;
        queue.push(next.value);
        read += next.value.byteLength;
        note();
        if (wake) { wake(); wake = null; }
      }
      done = true;
      if (wake) { wake(); wake = null; }
    })();
    return new ReadableStream({
      async pull(controller) {
        while (!queue.length && !done) await new Promise((resolve) => (wake = resolve));
        if (queue.length) controller.enqueue(queue.shift());
        else controller.close();
      },
    }, { highWaterMark: 0 });
  };
  const realWrite = FileSystemSyncAccessHandle.prototype.write;
  FileSystemSyncAccessHandle.prototype.write = function (buffer, options) {
    const count = realWrite.call(this, buffer, options);
    written += count;
    note();
    return new Promise((resolve) => setTimeout(() => resolve(count), ${slowWriteMs}));
  };
`;

export async function controlCopies(page: Page, options: { slowWriteMs?: number } = {}): Promise<void> {
  await page.addInitScript(({ probe }) => {
    const control: CopyControl = { reads: { read: 0, written: 0, ahead: 0 }, starts: [], stopped: 0, next: null, gate: null, open: null };
    (window as unknown as Probe).__copies = control;
    if (probe) new BroadcastChannel("cut-e2e-copy-reads").onmessage = (event: MessageEvent<CopyReads>) => (control.reads = event.data);
    const RealWorker = window.Worker;
    window.Worker = class extends RealWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        // 量讀寫時，背景執行緒改從一小段程式啟動：先載入真的程式（它登記收訊息），再換掉要量的東西，之後才收到第一個訊息。
        const real = new URL(url, location.href).href;
        const source = probe && options?.name === "media-copy" ? `import ${JSON.stringify(real)};\n${probe}` : null;
        super(source ? URL.createObjectURL(new Blob([source], { type: "text/javascript" })) : url, options);
        if (options?.name !== "media-copy") return;
        let hang = false;
        // 要比 App 自己設的 onmessage 先登記，才攔得下「寫完了」。
        this.addEventListener("message", (event) => {
          if (!hang || (event as MessageEvent<{ type?: string }>).data?.type !== "done") return;
          event.stopImmediatePropagation();
          control.stopped += 1;
        });
        const post = RealWorker.prototype.postMessage.bind(this) as (message: unknown) => void;
        this.postMessage = ((message: { file: File; start: number }) => {
          control.starts.push(message.start);
          const plan = control.next;
          control.next = null;
          let sent: unknown = message;
          if (plan) {
            const length = Math.floor(message.file.size * plan.keep);
            const part = plan.different ? new Blob([new Uint8Array(length).fill(1)]) : message.file.slice(0, length);
            sent = { ...message, flushEvery: plan.flushEvery, file: new File([part], message.file.name, { type: message.file.type }) };
            hang = true;
          }
          void (control.gate ?? Promise.resolve()).then(() => post(sent));
        }) as Worker["postMessage"];
      }
    };
  }, { probe: options.slowWriteMs === undefined ? null : READ_PROBE(options.slowWriteMs) });
}

/** 量到的讀寫量（要用 controlCopies(page, { slowWriteMs }) 開始量）。 */
export async function copyReads(page: Page): Promise<CopyReads> {
  return page.evaluate(() => ({ ...(window as unknown as Probe).__copies.reads }));
}

/** 之後開始的寫入先擋住（畫面停在「正在存」），等 releaseCopies 才真的開始寫。 */
export async function holdCopies(page: Page): Promise<void> {
  await page.evaluate(() => {
    const control = (window as unknown as Probe).__copies;
    control.gate = new Promise<void>((resolve) => (control.open = resolve));
  });
}

export async function releaseCopies(page: Page): Promise<void> {
  await page.evaluate(() => {
    const control = (window as unknown as Probe).__copies;
    control.open?.();
    control.gate = null;
  });
}

export async function stopNextCopyPartway(page: Page, plan: CopyPlan): Promise<void> {
  await page.evaluate((value) => {
    (window as unknown as Probe).__copies.next = value;
  }, plan);
}

/** 照 CopyPlan 停住的寫入已經寫完（之後才重新整理，網站空間裡就是確定的狀態）。 */
export async function copiesStopped(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as Probe).__copies.stopped);
}

/** 這個網頁開著以來，每次寫入是從第幾個位元組開始（重新整理後重算）。 */
export async function copyStarts(page: Page): Promise<number[]> {
  return page.evaluate(() => [...(window as unknown as Probe).__copies.starts]);
}

export interface CopyRecord {
  fileKey: string;
  name: string;
  size: number;
  status: string;
  copied?: number;
}

/** 資料庫裡這支影片的副本紀錄（App 建好資料庫之後才呼叫）。 */
export async function copyRecord(page: Page, name: string): Promise<CopyRecord | null> {
  return page.evaluate((fileName) => new Promise<CopyRecord | null>((resolve, reject) => {
    const request = indexedDB.open("cut-media");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const all = db.transaction("files").objectStore("files").getAll();
      all.onsuccess = () => {
        db.close();
        resolve((all.result as CopyRecord[]).find((record) => record.name === fileName) ?? null);
      };
      all.onerror = () => {
        db.close();
        reject(all.error);
      };
    };
  }), name);
}

/** 網站空間裡副本的 SHA-256：和原檔比，確定接著寫完的內容一個位元組都沒錯。 */
export async function storedSha256(page: Page, fileKey: string): Promise<string> {
  return page.evaluate(async (key) => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("media");
    const file = await (await dir.getFileHandle(key)).getFile();
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }, fileKey);
}

/** sticky：給過一次之後同一頁再要不用點畫面（現在的 WebKit）；false：每次都要剛點過（舊版 Safari）。 */
export async function fakeWakeLock(page: Page, options: { sticky: boolean }): Promise<void> {
  await page.addInitScript((sticky) => {
    const state: ScreenState = { requests: 0, granted: 0, denied: 0, active: 0 };
    (window as unknown as Probe).__screen = state;
    const live = new Set<EventTarget & { release(): Promise<void> }>();
    let authorized = false;
    // 真的點畫面、按鍵才算（isTrusted）；5 秒內有效（Chromium 的長度）。打開選檔器會用掉這次點擊（Chromium 實測）。
    let gestureAt = Number.NEGATIVE_INFINITY;
    let consumed = false;
    for (const type of ["pointerdown", "mousedown", "pointerup", "keydown", "touchend"]) {
      window.addEventListener(type, (event) => {
        if (!event.isTrusted) return;
        gestureAt = performance.now();
        consumed = false;
      }, { capture: true });
    }
    const realClick = HTMLElement.prototype.click;
    HTMLInputElement.prototype.click = function click(this: HTMLInputElement) {
      if (this.type === "file") consumed = true;
      realClick.call(this);
    };
    const activated = () => !consumed && performance.now() - gestureAt < 5_000;
    class Sentinel extends EventTarget {
      readonly type = "screen";
      released = false;
      async release(): Promise<void> {
        if (this.released) return;
        this.released = true;
        state.active -= 1;
        live.delete(this);
        this.dispatchEvent(new Event("release"));
      }
    }
    const wakeLock = {
      // async 函式在第一個 await 之前是同步執行：和 WebKit 一樣，在呼叫的當下檢查有沒有剛點過畫面。
      async request(): Promise<Sentinel> {
        state.requests += 1;
        if (document.visibilityState === "hidden") throw new DOMException("Document is hidden", "InvalidStateError");
        if (!activated() && !(sticky && authorized)) {
          state.denied += 1;
          throw new DOMException("Permission was denied", "NotAllowedError");
        }
        authorized = true;
        state.granted += 1;
        state.active += 1;
        const sentinel = new Sentinel();
        live.add(sentinel);
        return sentinel;
      },
    };
    Object.defineProperty(navigator, "wakeLock", { configurable: true, value: wakeLock });
    // 切到背景時瀏覽器放開所有螢幕鎖（WakeLockManager::visibilityStateChanged）。
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") for (const sentinel of [...live]) void sentinel.release();
    });
  }, options.sticky);
}

export async function screenState(page: Page): Promise<ScreenState> {
  return page.evaluate(() => ({ ...(window as unknown as Probe).__screen }));
}

/** 假裝切到別的 App（hidden）或回來（visible）。 */
export async function setVisibility(page: Page, state: "hidden" | "visible"): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value === "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

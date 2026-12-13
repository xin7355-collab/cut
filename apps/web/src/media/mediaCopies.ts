import { useSyncExternalStore } from "react";
import Dexie, { type EntityTable } from "dexie";
import { useLiveQuery } from "dexie-react-hooks";
import { holdReload } from "../lib/updateGate";
import { db as projectsDb } from "../state/storage";
import { getMedia, linkMedia, unlinkMedia, type LinkedMedia } from "./library";
import { createMediaStore, type CopyStatus, type CopyUsage, type StoredFile, type StoredLink } from "./mediaStore";
import type { CopyEvent, CopyRequest } from "./mediaCopyWorker";

/**
 * 影片副本在瀏覽器裡的實際存放：紀錄放 IndexedDB（獨立的資料庫，不動專案資料庫的版本），
 * 檔案放網站自己的檔案空間（OPFS）的 media 資料夾。規則在 mediaStore.ts。
 */
const mediaDb = new Dexie("cut-media") as Dexie & {
  files: EntityTable<StoredFile, "fileKey">;
  links: EntityTable<StoredLink, "id">;
};
mediaDb.version(1).stores({ files: "fileKey", links: "id, sessionKey, fileKey" });

/** 和輸出影片的暫存檔（render.ts，放在根目錄）分開，收拾時不會誤刪。 */
const DIR = "media";
/** 開 App 後等一下再收拾：不跟開啟畫面搶時間。 */
const CLEANUP_DELAY_MS = 2_000;

const isNotFound = (error: unknown) => error instanceof DOMException && (error.name === "NotFoundError" || error.name === "TypeMismatchError");

async function folder(create: boolean): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIR, { create });
}

function copyInWorker(file: File, fileKey: string, onProgress: (bytes: number) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./mediaCopyWorker.ts", import.meta.url), { type: "module", name: "media-copy" });
    worker.onmessage = (event: MessageEvent<CopyEvent>) => {
      const message = event.data;
      if (message.type === "progress") {
        onProgress(message.bytes);
        return;
      }
      worker.terminate();
      if (message.type === "done") {
        onProgress(message.bytes);
        resolve(message.bytes);
      } else {
        // 保留原本的錯誤名稱（QuotaExceededError 等），mediaStore 靠它說明原因。
        reject(new DOMException(message.message, message.name));
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      worker.terminate();
      reject(new Error(event.message || "存影片的背景執行緒沒辦法啟動：請重新整理頁面"));
    };
    worker.postMessage({ file, dir: DIR, fileKey } satisfies CopyRequest);
  });
}

export const mediaCopies = createMediaStore({
  files: {
    get: (fileKey) => mediaDb.files.get(fileKey),
    put: async (record) => {
      await mediaDb.files.put(record);
    },
    delete: (fileKey) => mediaDb.files.delete(fileKey),
    all: () => mediaDb.files.toArray(),
  },
  links: {
    get: (id) => mediaDb.links.get(id),
    put: async (record) => {
      await mediaDb.links.put(record);
    },
    delete: (ids) => mediaDb.links.bulkDelete(ids),
    bySession: (sessionKey) => mediaDb.links.where("sessionKey").equals(sessionKey).toArray(),
    byFile: (fileKey) => mediaDb.links.where("fileKey").equals(fileKey).toArray(),
    all: () => mediaDb.links.toArray(),
  },
  disk: {
    async available() {
      if (typeof navigator === "undefined" || !navigator.storage?.getDirectory || typeof Worker === "undefined") return false;
      try {
        // 私密瀏覽時 Safari 不給網站檔案空間：這裡就會失敗。
        await folder(true);
        return true;
      } catch {
        return false;
      }
    },
    copy: copyInWorker,
    async open(fileKey) {
      try {
        return await (await (await folder(false)).getFileHandle(fileKey)).getFile();
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    async remove(fileKey) {
      try {
        await (await folder(false)).removeEntry(fileKey);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    },
    async list() {
      const dir = await folder(true);
      const keys = (dir as unknown as { keys?: () => AsyncIterable<string> }).keys;
      if (!keys) return null;
      const names: string[] = [];
      for await (const name of keys.call(dir)) names.push(name);
      return names;
    },
  },
  async estimate() {
    const estimate = await navigator.storage?.estimate?.();
    return estimate?.quota ? { usage: estimate.usage ?? 0, quota: estimate.quota } : null;
  },
  projectExists: async (sessionKey) => Boolean(await projectsDb.projects.get(sessionKey)),
  now: () => Date.now(),
});

/** 從副本讀回來的檔案：不必再存一次；只刪副本時要從畫面上拿掉（檔案刪了就讀不到了）。 */
const restoredFiles = new WeakSet<File>();

/** 打開專案時呼叫：把存好的副本連結回素材，已經連結的不動。 */
export async function restoreMediaCopies(sessionKey: string): Promise<void> {
  const restored = await mediaCopies.restore(sessionKey, new Set(getMedia(sessionKey).keys()));
  // 讀回來的這段時間使用者可能自己選了影片：以使用者選的為準。
  const current = getMedia(sessionKey);
  const fresh = restored.filter(([assetId]) => !current.has(assetId));
  for (const [, media] of fresh) restoredFiles.add(media.file);
  if (fresh.length) linkMedia(sessionKey, fresh);
}

/** 選好影片、連結到素材後呼叫：背景存一份副本。 */
export function saveMediaCopies(sessionKey: string, entries: ReadonlyArray<readonly [string, LinkedMedia]>): void {
  const fresh = entries.filter(([, media]) => !restoredFiles.has(media.file));
  if (!fresh.length) return;
  // 存到一半換新版會中斷，選的 File 重載後也沒了、續存不了：存完才換。
  const release = holdReload();
  void mediaCopies.save(sessionKey, fresh).finally(release);
}

/** 刪掉這個專案的副本。keepProject：專案還要用，把畫面上用到副本的素材取消連結（之後要重選）。 */
export async function deleteMediaCopies(sessionKey: string, keepProject: boolean): Promise<void> {
  await mediaCopies.forget(sessionKey);
  if (!keepProject) return;
  const fromCopies = [...getMedia(sessionKey)].filter(([, media]) => restoredFiles.has(media.file)).map(([assetId]) => assetId);
  unlinkMedia(sessionKey, fromCopies);
}

let cleanupStarted = false;
/** 開 App 時呼叫一次。 */
export function scheduleMediaCopiesCleanup(): void {
  if (cleanupStarted) return;
  cleanupStarted = true;
  setTimeout(() => {
    void mediaCopies.cleanup().catch(() => undefined);
  }, CLEANUP_DELAY_MS);
}

const EMPTY_USAGE: CopyUsage = { bySession: new Map(), total: 0 };

export function useCopyStatus(sessionKey: string): CopyStatus {
  return useSyncExternalStore(mediaCopies.subscribe, () => mediaCopies.status(sessionKey));
}

/** 副本佔多少空間（資料庫有變動就重算）。讀不到時當作沒有，不讓專案頁打不開。 */
export function useCopyUsage(): CopyUsage {
  return useLiveQuery(() => mediaCopies.usage().catch(() => EMPTY_USAGE), [], EMPTY_USAGE);
}

import type { StorageLike } from "../lib/pickGuard";
import { localStore } from "../lib/stepGuard";
import type { FinishedVersion } from "./exportVersions";

/**
 * 做好的影片放在手機的暫存空間（OPFS），但「完成」的畫面只活在這一次打開：存進相簿時網頁被 iPhone 關掉
 * （分享選單會先把整支影片讀進記憶體）、切到別的分頁再回來，做了好幾分鐘的影片就拿不回來，還一直佔著空間。
 * 所以每做好一支就記下來，下次打開「匯出」可以再存一次。只保留最近一次的：開始新的輸出、按「重新輸出」或「刪掉」時清掉。
 */
const KEY = "cut.lastExport";
const DISK_PREFIX = "cut-export";
/** 第幾支（從 0 算）的暫存檔叫什麼。 */
export const diskName = (slot: number) => (slot ? `${DISK_PREFIX}-${slot + 1}.mp4` : `${DISK_PREFIX}.mp4`);

interface SavedExport {
  disk: string;
  /** 用來確認檔案還是當初那一支、沒有少一截。 */
  bytes: number;
  fileName: string;
  type: string;
  version: Pick<FinishedVersion["version"], "id" | "name" | "size">;
  result: Omit<FinishedVersion["result"], "file" | "storage">;
}
interface Saved {
  at: number;
  files: SavedExport[];
}

export interface LastExport {
  /** 最後一支什麼時候做好的。 */
  at: number;
  finished: FinishedVersion[];
}

function read(store: StorageLike | null): Saved | null {
  try {
    const saved = JSON.parse(store?.getItem(KEY) ?? "null") as Partial<Saved> | null;
    return typeof saved?.at === "number" && Array.isArray(saved.files) ? (saved as Saved) : null;
  } catch {
    return null;
  }
}

/** 有沒有記著上次做好的影片（還沒確認檔案在不在）。 */
export const hasLastExport = (store: StorageLike | null = localStore()): boolean => read(store) !== null;

/** 做好一支就記一筆：做到第三支時網頁被關掉，前兩支也還在。放在記憶體裡的（舊版 iOS）沒有檔案，記了也拿不回來。 */
export function rememberExport({ version, result }: FinishedVersion, slot: number, now: number, store: StorageLike | null = localStore()): void {
  const { file, storage, ...facts } = result;
  if (storage !== "disk") return;
  const disk = diskName(slot);
  const others = read(store)?.files.filter((other) => other.disk !== disk) ?? [];
  const saved: Saved = { at: now, files: [...others, { disk, bytes: file.size, fileName: file.name, type: file.type, version: { id: version.id, name: version.name, size: version.size }, result: facts }] };
  try {
    store?.setItem(KEY, JSON.stringify(saved));
  } catch {
    // 空間滿、被停用：這次照樣能存，只是關掉網頁後拿不回來。
  }
}

const openStored = async (disk: string): Promise<File> => (await (await navigator.storage.getDirectory()).getFileHandle(disk)).getFile();

/** 上次做好、還在手機裡的影片；沒有是 null。手機清掉的、大小不對的不算。 */
export async function lastExport(store: StorageLike | null = localStore(), open: (disk: string) => Promise<File> = openStored): Promise<LastExport | null> {
  const saved = read(store);
  if (!saved) return null;
  const finished: FinishedVersion[] = [];
  for (const { disk, bytes, fileName, type, version, result } of saved.files) {
    const data = await open(disk).catch(() => null);
    if (data?.size === bytes) finished.push({ version: { ...version, format: null }, result: { ...result, file: new File([data], fileName, { type }), storage: "disk" } });
  }
  return finished.length ? { at: saved.at, finished } : null;
}

/** 把上一次的暫存檔（可能有好幾支）都刪掉，不佔手機空間。 */
export async function clearExportCache(store: StorageLike | null = localStore()): Promise<void> {
  try {
    store?.removeItem(KEY);
    const root = await navigator.storage.getDirectory();
    const names: string[] = [];
    for await (const name of root.keys()) if (name.startsWith(DISK_PREFIX)) names.push(name);
    for (const name of names) await root.removeEntry(name).catch(() => undefined);
  } catch {
    // 沒有這種暫存空間的瀏覽器：本來就沒有東西要清。
  }
}

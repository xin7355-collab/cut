import { useSyncExternalStore } from "react";
import type { AssetView } from "@cut/project-adapter";

/** 讀影片、聲音、照片後得到的資訊（probe.ts 產生）。型別放這裡，主程式不必為了型別載入影音函式庫。 */
export interface MediaInfo {
  kind: "video" | "audio" | "image";
  /** 可用長度（秒）＝最後一格的結束時間 − startTime。照片固定是 Editkin 匯入照片的長度。 */
  duration: number;
  /** 專案的素材時間 0 對應到檔案裡的哪個時間（秒）：大多是 0，少數 MOV 的第一格不在 0。 */
  startTime: number;
  /** 轉正後的寬高（直拍是 1080×1920）。 */
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  videoDecodable: boolean;
  audioCodec: string | null;
  audioDecodable: boolean;
}

export interface LinkedMedia {
  file: File;
  info: MediaInfo;
}

type Library = ReadonlyMap<string, LinkedMedia>;

/**
 * 每個專案（session key）各自一份「素材 id → 手機上的檔案」。這裡只放記憶體：
 * File 物件指向檔案本身，不會把影片讀進記憶體。重新整理後由 mediaCopies.ts 從網站空間的副本連結回來；
 * 存不了副本（私密瀏覽、空間不夠）時就要請使用者重選（會自動配對）。
 */
const libraries = new Map<string, Library>();
const EMPTY: Library = new Map();
const listeners = new Set<() => void>();
const urls = new WeakMap<File, string>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function getMedia(sessionKey: string | null | undefined): Library {
  return (sessionKey ? libraries.get(sessionKey) : undefined) ?? EMPTY;
}

export function linkMedia(sessionKey: string, entries: Iterable<readonly [string, LinkedMedia]>): void {
  const next = new Map(getMedia(sessionKey));
  for (const [assetId, media] of entries) {
    const previous = next.get(assetId);
    if (previous && previous.file !== media.file) revoke(previous.file);
    next.set(assetId, media);
  }
  libraries.set(sessionKey, next);
  emit();
}

/** 取消幾個素材的連結（例如它們用的副本被刪掉了，檔案已經讀不到）。 */
export function unlinkMedia(sessionKey: string, assetIds: Iterable<string>): void {
  const next = new Map(getMedia(sessionKey));
  let changed = false;
  for (const assetId of assetIds) {
    const previous = next.get(assetId);
    if (!previous) continue;
    revoke(previous.file);
    next.delete(assetId);
    changed = true;
  }
  if (!changed) return;
  libraries.set(sessionKey, next);
  emit();
}

export function forgetMedia(sessionKey: string): void {
  for (const media of getMedia(sessionKey).values()) revoke(media.file);
  if (libraries.delete(sessionKey)) emit();
}

export function useMedia(sessionKey: string | null | undefined): Library {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => getMedia(sessionKey),
  );
}

/** 給預覽用的網址：同一個檔案只建一次，換掉或忘記時才釋放，避免一直捲動時建出一堆網址吃記憶體。 */
export function mediaUrl(media: LinkedMedia): string {
  let url = urls.get(media.file);
  if (!url) {
    url = URL.createObjectURL(media.file);
    urls.set(media.file, url);
  }
  return url;
}

function revoke(file: File): void {
  const url = urls.get(file);
  if (!url) return;
  URL.revokeObjectURL(url);
  urls.delete(file);
}

export interface MatchCandidate {
  name: string;
  info: MediaInfo;
}

export interface MatchResult {
  /** 素材 id → 第幾個檔案。 */
  links: Map<string, number>;
  unusedFiles: number[];
  stillMissing: string[];
}

function baseName(name: string): string {
  return name.toLowerCase().replace(/\.[^.]+$/, "");
}

function compatible(asset: AssetView, file: MatchCandidate): boolean {
  // 影片檔可以當聲音素材用（取它的聲音），聲音檔不能當影片；照片只配照片。
  if (asset.kind === "image") return file.info.kind === "image";
  return asset.kind === "audio" ? file.info.audioDecodable || file.info.kind === "audio" : file.info.kind === "video";
}

/**
 * 把手機選的檔案配到專案的素材：①檔名相同（不分大小寫）②主檔名相同（iPhone 轉檔時 .MOV 會變 .mp4）
 * ③長度相同而且只有唯一一個候選（相簿裡改過的影片會被改名成 trim.xxxx.MOV）。每個檔案只配一次。
 */
export function matchMedia(assets: readonly AssetView[], files: readonly MatchCandidate[], wanted: ReadonlySet<string>): MatchResult {
  const links = new Map<string, number>();
  const used = new Set<number>();
  const targets = assets.filter((asset) => wanted.has(asset.id) && (asset.kind === "video" || asset.kind === "audio" || asset.kind === "image"));
  const pass = (same: (asset: AssetView, file: MatchCandidate) => boolean) => {
    for (const asset of targets) {
      if (links.has(asset.id)) continue;
      const index = files.findIndex((file, candidate) => !used.has(candidate) && compatible(asset, file) && same(asset, file));
      if (index >= 0) {
        links.set(asset.id, index);
        used.add(index);
      }
    }
  };
  pass((asset, file) => [asset.fileName, asset.name].some((name) => name.toLowerCase() === file.name.toLowerCase()));
  pass((asset, file) => [asset.fileName, asset.name].some((name) => baseName(name) === baseName(file.name)));
  for (const asset of targets) {
    // 照片的長度都一樣（Editkin 匯入時固定給的），用長度猜會配錯：只照檔名配。
    if (links.has(asset.id) || asset.duration === null || asset.kind === "image") continue;
    const tolerance = Math.max(0.05, asset.duration * 0.002);
    const close = (duration: number) => Math.abs(duration - asset.duration!) <= tolerance;
    const candidates = files.map((file, index) => ({ file, index })).filter(({ file, index }) => !used.has(index) && compatible(asset, file) && close(file.info.duration));
    // 長度只差一點點的素材可能不只一個：有兩個以上候選、或這個檔案也像別的素材時都不猜，留給使用者重選。
    const rivals = targets.filter((other) => other !== asset && !links.has(other.id) && other.duration !== null && Math.abs(other.duration - asset.duration!) <= tolerance);
    if (candidates.length === 1 && rivals.length === 0) {
      links.set(asset.id, candidates[0]!.index);
      used.add(candidates[0]!.index);
    }
  }
  return {
    links,
    unusedFiles: files.map((_, index) => index).filter((index) => !used.has(index)),
    stillMissing: targets.filter((asset) => !links.has(asset.id)).map((asset) => asset.id),
  };
}

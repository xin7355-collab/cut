import { useEffect } from "react";
import type { ProjectView } from "@cut/project-adapter";
import { bundledAssets } from "./addSound";
import { getMedia, linkMedia, type LinkedMedia } from "./library";
import { toast } from "../lib/toast";

/**
 * 掌鏡內建的聲音檔：放在網站上（public/sounds/），用到才下載，下載過由背景程式留在手機上（sw.ts），沒網路也能用。
 * 不走「存一份影片副本」那條路：檔案隨時抓得回來，不必佔使用者的空間，也不該叫使用者重新選檔。
 */

/** 連線斷掉、網站暫時忙的時候，等多久再試（指數退避）。 */
export const SOUND_RETRY_MS = [1_000, 2_000, 4_000] as const;
const TIMEOUT_MS = 20_000;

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

export async function downloadSound(url: string, host: DownloadHost = browser): Promise<Blob> {
  for (let attempt = 0; ; attempt += 1) {
    let status = 0;
    try {
      const response = await host.fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (response.ok) return await response.blob();
      status = response.status;
    } catch (error) {
      // 沒網路時重試沒有意義：下載過的會從手機上的快取拿到，走到這裡代表沒下載過。
      if (!host.online()) throw new Error("現在沒有網路，而且這個聲音還沒下載過：連上網路後再試一次。", { cause: error });
    }
    const problem = status ? `網站回應 ${status}` : "連線中斷";
    // 找不到、不給拿：再試也一樣，不要讓使用者多等七秒。
    if (status && status < 500 && status !== 429) throw new Error(`聲音下載不下來（${problem}）：請重新整理後再試一次。`);
    const wait = SOUND_RETRY_MS[attempt];
    if (wait === undefined) throw new Error(`聲音下載不下來（${problem}，試了 ${attempt + 1} 次）：等一下再試一次。`);
    await host.sleep(wait);
  }
}

const loaded = new Map<string, Promise<LinkedMedia>>();

/** 內建聲音的檔案（同一個只抓一次）；失敗的下次再要時重新抓。 */
export function bundledSound(id: string): Promise<LinkedMedia> {
  const known = loaded.get(id);
  if (known) return known;
  const loading = (async (): Promise<LinkedMedia> => {
    const blob = await downloadSound(`${import.meta.env.BASE_URL}sounds/${id}.mp3`);
    const { probeFiles } = await import("./probe");
    const [outcome] = await probeFiles([new File([blob], `${id}.mp3`, { type: "audio/mpeg" })]);
    if (!outcome || "error" in outcome) throw new Error(`聲音檔打不開（${outcome?.error ?? "沒有內容"}）`);
    return { file: outcome.file, info: outcome.info };
  })();
  loaded.set(id, loading);
  loading.catch(() => loaded.delete(id));
  return loading;
}

/**
 * 專案用到的內建聲音，自動抓回來連結好：打開專案、復原、回到舊版本時都可能多出還沒連結的。
 * 抓不到時說一聲（其他照常能用），網路恢復時再抓一次。
 */
export function useBundledSounds(sessionKey: string | undefined, view: ProjectView | null): void {
  // 只有清單真的變了才重跑：每改一下專案 view 都是新的。
  const wanted = view ? JSON.stringify(bundledAssets(view)) : "[]";
  useEffect(() => {
    if (!sessionKey) return;
    let stopped = false;
    const restore = async () => {
      const missing = (JSON.parse(wanted) as ReturnType<typeof bundledAssets>).filter(({ assetId }) => !getMedia(sessionKey).has(assetId));
      let failed = 0;
      let reason = "";
      // 一個一個抓：都是幾十 KB 的小檔，不必同時開一堆連線。
      for (const { assetId, sound } of missing) {
        try {
          const media = await bundledSound(sound);
          if (stopped) return;
          linkMedia(sessionKey, [[assetId, media]]);
        } catch (error) {
          failed += 1;
          reason ||= error instanceof Error ? error.message : String(error);
        }
      }
      if (failed && !stopped) toast(`${failed} 個內建音效還沒拿到，預覽和輸出會少了它們。${reason}`, "error");
    };
    void restore();
    const onOnline = () => void restore();
    window.addEventListener("online", onOnline);
    return () => {
      stopped = true;
      window.removeEventListener("online", onOnline);
    };
  }, [sessionKey, wanted]);
}

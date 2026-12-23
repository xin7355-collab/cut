import { useEffect } from "react";
import type { ProjectView } from "@cut/project-adapter";
import { bundledAssets } from "./addSound";
import { getMedia, linkMedia, type LinkedMedia } from "./library";
import { songById } from "./songs";
import { downloadFile } from "../lib/download";
import { toast } from "../lib/toast";

/**
 * 掌鏡內建的聲音檔：放在網站上（音效在 public/sounds/、配樂在 public/music/），用到才下載，
 * 下載過由背景程式留在手機上（sw.ts），沒網路也能用。
 * 不走「存一份影片副本」那條路：檔案隨時抓得回來，不必佔使用者的空間，也不該叫使用者重新選檔。
 */

const loaded = new Map<string, Promise<LinkedMedia>>();

/** 內建聲音的檔案（同一個只抓一次）；失敗的下次再要時重新抓。 */
export function bundledSound(id: string): Promise<LinkedMedia> {
  const known = loaded.get(id);
  if (known) return known;
  const loading = (async (): Promise<LinkedMedia> => {
    const song = songById(id);
    const bytes = await downloadFile(`${import.meta.env.BASE_URL}${song ? "music" : "sounds"}/${id}.mp3`, song ? { what: `配樂「${song.label}」`, size: song.bytes } : { what: "這個聲音" });
    const { probeFiles } = await import("./probe");
    const [outcome] = await probeFiles([new File([bytes], `${id}.mp3`, { type: "audio/mpeg" })]);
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
      // 一個一個抓：不必同時開一堆連線。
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
      if (failed && !stopped) toast(`${failed} 個內建的聲音還沒拿到，預覽和輸出會少了它們。${reason}`, "error");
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

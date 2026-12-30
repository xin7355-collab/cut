import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import type { ProjectView } from "@cut/project-adapter";
import { linkMedia, matchMedia, useMedia, type LinkedMedia } from "../media/library";
import { saveMediaCopies, useCopyStatus, useCopyUsage } from "../media/mediaCopies";
import type { CopyPartial, CopyStatus } from "../media/mediaStore";
import { behindPhotoOf, companionsOf, cutoutOf, visualSegments } from "../media/plan";
import { formatBytes } from "../lib/format";
import { clearPick, emptyPickMessage, markPick, sessionStore } from "../lib/pickGuard";
import { toast } from "../lib/toast";
import { holdReload } from "../lib/updateGate";
import { holdScreen } from "../lib/wakeLock";
import { Button } from "./ui";

/** 影片、聲音、照片都能選：背景音樂可以從手機的「檔案」App 連結，照片從相簿。 */
export const MEDIA_ACCEPT = "video/*,audio/*,image/*";

/**
 * 按了選檔、還沒收到檔案也沒收到取消時，最多等多久：之後按鈕恢復原狀、不再擋換新版。
 * iOS 16.4 起取消會送 cancel 事件，這只是保險（萬一相簿取消時沒送）；大影片從 iCloud 下載可能更久，
 * 那時檔案晚點到一樣照常處理。
 */
const PICK_WAIT_MS = 3 * 60 * 1000;

/**
 * 按鈕＋隱藏的檔案選擇器。iPhone 上 accept 有 video/* 時會出現「照片圖庫／拍攝影片／選擇檔案」，
 * multiple 讓使用者在相簿裡一次勾好幾支（照勾選順序排）。
 *
 * 在相簿按 ✓ 之後，iPhone 可能還要先從 iCloud 下載或轉檔才把檔案交給網頁：這段時間按鈕顯示「手機準備中…」，
 * 不然畫面和按 ✓ 之前一模一樣，使用者以為沒反應。選檔與讀檔期間不換新版（見 updateGate：重載會把選好的檔案丟掉）、
 * 螢幕保持亮著（見 wakeLock），也在 sessionStorage 記一筆，萬一網頁被重開，打開時告訴使用者要重選（見 pickGuard）。
 */
export function FilePickButton({ accept, multiple = true, disabled, onFiles, children, what, tone = "neutral", testId, className }: {
  accept: string;
  multiple?: boolean;
  disabled?: boolean;
  /** 回傳 Promise 時，等它結束才算選檔結束（期間不換新版）。 */
  onFiles: (files: File[]) => void | Promise<unknown>;
  children: ReactNode;
  /** 選的是什麼（「影片」「照片」「專案檔」…）：放進等待與出錯的訊息。 */
  what: string;
  tone?: "primary" | "neutral" | "ghost";
  testId?: string;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const waiting = useRef<{ release: () => void; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [isWaiting, setIsWaiting] = useState(false);

  const stopWaiting = useCallback(() => {
    const current = waiting.current;
    if (!current) return;
    waiting.current = null;
    clearTimeout(current.timer);
    current.release();
    setIsWaiting(false);
  }, []);

  useEffect(() => {
    const element = input.current;
    const onCancel = () => {
      stopWaiting();
      clearPick(sessionStore());
    };
    element?.addEventListener("cancel", onCancel);
    return () => {
      element?.removeEventListener("cancel", onCancel);
      // 按鈕不見了（換分頁、關專案）就不再等：不然會一直擋著換新版。
      stopWaiting();
    };
  }, [stopWaiting]);

  const open = () => {
    stopWaiting();
    // 等手機準備（大影片從 iCloud 下載、轉檔）可能要好幾分鐘，螢幕暗掉網頁就被暫停：這段時間讓螢幕亮著。
    // 一定要在打開選檔器之前要：Safari 要剛點過畫面才給螢幕鎖，而打開選檔器會用掉這次點擊（見 wakeLock.ts）。
    const releaseScreen = holdScreen();
    const releaseUpdate = holdReload();
    const timer = setTimeout(() => {
      stopWaiting();
      clearPick(sessionStore());
    }, PICK_WAIT_MS);
    waiting.current = {
      release: () => {
        releaseUpdate();
        releaseScreen();
      },
      timer,
    };
    setIsWaiting(true);
    markPick(sessionStore(), { what, phase: "picking", at: Date.now() });
    input.current?.click();
  };

  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    // 先清掉：同一支影片再選一次也要觸發（例如重新整理後重新連結）。
    event.target.value = "";
    // 讀檔（和接著存副本）時螢幕也要亮著：先接手再放開等待時的那份，計數不歸零，
    // 不必再要一次螢幕鎖（這時已經不算剛點過畫面，舊版 Safari 會不給）。
    const releaseScreen = holdScreen();
    stopWaiting();
    if (!files.length) {
      // 有送出 change 卻沒有檔案：以前在這裡默默結束，畫面什麼都沒變。
      releaseScreen();
      clearPick(sessionStore());
      toast(emptyPickMessage(what), "error");
      return;
    }
    markPick(sessionStore(), { what, phase: "reading", at: Date.now() });
    const release = holdReload();
    const finish = () => {
      release();
      releaseScreen();
      clearPick(sessionStore());
    };
    try {
      void Promise.resolve(onFiles(files)).finally(finish);
    } catch (error) {
      finish();
      throw error;
    }
  };

  return (
    <>
      <input ref={input} type="file" accept={accept} multiple={multiple} className="hidden" onChange={onChange} data-testid={testId} />
      <Button tone={tone} disabled={disabled} className={className} onClick={open} aria-busy={isWaiting || undefined}>
        {isWaiting ? "手機準備中…" : children}
      </Button>
    </>
  );
}

/** 專案裡實際用到、要使用者選檔的素材（片段的影片、聲音、照片，去背後放在後面的照片，並排的其他畫面），連結時只配這些；內建的聲音會自己下載。 */
export function usedAssetIds(view: ProjectView): Set<string> {
  const ids = new Set<string>();
  for (const clip of view.tracks.flatMap((track) => track.clips)) {
    for (const id of [clip.assetId, behindPhotoOf(cutoutOf(clip)), ...(clip.side?.others.map(({ asset }) => asset) ?? [])]) {
      const asset = id === null ? undefined : view.assetById.get(id);
      if (asset && (asset.kind === "video" || asset.kind === "audio" || asset.kind === "image") && !asset.isComposition && !asset.bundled) ids.add(asset.id);
    }
  }
  return ids;
}

export interface MediaSummary {
  needed: number;
  linked: number;
  missingNames: string[];
  /** 量詞：只有影片時「支影片」，有照片時改成照片或「個影片或照片」，提示才不會把照片也叫影片。 */
  unit: string;
}

export function mediaSummary(view: ProjectView, media: ReadonlyMap<string, LinkedMedia>): MediaSummary {
  const needed = new Set(visualSegments(view).flatMap((segment) => [segment.assetId, ...companionsOf(segment)]));
  const missing = [...needed].filter((id) => !media.has(id));
  const kinds = new Set([...needed].map((id) => view.assetById.get(id)?.kind));
  const unit = kinds.has("image") ? (kinds.has("video") ? "個影片或照片" : "張照片") : "支影片";
  return { needed: needed.size, linked: needed.size - missing.length, missingNames: missing.map((id) => view.assetById.get(id)?.name ?? id), unit };
}

function list(names: string[], limit = 3): string {
  return names.length > limit ? `${names.slice(0, limit).join("、")} 等 ${names.length} 個` : names.join("、");
}

/** 選檔 → 逐支讀取 → 依檔名／長度配到素材。回報配上幾支、還缺哪些、哪些檔案用不上，不默默略過。 */
export function useMediaLinker(sessionKey: string, view: ProjectView) {
  const media = useMedia(sessionKey);
  const [progress, setProgress] = useState<string | null>(null);

  const link = async (files: File[]) => {
    setProgress("準備讀取影片…");
    try {
      const { probeFiles } = await import("../media/probe");
      const outcomes = await probeFiles(files, (done, total) => setProgress(`讀取影片 ${Math.min(done + 1, total)}／${total}…`));
      const usable = outcomes.flatMap((outcome) => ("info" in outcome ? [outcome] : []));
      const failed = outcomes.flatMap((outcome) => ("error" in outcome ? [`${outcome.file.name}（${outcome.error}）`] : []));
      const wanted = usedAssetIds(view);
      const result = matchMedia(view.assets, usable.map((outcome) => ({ name: outcome.file.name, info: outcome.info })), wanted);
      const entries = [...result.links].map(([assetId, index]) => [assetId, { file: usable[index]!.file, info: usable[index]!.info }] as const);
      linkMedia(sessionKey, entries);
      // 背景存一份在手機的網站空間：下次打開專案就自動連結，不用再選。
      saveMediaCopies(sessionKey, entries);
      const linkedNow = new Set([...media.keys(), ...result.links.keys()]);
      const stillMissing = [...wanted].filter((id) => !linkedNow.has(id)).map((id) => view.assetById.get(id)?.name ?? id);
      const parts = [`已連結 ${result.links.size} 支`];
      if (stillMissing.length) parts.push(`還缺 ${stillMissing.length} 支：${list(stillMissing)}`);
      if (result.unusedFiles.length) parts.push(`${result.unusedFiles.length} 個檔案對不上專案裡的素材：${list(result.unusedFiles.map((index) => usable[index]!.file.name))}`);
      if (failed.length) parts.push(`${failed.length} 個檔案讀不到：${list(failed, 2)}`);
      toast(`${parts.join("；")}。`, result.links.size && !failed.length && !stillMissing.length ? "success" : result.links.size ? "info" : "error");
    } catch (error) {
      toast(`連結影片時出錯：${error instanceof Error ? error.message : String(error)}。請重新整理後再試一次。`, "error");
    } finally {
      setProgress(null);
    }
  };

  return { media, progress, link };
}

/** 寫到一半停下來的：存到哪裡、為什麼停、怎麼接著存。 */
function partialText(partials: CopyPartial[]): string {
  const names = list(partials.map((partial) => `${partial.name}（${formatBytes(partial.copied)}／${formatBytes(partial.total)}）`), 2);
  const reason = partials.find((partial) => partial.reason)?.reason;
  return `⏸ ${partials.length} 支存到一半：${names}${reason ? `——${reason}` : ""}。重新選${partials.length > 1 ? "這幾支" : "同一支"}影片，會從中斷的地方接著存。`;
}

/** 影片副本的狀態：正在存（或接著存）、存好了、存到一半、沒存成（為什麼）、這個瀏覽器存不了。 */
function CopyNote({ status, storedBytes, complete }: { status: CopyStatus; storedBytes: number; complete: boolean }) {
  const tone = complete ? "text-slate-400" : "text-amber-200/80";
  const { active, failures, partials } = status;
  let main: string | null = null;
  if (status.unsupported) {
    main = "這個瀏覽器不能把影片存在網站裡（私密瀏覽或版本太舊）：重新整理或關掉 App 後要重選一次（照檔名自動配對）。影片只在這支手機上處理，不會上傳。";
  } else if (active) {
    const progress = `${active.name} ${formatBytes(active.copied)}／${formatBytes(active.total)}${active.remaining ? `（後面還有 ${active.remaining} 支）` : ""}`;
    main = `💾 ${active.resumedFrom > 0 ? "從上次中斷的地方接著存" : "正在存一份到這支手機"}：${progress}。存好後重新整理也不用重選。`;
  } else if (status.pending > 0) {
    main = `💾 正在準備存 ${status.pending} 支影片到這支手機…`;
  } else if (partials.length) {
    // 已用的空間含寫到一半的部分：這時寫「已存一份」會讓人以為都存好了。
    main = null;
  } else if (storedBytes > 0) {
    main = `💾 已存一份在這支手機（${formatBytes(storedBytes)}）：重新整理或關掉 App 也不用重選。`;
  } else if (!complete) {
    main = "選好後會存一份在這支手機，之後重新整理不用重選。影片只在這支手機上處理，不會上傳。";
  }
  return (
    <>
      {main ? <p className={`mt-1 text-xs ${tone}`} data-testid="media-copy-note">{main}</p> : null}
      {partials.length ? <p className="mt-1 text-xs text-amber-200" data-testid="media-copy-partial">{partialText(partials)}</p> : null}
      {failures.length ? (
        <p className="mt-1 text-xs text-amber-200" data-testid="media-copy-failed">
          ⚠️ {failures.length} 支沒存成：{list(failures.map((failure) => failure.name))}——{failures[0]!.reason}。重新整理後{failures.length > 1 ? "這幾支" : "這支"}要重選。
        </p>
      ) : null}
    </>
  );
}

/**
 * 時間軸上的一行提示：正在存副本時提醒「存好前先別關 App」；沒存成、存到一半時說一聲（細節在「專案」頁）。
 * 不用 role="status"：進度每 0.25 秒更新，VoiceOver 會一直唸。
 */
export function CopyProgress({ sessionKey }: { sessionKey: string }) {
  const { active, pending, failures, partials } = useCopyStatus(sessionKey);
  if (!pending && !failures.length && !partials.length) return null;
  return (
    <p className="px-4 text-xs text-slate-400" data-testid="media-copy-progress">
      {active
        ? `💾 ${active.resumedFrom > 0 ? "從上次中斷的地方接著存影片" : "正在存一份影片到這支手機"}（${formatBytes(active.copied)}／${formatBytes(active.total)}${active.remaining ? `，後面還有 ${active.remaining} 支` : ""}）：存好後重新整理也不用重選，先別關掉 App。`
        : pending
          ? `💾 正在準備存 ${pending} 支影片到這支手機…`
          : failures.length
            ? `⚠️ ${failures.length} 支影片沒存成副本，重新整理後要重選：原因在「專案」頁。`
            : `⏸ ${partials.length} 支影片存到一半：重新選同一支影片，會從中斷的地方接著存。`}
    </p>
  );
}

/** 「還缺幾支影片」的提示＋連結按鈕：預覽與輸出都需要手機上的影片檔。 */
export function MediaNotice({ sessionKey, view, compact = false }: { sessionKey: string; view: ProjectView; compact?: boolean }) {
  const { media, progress, link } = useMediaLinker(sessionKey, view);
  const copies = useCopyStatus(sessionKey);
  const storedBytes = useCopyUsage().bySession.get(sessionKey) ?? 0;
  const summary = mediaSummary(view, media);
  if (!summary.needed) return null;
  const complete = summary.linked === summary.needed;
  return (
    <div className={`rounded-xl p-3 text-sm ${complete ? "bg-slate-800/50 text-slate-300" : "bg-amber-950/40 text-amber-100"}`} data-testid="media-notice">
      <p>
        {complete
          ? `🎬 ${summary.needed} ${summary.unit}都已連結，可以預覽與輸出 MP4。`
          : copies.restoring
            ? "🎬 正在讀取存在這支手機裡的影片…"
            : `🎬 已連結 ${summary.linked}／${summary.needed} ${summary.unit}。${compact ? "" : `還缺：${list(summary.missingNames)}。`}`}
      </p>
      {compact ? null : <CopyNote status={copies} storedBytes={storedBytes} complete={complete} />}
      <div className="mt-2">
        <FilePickButton accept={MEDIA_ACCEPT} what={summary.unit === "支影片" ? "影片" : "影片和照片"} disabled={progress !== null} onFiles={link} tone={complete ? "ghost" : "primary"} testId="link-media-input" className="w-full">
          {progress ?? `${complete ? "重新選擇" : "選擇手機裡的"}${summary.unit === "支影片" ? "影片" : "影片和照片"}`}
        </FilePickButton>
      </div>
    </div>
  );
}

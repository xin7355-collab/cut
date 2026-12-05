import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import type { ProjectView } from "@cut/project-adapter";
import { linkMedia, matchMedia, useMedia, type LinkedMedia } from "../media/library";
import { saveMediaCopies, useCopyStatus, useCopyUsage } from "../media/mediaCopies";
import type { CopyStatus } from "../media/mediaStore";
import { visualSegments } from "../media/plan";
import { formatBytes } from "../lib/format";
import { toast } from "../lib/toast";
import { Button } from "./ui";

/** 影片、聲音、照片都能選：背景音樂可以從手機的「檔案」App 連結，照片從相簿。 */
export const MEDIA_ACCEPT = "video/*,audio/*,image/*";

/**
 * 按鈕＋隱藏的檔案選擇器。iPhone 上 accept 有 video/* 時會出現「照片圖庫／拍攝影片／選擇檔案」，
 * multiple 讓使用者在相簿裡一次勾好幾支（照勾選順序排）。
 */
export function FilePickButton({ accept, multiple = true, disabled, onFiles, children, tone = "neutral", testId, className }: {
  accept: string;
  multiple?: boolean;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
  children: ReactNode;
  tone?: "primary" | "neutral" | "ghost";
  testId?: string;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const onChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    // 先清掉：同一支影片再選一次也要觸發（例如重新整理後重新連結）。
    event.target.value = "";
    if (files.length) onFiles(files);
  };
  return (
    <>
      <input ref={input} type="file" accept={accept} multiple={multiple} className="hidden" onChange={onChange} data-testid={testId} />
      <Button tone={tone} disabled={disabled} className={className} onClick={() => input.current?.click()}>{children}</Button>
    </>
  );
}

/** 專案裡實際用到的素材（片段有用到的影片、聲音、照片），連結時只配這些。 */
export function usedAssetIds(view: ProjectView): Set<string> {
  const ids = new Set<string>();
  for (const track of view.tracks) {
    for (const clip of track.clips) {
      const asset = view.assetById.get(clip.assetId);
      if (asset && (asset.kind === "video" || asset.kind === "audio" || asset.kind === "image") && !asset.isComposition) ids.add(asset.id);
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
  const needed = new Set(visualSegments(view).map((segment) => segment.assetId));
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

/** 影片副本的狀態：正在存、存好了、沒存成（為什麼）、這個瀏覽器存不了。 */
function CopyNote({ status, storedBytes, complete }: { status: CopyStatus; storedBytes: number; complete: boolean }) {
  const tone = complete ? "text-slate-400" : "text-amber-200/80";
  const { active, failures } = status;
  let main: string | null = null;
  if (status.unsupported) {
    main = "這個瀏覽器不能把影片存在網站裡（私密瀏覽或版本太舊）：重新整理或關掉 App 後要重選一次（照檔名自動配對）。影片只在這支手機上處理，不會上傳。";
  } else if (active) {
    main = `💾 正在存一份到這支手機：${active.name} ${formatBytes(active.copied)}／${formatBytes(active.total)}${active.remaining ? `（後面還有 ${active.remaining} 支）` : ""}。存好後重新整理也不用重選。`;
  } else if (status.pending > 0) {
    main = `💾 正在準備存 ${status.pending} 支影片到這支手機…`;
  } else if (storedBytes > 0) {
    main = `💾 已存一份在這支手機（${formatBytes(storedBytes)}）：重新整理或關掉 App 也不用重選。`;
  } else if (!complete) {
    main = "選好後會存一份在這支手機，之後重新整理不用重選。影片只在這支手機上處理，不會上傳。";
  }
  return (
    <>
      {main ? <p className={`mt-1 text-xs ${tone}`} data-testid="media-copy-note">{main}</p> : null}
      {failures.length ? (
        <p className="mt-1 text-xs text-amber-200" data-testid="media-copy-failed">
          ⚠️ {failures.length} 支沒存成：{list(failures.map((failure) => failure.name))}——{failures[0]!.reason}。重新整理後{failures.length > 1 ? "這幾支" : "這支"}要重選。
        </p>
      ) : null}
    </>
  );
}

/**
 * 時間軸上的一行提示：正在存副本時提醒「存好前先別關 App」；沒存成時說一聲（細節在「專案」頁）。
 * 不用 role="status"：進度每 0.25 秒更新，VoiceOver 會一直唸。
 */
export function CopyProgress({ sessionKey }: { sessionKey: string }) {
  const { active, pending, failures } = useCopyStatus(sessionKey);
  if (!pending && !failures.length) return null;
  return (
    <p className="px-4 text-xs text-slate-400" data-testid="media-copy-progress">
      {active
        ? `💾 正在存一份影片到這支手機（${formatBytes(active.copied)}／${formatBytes(active.total)}${active.remaining ? `，後面還有 ${active.remaining} 支` : ""}）：存好後重新整理也不用重選，先別關掉 App。`
        : pending
          ? `💾 正在準備存 ${pending} 支影片到這支手機…`
          : `⚠️ ${failures.length} 支影片沒存成副本，重新整理後要重選：原因在「專案」頁。`}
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
        <FilePickButton accept={MEDIA_ACCEPT} disabled={progress !== null} onFiles={(files) => void link(files)} tone={complete ? "ghost" : "primary"} testId="link-media-input" className="w-full">
          {progress ?? `${complete ? "重新選擇" : "選擇手機裡的"}${summary.unit === "支影片" ? "影片" : "影片和照片"}`}
        </FilePickButton>
      </div>
    </div>
  );
}

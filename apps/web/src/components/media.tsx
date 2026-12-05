import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import type { ProjectView } from "@cut/project-adapter";
import { linkMedia, matchMedia, useMedia, type LinkedMedia } from "../media/library";
import { videoSegments } from "../media/plan";
import { toast } from "../lib/toast";
import { Button } from "./ui";

/** 影片與聲音都能選：電腦專案的背景音樂也可以從手機的「檔案」App 連結。 */
export const MEDIA_ACCEPT = "video/*,audio/*";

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

/** 專案裡實際用到的素材（片段有用到的影片與聲音），連結時只配這些。 */
export function usedAssetIds(view: ProjectView): Set<string> {
  const ids = new Set<string>();
  for (const track of view.tracks) {
    for (const clip of track.clips) {
      const asset = view.assetById.get(clip.assetId);
      if (asset && (asset.kind === "video" || asset.kind === "audio") && !asset.isComposition) ids.add(asset.id);
    }
  }
  return ids;
}

export interface MediaSummary {
  needed: number;
  linked: number;
  missingNames: string[];
}

export function mediaSummary(view: ProjectView, media: ReadonlyMap<string, LinkedMedia>): MediaSummary {
  const needed = new Set(videoSegments(view).map((segment) => segment.assetId));
  const missing = [...needed].filter((id) => !media.has(id));
  return { needed: needed.size, linked: needed.size - missing.length, missingNames: missing.map((id) => view.assetById.get(id)?.name ?? id) };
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
      linkMedia(sessionKey, [...result.links].map(([assetId, index]) => [assetId, { file: usable[index]!.file, info: usable[index]!.info }] as const));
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

/** 「還缺幾支影片」的提示＋連結按鈕：預覽與輸出都需要手機上的影片檔。 */
export function MediaNotice({ sessionKey, view, compact = false }: { sessionKey: string; view: ProjectView; compact?: boolean }) {
  const { media, progress, link } = useMediaLinker(sessionKey, view);
  const summary = mediaSummary(view, media);
  if (!summary.needed) return null;
  const complete = summary.linked === summary.needed;
  return (
    <div className={`rounded-xl p-3 text-sm ${complete ? "bg-slate-800/50 text-slate-300" : "bg-amber-950/40 text-amber-100"}`} data-testid="media-notice">
      <p>
        {complete
          ? `🎬 ${summary.needed} 支影片都已連結，可以預覽與輸出 MP4。`
          : `🎬 已連結 ${summary.linked}／${summary.needed} 支影片。${compact ? "" : `還缺：${list(summary.missingNames)}。`}`}
      </p>
      {!complete && !compact ? <p className="mt-1 text-xs text-amber-200/80">重新整理或關掉 App 後要重選一次（照檔名自動配對）。影片只在這支手機上處理，不會上傳。</p> : null}
      <div className="mt-2">
        <FilePickButton accept={MEDIA_ACCEPT} disabled={progress !== null} onFiles={(files) => void link(files)} tone={complete ? "ghost" : "primary"} testId="link-media-input" className="w-full">
          {progress ?? (complete ? "重新選擇影片" : "選擇手機裡的影片")}
        </FilePickButton>
      </div>
    </div>
  );
}

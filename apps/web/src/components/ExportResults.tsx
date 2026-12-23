import { useEffect, useRef, useState, type RefObject } from "react";
import { formatClock } from "@cut/project-adapter";
import type { VersionsOutcome } from "../media/exportVersions";
import { blockedNote, guardPlayback, playbackUrl, releasePlayback, retryPreview, useMediaServerVersion } from "../media/mediaServer";
import { canDownload, downloadFiles, SHARE_SAFE_BYTES, shareFiles } from "../lib/share";
import { startStep } from "../lib/stepGuard";
import { toast } from "../lib/toast";
import { formatBytes } from "../lib/format";
import { holdReload } from "../lib/updateGate";
import { Button, Choice } from "./ui";

const totalOf = (files: readonly File[]) => files.reduce((sum, { size }) => sum + size, 0);

/** 做好的影片（或聲音）：看一看、存起來。一次做好幾支時用選單切換，一次只播一支（每支都放播放器很吃記憶體）。 */
export function ExportResults({ finished, failed, announce, onDiscard }: Pick<VersionsOutcome, "finished" | "failed"> & {
  /** 做完時焦點要移過來的那一行（VoiceOver 會唸「完成」）。 */
  announce: RefObject<HTMLParagraphElement | null>;
  onDiscard: () => void;
}) {
  const [shown, setShown] = useState(0);
  const player = useRef<HTMLVideoElement>(null);
  const { result } = finished[shown]!;
  const { file, size } = result;
  // 輸出的影片可能有好幾 GB：和預覽一樣，iPhone 上用背景程式的網址播（mediaServer.ts），版本變了就重新取網址。
  useMediaServerVersion();
  const url = playbackUrl(file, "video");
  useEffect(() => () => releasePlayback(file), [file]);
  // 還沒存的影片只在這個畫面上：切去相簿確認前一支時換新版（重新載入），剩下的就不見了。
  useEffect(() => holdReload(), []);
  // 網址晚一點才好（剛打開 App、按了再試一次）時播放器才出現：那時才開始看著。
  const playable = url !== null;
  useEffect(() => (playable && player.current ? guardPlayback(player.current) : undefined), [file, playable]);

  // 分享必須在點擊當下同步呼叫（中間不能 await），Safari 才承認是使用者操作。
  const save = (files: File[]) => {
    // 萬一打開選單時網頁被關掉，下次打開說清楚影片還在（exportCache.ts）。
    const step = startStep("share", totalOf(files));
    void shareFiles(files).then((outcome) => {
      step.end();
      if (outcome === "shared") {
        toast(size ? `已交給分享選單：選「儲存影片」就會存進相簿。${files.length > 1 ? "選單裡沒有的話，改成一支一支存。" : ""}` : "已交給分享選單：選「儲存到檔案」就會存進手機的「檔案」App。", "success");
      } else if (outcome === "downloaded") {
        toast(files.length > 1 ? `已下載 ${files.length} 支影片。` : `已下載「${files[0]!.name}」。`, "success");
      }
    });
  };

  const download = () => {
    downloadFiles([file]);
    toast(`開始下載「${file.name}」。下載好之後，到「檔案」App 打開它，按分享 →「儲存影片」就會進相簿。`, "success");
  };

  const several = finished.length > 1;
  const files = finished.map((item) => item.result.file);
  const together = several && totalOf(files) <= SHARE_SAFE_BYTES;
  const big = file.size > SHARE_SAFE_BYTES;
  const facts = `${file.name}・${formatClock(result.duration)}${size ? `・${size.width}×${size.height}` : ""}・${formatBytes(file.size)}${result.audioCodec ? "" : "・沒有聲音"}`;
  const blocked = blockedNote(file, "video");
  return (
    <div className="space-y-2 rounded-xl bg-emerald-950/40 p-3" data-testid="render-done">
      <p ref={announce} tabIndex={-1} className="text-sm text-emerald-100">✅ {several ? `做好 ${finished.length} 支影片` : `完成：${facts}`}</p>
      {/* 沒聲音、少了背景音樂、哪一支沒做成，這類說明留在畫面上（不用會消失的通知），使用者存檔前一定看得到。 */}
      {failed.map(({ version, message }) => <p key={version.id} className="text-sm text-amber-200">⚠️ {version.name}沒做成：{message}</p>)}
      {several ? (
        <>
          <Choice label="看哪一支" value={shown} options={finished.map(({ version }, index) => ({ value: index, label: version.name }))} panel onChange={setShown} />
          <p className="text-sm text-emerald-100" data-testid="render-facts">{facts}</p>
        </>
      ) : null}
      {result.notes.map((note) => <p key={note} className="text-sm text-amber-200">⚠️ {note}</p>)}
      {url ? (
        // 只有聲音也用 <video>：同一套防當機的看守（guardPlayback），控制列一樣能播。
        <video key={file.name} ref={player} src={url} controls playsInline preload="metadata" className={`w-full rounded-lg bg-black ${size ? "max-h-[40vh]" : "h-16"}`} data-testid="render-preview" />
      ) : (
        <div className="space-y-2 text-sm text-amber-200" data-testid="render-preview-blocked">
          <p>{blocked?.text}</p>
          {blocked?.retry ? <Button className="w-full" onClick={retryPreview}>再試一次預覽</Button> : null}
        </div>
      )}
      {together ? <Button tone="primary" className="w-full" onClick={() => save(files)}>{files.length} 支一起存到相簿／分享</Button> : null}
      <Button tone={together ? "neutral" : "primary"} className="w-full" onClick={() => save([file])}>{several ? "只存這一支" : size ? "存到相簿／分享" : "存到檔案／分享"}</Button>
      {several && !together ? <p className="text-xs text-slate-400">檔案比較大，要一支一支存：用上面的「看哪一支」切換。</p> : null}
      {big ? (
        <div className="space-y-2" data-testid="big-file">
          <p className="text-xs text-amber-200">
            這支比較大：打開分享選單時，iPhone 會先把整支影片讀進記憶體，不夠的話網頁會被關掉。影片會留在手機裡，重新打開掌鏡、到「匯出」就能再存一次。
          </p>
          {canDownload() ? <Button className="w-full" onClick={download}>改用下載（存到「檔案」App）</Button> : null}
        </div>
      ) : null}
      <Button tone="ghost" className="w-full" onClick={onDiscard}>重新輸出</Button>
    </div>
  );
}

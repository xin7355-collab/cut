import { useEffect, useMemo, useRef, useState } from "react";
import { formatClock, safeFileStem, type JsonObject, type ProjectView } from "@cut/project-adapter";
import { useMedia } from "../media/library";
import { blockedNote, guardPlayback, playbackUrl, releasePlayback, retryPreview, useMediaServerVersion } from "../media/mediaServer";
import { AUDIO_BITRATE, buildRenderPlan, estimateBytes, type QualityId } from "../media/plan";
import type { SoundMode } from "../media/exportAudio";
import type { ExportOptions, RenderProgress, RenderResult } from "../media/exportFile";
import { shareFile } from "../lib/share";
import { startStep } from "../lib/stepGuard";
import { toast } from "../lib/toast";
import { holdScreen } from "../lib/wakeLock";
import { MediaNotice } from "./media";
import { Button, panelSelectClass } from "./ui";

type Status =
  | { kind: "idle" }
  | { kind: "rendering"; done: number; total: number; elapsedMs: number; stage?: RenderProgress["stage"]; fraction?: number }
  | { kind: "done"; result: RenderResult }
  | { kind: "error"; message: string };

function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024 * 1024 ? `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** 開始寫檔之前的準備：進度條和「輸出進度」分開，那條代表真的開始編碼了。 */
const PREPARING = {
  cutout: { title: "下載去背程式中", bar: "下載去背程式的進度", note: "只有第一次要下載" },
  captions: { title: "對每個字的時間中", bar: "對字幕時間的進度", note: "逐字變色要先聽過字幕那幾段" },
  loudness: { title: "分析音量中", bar: "分析音量進度", note: "拉平音量要先聽過整支" },
} as const;

const FADE_CHOICES = [0, 0.5, 1, 2] as const;

/** video：MP4 影片；audio：只要聲音（M4A，不能壓縮時是 WAV）。 */
type OutputKind = "video" | "audio";

function remaining(status: Extract<Status, { kind: "rendering" }>): string {
  if (status.stage === "fonts") return "下載字型中…";
  if (status.stage) return PREPARING[status.stage].note;
  if (status.done < 1 || status.elapsedMs < 2000) return "估算剩餘時間中…";
  const seconds = Math.ceil(((status.total - status.done) * status.elapsedMs) / status.done / 1000);
  return seconds >= 60 ? `約剩 ${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `約剩 ${seconds} 秒`;
}

export function VideoExport({ sessionKey, view, doc }: { sessionKey: string; view: ProjectView; doc: JsonObject }) {
  const media = useMedia(sessionKey);
  const plan = useMemo(() => buildRenderPlan(doc, view, new Set(media.keys())), [doc, view, media]);
  const [output, setOutput] = useState<OutputKind>("video");
  const [quality, setQuality] = useState<QualityId>("1080p");
  const [sound, setSound] = useState<SoundMode>("level");
  const [fade, setFade] = useState<number>(0);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const abort = useRef<AbortController | null>(null);
  const announce = useRef<HTMLParagraphElement>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const previousKind = useRef(status.kind);
  const resultVideo = useRef<HTMLVideoElement>(null);
  const resultFile = status.kind === "done" ? status.result.file : null;
  // 輸出的影片可能有好幾 GB：和預覽一樣，iPhone 上用背景程式的網址播（mediaServer.ts），版本變了就重新取網址。
  useMediaServerVersion();
  const resultUrl = resultFile ? playbackUrl(resultFile, "video") : null;

  // 開始、完成、取消時按下的那顆按鈕會被換掉，焦點會掉回頁首：移到現在的狀態訊息（VoiceOver 會唸出進度或「完成」），
  // 回到待命時移回「開始輸出影片」，鍵盤與切換控制的使用者不用從頭找。
  useEffect(() => {
    const from = previousKind.current;
    previousKind.current = status.kind;
    if (from === status.kind) return;
    if (status.kind === "rendering" || status.kind === "done") announce.current?.focus();
    else if (from === "rendering" || from === "done") startButton.current?.focus();
  }, [status.kind]);

  useEffect(() => () => {
    if (resultFile) releasePlayback(resultFile);
  }, [resultFile]);
  // 網址晚一點才好（剛打開 App、按了再試一次）時播放器才出現：那時才開始看著。
  const resultPlayable = resultUrl !== null;
  useEffect(() => (resultFile && resultPlayable && resultVideo.current ? guardPlayback(resultVideo.current) : undefined), [resultFile, resultPlayable]);
  // 離開匯出頁（或關掉專案）時取消進行中的輸出，不在背景偷偷跑。
  useEffect(() => () => abort.current?.abort(), []);

  useEffect(() => {
    if (status.kind !== "rendering") return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [status.kind]);

  const warnings = [
    // 疊加的圖片、子母畫面沒連結還是可以輸出，只是不會出現：先講，不要等輸出完才發現少了 Logo。
    ...(plan.missingOverlays.length ? [`疊在上面的畫面還沒連結檔案，輸出時不會出現：${plan.missingOverlays.map((asset) => asset.name).join("、")}。`] : []),
    ...plan.warnings,
  ];
  const ready = plan.frameCount > 0 && plan.video.length > 0 && plan.missingVideo.length === 0;

  const start = async () => {
    setStatus({ kind: "rendering", done: 0, total: plan.frameCount, elapsedMs: 0 });
    const controller = new AbortController();
    abort.current = controller;
    const release = holdScreen();
    // 萬一輸出到一半網頁被 iPhone 關掉，下次打開說清楚，診斷資訊裡有停在哪一步（lib/stepGuard.ts）。
    let reached = "準備中";
    const step = startStep("export", Math.max(0, ...[...media.values()].map((linked) => linked.file.size)), {
      detail: () => `${output === "audio" ? "只輸出聲音" : `畫質 ${quality}`}；聲音 ${sound}；${plan.frameCount} 格、${plan.video.length} 段影片；${reached}`,
    });
    try {
      const options: ExportOptions = {
        plan,
        media,
        fileStem: safeFileStem(view.name),
        signal: controller.signal,
        sound,
        fade,
        onProgress: (progress) => {
          reached = progress.stage === "fonts"
            ? "載入字型"
            : progress.stage
              ? `${PREPARING[progress.stage].title} ${Math.round((progress.fraction ?? 0) * 100)}%`
              : `第 ${progress.frame}／${progress.frameCount} 格`;
          setStatus({
            kind: "rendering", done: progress.frame, total: progress.frameCount, elapsedMs: progress.elapsedMs, stage: progress.stage, fraction: progress.fraction,
          });
        },
      };
      const result = output === "audio"
        ? await (await import("../media/renderAudio")).renderAudio(options)
        : await (await import("../media/render")).renderVideo({ ...options, quality });
      setStatus({ kind: "done", result });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setStatus({ kind: "idle" });
        toast("已取消輸出。");
      } else {
        setStatus({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      release();
      step.end();
      if (abort.current === controller) abort.current = null;
    }
  };

  // 分享必須在點擊當下同步呼叫（中間不能 await），Safari 才承認是使用者操作。
  const save = (result: RenderResult) => {
    void shareFile(result.file).then((outcome) => {
      if (outcome === "shared") toast(result.size ? "已交給分享選單：選「儲存影片」就會存進相簿。" : "已交給分享選單：選「儲存到檔案」就會存進手機的「檔案」App。", "success");
      else if (outcome === "downloaded") toast(`已下載「${result.file.name}」。`, "success");
    });
  };

  const discard = async () => {
    setStatus({ kind: "idle" });
    const { clearExportCache } = await import("../media/exportFile");
    await clearExportCache();
  };

  const estimate = output === "audio" ? (plan.duration * AUDIO_BITRATE) / 8 : estimateBytes(plan, quality, true);
  return (
    <section className="space-y-3" aria-labelledby="video-export-title" data-testid="video-export">
      <div>
        <h2 id="video-export-title" className="text-lg font-semibold">輸出影片</h2>
        <p className="text-sm text-slate-400">直接在這支手機上做成影片（或只要聲音），可以存進相簿。影片不會上傳到任何地方。</p>
      </div>
      {plan.video.length === 0 ? (
        <p className="rounded-xl bg-slate-800/50 p-3 text-sm text-slate-300">主畫面軌上沒有影片片段，沒有東西可以輸出。</p>
      ) : (
        <MediaNotice sessionKey={sessionKey} view={view} compact />
      )}
      {warnings.length ? (
        <ul className="list-disc space-y-1 rounded-xl bg-amber-950/40 py-2 pl-8 pr-3 text-sm text-amber-100" aria-label="輸出前要知道的事">
          {warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>
      ) : null}

      {status.kind === "rendering" ? (
        <div className="space-y-2 rounded-xl bg-slate-800/60 p-3" data-testid="render-progress">
          {status.stage && status.stage !== "fonts" ? (
            <>
              <div className="flex justify-between text-sm">
                <p ref={announce} tabIndex={-1}>{PREPARING[status.stage].title} {Math.floor((status.fraction ?? 0) * 100)}%</p>
                <span className="text-slate-400">{remaining(status)}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-700" role="progressbar" aria-label={PREPARING[status.stage].bar} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor((status.fraction ?? 0) * 100)}>
                <div className="h-full bg-sky-400 transition-[width]" style={{ width: `${(status.fraction ?? 0) * 100}%` }} />
              </div>
            </>
          ) : (
            <>
              <div className="flex justify-between text-sm">
                <p ref={announce} tabIndex={-1}>輸出中 {Math.floor((status.done / Math.max(1, status.total)) * 100)}%</p>
                <span className="text-slate-400">{remaining(status)}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-700" role="progressbar" aria-label="輸出進度" aria-valuemin={0} aria-valuemax={status.total} aria-valuenow={status.done}>
                <div className="h-full bg-amber-400 transition-[width]" style={{ width: `${(status.done / Math.max(1, status.total)) * 100}%` }} />
              </div>
            </>
          )}
          <p className="text-xs text-amber-200">請留在這個畫面、不要鎖定螢幕或切到別的 App，否則 iPhone 會停掉輸出。</p>
          <Button tone="ghost" className="w-full" onClick={() => abort.current?.abort()}>取消輸出</Button>
        </div>
      ) : status.kind === "done" ? (
        <div className="space-y-2 rounded-xl bg-emerald-950/40 p-3" data-testid="render-done">
          <p ref={announce} tabIndex={-1} className="text-sm text-emerald-100">✅ 完成：{status.result.file.name}・{formatClock(status.result.duration)}{status.result.size ? `・${status.result.size.width}×${status.result.size.height}` : ""}・{formatBytes(status.result.file.size)}{status.result.audioCodec ? "" : "・沒有聲音"}</p>
          {/* 沒聲音、少了背景音樂這類說明留在畫面上（不用會消失的通知），使用者存檔前一定看得到。 */}
          {status.result.notes.map((note) => <p key={note} className="text-sm text-amber-200">⚠️ {note}</p>)}
          {resultUrl ? (
            // 只有聲音也用 <video>：同一套防當機的看守（guardPlayback），控制列一樣能播。
            <video ref={resultVideo} src={resultUrl} controls playsInline preload="metadata" className={`w-full rounded-lg bg-black ${status.result.size ? "max-h-[40vh]" : "h-16"}`} data-testid="render-preview" />
          ) : (
            <div className="space-y-2 text-sm text-amber-200" data-testid="render-preview-blocked">
              <p>{blockedNote(status.result.file, "video")?.text}</p>
              {blockedNote(status.result.file, "video")?.retry ? <Button className="w-full" onClick={retryPreview}>再試一次預覽</Button> : null}
            </div>
          )}
          <Button tone="primary" className="w-full" onClick={() => save(status.result)}>{status.result.size ? "存到相簿／分享" : "存到檔案／分享"}</Button>
          <Button tone="ghost" className="w-full" onClick={() => void discard()}>重新輸出</Button>
        </div>
      ) : (
        <div className="space-y-2">
          <label className="block text-sm">
            <span className="mb-1 block text-slate-300">輸出什麼</span>
            <select value={output} onChange={(event) => setOutput(event.target.value as OutputKind)} className={panelSelectClass} aria-label="輸出什麼">
              <option value="video">影片（MP4）</option>
              <option value="audio">只要聲音（M4A）</option>
            </select>
          </label>
          {output === "video" ? (
            <label className="block text-sm">
              <span className="mb-1 block text-slate-300">畫質</span>
              <select value={quality} onChange={(event) => setQuality(event.target.value as QualityId)} className={panelSelectClass} aria-label="輸出畫質">
                <option value="1080p">1080p（畫質好，輸出比較久）</option>
                <option value="720p">720p（比較快、檔案比較小）</option>
              </select>
            </label>
          ) : null}
          <label className="block text-sm">
            <span className="mb-1 block text-slate-300">聲音</span>
            <select value={sound} onChange={(event) => setSound(event.target.value as SoundMode)} className={panelSelectClass} aria-label="聲音處理">
              <option value="level">拉平音量（建議，和電腦版 Editkin 一樣）</option>
              <option value="level-denoise">拉平音量＋人聲降噪</option>
              <option value="original">原音（只防止爆音）</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-slate-300">開頭與結尾</span>
            <select value={fade} onChange={(event) => setFade(Number(event.target.value))} className={panelSelectClass} aria-label="開頭結尾淡入淡出">
              {FADE_CHOICES.map((seconds) => <option key={seconds} value={seconds}>{seconds ? `從黑畫面淡入、淡出到黑（${seconds} 秒）` : "不要淡入淡出"}</option>)}
            </select>
          </label>
          <details className="rounded-xl bg-slate-800/40 px-3 py-2 text-xs text-slate-300">
            <summary className="min-h-11 cursor-pointer py-3 text-sm text-slate-200">聲音與淡入淡出是什麼？</summary>
            <ul className="list-disc space-y-1 pb-2 pl-4">
              <li>拉平音量：整支調到一樣的響度（−18 LUFS，和電腦版 Editkin 輸出的一樣），太小聲的片段抬高、太大聲的壓低，也不會爆音。要先把整支聽過一遍，開始前會多「分析音量」一下。</li>
              <li>人聲降噪：去掉講話背後的風聲、冷氣聲、雜音。只適合以講話為主的影片：歌聲、樂器也可能被當成雜音壓掉（背景音樂不受影響）。</li>
              <li>原音：不調音量，只在快要爆音時壓下來。</li>
              <li>背景音樂三種都一樣：頭尾自動淡入淡出、有人講話時自動調小（和電腦版 Editkin 一樣）。</li>
              <li>淡入淡出：開頭從黑畫面、無聲慢慢出現，結尾慢慢變黑、變安靜（字幕一起）。只做在這次輸出的影片裡，不會存進專案。</li>
              <li>預覽播的是原本的聲音；這些效果只會出現在輸出的影片。</li>
            </ul>
          </details>
          <Button ref={startButton} tone="primary" className="w-full" disabled={!ready} onClick={() => void start()}>{output === "audio" ? "開始輸出聲音" : "開始輸出影片"}</Button>
          <p className="text-xs text-slate-400">長度 {formatClock(plan.duration)}，檔案約 {formatBytes(estimate)}。手機會發熱、比較耗電，建議接上充電器。</p>
          {status.kind === "error" ? <p className="rounded-xl bg-rose-950/60 p-3 text-sm text-rose-100" role="alert">{status.message}</p> : null}
        </div>
      )}
    </section>
  );
}

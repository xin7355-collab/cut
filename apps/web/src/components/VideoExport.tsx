import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { formatClock, safeFileStem, type ClipView, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import type { SoundMode } from "../media/exportAudio";
import { clearExportCache, lastExport, rememberExport, type LastExport } from "../media/exportCache";
import type { ExportOptions, RenderProgress } from "../media/exportFile";
import { exportVersions, OWN_VERSION, renderVersions, type ExportVersion, type VersionsOutcome, type VersionTask } from "../media/exportVersions";
import { scanPeople } from "../media/followScan";
import type { Placing } from "../media/formats";
import { useMedia } from "../media/library";
import { AUDIO_BITRATE, buildRenderPlan, estimateBytes, type QualityId } from "../media/plan";
import { measureText } from "../media/titles";
import { onVisionStatus, visionStatus } from "../media/vision";
import { formatBytes, formatLeft, formatWhen } from "../lib/format";
import { startStep } from "../lib/stepGuard";
import { toast } from "../lib/toast";
import { holdReload } from "../lib/updateGate";
import { holdScreen } from "../lib/wakeLock";
import { ExportCheck } from "./ExportCheck";
import { ExportFormats } from "./ExportFormats";
import { ExportResults } from "./ExportResults";
import { MediaNotice } from "./media";
import { Button, panelSelectClass } from "./ui";

/** 開始寫檔之前的準備：進度條和「輸出進度」分開，那條代表真的開始編碼了。 */
const PREPARING = {
  finder: { title: "下載找人的程式中", bar: "下載找人程式的進度", note: "只有第一次要下載" },
  people: { title: "找每一段的人在哪裡", bar: "找人的進度", note: "其他比例的畫面要對著人" },
  cutout: { title: "下載去背程式中", bar: "下載去背程式的進度", note: "只有第一次要下載" },
  captions: { title: "對每個字的時間中", bar: "對字幕時間的進度", note: "逐字變色要先聽過字幕那幾段" },
  loudness: { title: "分析音量中", bar: "分析音量進度", note: "拉平音量要先聽過整支" },
} as const;

interface Rendering {
  kind: "rendering";
  versions: readonly ExportVersion[];
  /** 正在做第幾支（從 0 算）。 */
  index: number;
  done: number;
  total: number;
  elapsedMs: number;
  stage?: RenderProgress["stage"] | keyof typeof PREPARING;
  fraction?: number;
}

type Status =
  | { kind: "idle" }
  | Rendering
  | ({ kind: "done" } & Pick<VersionsOutcome, "finished" | "failed">)
  | { kind: "error"; message: string };

const FADE_CHOICES = [0, 0.5, 1, 2] as const;

/** video：MP4 影片；audio：只要聲音（M4A，不能壓縮時是 WAV）。 */
type OutputKind = "video" | "audio";

function remaining(status: Rendering): string {
  if (status.stage === "fonts") return "下載字型中…";
  if (status.stage) return PREPARING[status.stage].note;
  if (status.done < 1 || status.elapsedMs < 2000) return "估算剩餘時間中…";
  return formatLeft(((status.total - status.done) * status.elapsedMs) / status.done / 1000);
}

/** 做到哪裡了（中斷紀錄用）。 */
function reachedText({ versions, index, stage, fraction, done, total }: Rendering): string {
  const which = versions.length > 1 ? `第 ${index + 1}／${versions.length} 支（${versions[index]!.name}）` : "";
  const at = stage === "fonts" ? "載入字型" : stage ? `${PREPARING[stage].title} ${Math.round((fraction ?? 0) * 100)}%` : `第 ${done}／${total} 格`;
  return `${which}${at}`;
}

/** 全部都做不出來時的說明：原因都一樣（例如影片沒連結）就只講一次。 */
function failureText(failed: VersionsOutcome["failed"]): string {
  const messages = [...new Set(failed.map(({ message }) => message))];
  return messages.length === 1 ? messages[0]! : failed.map(({ version, message }) => `${version.name}：${message}`).join("\n");
}

interface VideoExportProps extends Pick<ComponentProps<typeof ExportCheck>, "onShow" | "onSoundTools"> {
  controller: SessionController;
  view: ProjectView;
}

export function VideoExport({ controller: session, view, onShow, onSoundTools }: VideoExportProps) {
  const { key: sessionKey, history: { present: doc } } = session.session!;
  const media = useMedia(sessionKey);
  const plan = useMemo(() => buildRenderPlan(doc, view, new Set(media.keys())), [doc, view, media]);
  const [output, setOutput] = useState<OutputKind>("video");
  const [wanted, setWanted] = useState<ReadonlySet<string>>(new Set([OWN_VERSION]));
  const [placing, setPlacing] = useState<Placing>("fill");
  const [quality, setQuality] = useState<QualityId>("1080p");
  const [sound, setSound] = useState<SoundMode>("level");
  const [fade, setFade] = useState<number>(0);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  /** 上次做好、還在手機裡的：存進相簿時網頁被關掉，或切去別的分頁再回來，不用重新輸出一次。 */
  const [kept, setKept] = useState<LastExport | null>(null);
  const abort = useRef<AbortController | null>(null);
  const announce = useRef<HTMLParagraphElement>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const previousKind = useRef(status.kind);

  const versions = exportVersions(view);
  // 只要聲音的話和畫面比例無關：做一個檔案就好。
  const chosen = output === "audio" ? versions.slice(0, 1) : versions.filter(({ id }) => wanted.has(id));

  // 開始、完成、取消時按下的那顆按鈕會被換掉，焦點會掉回頁首：移到現在的狀態訊息（VoiceOver 會唸出進度或「完成」），
  // 回到待命時移回「開始輸出影片」，鍵盤與切換控制的使用者不用從頭找。
  useEffect(() => {
    const from = previousKind.current;
    previousKind.current = status.kind;
    if (from === status.kind) return;
    if (status.kind === "rendering" || status.kind === "done") announce.current?.focus();
    else if (from === "rendering" || from === "done") startButton.current?.focus();
  }, [status.kind]);

  useEffect(() => {
    let left = false;
    void lastExport().then((last) => {
      // 還沒讀完就按了輸出：上次的已經清掉，不能再拿出來。
      if (!left && !abort.current) setKept(last);
    });
    return () => {
      left = true;
    };
  }, []);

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
  const ready = plan.frameCount > 0 && plan.video.length > 0 && plan.missingVideo.length === 0 && chosen.length > 0;

  const start = async () => {
    let current: Rendering = { kind: "rendering", versions: chosen, index: 0, done: 0, total: plan.frameCount, elapsedMs: 0 };
    const show = (next: Partial<Rendering>) => {
      const { stage: _stage, fraction: _fraction, ...kept } = current;
      current = { ...kept, ...next };
      setStatus(current);
    };
    show({});
    const controller = new AbortController();
    const { signal } = controller;
    abort.current = controller;
    // 好幾支之間也不能換新版、螢幕不能關：從頭到尾都拿著。
    const releases = [holdScreen(), holdReload()];
    // 萬一輸出到一半網頁被 iPhone 關掉，下次打開說清楚，診斷資訊裡有停在哪一步（lib/stepGuard.ts）。
    const step = startStep("export", Math.max(0, ...[...media.values()].map((linked) => linked.file.size)), {
      detail: () => `${output === "audio" ? "只輸出聲音" : `畫質 ${quality}`}；聲音 ${sound}；${plan.frameCount} 格、${plan.video.length} 段影片；${reachedText(current)}`,
    });

    const render = async ({ plan: versionPlan, suffix, batch }: VersionTask) => {
      const options: ExportOptions = {
        plan: versionPlan,
        media,
        fileStem: `${safeFileStem(view.name)}${suffix}`,
        signal,
        sound,
        fade,
        batch,
        onProgress: ({ frame, frameCount, elapsedMs, stage, fraction }) => show({ done: frame, total: frameCount, elapsedMs, ...(stage ? { stage } : {}), ...(fraction === undefined ? {} : { fraction }) }),
      };
      return output === "audio" ? (await import("../media/renderAudio")).renderAudio(options) : (await import("../media/render")).renderVideo({ ...options, quality });
    };
    const findPeople = async (clips: readonly ClipView[]) => {
      const stopReports = onVisionStatus(() => {
        const vision = visionStatus("detect");
        if (vision.state === "loading") show({ stage: "finder", fraction: vision.fraction });
      });
      try {
        return await scanPeople(clips, media, { fps: view.fps, signal, onProgress: (fraction) => show({ stage: "people", fraction }) });
      } finally {
        stopReports();
      }
    };

    setKept(null);
    try {
      await clearExportCache();
      const { finished, failed, cancelled } = await renderVersions({
        doc, view, media, measure: measureText, placing, versions: chosen, signal, render, findPeople,
        onVersion: (index) => show({ index, done: 0, total: plan.frameCount, elapsedMs: 0 }),
        onFinished: (made, slot) => rememberExport(made, slot, Date.now()),
      });
      if (finished.length) setStatus({ kind: "done", finished, failed });
      else setStatus(cancelled ? { kind: "idle" } : { kind: "error", message: failureText(failed) });
      if (cancelled) toast(finished.length ? `已取消。先做好的 ${finished.length} 支還在，可以存。` : "已取消輸出。");
    } finally {
      releases.forEach((release) => release());
      step.end();
      if (abort.current === controller) abort.current = null;
    }
  };

  const discard = async () => {
    setStatus({ kind: "idle" });
    setKept(null);
    await clearExportCache();
  };

  const estimate = output === "audio" ? (plan.duration * AUDIO_BITRATE) / 8 : chosen.reduce((sum, { size }) => sum + estimateBytes({ ...plan, ...size }, quality, true), 0);
  const preparing = status.kind === "rendering" && status.stage && status.stage !== "fonts" ? PREPARING[status.stage] : null;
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
          {status.versions.length > 1 ? <p className="text-sm text-slate-300" data-testid="render-version">第 {status.index + 1}／{status.versions.length} 支：{status.versions[status.index]!.name}</p> : null}
          {preparing ? (
            <>
              <div className="flex justify-between text-sm">
                <p ref={announce} tabIndex={-1}>{preparing.title} {Math.floor((status.fraction ?? 0) * 100)}%</p>
                <span className="text-slate-400">{remaining(status)}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-700" role="progressbar" aria-label={preparing.bar} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor((status.fraction ?? 0) * 100)}>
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
          <Button tone="ghost" className="w-full" onClick={() => abort.current?.abort()}>{status.index > 0 ? "取消（做好的會留著）" : "取消輸出"}</Button>
        </div>
      ) : status.kind === "done" ? (
        <ExportResults finished={status.finished} failed={status.failed} announce={announce} onDiscard={() => void discard()} />
      ) : (
        <div className="space-y-2">
          {kept ? (
            <div className="space-y-2 rounded-xl bg-emerald-950/40 p-3" data-testid="last-export">
              <p className="break-words text-sm text-emerald-100">
                上次做好的{kept.finished.length > 1 ? ` ${kept.finished.length} 個` : ""}檔案還在手機裡：{kept.finished.map(({ result }) => result.file.name).join("、")}
                （{formatBytes(kept.finished.reduce((sum, { result }) => sum + result.file.size, 0))}，{formatWhen(kept.at)} 做好）。開始新的輸出就會換掉。
              </p>
              <div className="flex gap-2">
                <Button className="flex-1" onClick={() => setStatus({ kind: "done", finished: kept.finished, failed: [] })}>打開來存</Button>
                <Button tone="ghost" onClick={() => void discard()}>刪掉</Button>
              </div>
            </div>
          ) : null}
          {/* 開始輸出就收掉：檢查到一半會停下來，不會兩邊同時解影片（手機記憶體不夠）。 */}
          {plan.video.length ? <ExportCheck controller={session} view={view} sound={sound} onSound={setSound} onShow={onShow} onSoundTools={onSoundTools} /> : null}
          <label className="block text-sm">
            <span className="mb-1 block text-slate-300">輸出什麼</span>
            <select value={output} onChange={(event) => setOutput(event.target.value as OutputKind)} className={panelSelectClass} aria-label="輸出什麼">
              <option value="video">影片（MP4）</option>
              <option value="audio">只要聲音（M4A）</option>
            </select>
          </label>
          {output === "video" ? (
            <>
              <ExportFormats versions={versions} wanted={wanted} placing={placing} onWanted={setWanted} onPlacing={setPlacing} />
              <label className="block text-sm">
                <span className="mb-1 block text-slate-300">畫質</span>
                <select value={quality} onChange={(event) => setQuality(event.target.value as QualityId)} className={panelSelectClass} aria-label="輸出畫質">
                  <option value="1080p">1080p（畫質好，輸出比較久）</option>
                  <option value="720p">720p（比較快、檔案比較小）</option>
                </select>
              </label>
            </>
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
          <Button ref={startButton} tone="primary" className="w-full" disabled={!ready} onClick={() => void start()}>{output === "audio" ? "開始輸出聲音" : chosen.length > 1 ? `開始輸出 ${chosen.length} 支影片` : "開始輸出影片"}</Button>
          <p className="text-xs text-slate-400">{chosen.length ? `長度 ${formatClock(plan.duration)}，${chosen.length > 1 ? `${chosen.length} 支一共` : "檔案"}約 ${formatBytes(estimate)}。手機會發熱、比較耗電，建議接上充電器。` : "先在「畫面比例」勾至少一種，才能開始輸出。"}</p>
          {status.kind === "error" ? <p className="whitespace-pre-line rounded-xl bg-rose-950/60 p-3 text-sm text-rose-100" role="alert">{status.message}</p> : null}
        </div>
      )}
    </section>
  );
}

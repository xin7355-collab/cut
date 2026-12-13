import { useEffect, useMemo, useRef, useState } from "react";
import { formatClock, type ProjectView } from "@cut/project-adapter";
import type { EditCommand } from "@cut/editor-core";
import type { SessionController } from "../state/useSession";
import { useMedia } from "../media/library";
import { buildRenderPlan, mainTrackSpeech } from "../media/plan";
import {
  ASR_MODELS, MAX_SPEECH_SECONDS, SPEECH_LANGUAGES, STAGE_NAMES, approxDownload, chunksToCaptions, formatMB, realTimeFactor, recoveryAfterCrash, speechReport,
  type AsrDevice, type AsrDeviceChoice, type AsrModelId, type CaptionDraft, type Recovery, type SpeechLanguage, type SpeechMetrics, type SpeechStage,
} from "../media/speech";
import { loadPending, loadSettings, savePending, saveSettings, type CaptionSettings, type PendingRun } from "../media/speechPending";
import type { RecognizeProgress } from "../media/speechRecognizer";
import { copyText } from "../lib/share";
import { toast } from "../lib/toast";
import { holdReload } from "../lib/updateGate";
import { keepScreenOn } from "../lib/wakeLock";
import { Button, Help } from "./ui";

type Progress = { stage: "audio"; fraction: number } | RecognizeProgress;

/** 這次辨識用的設定：做完或失敗後使用者改了選單，提示與回報仍要照實際跑的那次。 */
type RunChoice = CaptionSettings;

type Status =
  | { kind: "idle" }
  | { kind: "running"; progress: Progress; startedAt: number }
  | { kind: "done"; captions: CaptionDraft[]; metrics: SpeechMetrics; notes: string[]; applied: number | null; choice: RunChoice }
  | { kind: "error"; message: string; choice: RunChoice };

/** 上次沒跑完的那一次＋這次打開時自動做的調整。 */
interface Interrupted {
  run: PendingRun;
  recovery: Recovery | null;
}

/**
 * 打開字幕分頁時看一下上次有沒有跑完。在畫面上被系統關掉（多半是記憶體不夠）的，自動換成比較省記憶體的設定，
 * 只調一次（記在紀錄裡）：切到別的分頁再回來，不要把使用者自己改過的設定又蓋掉。
 */
function startup(): { settings: CaptionSettings; interrupted: Interrupted | null } {
  const settings = loadSettings();
  const run = loadPending();
  if (!run) return { settings, interrupted: null };
  const recovery = run.left ? null : recoveryAfterCrash(run);
  if (recovery && !run.applied) {
    const next = { ...settings, model: recovery.model, device: recovery.device };
    saveSettings(next);
    savePending({ ...run, applied: true });
    return { settings: next, interrupted: { run, recovery } };
  }
  return { settings, interrupted: { run, recovery } };
}

function deviceText(choice: AsrDeviceChoice, device: AsrDevice | null): string {
  const picked = choice === "auto" ? "自動" : "只用 CPU";
  return device ? `${picked}（實際：${deviceLabel(device)}）` : picked;
}

/** 「複製中斷資訊」的內容：給開發者判斷是在哪一段、用什麼設定被關掉的。 */
function interruptedReport(run: PendingRun): string {
  const when = new Date(run.startedAt).toLocaleString("zh-TW", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return [
    `掌鏡 自動字幕中斷紀錄（當時版本 ${run.version}；現在 ${__APP_VERSION__}）`,
    `瀏覽器：${navigator.userAgent}`,
    `模型：whisper-${run.model}；運算方式：${deviceText(run.choice, run.device)}`,
    `停在：${STAGE_NAMES[run.stage]}${run.stage === "download" && run.file ? `（第 ${run.file.index}／${run.file.count} 個檔）` : ""}`,
    `當時：${run.left ? "自己離開網頁（重新整理或關掉）" : run.hidden ? "切到別的 App（網頁在背景）" : "在這個畫面上"}`,
    `開始於：${when}，跑了 ${Math.max(0, Math.round((run.updatedAt - run.startedAt) / 1000))} 秒後中斷`,
  ].join("\n");
}

/** 給螢幕閱讀器的階段名稱：只在換階段時念一次。 */
function stageName(progress: Progress): string {
  return STAGE_NAMES[progress.stage];
}

function stageLabel(progress: Progress): string {
  switch (progress.stage) {
    case "audio":
      return `讀取聲音 ${Math.floor(progress.fraction * 100)}%`;
    case "download":
      return `下載模型 ${formatMB(progress.loaded)}／約 ${formatMB(progress.total)}（第 ${progress.file}／${progress.files} 個檔）`;
    case "load":
      return `${progress.cached ? "模型已在手機裡，" : "下載完成，"}載入到記憶體…（${deviceLabel(progress.device)}）`;
    case "warmup":
      return "準備顯示晶片（第一次比較久）…";
    case "recognize":
      return `辨識中 ${progress.done}／${progress.total} 段`;
  }
}

/** 整體進度（0～1）：讀聲音 10%、下載 30%、載入 10%、準備 5%、辨識 45%，只是讓人知道還在動。 */
function overall(progress: Progress): number {
  switch (progress.stage) {
    case "audio":
      return 0.1 * progress.fraction;
    case "download":
      return 0.1 + 0.3 * Math.min(1, progress.total ? progress.loaded / progress.total : 0);
    case "load":
      return 0.45;
    case "warmup":
      return 0.5;
    case "recognize":
      return 0.55 + 0.45 * (progress.total ? progress.done / progress.total : 0);
  }
}

function deviceLabel(device: AsrDevice): string {
  return device === "webgpu" ? "WebGPU（顯示晶片）" : "CPU";
}

export function AutoCaptions({ controller, view }: { controller: SessionController; view: ProjectView }) {
  const session = controller.session!;
  const media = useMedia(session.key);
  const doc = session.history.present;
  const plan = useMemo(() => buildRenderPlan(doc, view, new Set(media.keys())), [doc, view, media]);
  const mainOnly = useMemo(() => mainTrackSpeech(plan, view), [plan, view]);
  // 聲音軌（背景音樂、旁白）預設不辨識；有旁白的專案自己勾。只在這次打開時記得，不存：下一部片多半是別的情況。
  const [withAudioTracks, setWithAudioTracks] = useState(false);
  const audioTrackSegments = plan.audio.length - mainOnly.audio.length;
  const speech = withAudioTracks ? plan : mainOnly;
  const [initial] = useState(startup);
  const [model, setModel] = useState<AsrModelId>(initial.settings.model);
  const [language, setLanguage] = useState<SpeechLanguage>(initial.settings.language);
  const [device, setDevice] = useState<AsrDeviceChoice>(initial.settings.device);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [open, setOpen] = useState(initial.interrupted !== null);
  const [interrupted, setInterrupted] = useState<Interrupted | null>(initial.interrupted);
  const [, setTick] = useState(0);
  const abort = useRef<AbortController | null>(null);
  /** 辨識中的紀錄（每換一段寫進手機一次）；切到背景、離開網頁時也要更新，所以放在 ref。 */
  const pending = useRef<PendingRun | null>(null);

  // 離開字幕分頁（或關掉專案）就取消，不在背景偷偷跑、佔著幾百 MB 記憶體。
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (status.kind !== "running") return;
    // 辨識到一半換新版會整段白做（模型也要重載）：做完才換（見 updateGate）。
    const releaseUpdate = holdReload();
    const timer = setInterval(() => setTick((value) => value + 1), 1000);
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    // 記下「切到背景」與「自己離開網頁」：下次打開時才分得出是被系統關掉（記憶體不夠），還是使用者走開了。
    const mark = (patch: Partial<PendingRun>) => {
      if (!pending.current) return;
      pending.current = { ...pending.current, ...patch, updatedAt: Date.now() };
      savePending(pending.current);
    };
    const onVisibility = () => mark({ hidden: document.visibilityState === "hidden" });
    const onPageHide = () => mark({ left: true });
    window.addEventListener("beforeunload", warn);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      releaseUpdate();
      clearInterval(timer);
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [status.kind]);

  const choose = (patch: Partial<CaptionSettings>) => {
    const next = { model, language, device, ...patch };
    setModel(next.model);
    setLanguage(next.language);
    setDevice(next.device);
    saveSettings(next);
  };

  const dismissInterrupted = () => {
    setInterrupted(null);
    savePending(null);
  };

  const linked = speech.audio.some((segment) => media.has(segment.assetId));
  const tooLong = plan.duration > MAX_SPEECH_SECONDS;
  const blocker = !speech.audio.length
    ? (audioTrackSegments ? "影片本身沒有會出聲的片段。要辨識聲音軌上的旁白，請勾選「也辨識聲音軌」。" : "時間軸上沒有會出聲的片段。")
    : !linked ? "請先到「專案」選擇手機裡的影片（要用影片的聲音辨識）。"
    : tooLong ? `實驗版一次最多辨識 ${MAX_SPEECH_SECONDS / 60} 分鐘，這部片約 ${Math.round(plan.duration / 60)} 分鐘。`
    : null;

  const start = async () => {
    const run = new AbortController();
    abort.current = run;
    const choice: RunChoice = { model, language, device };
    const startedAt = Date.now();
    const record = (stage: SpeechStage, patch: Partial<PendingRun> = {}) => {
      pending.current = {
        ...(pending.current ?? {
          v: 2, version: __APP_VERSION__, model, choice: device, device: device === "wasm" ? "wasm" : null, hidden: document.visibilityState === "hidden",
          startedAt, left: false, applied: false,
        }),
        stage,
        updatedAt: Date.now(),
        ...patch,
      } as PendingRun;
      savePending(pending.current);
    };
    pending.current = null;
    record("audio");
    setInterrupted(null);
    setStatus({ kind: "running", progress: { stage: "audio", fraction: 0 }, startedAt });
    const release = await keepScreenOn();
    try {
      const [{ extractSpeechAudio }, { recognizeSpeech }] = await Promise.all([import("../media/speechAudio"), import("../media/speechRecognizer")]);
      const extractStart = performance.now();
      const audio = await extractSpeechAudio(speech, media, {
        signal: run.signal,
        onProgress: (fraction) => setStatus({ kind: "running", progress: { stage: "audio", fraction }, startedAt }),
      });
      const extractMs = performance.now() - extractStart;
      const result = await recognizeSpeech(
        { audio: audio.samples, model, language, device, pageHasGpu: "gpu" in navigator },
        {
          signal: run.signal,
          onProgress: (progress) => {
            setStatus({ kind: "running", progress, startedAt });
            const last = pending.current;
            const file = progress.stage === "download" ? { index: progress.file, count: progress.files } : undefined;
            // 換階段、換運算方式（顯示晶片失敗改用 CPU）、換檔時才寫：每個進度都寫會一直佔用手機的儲存。
            if (!last || last.stage !== progress.stage || last.device !== progress.device || (file && last.file?.index !== file.index)) {
              record(progress.stage, { device: progress.device, ...(file ? { file } : {}) });
            }
          },
        },
      );
      // Whisper 的中文大多是簡體：轉台灣繁體（字典約 1 MB，用到才下載）。
      const convert = language === "zh" ? (await import("../media/zhConvert")).toTaiwanTraditional : (text: string) => text;
      const chunks = result.chunks.map((chunk) => ({ ...chunk, text: convert(chunk.text) }));
      const { captions, skipped } = chunksToCaptions(chunks, { duration: plan.duration, fps: view.fps });
      const metrics: SpeechMetrics = {
        appVersion: __APP_VERSION__,
        userAgent: navigator.userAgent,
        model,
        language,
        ...result.info,
        extractMs,
        audioSeconds: audio.seconds,
        captions: captions.length,
        skipped,
      };
      setStatus({ kind: "done", captions, metrics, notes: audio.notes, applied: null, choice });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setStatus({ kind: "idle" });
        toast("已取消自動字幕。");
      } else {
        setStatus({ kind: "error", message: error instanceof Error ? error.message : String(error), choice });
      }
    } finally {
      pending.current = null;
      savePending(null);
      release?.();
      if (abort.current === run) abort.current = null;
    }
  };

  const apply = (replace: boolean) => {
    if (status.kind !== "done" || !status.captions.length) return;
    const removed: EditCommand[] = replace ? view.captions.filter((caption) => caption.deletable).map((caption) => ({ type: "delete_caption", captionId: caption.id })) : [];
    const added: EditCommand[] = status.captions.map((caption) => ({ type: "add_caption", caption: { text: caption.text, start: caption.start, duration: caption.duration } }));
    // 整批算一個動作：按一次「復原」就全部拿掉，不用一句一句刪。
    if (!controller.edit({ type: "batch", label: replace ? "自動字幕（取代原有字幕）" : "自動字幕", commands: [...removed, ...added] })) return;
    setStatus({ ...status, applied: added.length });
    toast(`已加入 ${added.length} 句字幕：按上方的「復原」可以整批拿掉。`, "success");
  };

  const copyReport = (text: string) => {
    void copyText(text).then((ok) => toast(ok ? "已複製：可以貼到訊息裡給開發者。" : "這個瀏覽器不允許複製，請改用 Safari。", ok ? "success" : "error"));
  };

  const running = status.kind === "running";
  const editable = view.editable.captions;
  const replaceable = view.captions.filter((caption) => caption.deletable).length;

  return (
    <details className="group rounded-xl bg-slate-800/50 px-3 text-sm text-slate-300" open={open || running} onToggle={(event) => setOpen(event.currentTarget.open)} data-testid="auto-captions">
      <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
        <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>
        自動字幕（實驗）
      </summary>
      <div className="space-y-3 pb-3 leading-relaxed">
        <p>用手機把影片裡的對白轉成字幕。聲音只在這支手機上處理、不會上傳；第一次要下載辨識模型，建議用 Wi-Fi。</p>
        <Help summary="這是什麼、要注意什麼">
          <p>這是給你在 iPhone 上試「速度和準確度」的實驗版。試完請按「複製測試結果」貼給開發者，決定要不要正式做、用哪個模型。</p>
          <p>辨識用開源的 Whisper 模型，從 Hugging Face 下載（{ASR_MODELS.map((item) => `${item.id} 約 ${item.approxMB.wasm}～${item.approxMB.webgpu} MB`).join("、")}，用顯示晶片時比較大），下載過就存在手機裡，下次不用再下載；下載到一半斷掉的，下次只補沒下載完的檔案。只有下載模型會連網路，影片和聲音都不會離開手機。</p>
          <p>需要 iOS 26 以上的 Safari（網頁要能處理聲音）。有顯示晶片（WebGPU）會快很多；不行時自動改用 CPU，比較慢。</p>
          <p>最吃記憶體的是「載入模型到記憶體」和「辨識」兩段。iPhone 記憶體不夠時，系統會直接把網頁關掉（畫面重新載入）；下次打開這裡會說明停在哪裡，並自動改用比較省記憶體的設定。tiny 最省記憶體。</p>
          <p>辨識時請留在這個畫面、不要鎖定螢幕；切到別的分頁會取消。一次最多 {MAX_SPEECH_SECONDS / 60} 分鐘。</p>
        </Help>
        {interrupted ? <InterruptedNote value={interrupted} onCopy={() => copyReport(interruptedReport(interrupted.run))} onDismiss={dismissInterrupted} /> : null}

        <div className="grid gap-2">
          <label className="block">
            <span className="mb-1 block text-xs text-slate-400">模型</span>
            <select value={model} disabled={running} onChange={(event) => choose({ model: event.target.value as AsrModelId })} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="辨識模型">
              {ASR_MODELS.map((item) => <option key={item.id} value={item.id}>{item.label}（{approxDownload(item, device)}）</option>)}
            </select>
          </label>
          {/* 一行一個：iPhone 寬度放兩個會把「中文（轉成台灣繁體）」「自動（先用顯示晶片）」切掉一半。 */}
          <div className="grid gap-2">
            <label className="block">
              <span className="mb-1 block text-xs text-slate-400">語言</span>
              <select value={language} disabled={running} onChange={(event) => choose({ language: event.target.value as SpeechLanguage })} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="辨識語言">
                {SPEECH_LANGUAGES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-slate-400">運算方式</span>
              <select value={device} disabled={running} onChange={(event) => choose({ device: event.target.value as AsrDeviceChoice })} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="運算方式">
                <option value="auto">自動（先用顯示晶片）</option>
                <option value="wasm">只用 CPU（比較用）</option>
              </select>
            </label>
          </div>
          {audioTrackSegments ? (
            <label className="flex min-h-11 items-start gap-3 py-1">
              <input type="checkbox" checked={withAudioTracks} disabled={running} onChange={(event) => setWithAudioTracks(event.target.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-amber-400" />
              <span>
                也辨識聲音軌（{audioTrackSegments} 段）
                <span className="block text-xs text-slate-400">聲音軌放的是旁白才勾。背景音樂會讓字幕亂掉，預設只聽影片本身的聲音。</span>
              </span>
            </label>
          ) : null}
        </div>

        {status.kind === "running" ? (
          <div className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid="auto-captions-progress">
            <div className="flex justify-between gap-2">
              <p>{stageLabel(status.progress)}</p>
              <span className="sr-only" aria-live="polite">{stageName(status.progress)}</span>
              <span className="shrink-0 text-slate-400 tabular-nums">{Math.floor((Date.now() - status.startedAt) / 1000)} 秒</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-700" role="progressbar" aria-label="自動字幕進度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(overall(status.progress) * 100)}>
              <div className="h-full bg-amber-400 transition-[width]" style={{ width: `${overall(status.progress) * 100}%` }} />
            </div>
            <p className="text-xs text-amber-200">
              {status.progress.stage === "load" ? "這一步最吃記憶體，可能要等一下。" : ""}請留在這個畫面、不要鎖定螢幕；切到別的分頁或 App 會中斷。
            </p>
            <Button tone="ghost" className="w-full" onClick={() => abort.current?.abort()}>取消</Button>
          </div>
        ) : status.kind === "done" ? (
          <div className="space-y-2 rounded-xl bg-emerald-950/40 p-3" data-testid="auto-captions-done">
            <p className="text-emerald-100">
              ✅ 辨識出 {status.captions.length} 句・花了 {(status.metrics.recognizeMs / 1000).toFixed(1)} 秒（聲音 {formatClock(status.metrics.audioSeconds)}，
              {realTimeFactor(status.metrics.recognizeMs, status.metrics.audioSeconds).toFixed(2)} 倍時間）・{deviceLabel(status.metrics.device)}
            </p>
            {status.metrics.fallbackReason && status.metrics.device === "wasm" && status.choice.device === "auto" ? <p className="text-amber-200">⚠️ 沒用上顯示晶片：{status.metrics.fallbackReason}</p> : null}
            {status.metrics.skipped ? <p className="text-slate-300">略過 {status.metrics.skipped} 句 Whisper 常見的幻聽句子（沒人講卻冒出來的字幕署名等）。</p> : null}
            {status.notes.map((note) => <p key={note} className="text-amber-200">⚠️ {note}</p>)}
            {status.captions.length ? (
              <ol className="max-h-60 space-y-1 overflow-y-auto rounded-lg bg-slate-950/60 p-2" data-testid="auto-captions-preview">
                {status.captions.map((caption, index) => (
                  <li key={`${caption.start}-${index}`} className="flex gap-2">
                    <span className="shrink-0 font-mono text-xs leading-5 text-slate-400 tabular-nums">{formatClock(caption.start)}</span>
                    <span className="min-w-0 break-words text-slate-100">{caption.text}</span>
                  </li>
                ))}
              </ol>
            ) : <p className="text-amber-200">沒有辨識出任何對白（可能都是音樂或環境音）。</p>}
            {status.applied !== null ? (
              <p className="text-emerald-200">已加入 {status.applied} 句字幕：按上方的「復原」可以整批拿掉。</p>
            ) : status.captions.length ? (
              <>
                {!editable ? <p className="text-amber-200">⛔ 這個專案的字幕只能檢視，不能加入。</p> : null}
                <Button tone="primary" className="w-full" disabled={!editable} onClick={() => apply(false)}>加到字幕（可復原）</Button>
                {replaceable ? (
                  <Button className="w-full" disabled={!editable} onClick={() => apply(true)}>
                    取代現有的 {replaceable} 句字幕（可復原）
                  </Button>
                ) : null}
              </>
            ) : null}
            <Button className="w-full" onClick={() => copyReport(speechReport(status.metrics, status.captions))}>複製測試結果</Button>
            <Button tone="ghost" className="w-full" onClick={() => setStatus({ kind: "idle" })}>重新辨識</Button>
          </div>
        ) : (
          <div className="space-y-2">
            <Button tone="primary" className="w-full" disabled={blocker !== null} onClick={() => void start()}>開始辨識</Button>
            {blocker ? <p className="text-slate-400">{blocker}</p> : null}
            {status.kind === "error" ? (
              <div className="space-y-2 rounded-xl bg-rose-950/60 p-3 text-rose-100" role="alert" data-testid="auto-captions-error">
                <p>{status.message}</p>
                <Button className="w-full" onClick={() => copyReport([
                  `掌鏡 自動字幕測試（${__APP_VERSION__}）`, `瀏覽器：${navigator.userAgent}`,
                  `模型：whisper-${status.choice.model}；運算：${status.choice.device === "auto" ? "自動" : "只用 CPU"}；語言：${status.choice.language}`, `錯誤：${status.message}`,
                ].join("\n"))}>複製錯誤資訊</Button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </details>
  );
}

/** 上次沒跑完的說明：在哪一段、為什麼、這次自動改了什麼、還能怎麼辦。 */
function InterruptedNote({ value, onCopy, onDismiss }: { value: Interrupted; onCopy: () => void; onDismiss: () => void }) {
  const { run, recovery } = value;
  const where = `${STAGE_NAMES[run.stage]}${run.device ? `（${deviceLabel(run.device)}）` : ""}`;
  return (
    <div className="space-y-2 rounded-xl bg-amber-950/40 p-3 text-amber-100" data-testid="auto-captions-interrupted">
      {run.left ? (
        <p>⚠️ 上次辨識到一半時離開了網頁（重新整理或關掉），停在「{where}」，沒有跑完。</p>
      ) : run.hidden ? (
        <p>⚠️ 上次辨識時切到別的 App，網頁在背景被系統關掉了（停在「{where}」）。辨識時請留在這個畫面、不要鎖定螢幕。</p>
      ) : (
        <>
          <p>⚠️ 上次自動字幕在「{where}」時，網頁被系統關掉了（whisper-{run.model}）。iPhone 記憶體不夠時會這樣，網頁自己來不及說什麼。</p>
          <p>
            {recovery
              ? `${recovery.note}：直接按「開始辨識」再試一次。`
              : "已經是最省記憶體的組合（tiny、只用 CPU）：請關掉其他 App（或重新開機）後再試；還是不行，代表這支手機目前跑不動，請按「複製中斷資訊」回報給開發者。"}
          </p>
        </>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={onCopy}>複製中斷資訊</Button>
        <Button tone="ghost" onClick={onDismiss}>知道了</Button>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { formatClock, type ProjectView } from "@cut/project-adapter";
import type { EditCommand } from "@cut/editor-core";
import type { SessionController } from "../state/useSession";
import { useMedia } from "../media/library";
import { buildRenderPlan } from "../media/plan";
import {
  ASR_MODELS, MAX_SPEECH_SECONDS, SPEECH_LANGUAGES, approxDownload, chunksToCaptions, formatMB, realTimeFactor, speechReport,
  type AsrDevice, type AsrModelId, type CaptionDraft, type SpeechLanguage, type SpeechMetrics,
} from "../media/speech";
import type { RecognizeProgress } from "../media/speechRecognizer";
import { copyText } from "../lib/share";
import { toast } from "../lib/toast";
import { keepScreenOn } from "../lib/wakeLock";
import { Button, Help } from "./ui";

type DeviceChoice = "auto" | "wasm";
type Progress = { stage: "audio"; fraction: number } | RecognizeProgress;

/** 這次辨識用的設定：做完或失敗後使用者改了選單，提示與回報仍要照實際跑的那次。 */
interface RunChoice {
  model: AsrModelId;
  language: SpeechLanguage;
  device: DeviceChoice;
}

type Status =
  | { kind: "idle" }
  | { kind: "running"; progress: Progress; startedAt: number }
  | { kind: "done"; captions: CaptionDraft[]; metrics: SpeechMetrics; notes: string[]; applied: number | null; choice: RunChoice }
  | { kind: "error"; message: string; choice: RunChoice };

/**
 * 辨識進行中就記在手機上，做完、失敗、取消都會清掉：還留著代表網頁在辨識途中被關掉或重新載入
 * （iPhone 記憶體不夠時 Safari 會直接重新載入網頁，網頁自己來不及說什麼），下次打開時告訴使用者。
 */
const PENDING_KEY = "cut.autoCaptions.pending";

interface Pending {
  model: AsrModelId;
  device: DeviceChoice;
  stage: string;
  at: number;
}

function writePending(value: Pending | null): void {
  try {
    if (value) localStorage.setItem(PENDING_KEY, JSON.stringify(value));
    else localStorage.removeItem(PENDING_KEY);
  } catch {
    // 私密瀏覽或空間不足：只是少了「上次中斷」的提醒，不影響辨識。
  }
}

function readPending(): Pending | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    return raw ? (JSON.parse(raw) as Pending) : null;
  } catch {
    return null;
  }
}

/** 給螢幕閱讀器的階段名稱：只在換階段時念一次。 */
function stageName(progress: Progress): string {
  switch (progress.stage) {
    case "audio":
      return "讀取聲音";
    case "load":
      return progress.cached ? "載入模型" : "下載模型";
    case "warmup":
      return "準備顯示晶片";
    case "recognize":
      return "辨識中";
  }
}

function stageLabel(progress: Progress): string {
  switch (progress.stage) {
    case "audio":
      return `讀取聲音 ${Math.floor(progress.fraction * 100)}%`;
    case "load":
      if (progress.cached) return "從手機載入模型…";
      return progress.total ? `下載模型 ${formatMB(progress.loaded)}／${formatMB(progress.total)}` : "連線到 Hugging Face…";
    case "warmup":
      return "準備顯示晶片（第一次比較久）…";
    case "recognize":
      return `辨識中 ${progress.done}／${progress.total} 段`;
  }
}

/** 整體進度（0～1）：讀聲音 10%、下載載入 40%、準備 5%、辨識 45%，只是讓人知道還在動。 */
function overall(progress: Progress): number {
  switch (progress.stage) {
    case "audio":
      return 0.1 * progress.fraction;
    case "load":
      return 0.1 + 0.4 * (progress.total ? progress.loaded / progress.total : 0);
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
  const [model, setModel] = useState<AsrModelId>("base");
  const [language, setLanguage] = useState<SpeechLanguage>("zh");
  const [device, setDevice] = useState<DeviceChoice>("auto");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [open, setOpen] = useState(false);
  const [interrupted, setInterrupted] = useState<Pending | null>(() => readPending());
  const [, setTick] = useState(0);
  const abort = useRef<AbortController | null>(null);

  // 離開字幕分頁（或關掉專案）就取消，不在背景偷偷跑、佔著幾百 MB 記憶體。
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (status.kind !== "running") return;
    const timer = setInterval(() => setTick((value) => value + 1), 1000);
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => {
      clearInterval(timer);
      window.removeEventListener("beforeunload", warn);
    };
  }, [status.kind]);

  const linked = plan.audio.some((segment) => media.has(segment.assetId));
  const tooLong = plan.duration > MAX_SPEECH_SECONDS;
  const blocker = !plan.audio.length ? "時間軸上沒有會出聲的片段。"
    : !linked ? "請先到「專案」選擇手機裡的影片（要用影片的聲音辨識）。"
    : tooLong ? `實驗版一次最多辨識 ${MAX_SPEECH_SECONDS / 60} 分鐘，這部片約 ${Math.round(plan.duration / 60)} 分鐘。`
    : null;

  const start = async () => {
    const run = new AbortController();
    abort.current = run;
    const choice: RunChoice = { model, language, device };
    const pending: Pending = { model, device, stage: "讀取聲音", at: Date.now() };
    writePending(pending);
    setInterrupted(null);
    const startedAt = Date.now();
    setStatus({ kind: "running", progress: { stage: "audio", fraction: 0 }, startedAt });
    const release = await keepScreenOn();
    try {
      const [{ extractSpeechAudio }, { recognizeSpeech }] = await Promise.all([import("../media/speechAudio"), import("../media/speechRecognizer")]);
      const extractStart = performance.now();
      const audio = await extractSpeechAudio(plan, media, {
        signal: run.signal,
        onProgress: (fraction) => setStatus({ kind: "running", progress: { stage: "audio", fraction }, startedAt }),
      });
      const extractMs = performance.now() - extractStart;
      let lastStage = pending.stage;
      const result = await recognizeSpeech(
        { audio: audio.samples, model, language, device, pageHasGpu: "gpu" in navigator },
        {
          signal: run.signal,
          onProgress: (progress) => {
            setStatus({ kind: "running", progress, startedAt });
            const stage = stageName(progress);
            if (stage !== lastStage) {
              lastStage = stage;
              writePending({ ...pending, stage: `${stage}（${deviceLabel(progress.device)}）` });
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
      writePending(null);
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
          <p>辨識用開源的 Whisper 模型，從 Hugging Face 下載（tiny 約 40～120 MB、base 約 80～200 MB、small 約 240～560 MB，用顯示晶片時比較大），下載過就存在手機裡，下次不用再下載。只有下載模型會連網路，影片和聲音都不會離開手機。</p>
          <p>需要 iOS 26 以上的 Safari（網頁要能處理聲音）。有顯示晶片（WebGPU）會快很多；不行時自動改用 CPU，比較慢。</p>
          <p>辨識時請留在這個畫面、不要鎖定螢幕；切到別的分頁會取消。一次最多 {MAX_SPEECH_SECONDS / 60} 分鐘。</p>
        </Help>
        {interrupted ? (
          <p className="rounded-xl bg-amber-950/40 p-3 text-amber-100" data-testid="auto-captions-interrupted">
            ⚠️ 上次自動字幕沒跑完就中斷了（whisper-{interrupted.model}，停在「{interrupted.stage}」）。如果是網頁自己重新載入，多半是手機記憶體不夠：可以改用比較小的模型，或關掉其他 App 再試。
          </p>
        ) : null}

        <div className="grid gap-2">
          <label className="block">
            <span className="mb-1 block text-xs text-slate-400">模型</span>
            <select value={model} disabled={running} onChange={(event) => setModel(event.target.value as AsrModelId)} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="辨識模型">
              {ASR_MODELS.map((item) => <option key={item.id} value={item.id}>{item.label}（{approxDownload(item, device)}）</option>)}
            </select>
          </label>
          {/* 一行一個：iPhone 寬度放兩個會把「中文（轉成台灣繁體）」「自動（先用顯示晶片）」切掉一半。 */}
          <div className="grid gap-2">
            <label className="block">
              <span className="mb-1 block text-xs text-slate-400">語言</span>
              <select value={language} disabled={running} onChange={(event) => setLanguage(event.target.value as SpeechLanguage)} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="辨識語言">
                {SPEECH_LANGUAGES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs text-slate-400">運算方式</span>
              <select value={device} disabled={running} onChange={(event) => setDevice(event.target.value as DeviceChoice)} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="運算方式">
                <option value="auto">自動（先用顯示晶片）</option>
                <option value="wasm">只用 CPU（比較用）</option>
              </select>
            </label>
          </div>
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
            <p className="text-xs text-amber-200">請留在這個畫面、不要鎖定螢幕；切到別的分頁或 App 會中斷。</p>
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
                  `接力剪 自動字幕測試（${__APP_VERSION__}）`, `瀏覽器：${navigator.userAgent}`,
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

import { useEffect, useMemo, useRef, useState } from "react";
import type { JsonObject, ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { useMedia } from "../media/library";
import {
  MIN_CUT_SECONDS, MIN_SOUND_SECONDS, SILENCE_MARGINS, SILENCE_THRESHOLDS, SKIP_TEXT, loadSilenceSettings, planSilenceCuts, saveSilenceSettings, silenceTargets, unmovedExtras,
  type SilenceLevels, type SilenceSettings, type TimeRange,
} from "../media/silence";
import { SilenceError, measureSilenceLevels } from "../media/silenceLevels";
import { toast } from "../lib/toast";
import { startStep } from "../lib/stepGuard";
import { holdScreen } from "../lib/wakeLock";
import { Button, Help } from "./ui";

type Status =
  | { kind: "idle" }
  | { kind: "running"; percent: number }
  /** doc：量的時候的專案。之後又改過，量到的位置就對不上了，要重新量。 */
  | { kind: "done"; levels: SilenceLevels; doc: JsonObject }
  | { kind: "error"; message: string };

function seconds(value: number): string {
  return value >= 60 ? `${Math.floor(value / 60)} 分 ${Math.round(value % 60)} 秒` : `${value.toFixed(1)} 秒`;
}

/**
 * 自動剪掉沒講話的空白。量聲音（慢）只做一次；改設定時立刻重算，時間軸上用紅色標出會剪掉的地方，
 * 確認後才一次剪（一筆可以復原的批次）。
 */
export function SilenceCut({ controller, view, onPreview }: { controller: SessionController; view: ProjectView; onPreview: (ranges: TimeRange[] | null) => void }) {
  const session = controller.session!;
  const media = useMedia(session.key);
  const doc = session.history.present;
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState<SilenceSettings>(loadSilenceSettings);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const abort = useRef<AbortController | null>(null);
  const targets = useMemo(() => silenceTargets(view), [view]);
  const stale = status.kind === "done" && status.doc !== doc;
  const plan = useMemo(
    () => (status.kind === "done" && status.doc === doc ? planSilenceCuts(targets, status.levels, settings) : null),
    [status, doc, targets, settings],
  );

  useEffect(() => {
    onPreview(plan?.cuts.length ? plan.cuts.flatMap((cut) => cut.removedRanges) : null);
  }, [plan, onPreview]);
  // 離開時間軸分頁（或關掉專案）就停：不在背景佔著解碼器，紅色預覽也一起收掉。
  useEffect(() => () => {
    abort.current?.abort();
    onPreview(null);
  }, [onPreview]);

  const choose = (patch: Partial<SilenceSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveSilenceSettings(next);
  };

  const analyze = async () => {
    abort.current?.abort();
    const task = new AbortController();
    abort.current = task;
    const analyzed = doc;
    setStatus({ kind: "running", percent: 0 });
    const release = holdScreen();
    let shown = 0;
    // 萬一分析到一半網頁被 iPhone 關掉，下次打開說清楚（lib/stepGuard.ts）。
    const step = startStep("silence", 0, { detail: () => `${targets.length} 段，做到 ${shown}%` });
    try {
      const levels = await measureSilenceLevels(view, media, targets, {
        signal: task.signal,
        // 只在百分比變了才更新畫面：長影片每秒一次重畫整個時間軸，手機會卡。
        onProgress: (fraction) => {
          const percent = Math.floor(fraction * 100);
          if (percent !== shown) setStatus({ kind: "running", percent: (shown = percent) });
        },
      });
      setStatus({ kind: "done", levels, doc: analyzed });
    } catch (error) {
      if (task.signal.aborted) setStatus({ kind: "idle" });
      else setStatus({
        kind: "error",
        message: error instanceof SilenceError
          ? error.message
          : `分析聲音時出錯（${error instanceof Error ? error.message : String(error)}）。可以再試一次；一直失敗的話，到「專案」重新選擇影片。`,
      });
    } finally {
      release();
      step.end();
      if (abort.current === task) abort.current = null;
    }
  };

  const apply = () => {
    if (!plan?.command) return;
    // 失敗時 controller 會顯示原因（例如這份專案的字幕只能檢視）；畫面保留，讓使用者看完再決定。
    if (!controller.edit(plan.command)) return;
    setStatus({ kind: "idle" });
    toast(`已剪掉 ${plan.gaps} 段空白，共 ${seconds(plan.removed)}。不滿意可以按上方的「復原」。`, "success");
  };

  const running = status.kind === "running";
  const editable = view.editable.timeline && view.editable.captions;
  const extras = useMemo(() => unmovedExtras(doc), [doc]);

  return (
    <details className="group rounded-xl bg-slate-800/50 px-3 text-sm text-slate-300" open={open || running} onToggle={(event) => setOpen(event.currentTarget.open)} data-testid="silence-cut">
      <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
        <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>
        自動剪掉沒講話的空白
      </summary>
      <div className="space-y-3 pb-3 leading-relaxed">
        <p>找出主畫面軌上沒講話的地方，一次剪掉、後面往前補（字幕也跟著移）。剪之前會先在時間軸上用紅色標出來。</p>
        <div className="grid gap-2">
          <label className="block">
            <span className="mb-1 block text-xs text-slate-400">多小聲算沒講話</span>
            <select value={settings.threshold} disabled={running} onChange={(event) => choose({ threshold: Number(event.target.value) })} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="多小聲算沒講話">
              {SILENCE_THRESHOLDS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-slate-400">講話前後保留</span>
            <select value={settings.margin} disabled={running} onChange={(event) => choose({ margin: Number(event.target.value) })} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="講話前後保留">
              {SILENCE_MARGINS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        </div>

        {status.kind === "running" ? (
          <div className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid="silence-progress">
            <p>分析聲音 {status.percent}%</p>
            <div className="h-2 overflow-hidden rounded-full bg-slate-700" role="progressbar" aria-label="分析聲音進度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={status.percent}>
              <div className="h-full bg-amber-400 transition-[width]" style={{ width: `${status.percent}%` }} />
            </div>
            <Button tone="ghost" className="w-full" onClick={() => abort.current?.abort()}>取消</Button>
          </div>
        ) : plan ? (
          <div className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid="silence-result">
            {plan.cuts.length ? (
              <p className="text-slate-100">
                找到 {plan.gaps} 段空白，共 {seconds(plan.removed)}（時間軸上紅色的地方）。影片約 {seconds(view.duration)} → {seconds(Math.max(0, view.duration - plan.removed))}。
              </p>
            ) : (
              <p className="text-slate-100">沒有找到夠長的空白。如果明明有停頓，把「多小聲算沒講話」改成「有點吵也算」試試。</p>
            )}
            {plan.skipped.length ? (
              <ul className="list-disc space-y-1 pl-5 text-amber-200" data-testid="silence-skipped">
                {plan.skipped.map((item) => <li key={item.reason}>{item.count} 個片段沒剪：{SKIP_TEXT[item.reason]}</li>)}
              </ul>
            ) : null}
            {plan.command && extras.length ? (
              <p className="text-amber-200">⚠️ {extras.join("、")}不會跟著往前移（Editkin 的自動剪也是這樣）：剪完請在電腦上檢查位置。</p>
            ) : null}
            {!editable ? <p className="text-amber-200">⛔ {view.editable.reasons[0] ?? "這個專案只能檢視。"}</p> : null}
            {plan.command ? <Button tone="primary" className="w-full" disabled={!editable} onClick={apply}>剪掉這 {plan.gaps} 段空白（可復原）</Button> : null}
            <Button tone="ghost" className="w-full" onClick={() => setStatus({ kind: "idle" })}>不剪了</Button>
          </div>
        ) : (
          <div className="space-y-2">
            {stale ? <p className="text-amber-200">專案剛剛改過，剛才找到的位置對不上了，請重新找一次。</p> : null}
            <Button tone="primary" className="w-full" disabled={!editable} onClick={() => void analyze()}>找出空白</Button>
            {status.kind === "error" ? <p className="rounded-xl bg-rose-950/60 p-3 text-rose-100" role="alert" data-testid="silence-error">{status.message}</p> : null}
          </div>
        )}

        <Help summary="怎麼判斷哪裡沒講話？">
          <p>每 1/{view.fps} 秒看一次聲音最大有多大，比「多小聲算沒講話」的標準小就算安靜；不到 {MIN_SOUND_SECONDS} 秒的聲音（碰到手機、咔嗒聲）不算講話。</p>
          <p>講話前後會多留一點（「講話前後保留」），字的開頭和尾音才不會被吃掉；扣掉保留的部分後不到 {MIN_CUT_SECONDS} 秒的停頓不剪，畫面才不會一直跳。</p>
          <p>整段都很安靜的片段（例如沒講話的風景）不會整段刪掉；疊了背景音樂的片段也不剪，不然剪完音樂會對不上畫面。</p>
          <p>聲音只在這支手機上處理、不會上傳。需要 iOS 26 以上的 Safari（網頁要能處理聲音）。</p>
        </Help>
      </div>
    </details>
  );
}

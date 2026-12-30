import { useEffect, useRef, useState } from "react";
import type { ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { useMedia, type LinkedMedia } from "../media/library";
import { brokenPartHelp } from "../media/unreadable";
import { VisionError } from "../media/vision";
import { formatLeft, secondsLeft } from "../lib/format";
import { startStep, type StepKind } from "../lib/stepGuard";
import { toast } from "../lib/toast";
import { holdReload } from "../lib/updateGate";
import { holdScreen } from "../lib/wakeLock";
import { Button } from "./ui";

/** 「一段一段看過影片」的工作共用（跟著人、防手震、找廢片、一鍵短影音、用說的剪）：進度、取消、螢幕亮著、錯誤訊息。 */

export interface ScanOptions {
  media: ReadonlyMap<string, LinkedMedia>;
  signal: AbortSignal;
  /** 0～1。 */
  onProgress: (fraction: number) => void;
}

export interface ScanJob<Result> {
  kind: StepKind;
  /** 在做什麼（「找人」「看鏡頭怎麼晃」）：放進錯誤訊息和中斷紀錄。 */
  what: string;
  /** 做多少（「12 段」）。 */
  amount: string;
  work(options: ScanOptions): Promise<Result>;
  /** 看完之後。要看一陣子，期間專案可能又被改過：用 latest 拿最新的片段。取消了就不會呼叫。 */
  use(result: Result): void | Promise<void>;
  /** 本來就寫好給使用者看的錯誤說明；不是的話回傳 null。 */
  explain?(error: unknown): string | null;
}

/** 正在做的那一件：一次只做一件，同時解好幾支影片手機記憶體不夠，網頁會被關掉。 */
let doing: string | null = null;

export function useScan(controller: SessionController, view: ProjectView) {
  const media = useMedia(controller.session?.key);
  const [percent, setPercent] = useState<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const latest = useRef({ view, media });
  latest.current = { view, media };
  useEffect(() => () => abort.current?.abort(), []);

  const scan = async <Result,>({ kind, what, amount, work, use, explain }: ScanJob<Result>) => {
    if (doing) {
      toast(`還在${doing}：等它做完（或按取消）再按一次。`, "info");
      return;
    }
    doing = what;
    const task = new AbortController();
    abort.current = task;
    let shown = 0;
    setPercent(0);
    const releases = [holdScreen(), holdReload()];
    const step = startStep(kind, 0, { detail: () => `${what}，${amount}，做到 ${shown}%` });
    try {
      const result = await work({
        media,
        signal: task.signal,
        onProgress: (fraction) => {
          const next = Math.floor(fraction * 100);
          if (next !== shown) setPercent((shown = next));
        },
      });
      if (!task.signal.aborted) await use(result);
    } catch (error) {
      if (!task.signal.aborted) {
        toast(explain?.(error) ?? (error instanceof VisionError ? error.message : brokenPartHelp(error)) ?? `${what}時出錯（${error instanceof Error ? error.message : String(error)}）。可以再試一次；一直失敗的話，到「專案」重新選擇影片。`, "error");
      }
    } finally {
      doing = null;
      step.end();
      releases.forEach((release) => release());
      setPercent(null);
    }
  };

  return { media, latest, scan, cancel: () => abort.current?.abort(), percent };
}

/** stay：這個工具在哪個分頁，切走就會停掉。 */
export function ScanProgress({ label, name, percent, testId, stay = "時間軸", onCancel }: { label: string; name: string; percent: number; testId: string; stay?: string; onCancel: () => void }) {
  const [left, setLeft] = useState<number | null>(null);
  const progress = useRef({ since: performance.now(), from: 0, last: 0 });
  useEffect(() => {
    const now = performance.now();
    // 換了一步（下載完換找人、照說的做下一件）：百分比從頭算，速度也重新估。
    if (percent < progress.current.last) progress.current = { since: now, from: percent, last: percent };
    progress.current.last = percent;
    setLeft(secondsLeft(now - progress.current.since, percent - progress.current.from, 100 - percent));
  }, [percent]);
  return (
    <div className="space-y-2 rounded-xl bg-slate-900/70 p-3 text-sm" data-testid={testId}>
      <p>{label}</p>
      <div className="h-2 overflow-hidden rounded-full bg-slate-700" role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div className="h-full bg-amber-400 transition-[width]" style={{ width: `${percent}%` }} />
      </div>
      {left === null ? null : <p className="text-xs text-slate-400">{formatLeft(left)}{left >= 60 ? `。先留在「${stay}」，切到別的分頁會停掉。` : ""}</p>}
      <Button tone="ghost" className="w-full" onClick={onCancel}>取消</Button>
    </div>
  );
}

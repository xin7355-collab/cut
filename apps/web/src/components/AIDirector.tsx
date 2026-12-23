import { useEffect, useMemo, useRef, useState } from "react";
import { STYLE_TEXT, type DayMonth, type DirectorStyle } from "@cut/director-protocol";
import { formatClock, type JsonObject, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { loadServiceSettings, usageText, type PartFailure, type PartProgress, type ServiceSettings } from "../media/aiService";
import { localVerdicts, mergeVerdicts, planDirectorCuts, planParts, transcriptOf, type Line, type Verdict } from "../media/director";
import { askDirector } from "../media/directorService";
import { loadPunchIn, savePunchIn, withPunchIn } from "../media/punch";
import type { TimeRange } from "../media/silence";
import { toast } from "../lib/toast";
import { holdScreen } from "../lib/wakeLock";
import { AiError, AiFailures, aiErrorText, aiNotReady, AiPrivacy, AiProgress, AiServiceSettings } from "./AiService";
import { PunchChoice } from "./PunchChoice";
import { Button, Choice, Help, Section } from "./ui";

type Method = "ai" | "local";

interface Prefs {
  method: Method;
  style: DirectorStyle;
  target: number | null;
}

const PREFS_KEY = "cut.director";
const STYLES = Object.keys(STYLE_TEXT) as DirectorStyle[];
const METHODS: Array<{ value: Method; label: string }> = [
  { value: "ai", label: "AI＋本機規則（只送字幕文字）" },
  { value: "local", label: "本機整理（不上網）" },
];
const STYLE_CHOICES = STYLES.map((style) => ({ value: style, label: STYLE_TEXT[style].label }));
/** 秒；0 是不指定。 */
const TARGETS: Array<{ value: number; label: string }> = [
  { value: 0, label: "不指定（只剪明顯多餘的）" },
  { value: 30, label: "約 30 秒" },
  { value: 60, label: "約 1 分鐘" },
  { value: 90, label: "約 1 分半" },
  { value: 180, label: "約 3 分鐘" },
  { value: 300, label: "約 5 分鐘" },
];

function loadPrefs(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "null") as Partial<Prefs> | null;
    return {
      method: saved?.method === "local" ? "local" : "ai",
      style: STYLES.includes(saved?.style as DirectorStyle) ? (saved!.style as DirectorStyle) : "highlights",
      target: TARGETS.some((option) => option.value === saved?.target) ? saved!.target || null : null,
    };
  } catch {
    return { method: "ai", style: "highlights", target: null };
  }
}

function savePrefs(prefs: Prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* 私密瀏覽或空間滿：只是下次要重選。 */
  }
}

type Status =
  | { kind: "idle" }
  | { kind: "running"; progress: PartProgress | null }
  /** doc：產生建議時的專案。之後又改過，句子的位置就對不上了，要重新產生。 */
  | { kind: "done"; doc: JsonObject; method: Method; lines: Line[]; verdicts: Map<string, Verdict>; summaries: string[]; failures: PartFailure[]; used: DayMonth | null; limits: DayMonth | null }
  | { kind: "error"; message: string };

function seconds(value: number): string {
  return value >= 60 ? `${Math.floor(value / 60)} 分 ${Math.round(value % 60)} 秒` : `${value.toFixed(1)} 秒`;
}

/**
 * AI 剪輯導演：看字幕（逐字稿）挑出可以剪掉的句子——語助詞、重講的、（用 AI 時）離題或太長的。
 * 每一句都能取消勾選，時間軸上先用紅色標出來，確認後一次剪（一筆可以復原的批次）。
 * AI 只挑「哪幾句」，時間由手機算；影片和聲音不會離開手機。
 */
export function AIDirector({ controller, view, onPreview }: { controller: SessionController; view: ProjectView; onPreview: (ranges: TimeRange[] | null) => void }) {
  const session = controller.session!;
  const doc = session.history.present;
  const [punch, setPunch] = useState(loadPunchIn);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [settings, setSettings] = useState<ServiceSettings>(() => loadServiceSettings());
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const abort = useRef<AbortController | null>(null);
  const lines = useMemo(() => transcriptOf(view), [view]);
  const editable = view.editable.timeline && view.editable.captions;
  const ready = status.kind === "done" && status.doc === doc;
  const stale = status.kind === "done" && status.doc !== doc;
  const label = status.kind === "done" && status.method === "local" ? "本機整理逐字稿" : "AI 剪輯導演";
  const cut = useMemo(
    () => (status.kind === "done" && status.doc === doc ? planDirectorCuts(view, status.lines, selected, label) : null),
    [status, doc, view, selected, label],
  );

  useEffect(() => {
    onPreview(cut?.removedRanges.length ? cut.removedRanges : null);
  }, [cut, onPreview]);
  // 離開時間軸分頁（或關掉專案）就停：不在背景繼續送，紅色預覽也一起收掉。
  useEffect(() => () => {
    abort.current?.abort();
    onPreview(null);
  }, [onPreview]);

  const choose = (patch: Partial<Prefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    savePrefs(next);
  };

  const run = async () => {
    abort.current?.abort();
    const task = new AbortController();
    abort.current = task;
    const analyzed = doc;
    const method = prefs.method;
    const local = localVerdicts(lines);
    if (method === "local") {
      setSelected(new Set(local.keys()));
      setStatus({ kind: "done", doc: analyzed, method, lines, verdicts: local, summaries: [], failures: [], used: null, limits: null });
      return;
    }
    setStatus({ kind: "running", progress: null });
    // 長影片要送好幾段、遇到限流要等：畫面暗掉的話 iPhone 會把網頁暫停，連線就斷了。
    const release = holdScreen();
    try {
      const answer = await askDirector(settings, planParts(lines, prefs.style, prefs.target), {
        signal: task.signal,
        onProgress: (progress) => setStatus({ kind: "running", progress }),
      });
      // 本機規則的原因比較具體（例如「重講：留下後面那次」），同一句兩邊都挑到時顯示本機的。
      const verdicts = mergeVerdicts(local, answer.verdicts);
      setSelected(new Set(verdicts.keys()));
      setStatus({ kind: "done", doc: analyzed, method, lines, verdicts, summaries: answer.summaries, failures: answer.failures, used: answer.used, limits: answer.limits });
    } catch (error) {
      if (task.signal.aborted) setStatus({ kind: "idle" });
      else setStatus({ kind: "error", message: `${aiErrorText(error, "請 AI 挑段落時出錯")}也可以先用「本機整理」（不用 AI）。` });
    } finally {
      release();
      if (abort.current === task) abort.current = null;
    }
  };

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const apply = () => {
    if (!cut?.command) return;
    // 失敗時 controller 會顯示原因（例如這份專案的字幕只能檢視）；畫面保留，讓使用者看完再決定。
    if (!controller.edit(punch ? withPunchIn(doc, view, cut.command) : cut.command)) return;
    setStatus({ kind: "idle" });
    toast(`已剪掉 ${cut.lines.length} 句，共 ${seconds(cut.removedSeconds)}。不滿意可以按上方的「復原」。`, "success");
  };

  const running = status.kind === "running";
  const notReady = prefs.method === "ai" ? aiNotReady(settings) : null;
  const suggestions = status.kind === "done" ? status.lines.filter((line) => status.verdicts.has(line.id)) : [];
  const blockedReasons = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of cut?.blocked ?? []) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
    return [...counts];
  }, [cut]);

  return (
    <Section title="AI 剪輯導演（看字幕挑出要剪的句子）" testId="ai-director" busy={running}>
      {!lines.length ? (
        <p data-testid="ai-director-no-captions">這個專案還沒有字幕：先到「字幕」分頁用「自動字幕」產生，再回來這裡挑要剪的句子。</p>
      ) : (
        <>
          <p>依字幕找出語助詞、重講的句子；用 AI 時還會挑離題、太長的部分。剪之前每一句都可以取消，時間軸上會先用紅色標出來。</p>
          <div className="grid gap-2">
            <Choice label="誰來挑" value={prefs.method} disabled={running} options={METHODS} onChange={(method) => choose({ method })} />
            {prefs.method === "ai" ? (
              <>
                <Choice label="剪成什麼樣子" value={prefs.style} disabled={running} options={STYLE_CHOICES} onChange={(style) => choose({ style })} />
                <Choice label="剪完大約多長" value={prefs.target ?? 0} disabled={running} options={TARGETS} onChange={(target) => choose({ target: target || null })} />
              </>
            ) : null}
            <PunchChoice value={punch} disabled={running} onChange={(value) => { setPunch(value); savePunchIn(value); }} />
          </div>

          {status.kind === "running" ? (
            <AiProgress progress={status.progress} doing="請 AI 看" label="AI 挑段落進度" testId="ai-director-progress" onCancel={() => abort.current?.abort()} />
          ) : ready && status.kind === "done" && cut ? (
            <div className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid="ai-director-result">
              {suggestions.length ? (
                <p className="text-slate-100" data-testid="ai-director-summary">
                  建議剪掉 {suggestions.length} 句；勾選的 {cut.lines.length} 句共 {seconds(cut.removedSeconds)}（時間軸上紅色的地方）。影片約 {seconds(view.duration)} → {seconds(Math.max(0, view.duration - cut.removedSeconds))}。
                </p>
              ) : (
                <p className="text-slate-100" data-testid="ai-director-summary">沒有找到要剪的句子。{status.method === "local" ? "本機整理只找語助詞和重講的句子；想剪離題的部分可以改用 AI。" : ""}</p>
              )}
              {status.summaries.length ? <p className="text-slate-300">AI：{status.summaries.join("；")}</p> : null}
              <AiFailures failures={status.failures} missing="AI 建議" testId="ai-director-failures" />
              {suggestions.length ? (
                <ul className="divide-y divide-slate-800" aria-label="建議剪掉的句子" data-testid="ai-director-lines">
                  {suggestions.map((line) => {
                    const verdict = status.verdicts.get(line.id)!;
                    return (
                      <li key={line.id}>
                        <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
                          <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-amber-400" checked={selected.has(line.id)} onChange={() => toggle(line.id)} aria-label={`剪掉 ${formatClock(line.start)} ${line.text}`} />
                          <span className="min-w-0 flex-1">
                            <span className="block text-slate-100 [overflow-wrap:anywhere]">{line.text}</span>
                            <span className="block text-xs text-slate-400">{formatClock(line.start)}・{verdict.reason}・{verdict.source === "ai" ? "AI" : "本機"}</span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {blockedReasons.length ? (
                <ul className="list-disc space-y-1 pl-5 text-amber-200" data-testid="ai-director-blocked">
                  {blockedReasons.map(([reason, count]) => <li key={reason}>{count} 句剪不了：{reason}</li>)}
                </ul>
              ) : null}
              {status.used && status.limits ? <p className="text-xs text-slate-400" data-testid="ai-director-usage">AI 次數：{usageText(status.used, status.limits)}</p> : null}
              {!editable ? <p className="text-amber-200">⛔ {view.editable.reasons[0] ?? "這個專案只能檢視。"}</p> : null}
              {cut.command ? <Button tone="primary" className="w-full" disabled={!editable} onClick={apply}>剪掉勾選的 {cut.lines.length} 句（可復原）</Button> : null}
              <Button tone="ghost" className="w-full" onClick={() => setStatus({ kind: "idle" })}>不剪了</Button>
            </div>
          ) : (
            <div className="space-y-2">
              {stale ? <p className="text-amber-200">專案剛剛改過，剛才挑的句子位置對不上了，請重新產生一次。</p> : null}
              {notReady ? <p className="text-amber-200">{notReady}，或先改用「本機整理」。</p> : null}
              <Button tone="primary" className="w-full" disabled={!editable || Boolean(notReady)} onClick={() => void run()}>產生剪輯建議</Button>
              {status.kind === "error" ? <AiError message={status.message} testId="ai-director-error" /> : null}
            </div>
          )}
        </>
      )}

      <AiServiceSettings settings={settings} onSaved={setSettings} />

      <AiPrivacy sent="字幕文字和每句的秒數（例如「3｜2.5 秒｜今天去澎湖」）">
        <p>字幕裡有不想讓別人看到的內容時，改用「本機整理」：完全不上網。</p>
      </AiPrivacy>
      <Help summary="怎麼決定剪哪裡？">
        <p>本機整理：整句只有「嗯、呃、那個、然後」這類語助詞的剪掉；8 秒內把同一句重講一次的，剪掉前面那次。</p>
        <p>AI：只回答「第幾句到第幾句可以剪、為什麼」，不會改字幕文字；有指定長度時會挑到大約那個長度。</p>
        <p>剪的時候連同這幾句前後的停頓一起剪，但會留 0.25 秒，接起來比較自然；疊了背景音樂、或片段太短的地方不剪，並說明原因。</p>
      </Help>
    </Section>
  );
}

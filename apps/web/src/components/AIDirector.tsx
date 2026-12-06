import { useEffect, useMemo, useRef, useState } from "react";
import { STYLE_TEXT, type DayMonth, type DirectorStyle } from "@cut/director-protocol";
import { formatClock, type JsonObject, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { localVerdicts, mergeVerdicts, planDirectorCuts, planParts, transcriptOf, type Line, type Verdict } from "../media/director";
import {
  AI_SETUP_DOC, ServiceError, askDirector, builtInServiceUrl, checkService, loadServiceSettings, normalizeServiceUrl, saveServiceSettings,
  type DirectorProgress, type PartFailure, type ServiceSettings,
} from "../media/directorService";
import type { TimeRange } from "../media/silence";
import { toast } from "../lib/toast";
import { keepScreenOn } from "../lib/wakeLock";
import { Button, Help } from "./ui";

type Method = "ai" | "local";

interface Prefs {
  method: Method;
  style: DirectorStyle;
  target: number | null;
}

const PREFS_KEY = "cut.director";
const STYLES = Object.keys(STYLE_TEXT) as DirectorStyle[];
const TARGETS: Array<{ value: number | null; label: string }> = [
  { value: null, label: "不指定（只剪明顯多餘的）" },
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
      target: TARGETS.some((option) => option.value === saved?.target) ? (saved!.target ?? null) : null,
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
  | { kind: "running"; progress: DirectorProgress | null }
  /** doc：產生建議時的專案。之後又改過，句子的位置就對不上了，要重新產生。 */
  | { kind: "done"; doc: JsonObject; method: Method; lines: Line[]; verdicts: Map<string, Verdict>; summaries: string[]; failures: PartFailure[]; used: DayMonth | null; limits: DayMonth | null }
  | { kind: "error"; message: string };

type Check = { kind: "idle" } | { kind: "checking" } | { kind: "ok"; text: string; warning: string | null } | { kind: "error"; message: string };

function seconds(value: number): string {
  return value >= 60 ? `${Math.floor(value / 60)} 分 ${Math.round(value % 60)} 秒` : `${value.toFixed(1)} 秒`;
}

function usageText(used: DayMonth, limits: DayMonth): string {
  return `今天 ${used.day}／${limits.day} 次、本月 ${used.month}／${limits.month} 次`;
}

/**
 * AI 剪輯導演：看字幕（逐字稿）挑出可以剪掉的句子——語助詞、重講的、（用 AI 時）離題或太長的。
 * 每一句都能取消勾選，時間軸上先用紅色標出來，確認後一次剪（一筆可以復原的批次）。
 * AI 只挑「哪幾句」，時間由手機算；影片和聲音不會離開手機。
 */
export function AIDirector({ controller, view, onPreview }: { controller: SessionController; view: ProjectView; onPreview: (ranges: TimeRange[] | null) => void }) {
  const session = controller.session!;
  const doc = session.history.present;
  const [open, setOpen] = useState(false);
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
    const release = await keepScreenOn();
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
      else setStatus({
        kind: "error",
        message: error instanceof ServiceError ? error.message : `請 AI 挑段落時出錯（${error instanceof Error ? error.message : String(error)}）。可以再按一次，或先用「本機整理」。`,
      });
    } finally {
      release?.();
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
    if (!controller.edit(cut.command)) return;
    setStatus({ kind: "idle" });
    toast(`已剪掉 ${cut.lines.length} 句，共 ${seconds(cut.removedSeconds)}。不滿意可以按上方的「復原」。`, "success");
  };

  const running = status.kind === "running";
  const aiNotReady = prefs.method === "ai" && (!settings.url || !settings.passcode);
  const suggestions = status.kind === "done" ? status.lines.filter((line) => status.verdicts.has(line.id)) : [];
  const blockedReasons = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of cut?.blocked ?? []) counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1);
    return [...counts];
  }, [cut]);

  return (
    <details className="group rounded-xl bg-slate-800/50 px-3 text-sm text-slate-300" open={open || running} onToggle={(event) => setOpen(event.currentTarget.open)} data-testid="ai-director">
      <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
        <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>
        AI 剪輯導演（看字幕挑出要剪的句子）
      </summary>
      <div className="space-y-3 pb-3 leading-relaxed">
        {!lines.length ? (
          <p data-testid="ai-director-no-captions">這個專案還沒有字幕：先到「字幕」分頁用「自動字幕」產生，再回來這裡挑要剪的句子。</p>
        ) : (
          <>
            <p>依字幕找出語助詞、重講的句子；用 AI 時還會挑離題、太長的部分。剪之前每一句都可以取消，時間軸上會先用紅色標出來。</p>
            <div className="grid gap-2">
              <label className="block">
                <span className="mb-1 block text-xs text-slate-400">誰來挑</span>
                <select value={prefs.method} disabled={running} onChange={(event) => choose({ method: event.target.value as Method })} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="誰來挑">
                  <option value="ai">AI＋本機規則（只送字幕文字）</option>
                  <option value="local">本機整理（不上網）</option>
                </select>
              </label>
              {prefs.method === "ai" ? (
                <>
                  <label className="block">
                    <span className="mb-1 block text-xs text-slate-400">剪成什麼樣子</span>
                    <select value={prefs.style} disabled={running} onChange={(event) => choose({ style: event.target.value as DirectorStyle })} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="剪成什麼樣子">
                      {STYLES.map((style) => <option key={style} value={style}>{STYLE_TEXT[style].label}</option>)}
                    </select>
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-xs text-slate-400">剪完大約多長</span>
                    <select value={prefs.target ?? ""} disabled={running} onChange={(event) => choose({ target: event.target.value ? Number(event.target.value) : null })} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="剪完大約多長">
                      {TARGETS.map((option) => <option key={option.label} value={option.value ?? ""}>{option.label}</option>)}
                    </select>
                  </label>
                </>
              ) : null}
            </div>

            {status.kind === "running" ? (
              <div className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid="ai-director-progress">
                <p role="status">
                  {status.progress
                    ? `請 AI 看第 ${status.progress.part}／${status.progress.parts} 段${status.progress.retry ? `（連線不穩，重試第 ${status.progress.retry} 次）` : ""}…`
                    : "準備中…"}
                </p>
                <div className="h-2 overflow-hidden rounded-full bg-slate-700" role="progressbar" aria-label="AI 挑段落進度" aria-valuemin={0} aria-valuemax={status.progress?.parts ?? 1} aria-valuenow={(status.progress?.part ?? 1) - 1}>
                  <div className="h-full bg-amber-400 transition-[width]" style={{ width: `${status.progress ? ((status.progress.part - 1) / status.progress.parts) * 100 : 0}%` }} />
                </div>
                <p className="text-xs text-slate-400">AI 忙的時候會排隊等一下，一段最多約 3 分鐘；畫面會保持亮著。</p>
                <Button tone="ghost" className="w-full" onClick={() => abort.current?.abort()}>取消</Button>
              </div>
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
                {status.failures.length ? (
                  <ul className="list-disc space-y-1 pl-5 text-amber-200" data-testid="ai-director-failures">
                    {status.failures.map((item) => (
                      <li key={item.index}>第 {item.index} 段（{formatClock(item.start)}–{formatClock(item.end)}）沒有 AI 建議：{item.message}</li>
                    ))}
                  </ul>
                ) : null}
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
                {aiNotReady ? <p className="text-amber-200">{settings.url ? "還沒輸入通關密語：" : "還沒設定 AI 服務："}到下面的「AI 服務設定」設定好，或先改用「本機整理」。</p> : null}
                <Button tone="primary" className="w-full" disabled={!editable || aiNotReady} onClick={() => void run()}>產生剪輯建議</Button>
                {status.kind === "error" ? <p className="rounded-xl bg-rose-950/60 p-3 text-rose-100" role="alert" data-testid="ai-director-error">{status.message}</p> : null}
              </div>
            )}
          </>
        )}

        <ServiceSettingsPanel settings={settings} onSaved={setSettings} />

        <Help summary="AI 會看到什麼？">
          <p>只送字幕文字和每句的秒數（例如「3｜2.5 秒｜今天去澎湖」）；影片、聲音、檔名都不會離開手機。</p>
          <p>先送到你自己的 AI 服務（Cloudflare），再轉給 AI 供應商（預設 Groq：不拿來訓練；在 Groq 後台開 Zero Data Retention 就完全不保留）。服務不記錄字幕內容。</p>
          <p>字幕裡有不想讓別人看到的內容時，改用「本機整理」：完全不上網。</p>
        </Help>
        <Help summary="怎麼決定剪哪裡？">
          <p>本機整理：整句只有「嗯、呃、那個、然後」這類語助詞的剪掉；8 秒內把同一句重講一次的，剪掉前面那次。</p>
          <p>AI：只回答「第幾句到第幾句可以剪、為什麼」，不會改字幕文字；有指定長度時會挑到大約那個長度。</p>
          <p>剪的時候連同這幾句前後的停頓一起剪，但會留 0.25 秒，接起來比較自然；疊了背景音樂、或片段太短的地方不剪，並說明原因。</p>
        </Help>
      </div>
    </details>
  );
}

/** 通關密語與服務網址：存在這支手機的網站資料裡（不會上傳），按「儲存並測試連線」才生效。 */
function ServiceSettingsPanel({ settings, onSaved }: { settings: ServiceSettings; onSaved: (settings: ServiceSettings) => void }) {
  const builtIn = builtInServiceUrl();
  const [passcode, setPasscode] = useState(settings.passcode);
  const [customUrl, setCustomUrl] = useState(settings.customUrl);
  const [check, setCheck] = useState<Check>({ kind: "idle" });

  const saveAndCheck = async () => {
    const normalized = normalizeServiceUrl(customUrl);
    if (normalized === null) {
      setCheck({ kind: "error", message: "服務網址格式不對：要像 https://cut-ai.你的名稱.workers.dev（不要有路徑）。不確定就留空。" });
      return;
    }
    const next: ServiceSettings = { url: normalized || builtIn, customUrl: normalized, passcode: passcode.trim() };
    setCustomUrl(normalized);
    const stored = saveServiceSettings(next);
    onSaved(next);
    setCheck({ kind: "checking" });
    try {
      const status = await checkService(next);
      const warnings = [
        status.models < 1 ? `AI 服務取不到 ${status.provider} 的模型清單：金鑰可能不對，請照設定步驟重新產生金鑰。` : null,
        status.versionMatches ? null : "AI 服務和網頁的版本不同：重新整理網頁；還是不同就到 GitHub 重新執行「Deploy AI service」。",
        stored ? null : "這個瀏覽器不讓網頁存資料（可能是私密瀏覽），關掉網頁後要重新輸入。",
      ].filter(Boolean);
      setCheck({ kind: "ok", text: `連線成功：${status.provider}，可用模型 ${status.models} 個；${usageText(status.used, status.limits)}。`, warning: warnings.join("") || null });
    } catch (error) {
      setCheck({ kind: "error", message: error instanceof ServiceError ? error.message : `測試連線時出錯（${error instanceof Error ? error.message : String(error)}）。` });
    }
  };

  return (
    <details className="group rounded-xl bg-slate-900/60 px-3" data-testid="ai-service-settings">
      <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
        <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>
        AI 服務設定{settings.url && settings.passcode ? "（已設定）" : ""}
      </summary>
      <div className="space-y-3 pb-3">
        <p>
          {settings.url ? "AI 服務已部署。" : "還沒部署 AI 服務：照設定步驟做一次（免費，約 15 分鐘，手機就能完成）。"}
          <a href={AI_SETUP_DOC} target="_blank" rel="noopener" className="ml-1 inline-block py-1 text-amber-300 underline underline-offset-2">設定步驟</a>
        </p>
        <label className="block">
          <span className="mb-1 block text-xs text-slate-400">通關密語（跟 GitHub Secret CUT_AI_PASSCODE 一樣）</span>
          <input type="password" value={passcode} onChange={(event) => setPasscode(event.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} className="min-h-11 w-full rounded-xl bg-slate-800 px-3 text-[15px] text-slate-100" aria-label="通關密語" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-slate-400">服務網址（{builtIn ? "留空＝用部署時寫進網頁的" : "部署成功後 Actions 的摘要裡有"}）</span>
          <input type="url" inputMode="url" value={customUrl} onChange={(event) => setCustomUrl(event.target.value)} placeholder={builtIn || "https://cut-ai.你的名稱.workers.dev"} autoComplete="off" autoCapitalize="off" spellCheck={false} className="min-h-11 w-full rounded-xl bg-slate-800 px-3 text-[15px] text-slate-100" aria-label="服務網址" />
        </label>
        <Button tone="neutral" className="w-full" disabled={check.kind === "checking"} onClick={() => void saveAndCheck()}>
          {check.kind === "checking" ? "測試中…" : "儲存並測試連線"}
        </Button>
        {check.kind === "ok" ? (
          <div className="space-y-1 rounded-xl bg-emerald-950/50 p-3 text-emerald-100" role="status" data-testid="ai-service-check">
            <p>{check.text}</p>
            {check.warning ? <p className="text-amber-200">{check.warning}</p> : null}
          </div>
        ) : check.kind === "error" ? (
          <p className="rounded-xl bg-rose-950/60 p-3 text-rose-100" role="alert" data-testid="ai-service-check">{check.message}</p>
        ) : null}
      </div>
    </details>
  );
}

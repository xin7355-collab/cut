import { useEffect, useRef, useState } from "react";
import { isTranslateLanguage, MAX_TRANSLATE_CHARS, type DayMonth, type TranslateLanguage } from "@cut/director-protocol";
import type { ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { loadServiceSettings, usageText, type AskSummary, type PartProgress, type ServiceSettings } from "../media/aiService";
import { askTranslation, clearTranslations, LANGUAGE_CHOICES, languageLabel, needsTranslation, translateJob, translationPlan, type Translated } from "../media/translate";
import { toast } from "../lib/toast";
import { holdScreen } from "../lib/wakeLock";
import { AiError, AiFailures, aiErrorText, aiNotReady, AiPrivacy, AiProgress, AiServiceSettings } from "./AiService";
import { Button, Choice } from "./ui";

const LANGUAGE_KEY = "cut.translate.to";

function loadLanguage(): TranslateLanguage {
  try {
    const saved = localStorage.getItem(LANGUAGE_KEY);
    return isTranslateLanguage(saved) ? saved : "en";
  } catch {
    return "en";
  }
}

/** 正在翻的這一次：done 是已經翻好、還沒放進字幕的。 */
interface Run {
  stop: AbortController;
  to: TranslateLanguage;
  done: Translated[];
}

type Result = AskSummary & { applied: number; changed: number; tooLong: number; left: number; cancelled: boolean; to: TranslateLanguage };

type Status =
  | { kind: "idle" }
  | { kind: "running"; progress: PartProgress | null }
  | { kind: "done"; result: Result }
  | { kind: "error"; message: string };

const NOTHING: { failures: []; used: DayMonth | null; limits: DayMonth | null } = { failures: [], used: null, limits: null };

/** AI 翻譯：每一句字幕下面多一行外文。只送字幕文字；翻完一次放進去，按一次「復原」就全部拿掉。 */
export function TranslateCaptions({ controller, view }: { controller: SessionController; view: ProjectView }) {
  const [settings, setSettings] = useState<ServiceSettings>(() => loadServiceSettings());
  const [to, setTo] = useState<TranslateLanguage>(loadLanguage);
  const [again, setAgain] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const run = useRef<Run | null>(null);
  const latest = useRef({ controller, view });
  latest.current = { controller, view };

  /** 翻好的放進字幕。翻的時候字幕可能改過：照現在的字幕對。 */
  const save = (current: Run) => {
    const plan = translationPlan(latest.current.view, current.to, current.done);
    return { ...plan, applied: plan.command && latest.current.controller.edit(plan.command) ? plan.applied : 0 };
  };
  // 離開字幕分頁就停。前面翻好的放進去再走：每一段都用掉一次免費次數，不要白費。
  useEffect(() => () => {
    const current = run.current;
    if (!current) return;
    run.current = null;
    current.stop.abort();
    const { applied } = save(current);
    toast(applied ? `離開字幕分頁，翻譯停在這裡：前面翻好的 ${applied} 句已經加上。` : "離開字幕分頁，翻譯已取消。");
  }, []);

  const { captions } = view;
  const name = languageLabel(to);
  const missing = captions.filter((caption) => needsTranslation(caption, to));
  // 全部都翻過了，只剩「重翻」可以選。
  const all = again || !missing.length;
  const targets = all ? captions : missing;
  const replaced = targets.filter((caption) => caption.translation && caption.translation.language !== to);
  const notReady = aiNotReady(settings);
  const editable = view.editable.captions;

  const start = async () => {
    const job = translateJob(targets, to);
    if (!job.parts.length) {
      setStatus({ kind: "error", message: `每一句都超過 ${MAX_TRANSLATE_CHARS} 字，太長了沒辦法翻：先把字幕分成短一點的句子。` });
      return;
    }
    const current: Run = { stop: new AbortController(), to, done: [] };
    run.current = current;
    setStatus({ kind: "running", progress: null });
    // 長影片要送好幾段、遇到限流要等：畫面暗掉的話 iPhone 會把網頁暫停，連線就斷了。
    const release = holdScreen();
    const finish = (summary: AskSummary, cancelled: boolean) => {
      const { applied, changed } = save(current);
      setStatus({ kind: "done", result: { ...summary, applied, changed, tooLong: job.tooLong, left: job.left, cancelled, to } });
    };
    try {
      const summary = await askTranslation(settings, to, job.parts, (lines) => current.done.push(...lines), {
        signal: current.stop.signal,
        onProgress: (progress) => setStatus({ kind: "running", progress }),
      });
      if (run.current === current) finish(summary, false);
    } catch (error) {
      // 已經離開這一頁：上面收拾過了。
      if (run.current !== current) return;
      if (!current.stop.signal.aborted) setStatus({ kind: "error", message: aiErrorText(error, "翻譯時出錯") });
      else if (current.done.length) finish(NOTHING, true);
      else setStatus({ kind: "idle" });
    } finally {
      release();
      if (run.current === current) run.current = null;
    }
  };

  const choose = (language: TranslateLanguage) => {
    setTo(language);
    setAgain(false);
    setStatus({ kind: "idle" });
    try {
      localStorage.setItem(LANGUAGE_KEY, language);
    } catch {
      /* 私密瀏覽或空間滿：只是下次要重選。 */
    }
  };

  const clear = clearTranslations(view);
  return (
    <div className="space-y-3 rounded-xl bg-slate-800/50 p-3 text-sm leading-relaxed text-slate-300" data-testid="translate-captions">
      <h2 className="font-medium text-slate-200">翻譯成雙語字幕（AI）</h2>
      <p>每一句字幕下面多一行外文。翻完可以逐句改，也可以一次復原。</p>
      {!captions.length ? (
        <p>還沒有字幕：先在「自動字幕」產生，或在「逐句」自己加。</p>
      ) : status.kind === "running" ? (
        <AiProgress progress={status.progress} doing="請 AI 翻譯" label="AI 翻譯進度" testId="translate-progress" onCancel={() => run.current?.stop.abort()} />
      ) : (
        <>
          <Choice label="翻成" value={to} options={LANGUAGE_CHOICES} onChange={choose} />
          {missing.length && missing.length < captions.length ? (
            <Choice
              label="翻哪些"
              value={all ? "all" : "missing"}
              options={[{ value: "missing", label: `還沒翻成${name}的（${missing.length} 句）` }, { value: "all", label: `全部重翻（${captions.length} 句）` }]}
              onChange={(value) => setAgain(value === "all")}
            />
          ) : null}
          {replaced.length ? <p className="text-amber-200">有 {replaced.length} 句已經有別的語言的翻譯，會換成{name}（一句只能放一種）。</p> : null}
          {status.kind === "done" ? <Outcome result={status.result} /> : null}
          {status.kind === "error" ? <AiError message={status.message} testId="translate-error" /> : null}
          {notReady ? <p className="text-amber-200">{notReady}。</p> : null}
          <Button tone="primary" className="w-full" disabled={!editable || Boolean(notReady)} onClick={() => void start()}>
            {missing.length ? "" : "重新"}翻譯 {targets.length} 句
          </Button>
          {clear ? <Button tone="ghost" className="w-full" disabled={!editable} onClick={() => { controller.edit(clear); setStatus({ kind: "idle" }); }}>拿掉全部翻譯（可復原）</Button> : null}
        </>
      )}
      <AiServiceSettings settings={settings} onSaved={setSettings} />
      <AiPrivacy sent="字幕文字（例如「3｜今天去澎湖」）" />
    </div>
  );
}

function Outcome({ result }: { result: Result }) {
  const { applied, changed, tooLong, left, cancelled, failures, used, limits, to } = result;
  return (
    <div className="space-y-2 rounded-xl bg-slate-900/70 p-3" role="status" data-testid="translate-result">
      <p className={applied ? "text-emerald-200" : "text-amber-200"}>
        {cancelled ? "已取消。" : ""}
        {applied ? `${cancelled ? "前面翻好的" : "已加上"} ${applied} 句${languageLabel(to)}翻譯${cancelled ? "已經加上" : ""}：按上方的「復原」可以整批拿掉，字的大小和顏色在「樣式」調。` : "沒有加上任何翻譯。"}
      </p>
      {changed ? <p className="text-amber-200">有 {changed} 句在翻譯的時候改過字或刪掉了，沒有套用；再按一次只會翻這幾句。</p> : null}
      <AiFailures failures={failures} missing="翻譯" testId="translate-failures" />
      {tooLong ? <p className="text-amber-200">有 {tooLong} 句超過 {MAX_TRANSLATE_CHARS} 字沒有翻：先分成短一點的句子。</p> : null}
      {left ? <p className="text-amber-200">字幕很多，還有 {left} 句沒翻：再按一次接著翻。</p> : null}
      {used && limits ? <p className="text-xs text-slate-400">AI 次數：{usageText(used, limits)}</p> : null}
    </div>
  );
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { MAX_SCRIPT_ABOUT_CHARS, MAX_SCRIPT_SECONDS, TONES, type DayMonth, type Tone } from "@cut/director-protocol";
import { MAX_SCRIPT_CHARS, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { loadServiceSettings, usageText, type PartProgress, type ServiceSettings } from "../media/aiService";
import { mainEnd } from "../media/plan";
import { loadPostDraft } from "../media/postText";
import { askScript, isScriptCut, scriptLength, scriptRequest, TALK_AMOUNTS, type ScriptAsk, type TalkAmount } from "../media/script";
import { toast } from "../lib/toast";
import { holdScreen } from "../lib/wakeLock";
import { AiError, aiErrorText, aiNotReady, AiPrivacy, AiProgress, AiServiceSettings } from "./AiService";
import { Button, Choice, FoldArrow, textBoxClass } from "./ui";

export interface Script {
  text: string;
  setText: (text: string) => void;
  /** 現在打的存進專案。 */
  commit: () => void;
  /** 整份換掉。 */
  write: (text: string, label: string) => void;
}

/**
 * 旁白稿，存在專案裡。離開輸入框才存，不會打一個字就多一筆復原紀錄；
 * 換分頁、切到別的 App（去複製一段字）也存：iPhone 不一定會先離開輸入框，打了十分鐘的稿子不能不見。
 */
export function useScript(controller: SessionController, view: ProjectView): Script {
  const [text, setText] = useState(view.script);
  useLayoutEffect(() => setText(view.script), [view.script]);
  const latest = useRef({ controller, text });
  latest.current = { controller, text };
  /** 專案裡存著的。存了之後畫面還沒更新時又來一次（按「開始錄」會先離開輸入框），才不會多一筆一樣的復原紀錄。 */
  const saved = useRef(view.script);
  useLayoutEffect(() => {
    saved.current = view.script;
  }, [view.script]);

  const write = useCallback((next: string, label: string) => {
    const script = next.trim();
    if (next === saved.current || script === saved.current) return;
    if (latest.current.controller.edit({ type: "batch", label, commands: [{ type: "set_project_own", patch: { script: script || null } }] })) saved.current = script;
  }, []);
  const commit = useCallback(() => write(latest.current.text, "修改旁白稿"), [write]);
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") commit();
    };
    // capture：要在專案寫進手機（useSession 也聽這個事件）之前先改好，這次才寫得進去。
    document.addEventListener("visibilitychange", onHide, { capture: true });
    return () => {
      document.removeEventListener("visibilitychange", onHide, { capture: true });
      commit();
    };
  }, [commit]);
  return { text, setText, commit, write };
}

const TONE_OPTIONS = Object.entries(TONES).map(([value, { label }]) => ({ value: value as Tone, label }));
const AMOUNT_OPTIONS = Object.entries(TALK_AMOUNTS).map(([value, { label }]) => ({ value: value as TalkAmount, label }));

/** 上次請 AI 寫的時候打的說明：換個分頁回來還在。只留到網頁關掉。 */
const asked = new Map<string, ScriptAsk>();

type Status = { kind: "idle" } | { kind: "running"; progress: PartProgress | null } | { kind: "error"; message: string };

/** 要唸的稿子：自己打、貼上，或請 AI 寫。 */
export function ScriptField({ script, view, project, disabled }: { script: Script; view: ProjectView; project: string; disabled: boolean }) {
  const length = scriptLength(script.text, mainEnd(view));
  return (
    <>
      <label className="block">
        <span className="mb-1 block text-xs text-slate-400">要唸的稿子（錄的時候會跟著你唸的速度往上捲）</span>
        <textarea
          value={script.text}
          onChange={(event) => script.setText(event.target.value)}
          onBlur={script.commit}
          disabled={disabled}
          rows={4}
          maxLength={MAX_SCRIPT_CHARS}
          placeholder="打在這裡，或從別的地方貼上來。沒有稿子也可以直接錄。"
          aria-label="要唸的稿子"
          className={textBoxClass}
        />
      </label>
      {length ? <p className={length.tooLong ? "text-amber-200" : "text-xs text-slate-400"} data-testid="script-length">{length.text}</p> : null}
      <AskScript script={script} view={view} project={project} disabled={disabled} />
    </>
  );
}

function AskScript({ script, view, project, disabled }: { script: Script; view: ProjectView; project: string; disabled: boolean }) {
  const [settings, setSettings] = useState<ServiceSettings>(() => loadServiceSettings());
  const [ask, setAsk] = useState<ScriptAsk>(() => asked.get(project) ?? { about: loadPostDraft(project).about, tone: "chat", amount: "roomy" });
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [usage, setUsage] = useState<{ used: DayMonth | null; limits: DayMonth | null }>({ used: null, limits: null });
  const question = useRef<AbortController | null>(null);
  useEffect(() => () => question.current?.abort(), []);

  const change = (patch: Partial<ScriptAsk>) => {
    const next = { ...ask, ...patch };
    asked.set(project, next);
    setAsk(next);
  };
  const request = scriptRequest(view, ask);
  const notReady = aiNotReady(settings);
  const running = status.kind === "running";

  const write = async () => {
    const stop = new AbortController();
    question.current = stop;
    setStatus({ kind: "running", progress: null });
    const release = holdScreen();
    try {
      const answer = await askScript(settings, request!, { signal: stop.signal, onProgress: (progress) => setStatus({ kind: "running", progress }) });
      const before = script.text.trim();
      script.write(answer.script, "AI 寫旁白稿");
      setUsage(answer);
      setStatus({ kind: "idle" });
      toast(`AI 寫好了${before ? "（按「復原」可以拿回原本的稿子）" : ""}：改成自己平常會講的話，再開始錄。`, "success");
    } catch (error) {
      setStatus(stop.signal.aborted ? { kind: "idle" } : { kind: "error", message: aiErrorText(error, "請 AI 寫的時候出錯") });
    } finally {
      release();
    }
  };

  return (
    <details className="rounded-xl bg-slate-900/60 px-3" data-testid="ask-script">
      <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
        <FoldArrow />
        請 AI 幫我寫稿
      </summary>
      <div className="space-y-3 pb-3">
        <label className="block">
          <span className="mb-1 block text-xs text-slate-400">影片在拍什麼、想講什麼{view.captions.length ? "（可以不寫，AI 會看字幕）" : ""}</span>
          <textarea
            value={ask.about}
            onChange={(event) => change({ about: event.target.value })}
            disabled={disabled || running}
            rows={3}
            maxLength={MAX_SCRIPT_ABOUT_CHARS}
            placeholder="例如：帶兩個小孩去澎湖三天。想講海水很清、弟弟第一次看到螃蟹、最後一晚看星星"
            aria-label="影片在拍什麼、想講什麼"
            className={textBoxClass.replace("bg-slate-900", "bg-slate-800")}
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <Choice panel label="語氣" value={ask.tone} disabled={disabled || running} options={TONE_OPTIONS} onChange={(tone) => change({ tone })} />
          <Choice panel label="講多少" value={ask.amount} disabled={disabled || running} options={AMOUNT_OPTIONS} onChange={(amount) => change({ amount })} />
        </div>
        {isScriptCut(view, ask.amount) ? <p className="text-amber-200">影片很長：AI 一次最多寫 {MAX_SCRIPT_SECONDS / 60} 分鐘的稿，後面的要自己接。</p> : null}
        {status.kind === "running" ? <AiProgress progress={status.progress} doing="請 AI 寫旁白稿" label="請 AI 寫稿的進度" testId="ask-script-progress" onCancel={() => question.current?.abort()} /> : (
          <Button className="w-full" disabled={disabled || Boolean(notReady) || !request} onClick={() => void write()}>{script.text.trim() ? "請 AI 重寫一份" : "請 AI 寫稿"}</Button>
        )}
        {notReady ? <p className="text-amber-200">{notReady}。</p>
          : !request ? <p className="text-amber-200">先寫一句影片在拍什麼：AI 看不到影片，沒寫只能亂編。</p>
            : <p className="text-xs text-slate-400">AI 看不到影片，只看你寫的和字幕：地點、價錢、日期自己確認過再唸。</p>}
        {status.kind === "error" ? <AiError message={status.message} testId="ask-script-error" /> : null}
        {usage.used && usage.limits ? <p className="text-xs text-slate-400">AI 次數：{usageText(usage.used, usage.limits)}</p> : null}
        <AiServiceSettings settings={settings} onSaved={setSettings} />
        <AiPrivacy sent="字幕文字和你在上面寫的說明" />
      </div>
    </details>
  );
}

import { useEffect, useRef, useState } from "react";
import { MAX_ABOUT_CHARS, type DayMonth } from "@cut/director-protocol";
import type { ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { loadServiceSettings, usageText, type PartProgress, type ServiceSettings } from "../media/aiService";
import { mainEnd } from "../media/plan";
import { askPostText, loadPostDraft, postBody, postRequest, savePostDraft, type PostDraft } from "../media/postText";
import { measureText } from "../media/titles";
import { headline } from "../media/titleStyles";
import { copyText } from "../lib/share";
import { toast } from "../lib/toast";
import { holdScreen } from "../lib/wakeLock";
import { AiError, aiErrorText, aiNotReady, AiPrivacy, AiProgress, AiServiceSettings } from "./AiService";
import { Button, Section } from "./ui";

type Status = { kind: "idle" } | { kind: "running"; progress: PartProgress | null } | { kind: "error"; message: string };

const TEXT_BOX = "block w-full rounded-xl bg-slate-900 px-3 py-2 text-base leading-relaxed text-slate-100 placeholder:text-slate-500 disabled:opacity-60";

const copy = (what: string, text: string) => void copyText(text).then((ok) => toast(ok ? `已複製${what}：到要發文的 App 貼上。` : "這個瀏覽器不允許複製：長按文字，選取後複製。", ok ? "success" : "error"));

/** 發文用的標題、簡介、Hashtag：請 AI 看字幕寫草稿，使用者改好自己貼。只寫字，不會去發文。 */
export function PostText({ controller, view }: { controller: SessionController; view: ProjectView }) {
  const project = controller.session!.key;
  const [settings, setSettings] = useState<ServiceSettings>(() => loadServiceSettings());
  const [draft, setDraft] = useState<PostDraft>(() => loadPostDraft(project));
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [usage, setUsage] = useState<{ used: DayMonth | null; limits: DayMonth | null }>({ used: null, limits: null });
  const latest = useRef(draft);
  const question = useRef<AbortController | null>(null);
  // 離開匯出分頁就不等了。
  useEffect(() => () => question.current?.abort(), []);

  const change = (next: Partial<PostDraft>) => {
    latest.current = { ...latest.current, ...next };
    setDraft(latest.current);
    savePostDraft(project, latest.current);
  };

  const request = postRequest(view, draft.about);
  const notReady = aiNotReady(settings);
  const running = status.kind === "running";
  const title = draft.titles[draft.pick] ?? "";

  const ask = async () => {
    const stop = new AbortController();
    question.current = stop;
    setStatus({ kind: "running", progress: null });
    const release = holdScreen();
    try {
      const { titles, used, limits, ...rest } = await askPostText(settings, request!, { signal: stop.signal, onProgress: (progress) => setStatus({ kind: "running", progress }) });
      change({ titles, pick: 0, body: postBody(rest) });
      setUsage({ used, limits });
      setStatus({ kind: "idle" });
    } catch (error) {
      setStatus(stop.signal.aborted ? { kind: "idle" } : { kind: "error", message: aiErrorText(error, "請 AI 寫的時候出錯") });
    } finally {
      release();
    }
  };

  const putOnFilm = () => {
    const added = headline(view, title, null, { measure: measureText });
    if (!added) toast("影片開頭已經是這個標題了。");
    else if (controller.edit(added.command)) toast(`${added.was === null ? "已放到影片開頭" : "影片開頭的標題換成這個了"}（可復原）：再輸出一次，影片裡才會有。`, "success");
  };

  return (
    <Section title="發文的標題、簡介、Hashtag（AI）" testId="post-text" busy={running}>
      <p>請 AI 看字幕幫你寫草稿，改一改就能貼到 IG、TikTok、YouTube。</p>
      <label className="block">
        <span className="mb-1 block text-xs text-slate-400">這支影片在拍什麼（{view.captions.length ? "可以不寫，寫了會更準" : "還沒有字幕，AI 只能靠你寫的"}）</span>
        <textarea
          value={draft.about}
          onChange={(event) => change({ about: event.target.value })}
          disabled={running}
          rows={2}
          maxLength={MAX_ABOUT_CHARS}
          placeholder="例如：帶兩個小孩去澎湖三天，重點是海鮮和沙灘"
          aria-label="這支影片在拍什麼"
          className={TEXT_BOX}
        />
      </label>
      {status.kind === "running" ? <AiProgress progress={status.progress} doing="請 AI 寫標題和簡介" label="請 AI 寫的進度" testId="post-text-progress" onCancel={() => question.current?.abort()} /> : (
        <Button tone={title ? "neutral" : "primary"} className="w-full" disabled={Boolean(notReady) || !request} onClick={() => void ask()}>{title ? "重新寫一份" : "請 AI 寫標題和簡介"}</Button>
      )}
      {notReady ? <p className="text-amber-200">{notReady}。</p>
        : !request ? <p className="text-amber-200">沒有東西可以給 AI 看：上面寫一句影片在拍什麼，或先到「字幕」用自動字幕。</p>
          : null}
      {status.kind === "error" ? <AiError message={status.message} testId="post-text-error" /> : null}
      {title ? (
        <div className="space-y-3 rounded-xl bg-slate-900/70 p-3" data-testid="post-draft">
          <fieldset>
            <legend className="text-xs text-slate-400">標題（選一個）</legend>
            <div className="divide-y divide-slate-800">
              {draft.titles.map((text, index) => (
                <label key={text} className="flex min-h-11 items-start gap-3 py-2.5">
                  <input type="radio" name="post-title" className="h-5 w-5 shrink-0 accent-amber-400" checked={index === draft.pick} onChange={() => change({ pick: index })} />
                  <span className="min-w-0 flex-1 text-slate-100 [overflow-wrap:anywhere]">{text}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid grid-cols-2 gap-2">
            <Button onClick={() => copy("標題", title)}>複製標題</Button>
            <Button disabled={!view.editable.timeline || mainEnd(view) <= 0} onClick={putOnFilm}>放到片頭</Button>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs text-slate-400">簡介和 Hashtag（可以直接改）</span>
            <textarea value={draft.body} onChange={(event) => change({ body: event.target.value })} rows={8} aria-label="簡介和 Hashtag" className={TEXT_BOX.replace("bg-slate-900", "bg-slate-800")} />
          </label>
          <Button className="w-full" disabled={!draft.body.trim()} onClick={() => copy("簡介和 Hashtag", draft.body)}>複製簡介和 Hashtag</Button>
          <p className="text-amber-200">AI 沒看過影片，只看字幕和你寫的說明：人名、地點、價錢、日期自己確認過再發。</p>
          {usage.used && usage.limits ? <p className="text-xs text-slate-400">AI 次數：{usageText(usage.used, usage.limits)}</p> : null}
        </div>
      ) : null}
      <AiServiceSettings settings={settings} onSaved={setSettings} />
      <AiPrivacy sent="字幕文字和你在上面寫的說明">
        <p>寫好的草稿只留在這支手機上，而且只留最近一支影片的。</p>
      </AiPrivacy>
    </Section>
  );
}

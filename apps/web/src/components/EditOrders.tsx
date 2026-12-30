import { useEffect, useMemo, useRef, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { MAX_SENTENCE_CHARS, type Order } from "@cut/director-protocol";
import { buildView, type JsonObject, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { adopt } from "../state/adopt";
import { shortHistory } from "../state/session";
import { savedStyles } from "../state/storage";
import { loadServiceSettings, usageText, type PartProgress, type ServiceSettings } from "../media/aiService";
import { filmFacts, orderProblem, runOrders } from "../media/orderRun";
import { hear, ORDER_EXAMPLES, orderText } from "../media/orders";
import { askOrders, type OrdersAnswer } from "../media/ordersService";
import { mainEnd } from "../media/plan";
import { shortStyleOf, type ShortPrefs } from "../media/shortPrefs";
import { orderTools } from "../media/shortTools";
import { holdScreen } from "../lib/wakeLock";
import { AiError, aiErrorText, aiNotReady, AiPrivacy, AiProgress, AiServiceSettings } from "./AiService";
import { ScanProgress, useScan } from "./Scan";
import { Button, Choice, Help, Section } from "./ui";

const EXAMPLES: ReadonlyArray<{ value: string; label: string }> = [{ value: "", label: "看看可以怎麼說…" }, ...ORDER_EXAMPLES.map((text) => ({ value: text, label: text }))];
const keyOf = (order: Order) => JSON.stringify(order);

type Asking = { kind: "idle" } | { kind: "running"; progress: PartProgress | null } | { kind: "error"; message: string };

/** 剛做完的。left：做完時框裡剩下的字，之後又打字就收起來，不會和下一句要做的混在一起。 */
interface Made {
  doc: JsonObject;
  left: string;
  done: readonly string[];
  notes: readonly string[];
  short: boolean;
}

interface EditOrdersProps {
  controller: SessionController;
  view: ProjectView;
  /** 剪短影音的選項：和「一鍵剪成短影音」同一份，兩邊「換一版」才會剪出同一種東西。 */
  prefs: ShortPrefs;
  onPrefs: (prefs: ShortPrefs) => void;
  /** 做好了（結果的元素）；收掉是 null。 */
  onReview: (result: HTMLElement | null) => void;
  /** 開頭變了、影片變短了：從頭看。 */
  onDone: (seconds: number) => void;
}

/** 打字或講話說想怎麼改：先列出聽到要做哪幾件事，使用者勾好、按了才做。 */
export function EditOrders({ controller, view, prefs, onPrefs, onReview, onDone }: EditOrdersProps) {
  const session = controller.session!;
  const doc = session.history.present;
  const { scan, cancel, percent } = useScan(controller, view);
  const [sentence, setSentence] = useState("");
  /** 聽到了、但使用者不要做的。 */
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [settings, setSettings] = useState<ServiceSettings>(() => loadServiceSettings());
  const [asking, setAsking] = useState<Asking>({ kind: "idle" });
  /** AI 聽懂的。key 是問的那句話和當時的影片：影片又改過的話，它說的第幾段、第幾秒就不準了。 */
  const [answer, setAnswer] = useState<(OrdersAnswer & { key: string }) | null>(null);
  const [stage, setStage] = useState("");
  const [made, setMade] = useState<Made | null>(null);
  const mine = useLiveQuery(savedStyles, [], []);
  const question = useRef<AbortController | null>(null);
  // 離開時間軸分頁就不等了。
  useEffect(() => () => question.current?.abort(), []);

  const history = useMemo(() => shortHistory(session), [session]);
  const now = useRef(session);
  now.current = session;
  const film = useMemo(() => filmFacts(view), [view]);
  const heard = useMemo(() => hear(sentence, film), [sentence, film]);
  const said = sentence.trim();
  const key = JSON.stringify([said, film]);
  const ai = answer?.key === key ? answer : null;
  const orders = ai?.orders ?? heard.orders;
  const unknown = ai ? [] : heard.unknown;
  const talk = ai ? [] : heard.talk;
  const hints = [...heard.hints, ...(ai?.cannot ? [ai.cannot] : [])];
  const wanted = orders.filter((order) => !off.has(keyOf(order)));
  const problems = new Map(orders.map((order) => [order, orderProblem(order, wanted, { view, history })]));
  const chosen = wanted.filter((order) => !problems.get(order));

  const shown = made && made.doc === doc && made.left === said ? made : null;
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shown) return;
    onReview(result.current);
    return () => onReview(null);
  }, [shown, onReview]);

  const editable = view.editable.timeline && view.editable.captions;
  const notReady = aiNotReady(settings);
  const busy = percent !== null || asking.kind === "running";

  const write = (text: string) => {
    setSentence(text);
    setAsking({ kind: "idle" });
  };
  const toggle = (order: Order) => setOff((before) => {
    const next = new Set(before);
    if (!next.delete(keyOf(order))) next.add(keyOf(order));
    return next;
  });

  const ask = async () => {
    const stop = new AbortController();
    question.current = stop;
    setAsking({ kind: "running", progress: null });
    const release = holdScreen();
    try {
      const reply = await askOrders(settings, said, film, { signal: stop.signal, onProgress: (progress) => setAsking({ kind: "running", progress }) });
      setAnswer({ ...reply, key });
      setAsking({ kind: "idle" });
    } catch (error) {
      setAsking(stop.signal.aborted ? { kind: "idle" } : { kind: "error", message: aiErrorText(error, "請 AI 看的時候出錯") });
    } finally {
      release();
    }
  };

  const run = () => {
    const started = doc;
    void scan({
      kind: "footage", what: "照你說的剪", amount: `${film.clips} 段`,
      work: ({ media, signal, onProgress }) => runOrders(started, chosen, { history, prefs, styleOf: (id) => shortStyleOf(id, mine) }, orderTools({
        media, signal, settings,
        onStage: (text, step) => {
          setStage(text);
          onProgress(step);
        },
      })),
      use: async ({ doc: finished, short, done, notes }) => {
        const latest = now.current;
        // 一件都沒做成：專案不動，說明留在畫面上，字也留著讓使用者改。
        const put = done.length ? await adopt(controller, latest, started, { label: "照你說的改", doc: finished, short: short !== null }) : { doc: latest.history.present, notes: [] };
        if (!put) return;
        setMade({ doc: put.doc, left: done.length ? "" : said, done, notes: [...notes, ...put.notes], short: short !== null });
        if (!done.length) return;
        write("");
        setOff(new Set());
        if (short) onPrefs(short.prefs);
        const seconds = mainEnd(buildView(put.doc));
        if (Math.abs(seconds - film.seconds) > 0.5 || chosen.some((order) => order.do === "title")) onDone(seconds);
      },
    });
  };

  return (
    <Section title="用說的剪（打字、語音輸入都可以）" testId="edit-orders" busy={percent !== null}>
      <p>說你想怎麼改，一次可以說好幾件。想用講的，按鍵盤上的麥克風。</p>
      <textarea
        value={sentence}
        onChange={(event) => write(event.target.value)}
        disabled={busy}
        rows={3}
        maxLength={MAX_SENTENCE_CHARS}
        placeholder="例如：剪成 60 秒，做成電影風格，最後加上「謝謝觀看」"
        aria-label="想怎麼改"
        className="block w-full rounded-xl bg-slate-800 px-3 py-2 text-base leading-relaxed text-slate-100 placeholder:text-slate-500 disabled:opacity-60"
      />
      <Choice label="不知道怎麼說？挑一句來改" value="" disabled={busy} options={EXAMPLES} onChange={(text) => write(said ? `${said}，${text}` : text)} />

      {orders.length ? (
        <div data-testid="edit-orders-list">
          <p className="text-xs text-slate-400">{ai ? "AI 聽懂的是這些" : "聽到你要這些"}（不要的取消勾選）</p>
          <ul className="divide-y divide-slate-800" aria-label="會做這些事">
            {orders.map((order) => {
              const why = problems.get(order);
              return (
                <li key={keyOf(order)}>
                  <label className="flex min-h-11 items-start gap-3 py-2.5">
                    <input type="checkbox" className="h-5 w-5 shrink-0 accent-amber-400" checked={chosen.includes(order)} disabled={busy || Boolean(why)} onChange={() => toggle(order)} />
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      <span className={`block ${why ? "text-slate-400" : "text-slate-100"}`}>{orderText(order)}</span>
                      {why ? <span className="block text-amber-200">{why}</span> : null}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {hints.length ? <ul className="list-disc space-y-1 pl-5" data-testid="edit-orders-hints">{hints.map((hint) => <li key={hint}>{hint}</li>)}</ul> : null}
      {unknown.length ? (
        // 別的都聽懂了，剩下的不一定是要求：說沒照做就好，不要像出錯。
        <p className={orders.length ? "" : "text-amber-200"} data-testid="edit-orders-unknown">
          {orders.length ? "沒照做" : "聽不懂"}{unknown.map((text) => `「${text}」`).join("、")}：{orders.length ? "要改的話換個說法再說一次。" : "換個說法，或挑上面的例子來改。"}{notReady ? "也可以設定免費的 AI 服務，請 AI 來看。" : ""}
        </p>
      ) : null}
      {said && !ai && !orders.length && !hints.length && !unknown.length ? <p data-testid="edit-orders-nothing">聽到了，這句沒有要改什麼。</p>
        // 聽錯的話使用者才看得出來：以為自己說了要改，這裡卻當成聊天。
        : talk.length ? <p className="text-xs text-slate-400" data-testid="edit-orders-talk">聽起來只是在說明，沒有要改什麼：{talk.map((text) => `「${text}」`).join("、")}</p> : null}
      {asking.kind === "error" ? <AiError message={asking.message} testId="edit-orders-error" /> : null}
      {ai?.used && ai.limits ? <p className="text-xs text-slate-400">AI 次數：{usageText(ai.used, ai.limits)}</p> : null}

      {percent !== null ? <ScanProgress label={`${stage || "準備中"} ${percent}%`} name="照你說的剪的進度" percent={percent} testId="edit-orders-progress" onCancel={cancel} />
        : asking.kind === "running" ? <AiProgress progress={asking.progress} doing="請 AI 看這句話" label="請 AI 看的進度" testId="edit-orders-asking" onCancel={() => question.current?.abort()} />
          : said ? (
            <div className="space-y-2">
              {!editable ? <p className="text-amber-200">⛔ {view.editable.reasons[0] ?? "這個專案只能檢視。"}</p> : null}
              {orders.length ? <Button tone="primary" className="w-full" disabled={!editable || !chosen.length} onClick={run}>{chosen.length ? `照做（${chosen.length} 件，可復原）` : "沒有勾選、或現在都做不到"}</Button> : null}
              {!ai && !notReady ? <Button className="w-full" onClick={() => void ask()}>{unknown.length || !orders.length ? "請 AI 來看這句話" : "不是這個意思？請 AI 來看"}</Button> : null}
            </div>
          ) : null}

      {shown ? (
        <div ref={result} className="space-y-2 rounded-xl bg-slate-900/70 p-3" role="status" data-testid="edit-orders-result">
          {shown.done.length ? (
            <>
              <p className="text-slate-100">做好了：</p>
              <ul className="list-disc space-y-1 pl-5 text-slate-100" data-testid="edit-orders-done">{shown.done.map((text) => <li key={text}>{text}</li>)}</ul>
            </>
          ) : <p className="text-slate-100">都沒有做成，影片沒有變。</p>}
          {shown.notes.length ? <ul className="list-disc space-y-1 pl-5 text-amber-200" data-testid="edit-orders-notes">{shown.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
          {shown.done.length ? <p>{shown.short ? "它看不懂劇情，請按播放從頭看一遍；不滿意就說「換一版」。" : ""}不對的話按上方的「復原」，按一次就全部回來。</p> : null}
        </div>
      ) : null}
      {(unknown.length && notReady) || asking.kind === "error" ? <AiServiceSettings settings={settings} onSaved={setSettings} /> : null}
      <Help summary="它聽得懂哪些？">
        <p>聽得懂剪多長、刪哪一段、拍壞的、空白、比例、風格、濾鏡、轉場、速度、把臉遮起來、標題、字幕（重點字放大）、換哪種音樂、大小聲、變聲這類說法，在手機上就能判斷，不用上網（換成還沒用過的內建配樂才要下載）。它會先列出要做什麼，按了才做。</p>
        <p>用講的沒有標點也可以；聽錯的話，在兩件事中間加個逗號就好。沒聽懂的會寫「沒照做」，聽起來只是在說明的也會列出來，不會偷偷跳過。</p>
        <p>「第 3 段」是時間軸上從左邊數的第 3 段，「整支 › 順序」也看得到。只改一段時，直接點那一段改最快。</p>
        <p>它看不懂畫面在演什麼、是誰，所以「留下有小孩笑的地方」做不到。</p>
      </Help>
      {!notReady ? <AiPrivacy sent="你打的這句話，和影片多長、有幾段、有沒有字幕和音樂" /> : null}
    </Section>
  );
}

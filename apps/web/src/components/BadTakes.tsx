import { useEffect, useMemo, useRef, useState } from "react";
import { formatClock, type JsonObject, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { BAD_TEXT, badParts, planBadTakes, surelyBad, type BadPart } from "../media/badTakes";
import { watchForBadTakes } from "../media/badTakesScan";
import { cutTargets, SKIP_TEXT, type TimeRange } from "../media/silence";
import { formatLength } from "../lib/format";
import { toast } from "../lib/toast";
import { ScanProgress, useScan } from "./Scan";
import { Button, Help, Section } from "./ui";

/** doc：看的時候的專案。之後又改過，位置就對不上了，要重新找。 */
interface Found {
  doc: JsonObject;
  parts: BadPart[];
  /** 看了幾段；沒看的幾段和原因。 */
  watched: number;
  missed: string[];
}

const keyOf = (part: BadPart) => `${part.clipId}/${part.from}/${part.reasons.join()}`;

interface BadTakesProps {
  controller: SessionController;
  view: ProjectView;
  /** 在時間軸上用紅色標出來。 */
  onPreview: (ranges: TimeRange[] | null) => void;
  /** 列出找到的東西了（清單的元素）；收掉是 null。 */
  onReview: (list: HTMLElement | null) => void;
  /** 播放頭移到這裡，讓使用者親眼看。 */
  onShow: (time: number) => void;
}

/** 找出拍壞的畫面（太暗、晃、模糊、重複），列出來讓使用者勾，一次剪掉。 */
export function BadTakes({ controller, view, onPreview, onReview, onShow }: BadTakesProps) {
  const { media, latest, scan, cancel, percent } = useScan(controller, view);
  const doc = controller.session!.history.present;
  const [found, setFound] = useState<Found | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const current = found?.doc === doc ? found : null;
  const plan = useMemo(() => (current ? planBadTakes(view, current.parts.filter((part) => chosen.has(keyOf(part)))) : null), [current, view, chosen]);
  const editable = view.editable.timeline && view.editable.captions;
  const names = useMemo(() => new Map(cutTargets(view).map(({ clip }, index) => [clip.id, { clip, label: `第 ${index + 1} 段 ${view.assetById.get(clip.assetId)?.name ?? ""}`.trim(), short: `第 ${index + 1} 段` }])), [view]);

  useEffect(() => {
    onPreview(plan?.ranges.length ? plan.ranges : null);
  }, [plan, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);
  const listing = Boolean(current?.parts.length);
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!listing) return;
    onReview(result.current);
    return () => onReview(null);
  }, [listing, onReview]);

  const start = () => {
    setFound(null);
    const targets = cutTargets(view).filter(({ clip }) => !clip.hidden);
    const open = targets.filter(({ clip, skip }) => !skip && media.has(clip.assetId));
    const analyzed = doc;
    void scan({
      kind: "footage", what: "找拍壞的畫面", amount: `${open.length} 段`,
      work: ({ media: library, signal, onProgress }) => watchForBadTakes(open.map(({ clip }) => clip), library, { signal, onProgress }),
      use: (findings) => {
        const seen = open.filter(({ clip }) => findings.footage.has(clip.id) || findings.photos.has(clip.id));
        const parts = badParts(latest.current.view, seen.map(({ clip }) => clip), findings);
        const missed = new Map<string, number>();
        for (const { clip, skip } of targets) {
          if (seen.some((item) => item.clip === clip)) continue;
          const why = skip ? SKIP_TEXT[skip] : media.has(clip.assetId) ? "這支手機解不開它的畫面" : "影片還沒連結";
          missed.set(why, (missed.get(why) ?? 0) + 1);
        }
        setFound({ doc: analyzed, parts, watched: seen.length, missed: [...missed].map(([why, count]) => `${count} 段沒看：${why}`) });
        setChosen(new Set(parts.filter(surelyBad).map(keyOf)));
      },
    });
  };

  const toggle = (key: string) => setChosen((before) => {
    const next = new Set(before);
    if (!next.delete(key)) next.add(key);
    return next;
  });

  const apply = () => {
    if (!plan?.command || !controller.edit(plan.command)) return;
    setFound(null);
    toast(`已剪掉 ${plan.ranges.length} 處，共 ${formatLength(plan.seconds)}。不滿意可以按上方的「復原」。`, "success");
  };

  return (
    <Section title="找出拍壞的畫面" testId="bad-takes" busy={percent !== null}>
      <p>看過主畫面的每一段，把太暗、晃得很厲害、模糊、拍重複的列出來。要不要剪由你決定。</p>
      {percent !== null ? <ScanProgress label={`一格一格看影片 ${percent}%`} name="找拍壞畫面的進度" percent={percent} testId="bad-takes-progress" onCancel={cancel} /> : current && plan ? (
        <div ref={result} className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid="bad-takes-result">
          <p className="text-slate-100">{current.parts.length ? `看了 ${current.watched} 段，找到 ${current.parts.length} 處。勾選的地方在時間軸上是紅色的。` : `看了 ${current.watched} 段，沒有找到拍壞的畫面。`}</p>
          {current.parts.length ? (
            <ul className="divide-y divide-slate-800" aria-label="拍壞的畫面">
              {current.parts.map((part) => {
                const { clip, label } = names.get(part.clipId)!;
                const why = part.like ? `和${names.get(part.like)?.short ?? "另一段"}幾乎一樣` : part.reasons.map((reason) => BAD_TEXT[reason]).join("、");
                const where = part.whole ? `整段（${formatLength(clip.duration)}）` : `${formatClock(clip.start + part.from)} 起 ${formatLength(part.to - part.from)}`;
                return (
                  <li key={keyOf(part)} className="flex items-center gap-2">
                    <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-start gap-3 py-2">
                      <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-amber-400" checked={chosen.has(keyOf(part))} onChange={() => toggle(keyOf(part))} aria-label={`剪掉${label}：${why}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-slate-100">{why}</span>
                        <span className="block text-xs text-slate-400 [overflow-wrap:anywhere]">{label}・{where}{part.spoken ? "・這裡有字幕（有人在講話）" : ""}</span>
                      </span>
                    </label>
                    {/* 移到中間：剛開始、快結束的那一格不一定看得出來。晃動要播放才看得出來，從開頭開始。 */}
                    <Button aria-label={`看${label}：${why}`} onClick={() => onShow(clip.start + (part.reasons.includes("shaky") ? part.from : (part.from + part.to) / 2))}>看</Button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {current.missed.length ? <ul className="list-disc space-y-1 pl-5 text-amber-200" data-testid="bad-takes-missed">{current.missed.map((text) => <li key={text}>{text}</li>)}</ul> : null}
          {plan.nothingLeft ? <p className="text-amber-200">全部剪掉就沒有影片了：至少留一段。</p> : null}
          {!editable ? <p className="text-amber-200">⛔ {view.editable.reasons[0] ?? "這個專案只能檢視。"}</p> : null}
          {current.parts.length ? <Button tone="primary" className="w-full" disabled={!plan.command || !editable} onClick={apply}>{plan.ranges.length ? `剪掉勾選的 ${plan.ranges.length} 處，共 ${formatLength(plan.seconds)}（可復原）` : "先勾選要剪掉的"}</Button> : null}
          <Button tone="ghost" className="w-full" onClick={() => setFound(null)}>{current.parts.length ? "不剪了" : "好"}</Button>
        </div>
      ) : (
        <>
          {found ? <p className="text-amber-200">專案剛剛改過，剛才找到的位置對不上了，請重新找一次（看過的影片不用重看）。</p> : null}
          <Button tone="primary" className="w-full" disabled={!editable} onClick={start}>幫我找</Button>
        </>
      )}
      <Help summary="怎麼判斷拍壞了？">
        <p>太暗：畫面最亮的地方也幾乎是黑的（手機放在口袋裡、鏡頭被蓋住）。有燈光的夜景不算。</p>
        <p>晃得很厲害：一秒裡大幅度來回晃，例如剛拿起、放下手機的時候。平常走路的手震不列，用「整支 › 防手震」就會穩；故意快速轉一次鏡頭也不算。</p>
        <p>模糊：連最清楚的地方都是糊的。背景模糊、主角清楚的不算。</p>
        <p>拍重複：兩段畫面幾乎一樣，留比較清楚、比較長的那一段。同一個位置拍好幾次、內容卻不一樣的也會列出來，所以一開始不會先勾。</p>
        <p>不到 0.6 秒的不列。只在這支手機上看、不會上傳；影片越長等越久，看過的會記著。</p>
      </Help>
    </Section>
  );
}

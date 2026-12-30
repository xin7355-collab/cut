import { useEffect, useMemo, useRef, useState } from "react";
import type { JsonObject, ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { useDraft } from "../state/useDraft";
import type { SoundMode } from "../media/exportAudio";
import { problemsOf, repair, type Fix, type Problem, type ToolPlace } from "../media/preflight";
import type { Inspection } from "../media/preflightScan";
import { cutTargets, SKIP_TEXT } from "../media/silence";
import { measureText } from "../media/titles";
import { toast } from "../lib/toast";
import { ScanProgress, useScan } from "./Scan";
import { Button, Help } from "./ui";

/** 上一次仔細檢查的結果。按「看」會切到時間軸、這一頁整個拆掉：放在外面，回來才還在。只留最近一次的。 */
interface Checked {
  sessionKey: string;
  doc: JsonObject;
  inspection: Inspection;
  /** 沒看到、沒聽到的，和原因。 */
  missed: string[];
}
let kept: Checked | null = null;

interface ExportCheckProps {
  controller: SessionController;
  view: ProjectView;
  sound: SoundMode;
  onSound: (mode: SoundMode) => void;
  /** 到時間軸的這一秒親眼看。 */
  onShow: (time: number) => void;
  /** 到時間軸的這個工具。 */
  onTool: (tool: ToolPlace) => void;
}

/** 輸出前先檢查：上傳之後才發現會很後悔的先找出來，按一下就修好。 */
export function ExportCheck({ controller, view, sound, onSound, onShow, onTool }: ExportCheckProps) {
  const { media, scan, cancel, percent } = useScan(controller, view);
  const make = useDraft(controller);
  const session = controller.session!;
  const doc = session.history.present;
  const [checked, setChecked] = useState(() => (kept?.sessionKey === session.key ? kept : null));
  const current = checked?.doc === doc ? checked : null;
  const problems = useMemo(() => problemsOf(view, doc, measureText, sound, current?.inspection ?? null), [view, doc, sound, current]);
  const editable = view.editable.timeline && view.editable.captions;
  const heading = useRef<HTMLHeadingElement>(null);

  const start = () => {
    const targets = cutTargets(view).filter(({ clip }) => !clip.hidden);
    const open = targets.filter(({ clip, skip }) => !skip && media.has(clip.assetId)).map(({ clip }) => clip);
    void scan({
      kind: "footage", what: "檢查影片", amount: `${open.length} 段`,
      work: async ({ media: library, signal, onProgress }) => (await import("../media/preflightScan")).inspect(doc, view, open, library, { signal, onProgress }, checked?.inspection ?? null),
      use: (inspection) => {
        const missed = new Map<string, number>();
        for (const { clip, skip } of targets) {
          if (inspection.clips.some(({ id }) => id === clip.id)) continue;
          const why = skip ? SKIP_TEXT[skip] : inspection.media.has(clip.assetId) ? "這支手機解不開它的畫面" : "影片還沒連結";
          missed.set(why, (missed.get(why) ?? 0) + 1);
        }
        kept = { sessionKey: session.key, doc, inspection, missed: [...[...missed].map(([why, count]) => `${count} 段的畫面沒看：${why}。`), ...inspection.notes] };
        setChecked(kept);
      },
    });
  };

  // 修好之後位置都變了，剛才看到的對不上：自動再看一次有沒有漏掉的（看過的影片不用重看）。
  const again = useRef(false);
  useEffect(() => {
    if (!again.current) return;
    again.current = false;
    start();
  }, [doc]);

  const fix = async (chosen: readonly Fix[]) => {
    const edits = chosen.filter(({ how }) => how !== "sound" && how !== "go");
    if (edits.length) {
      again.current = Boolean(current);
      const done = await make("修好輸出前檢查找到的問題", (draft) => repair(draft, edits));
      if (!done) {
        again.current = false;
        return;
      }
    }
    const mode = chosen.find((item) => item.how === "sound");
    if (mode?.how === "sound") onSound(mode.mode);
    toast(`${chosen.length > 1 ? `${chosen.length} 個都修好了` : "修好了"}${edits.length ? "。不滿意可以按上方的「復原」。" : "：「聲音」換好了。"}`, "success");
    heading.current?.focus();
  };

  const summary = () => {
    if (problems.length) return `找到 ${problems.length} 個要注意的地方。`;
    if (current) return "✅ 看過、聽過一遍，沒有找到問題。";
    if (checked) return "專案改過了，再檢查一次比較保險（看過的影片不用重看）。";
    return `馬上看得出來的都沒問題。${media.size ? "再按一下，把整支看過、聽過一遍。" : "影片連結好之後，可以再把整支看過、聽過一遍。"}`;
  };
  const easy = problems.flatMap(({ fix: how, sure }) => (how && sure && how.how !== "go" ? [how] : []));
  const row = ({ id, title, why, at, fix: how }: Problem) => (
    <li key={id} className="space-y-2 py-3 first:pt-1 last:pb-1">
      <p className="text-slate-100 [overflow-wrap:anywhere]">{title}</p>
      <p className="text-xs leading-relaxed text-slate-400">{why}</p>
      {at !== null || how ? (
        <div className="flex gap-2">
          {at !== null ? <Button className="bg-slate-700" aria-label={`看：${title}`} onClick={() => onShow(at)}>看</Button> : null}
          {how ? (
            <Button className="flex-1 bg-slate-700" aria-label={`${how.label}：${title}`} disabled={!editable && how.how !== "sound"} onClick={() => (how.how === "go" ? onTool(how.tool) : void fix([how]))}>{how.label}</Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );

  return (
    <section className="space-y-3 rounded-xl bg-slate-800/50 p-3 text-sm text-slate-300" aria-labelledby="export-check-title" data-testid="export-check">
      <h3 ref={heading} tabIndex={-1} id="export-check-title" className="text-base font-semibold text-slate-100">輸出前先檢查</h3>
      {percent !== null ? <ScanProgress label={`看一遍、聽一遍 ${percent}%`} name="檢查的進度" percent={percent} testId="export-check-progress" stay="匯出" onCancel={cancel} /> : (
        <>
          <p data-testid="export-check-summary">{summary()}</p>
          {problems.length ? <ul className="divide-y divide-slate-700/60 rounded-xl bg-slate-900/70 px-3 py-1" aria-label="要注意的地方">{problems.map(row)}</ul> : null}
          {current?.missed.length ? <ul className="list-disc space-y-1 pl-5 text-amber-200" data-testid="export-check-missed">{current.missed.map((text) => <li key={text}>{text}</li>)}</ul> : null}
          {!editable && problems.length ? <p className="text-amber-200">⛔ {view.editable.reasons[0] ?? "這個專案只能檢視。"}</p> : null}
          {easy.length > 1 && editable ? <Button tone="primary" className="w-full" onClick={() => void fix(easy)}>{`幫我修好 ${easy.length} 個（可復原）`}</Button> : null}
          {current ? null : <Button className="w-full bg-slate-700" disabled={!media.size} onClick={start}>{checked ? "再檢查一次" : "仔細檢查：看一遍、聽一遍"}</Button>}
        </>
      )}
      <Help summary="檢查哪些？">
        <p>沒有畫面：片段中間空著，或影片播完了音樂、旁白還沒完，輸出會是一片黑。上面放了字卡、圖片的，當成故意的。</p>
        <p>被 App 的按鈕擋住：直的影片，字幕、字卡太靠上或太靠下，會被 Reels、Shorts、TikTok 的標題和按鈕蓋住。各家的位置不一樣、也常改，這裡用的是大概的範圍（上面一成、下面不到兩成）；貼圖、圖片和左右兩邊不看。</p>
        <p>停太久：同一張照片超過 6 秒（有字幕、字卡在換的話 10 秒）。</p>
        <p>按「仔細檢查」才看、才聽的：幾乎全黑、兩段幾乎一樣、12 秒以上什麼都沒動、連續 3 秒沒有聲音、太小聲、音樂蓋過旁白或有字幕的講話。</p>
        <p>晃動、模糊不在這裡：「時間軸 › 自動 › 找出拍壞的畫面」會一段一段列出來。</p>
        <p>只在這支手機上看、聽，不會上傳。不一定每個都抓得到，發佈前還是自己看一遍。</p>
      </Help>
    </section>
  );
}

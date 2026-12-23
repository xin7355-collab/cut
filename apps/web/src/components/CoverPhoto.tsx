import { useEffect, useMemo, useState } from "react";
import { formatClock, safeFileStem, type JsonObject, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { suggestCovers, type CoverIdea } from "../media/coverPick";
import { buildRenderPlan, segmentIndexAt } from "../media/plan";
import { shareFiles } from "../lib/share";
import { toast } from "../lib/toast";
import { ScanProgress, useScan } from "./Scan";
import { Button, Choice, Help, Section } from "./ui";

type Status = { kind: "idle" } | { kind: "working" } | { kind: "done"; file: File; url: string; time: number; notes: string[] };

const CAPTIONS = [{ value: "off", label: "不要字幕" }, { value: "on", label: "連字幕一起" }] as const;

interface CoverPhotoProps {
  controller: SessionController;
  view: ProjectView;
  playhead: number;
  setPlayhead: (time: number) => void;
}

/** 把播放頭這一格存成照片：影片封面、縮圖。先做好再按分享，因為 Safari 只准在點擊當下打開分享選單。 */
export function CoverPhoto({ controller, view, playhead, setPlayhead }: CoverPhotoProps) {
  const doc = controller.session!.history.present;
  const { media, scan, cancel, percent } = useScan(controller, view);
  const plan = useMemo(() => buildRenderPlan(doc, view, new Set(media.keys())), [doc, view, media]);
  /** 挑出來的幾張，和那時候的專案：之後改過的話，那幾張就不是現在的樣子了。 */
  const [found, setFound] = useState<{ doc: JsonObject; ideas: CoverIdea[] } | null>(null);
  const ideas = found?.doc === doc ? found.ideas : null;
  const [captions, setCaptions] = useState<"on" | "off">("off");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const url = status.kind === "done" ? status.url : null;
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);

  const segment = plan.video[segmentIndexAt(plan.video, playhead)];
  const ready = segment !== undefined && media.has(segment.assetId);

  const suggest = () => {
    setFound(null);
    void scan({
      kind: "footage", what: "挑封面", amount: `${plan.video.length} 段`,
      work: ({ media: library, signal, onProgress }) => suggestCovers({ plan, media: library, signal, onProgress }),
      use: (next) => {
        if (next.length) setFound({ doc, ideas: next });
        else toast("挑不出來：這支手機解不開影片的畫面。可以自己把播放頭移到想要的地方。", "error");
      },
    });
  };

  const make = async () => {
    setStatus({ kind: "working" });
    try {
      const { renderCover } = await import("../media/cover");
      const { file, notes } = await renderCover({ plan, media, time: playhead, captions: captions === "on", fileName: `${safeFileStem(view.name)}-封面.jpg` });
      setStatus({ kind: "done", file, url: URL.createObjectURL(file), time: playhead, notes });
    } catch (error) {
      setStatus({ kind: "idle" });
      toast(`做不出封面：${error instanceof Error ? error.message : String(error)}。`, "error");
    }
  };

  const share = (file: File) => {
    void shareFiles([file]).then((outcome) => {
      if (outcome === "shared") toast("已交給分享選單：選「儲存影像」就會存進相簿。", "success");
      else if (outcome === "downloaded") toast(`已下載「${file.name}」。`, "success");
    });
  };

  return (
    <Section title="封面照片（把這一格存成照片）" testId="cover-photo" busy={status.kind === "working" || percent !== null}>
      <p>把播放頭移到想要的畫面，做成一張照片當封面。不知道選哪一格，可以先請它挑幾張。</p>
      {percent !== null ? <ScanProgress label={`看看哪幾格適合 ${percent}%`} name="挑封面的進度" percent={percent} testId="cover-progress" onCancel={cancel} /> : (
        <Button className="w-full" disabled={!plan.video.some((item) => media.has(item.assetId))} onClick={suggest}>{ideas ? "重新挑" : "幫我挑幾張"}</Button>
      )}
      {ideas ? (
        <div role="group" aria-label="挑出來的畫面" className="grid grid-cols-3 gap-2" data-testid="cover-ideas">
          {ideas.map(({ time, picture }) => (
            <button key={time} type="button" aria-pressed={time === playhead} aria-label={`用 ${formatClock(time)} 的畫面`} onClick={() => setPlayhead(time)} className={`overflow-hidden rounded-lg border-2 bg-black text-xs text-slate-300 ${time === playhead ? "border-amber-400" : "border-transparent"}`}>
              <img src={picture} alt="" className="mx-auto max-h-32" />
              <span className="block py-1">{formatClock(time)}</span>
            </button>
          ))}
        </div>
      ) : null}
      <Choice label="要不要字幕" value={captions} options={CAPTIONS} onChange={setCaptions} />
      <Button className="w-full" disabled={!ready || status.kind === "working"} onClick={() => void make()}>{status.kind === "working" ? "製作中…" : `把 ${formatClock(playhead)} 這一格做成照片`}</Button>
      {!ready ? <p className="text-amber-200">{segment ? "這一段的影片還沒連結：先選擇手機裡的影片。" : "播放頭的位置沒有畫面。"}</p> : null}
      {status.kind === "done" ? (
        <div className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid="cover-result">
          <img src={status.url} alt={`${formatClock(status.time)} 的畫面`} className="mx-auto max-h-[40vh] rounded-lg" />
          {status.notes.map((note) => <p key={note} className="text-amber-200">⚠️ {note}</p>)}
          <Button tone="primary" className="w-full" onClick={() => share(status.file)}>存到相簿／分享</Button>
        </div>
      ) : null}
      <Help summary="怎麼挑的？">
        <p>從整支影片平均看幾十格，挑清楚、亮度剛好、顏色豐富、彼此不像的，最多六張，最好的排前面。它不認得誰是誰，也不懂哪一格比較有意思，最後還是由你決定。</p>
        <p>只在這支手機上看，不會上傳。</p>
      </Help>
    </Section>
  );
}

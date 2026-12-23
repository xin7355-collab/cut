import { useEffect, useMemo, useState } from "react";
import { formatClock, safeFileStem, type JsonObject, type ProjectView } from "@cut/project-adapter";
import { useMedia } from "../media/library";
import { buildRenderPlan, segmentIndexAt } from "../media/plan";
import { shareFile } from "../lib/share";
import { toast } from "../lib/toast";
import { Button, Choice, Section } from "./ui";

type Status = { kind: "idle" } | { kind: "working" } | { kind: "done"; file: File; url: string; time: number; notes: string[] };

const CAPTIONS = [{ value: "off", label: "不要字幕" }, { value: "on", label: "連字幕一起" }] as const;

/** 把播放頭這一格存成照片：影片封面、縮圖。先做好再按分享，因為 Safari 只准在點擊當下打開分享選單。 */
export function CoverPhoto({ sessionKey, view, doc, playhead }: { sessionKey: string; view: ProjectView; doc: JsonObject; playhead: number }) {
  const media = useMedia(sessionKey);
  const plan = useMemo(() => buildRenderPlan(doc, view, new Set(media.keys())), [doc, view, media]);
  const [captions, setCaptions] = useState<"on" | "off">("off");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const url = status.kind === "done" ? status.url : null;
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);

  const segment = plan.video[segmentIndexAt(plan.video, playhead)];
  const ready = segment !== undefined && media.has(segment.assetId);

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
    void shareFile(file).then((outcome) => {
      if (outcome === "shared") toast("已交給分享選單：選「儲存影像」就會存進相簿。", "success");
      else if (outcome === "downloaded") toast(`已下載「${file.name}」。`, "success");
    });
  };

  return (
    <Section title="封面照片（把這一格存成照片）" testId="cover-photo" busy={status.kind === "working"}>
      <p>把播放頭移到想要的畫面，做成一張照片當封面。</p>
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
    </Section>
  );
}

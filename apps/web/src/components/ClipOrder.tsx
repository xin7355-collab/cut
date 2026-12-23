import { useState } from "react";
import { formatClock, type ClipView, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { useMedia } from "../media/library";
import { mainVideoTrack } from "../media/plan";
import { orderByTime, readTakenAt } from "../media/takenAt";
import { toast } from "../lib/toast";
import { Button, Help } from "./ui";

/** 段數再多，每一列都放「移到第幾個」的選單會有上萬個選項：手機會卡。 */
const MAX_SELECT_ROWS = 60;

/** 主畫面軌的片段清單：上下移、直接移到第幾個、照拍攝時間排。用按鈕不用拖曳：手機上拖長清單很容易拖錯。 */
export function ClipOrder({ controller, view, onSelect }: { controller: SessionController; view: ProjectView; onSelect: (clip: ClipView) => void }) {
  const session = controller.session!;
  const media = useMedia(session.key);
  const [busy, setBusy] = useState(false);
  const clips = [...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start);
  const editable = view.editable.timeline && !busy;

  if (clips.length < 2) return <p className="rounded-xl bg-slate-800/50 p-3 text-sm text-slate-300">主畫面只有{clips.length ? "一段" : "空的"}，沒有順序可以換。先到「加入」加影片或照片。</p>;

  const move = (from: number, to: number) => {
    const order = clips.map((clip) => clip.id);
    const [moved] = order.splice(from, 1);
    order.splice(to, 0, moved!);
    controller.edit({ type: "batch", label: `第 ${from + 1} 段移到第 ${to + 1} 個`, commands: [{ type: "reorder_clips", order }] });
  };

  const byTime = async () => {
    setBusy(true);
    try {
      const taken = new Map<string, number | null>();
      const unlinked = new Set<string>();
      for (const clip of clips) {
        if (taken.has(clip.assetId)) continue;
        const linked = media.get(clip.assetId);
        if (!linked) unlinked.add(clip.assetId);
        // 一個一個讀：同時開好幾支大影片，舊 iPhone 記憶體會吃緊。
        taken.set(clip.assetId, linked ? await readTakenAt(linked.file, linked.info.kind) : null);
      }
      const { order, undated } = orderByTime(clips, taken);
      const missing = undated.filter((id) => !unlinked.has(id)).length;
      const notes = [
        missing ? `${missing} 個檔案裡沒有拍攝時間（例如通訊軟體傳來的），排在最後面` : "",
        unlinked.size ? `${unlinked.size} 個還沒連結影片，排在最後面` : "",
      ].filter(Boolean).join("；");
      if (undated.length === taken.size) {
        toast(`沒有一個檔案讀得到拍攝時間，順序沒有動。${unlinked.size ? "先到「專案」選擇影片再試。" : ""}`, "error");
        return;
      }
      if (order.every((id, index) => id === clips[index]!.id)) {
        toast(`已經是照拍攝時間排的了。${notes ? `${notes}。` : ""}`, "info");
        return;
      }
      if (controller.edit({ type: "batch", label: "照拍攝時間排序", commands: [{ type: "reorder_clips", order }] })) {
        toast(`已照拍攝時間由早到晚排好。${notes ? `${notes}。` : ""}`, notes ? "info" : "success");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 text-sm text-slate-300" data-testid="clip-order">
      <Button className="w-full" disabled={!editable} onClick={() => void byTime()}>{busy ? "讀取拍攝時間…" : "依拍攝時間排序（早 → 晚）"}</Button>
      <ol className="divide-y divide-slate-800 overflow-hidden rounded-xl bg-slate-800/40" aria-label="片段順序">
        {clips.map((clip, index) => {
          const asset = view.assetById.get(clip.assetId);
          const name = asset?.name ?? clip.assetId;
          return (
            <li key={clip.id} className="flex items-center gap-1 py-1 pl-2 pr-1">
              {clips.length <= MAX_SELECT_ROWS ? (
                <select value={index} disabled={!editable} onChange={(event) => move(index, Number(event.target.value))} className="min-h-11 w-14 rounded-lg bg-slate-900 px-1 text-center text-[15px]" aria-label={`第 ${index + 1} 段移到第幾個`}>
                  {clips.map((_, place) => <option key={place} value={place}>{place + 1}</option>)}
                </select>
              ) : <span className="w-10 text-center tabular-nums">{index + 1}</span>}
              <button type="button" className="min-h-11 min-w-0 flex-1 px-1 text-left" onClick={() => onSelect(clip)} aria-label={`選第 ${index + 1} 段：${name}`}>
                <span className="block truncate text-slate-100">{asset?.kind === "image" ? "🖼 " : ""}{name}</span>
                <span className="block text-xs text-slate-400 tabular-nums">{formatClock(clip.start)}・{clip.duration.toFixed(1)} 秒</span>
              </button>
              <Button className="min-w-11 px-0" disabled={!editable || index === 0} aria-label={`第 ${index + 1} 段往前移`} onClick={() => move(index, index - 1)}>▲</Button>
              <Button className="min-w-11 px-0" disabled={!editable || index === clips.length - 1} aria-label={`第 ${index + 1} 段往後移`} onClick={() => move(index, index + 1)}>▼</Button>
            </li>
          );
        })}
      </ol>
      <Help summary="換順序時，字幕和音樂會怎樣？">
        <p>字幕、音效跟著它們那一段走；背景音樂不動。轉場留在接點上：第 1 個接點原本是什麼轉場，換完還是那個轉場。</p>
        <p>拍攝時間讀的是影片、照片檔案裡記的時間。通訊軟體傳來、轉過檔的檔案常常沒有，會排在最後面。</p>
      </Help>
    </div>
  );
}

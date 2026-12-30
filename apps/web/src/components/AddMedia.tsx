import { useRef, useState } from "react";
import { formatClock, type ProjectView } from "@cut/project-adapter";
import { useDraft } from "../state/useDraft";
import type { SessionController } from "../state/useSession";
import { PHOTO_SECONDS, planVisual } from "../media/addMedia";
import { describeProblems, readPicked, rememberMedia } from "../media/pickedFiles";
import { mainVideoTrack } from "../media/plan";
import { groupClips } from "../media/sideEdit";
import { toast } from "../lib/toast";
import { FilePickButton } from "./media";
import { Choice } from "./ui";

/**
 * 建好專案後再加影片、照片。選檔 → 一個一個讀 → 一次加進時間軸（一筆可以復原）→ 連結並存一份在手機，
 * 和「用影片建立專案」同一條路，重新整理後一樣不用重選。
 */
export function AddMedia({ controller, view, playhead }: { controller: SessionController; view: ProjectView; playhead: number }) {
  const session = controller.session!;
  const [photoSeconds, setPhotoSeconds] = useState<number>(3);
  const [place, setPlace] = useState<"end" | "playhead">("end");
  /** 幾個排成一段。 */
  const [together, setTogether] = useState<1 | 2 | 3>(1);
  const draft = useDraft(controller);
  const [busy, setBusy] = useState<string | null>(null);
  // 讀檔要幾秒：期間專案可能又被改過，算位置時用最新的。
  const latest = useRef({ view, playhead });
  latest.current = { view, playhead };

  const read = (files: File[], what: string) => {
    setBusy(`準備讀取${what}…`);
    return readPicked(files, (current, total) => setBusy(`讀取${what} ${current}／${total}…`));
  };

  const addVisual = async (files: File[], what: string) => {
    try {
      const { usable, failed } = await read(files, what);
      const { view: current, playhead: head } = latest.current;
      const plan = planVisual(current, usable.map(({ file, info }) => ({ name: file.name, info })), { photoSeconds, at: place === "playhead" ? head : null });
      const problems = [...failed, ...plan.problems];
      if (!plan.command) {
        toast(`沒有可以加的檔案。${describeProblems(problems)}`, "error");
        return;
      }
      const { command } = plan;
      const grouping = together !== 1 && plan.added.length > 1;
      const grouped = grouping ? await draft("加入並排的照片、影片", (now) => {
        now.apply(command);
        const fresh = new Set(plan.added.map(({ assetId }) => assetId));
        return groupClips(now, mainVideoTrack(now.view)!.clips.filter(({ assetId }) => fresh.has(assetId)), together);
      }) : null;
      // 失敗時會顯示原因；沒加成功就不連結、不存副本。
      if (grouping ? !grouped : !controller.edit(command)) return;
      rememberMedia(session.key, plan.added.map(({ assetId, index }) => [assetId, usable[index]!] as const));
      const parts = [plan.videos ? `${plan.videos} 支影片` : "", plan.photos ? `${plan.photos} 張照片` : ""].filter(Boolean).join("、");
      const where = plan.insertedAt === null ? "接在最後面" : `插在 ${formatClock(plan.insertedAt)}，後面的往後移`;
      const sides = grouped ? `，排成 ${grouped.made.groups} 組` : "";
      toast(`已加入 ${parts}${sides}，${where}。${grouped?.made.notes.join("") ?? ""}${describeProblems(problems)}`, problems.length ? "error" : grouped?.made.notes.length ? "info" : "success");
    } catch (error) {
      toast(`加入${what}時出錯：${error instanceof Error ? error.message : String(error)}。請重新整理後再試一次。`, "error");
    } finally {
      setBusy(null);
    }
  };

  const disabled = busy !== null || !view.editable.timeline;

  return (
    <div className="space-y-3 rounded-xl bg-slate-800/50 p-3 text-sm leading-relaxed text-slate-300" data-testid="add-media">
      <p>影片和照片照選的順序加進去；可以接在最後面，也可以插在播放頭的位置（會把那一段切開，後面的往後移）。</p>
      <div className="grid grid-cols-2 gap-2">
        <Choice label="影片、照片加在哪裡" value={place} disabled={disabled} onChange={setPlace} options={[{ value: "end", label: "最後面" }, { value: "playhead", label: `播放頭 ${formatClock(playhead)}` }]} />
        <Choice label="每張照片顯示" value={photoSeconds} disabled={disabled} onChange={setPhotoSeconds} options={PHOTO_SECONDS.map((value) => ({ value, label: `${value} 秒` }))} />
      </div>
      <Choice label="怎麼放" value={together} disabled={disabled} onChange={setTogether} options={[{ value: 1, label: "一個一個放" }, { value: 2, label: "兩個並排（直的照片放進橫的影片）" }, { value: 3, label: "三個並排" }]} />
      <div className="grid grid-cols-2 gap-2">
        <FilePickButton accept="video/*" what="影片" disabled={disabled} onFiles={(files) => addVisual(files, "影片")} testId="add-video-input">＋ 影片</FilePickButton>
        <FilePickButton accept="image/*" what="照片" disabled={disabled} onFiles={(files) => addVisual(files, "照片")} testId="add-photo-input">＋ 照片</FilePickButton>
      </div>
      {busy ? <p className="text-slate-400" role="status">{busy}</p> : null}
      {!view.editable.timeline ? <p className="text-amber-200">⛔ {view.editable.reasons[0] ?? "這個專案只能檢視。"}</p> : null}

      <p className="text-xs text-slate-400">檔案只在這支手機上處理、不會上傳；會存一份在這支手機，重新整理後不用重選。</p>
    </div>
  );
}

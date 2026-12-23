import { useRef, useState } from "react";
import { formatClock, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { MUSIC_VOLUMES, musicSummary, planMusic } from "../media/addMusic";
import { describeProblems, readPicked, rememberMedia } from "../media/pickedFiles";
import { toast } from "../lib/toast";
import { FilePickButton } from "./media";
import { Choice, Help, Section } from "./ui";

/** iPhone 的「檔案」App 有時給不出音樂檔的類型：副檔名也列上，才選得到。 */
export const MUSIC_ACCEPT = "audio/*,.mp3,.m4a,.aac,.wav";

/** 加背景音樂：選檔 → 讀 → 鋪到片尾（一筆可以復原）→ 連結並存一份在手機。 */
export function AddMusic({ controller, view, playhead }: { controller: SessionController; view: ProjectView; playhead: number }) {
  const session = controller.session!;
  const [volume, setVolume] = useState<number>(0.3);
  const [from, setFrom] = useState<"start" | "playhead">("start");
  const [loop, setLoop] = useState<"loop" | "once">("loop");
  const [busy, setBusy] = useState<string | null>(null);
  // 讀檔要幾秒：期間專案可能又被改過，算位置時用最新的。
  const latest = useRef({ view, playhead });
  latest.current = { view, playhead };

  const add = async (files: File[]) => {
    setBusy("讀取音樂…");
    try {
      const { usable, failed } = await readPicked(files.slice(0, 1), () => setBusy("讀取音樂…"));
      const picked = usable[0];
      if (!picked) {
        toast(`讀不到這個音樂檔。${describeProblems(failed)}`, "error");
        return;
      }
      const { view: current, playhead: head } = latest.current;
      const plan = planMusic(current, { name: picked.file.name, info: picked.info }, { start: from === "playhead" ? head : 0, volume, loop: loop === "loop" });
      if (!plan.ok) {
        toast(plan.error, "error");
        return;
      }
      // 失敗時 controller 會顯示原因；沒加成功就不連結、不存副本。
      if (!controller.edit(plan.command)) return;
      rememberMedia(session.key, [[plan.assetId, picked]]);
      toast(`${musicSummary(plan, volume)}要調大小聲：點時間軸上的綠色片段。`, "success");
    } catch (error) {
      toast(`加入音樂時出錯：${error instanceof Error ? error.message : String(error)}。請重新整理後再試一次。`, "error");
    } finally {
      setBusy(null);
    }
  };

  const disabled = busy !== null || !view.editable.timeline;
  return (
    <Section title="背景音樂" testId="add-music" busy={busy !== null}>
      <div className="grid grid-cols-2 gap-2">
        <Choice label="從哪裡開始" value={from} disabled={disabled} onChange={setFrom} options={[{ value: "start", label: "影片開頭" }, { value: "playhead", label: `播放頭 ${formatClock(playhead)}` }]} />
        <Choice label="音樂音量" value={volume} disabled={disabled} onChange={setVolume} options={MUSIC_VOLUMES} />
      </div>
      <Choice label="音樂比影片短的時候" value={loop} disabled={disabled} onChange={setLoop} options={[{ value: "loop", label: "從頭再放，一路接到片尾" }, { value: "once", label: "放完就停" }]} />
      <FilePickButton accept={MUSIC_ACCEPT} what="音樂檔" multiple={false} disabled={disabled} onFiles={add} testId="add-music-input" className="w-full">＋ 選音樂檔</FilePickButton>
      {busy ? <p className="text-slate-400" role="status">{busy}</p> : null}
      <Help summary="音樂檔從哪裡來？會放多長？">
        <p>音樂要先存在「檔案」App（例如從電腦傳過來的 MP3、M4A）。Apple Music 下載的歌有版權保護，網頁讀不到。</p>
        <p>選「一路接到片尾」時，影片之後剪短、加長、換順序，音樂都會自動跟著改到剛好；接的地方會交叉淡入淡出。</p>
        <p>有人講話時，輸出的影片會自動把音樂壓低（這裡的預覽聽不出來）。</p>
      </Help>
    </Section>
  );
}

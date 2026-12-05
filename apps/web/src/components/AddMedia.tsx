import { useRef, useState } from "react";
import type { ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { MUSIC_VOLUMES, PHOTO_SECONDS, planAppend, planMusic, type Problem } from "../media/addMedia";
import { linkMedia, type LinkedMedia } from "../media/library";
import { saveMediaCopies } from "../media/mediaCopies";
import { toast } from "../lib/toast";
import { FilePickButton } from "./media";
import { Help } from "./ui";

/** iPhone 的「檔案」App 有時給不出音樂檔的類型：副檔名也列上，才選得到。 */
const MUSIC_ACCEPT = "audio/*,.mp3,.m4a,.aac,.wav";

function describe(problems: readonly Problem[]): string {
  if (!problems.length) return "";
  return problems.length === 1
    ? `「${problems[0]!.name}」沒加：${problems[0]!.reason}`
    : `${problems.length} 個沒加：${problems.map((problem) => problem.name).join("、")}。第一個的原因：${problems[0]!.reason}`;
}

function seconds(value: number): string {
  return `${Number(value.toFixed(1))} 秒`;
}

/**
 * 建好專案後再加影片、照片、背景音樂。選檔 → 一個一個讀 → 一次加進時間軸（一筆可以復原）→ 連結並存一份在手機，
 * 和「用影片建立專案」同一條路，重新整理後一樣不用重選。
 */
export function AddMedia({ controller, view, playhead }: { controller: SessionController; view: ProjectView; playhead: number }) {
  const session = controller.session!;
  const [open, setOpen] = useState(false);
  const [photoSeconds, setPhotoSeconds] = useState<number>(3);
  const [volume, setVolume] = useState<number>(0.3);
  const [from, setFrom] = useState<"start" | "playhead">("start");
  const [busy, setBusy] = useState<string | null>(null);
  // 讀檔要幾秒：期間專案可能又被改過，算位置時用最新的。
  const latest = useRef({ view, playhead });
  latest.current = { view, playhead };

  const read = async (files: File[], what: string) => {
    setBusy(`準備讀取${what}…`);
    const { probeFiles } = await import("../media/probe");
    const outcomes = await probeFiles(files, (done, total) => setBusy(`讀取${what} ${Math.min(done + 1, total)}／${total}…`));
    return {
      usable: outcomes.flatMap((outcome) => ("info" in outcome ? [outcome] : [])),
      failed: outcomes.flatMap((outcome): Problem[] => ("error" in outcome ? [{ name: outcome.file.name, reason: outcome.error }] : [])),
    };
  };

  const remember = (entries: ReadonlyArray<readonly [string, LinkedMedia]>) => {
    linkMedia(session.key, entries);
    // 背景存一份在手機的網站空間：重新整理或關掉 App 後不用重選。
    saveMediaCopies(session.key, entries);
  };

  const addVisual = async (files: File[], what: string) => {
    try {
      const { usable, failed } = await read(files, what);
      const plan = planAppend(latest.current.view, usable.map(({ file, info }) => ({ name: file.name, info })), { photoSeconds });
      const problems = [...failed, ...plan.problems];
      if (!plan.command) {
        toast(`沒有可以加的檔案。${describe(problems)}`, "error");
        return;
      }
      // 失敗時 controller 會顯示原因；沒加成功就不連結、不存副本。
      if (!controller.edit(plan.command)) return;
      remember(plan.added.map(({ assetId, index }) => [assetId, { file: usable[index]!.file, info: usable[index]!.info }] as const));
      const parts = [plan.videos ? `${plan.videos} 支影片` : "", plan.photos ? `${plan.photos} 張照片` : ""].filter(Boolean).join("、");
      toast(`已加入 ${parts}，接在最後面。${describe(problems)}`, problems.length ? "error" : "success");
    } catch (error) {
      toast(`加入${what}時出錯：${error instanceof Error ? error.message : String(error)}。請重新整理後再試一次。`, "error");
    } finally {
      setBusy(null);
    }
  };

  const addMusic = async (files: File[]) => {
    try {
      const { usable, failed } = await read(files.slice(0, 1), "音樂");
      const picked = usable[0];
      if (!picked) {
        toast(`讀不到這個音樂檔。${describe(failed)}`, "error");
        return;
      }
      const { view: current, playhead: head } = latest.current;
      const plan = planMusic(current, { name: picked.file.name, info: picked.info }, { start: from === "playhead" ? head : 0, volume });
      if (!plan.ok) {
        toast(plan.error, "error");
        return;
      }
      if (!controller.edit(plan.command)) return;
      remember([[plan.assetId, { file: picked.file, info: picked.info }]]);
      const tail = plan.silentTail > 0.05 ? `音樂比影片短，最後 ${seconds(plan.silentTail)}沒有音樂。` : plan.trimmed ? "比影片長的部分在影片結尾切掉了。" : "";
      toast(`已加入背景音樂（${seconds(plan.start)}起、${seconds(plan.duration)}，音量 ${Math.round(volume * 100)}%）。${tail}要調大小聲：點時間軸上的綠色片段。`, "success");
    } catch (error) {
      toast(`加入音樂時出錯：${error instanceof Error ? error.message : String(error)}。請重新整理後再試一次。`, "error");
    } finally {
      setBusy(null);
    }
  };

  const disabled = busy !== null || !view.editable.timeline;

  return (
    <details className="group rounded-xl bg-slate-800/50 px-3 text-sm text-slate-300" open={open} onToggle={(event) => setOpen(event.currentTarget.open)} data-testid="add-media">
      <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
        <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>
        加入影片、照片、背景音樂
      </summary>
      <div className="space-y-3 pb-3 leading-relaxed">
        <p>影片和照片照選的順序接在最後面；要換位置，加好後點片段用「移到播放頭」。</p>
        <div className="grid grid-cols-2 gap-2">
          <FilePickButton accept="video/*" disabled={disabled} onFiles={(files) => void addVisual(files, "影片")} testId="add-video-input">＋ 影片</FilePickButton>
          <FilePickButton accept="image/*" disabled={disabled} onFiles={(files) => void addVisual(files, "照片")} testId="add-photo-input">＋ 照片</FilePickButton>
        </div>
        <label className="block">
          <span className="mb-1 block text-xs text-slate-400">每張照片顯示</span>
          <select value={photoSeconds} disabled={disabled} onChange={(event) => setPhotoSeconds(Number(event.target.value))} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="每張照片顯示">
            {PHOTO_SECONDS.map((value) => <option key={value} value={value}>{value} 秒</option>)}
          </select>
        </label>

        <div className="grid grid-cols-2 gap-2 border-t border-slate-700/60 pt-3">
          <label className="block">
            <span className="mb-1 block text-xs text-slate-400">音樂從哪裡開始</span>
            <select value={from} disabled={disabled} onChange={(event) => setFrom(event.target.value === "playhead" ? "playhead" : "start")} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="音樂從哪裡開始">
              <option value="start">影片開頭</option>
              <option value="playhead">播放頭的位置</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-slate-400">音樂音量</span>
            <select value={volume} disabled={disabled} onChange={(event) => setVolume(Number(event.target.value))} className="min-h-11 w-full rounded-xl bg-slate-900 px-3 text-[15px]" aria-label="音樂音量">
              {MUSIC_VOLUMES.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        </div>
        <FilePickButton accept={MUSIC_ACCEPT} multiple={false} disabled={disabled} onFiles={(files) => void addMusic(files)} testId="add-music-input" className="w-full">＋ 背景音樂</FilePickButton>
        {busy ? <p className="text-slate-400" role="status">{busy}</p> : null}
        {!view.editable.timeline ? <p className="text-amber-200">⛔ {view.editable.reasons[0] ?? "這個專案只能檢視。"}</p> : null}

        <Help summary="音樂要放在哪裡？會放多長？">
          <p>音樂要先存在「檔案」App（例如從電腦傳過來的 MP3、M4A）。Apple Music 下載的歌有版權保護，網頁讀不到。</p>
          <p>音樂放到影片結尾為止，比影片長的部分切掉；比影片短就放完為止。要調大小聲，點時間軸上的綠色片段。</p>
          <p>要用「自動剪掉沒講話的空白」的話，先剪空白再加音樂：同一段時間有音樂時不能自動剪（剪完音樂會對不上畫面）。</p>
          <p>加進來的檔案只在這支手機上處理、不會上傳；和建立專案時一樣會存一份在這支手機，重新整理後不用重選。</p>
        </Help>
      </div>
    </details>
  );
}

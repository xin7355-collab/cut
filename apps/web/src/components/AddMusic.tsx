import { useCallback, useEffect, useRef, useState } from "react";
import { formatClock, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { MUSIC_VOLUMES, musicSummary, planMusic } from "../media/addMusic";
import { playFrom, takeSound } from "../media/audioOut";
import { musicOf } from "../media/beatCuts";
import { bundledSound } from "../media/bundledSounds";
import { linkMedia, mediaUrl, type LinkedMedia } from "../media/library";
import { guardPlayback } from "../media/mediaServer";
import { describeProblems, readPicked, rememberMedia } from "../media/pickedFiles";
import { songById, songChoice, songMegabytes, SONGS, songToAdd, type BundledSong } from "../media/songs";
import { toast } from "../lib/toast";
import { FilePickButton } from "./media";
import { Button, Choice, Help, Section } from "./ui";

/** iPhone 的「檔案」App 有時給不出音樂檔的類型：副檔名也列上，才選得到。 */
export const MUSIC_ACCEPT = "audio/*,.mp3,.m4a,.aac,.wav";

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** 試聽內建的配樂，一次一首，從會用到的地方開始放。active：卡片看得到；藏起來就沒有停止鈕可以按，要停掉。 */
function useTrial(active: boolean) {
  const [trial, setTrial] = useState<{ id: string; sounding: boolean } | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  /** 最後說要聽的那一首：下載要幾秒，期間可能已經改聽別首、或按了停止。 */
  const wanted = useRef<string | null>(null);

  const stop = useCallback(() => {
    wanted.current = null;
    player.current?.pause();
    setTrial(null);
  }, []);
  useEffect(() => {
    if (!active) stop();
  }, [active, stop]);
  useEffect(() => stop, [stop]);

  const listen = async (song: BundledSong) => {
    takeSound(stop);
    if (!player.current) {
      player.current = new Audio();
      player.current.onended = stop;
      guardPlayback(player.current);
    }
    const element = player.current;
    // 點擊當下先叫它一次：等下載完才第一次叫，iPhone 不承認是使用者要聽的，不給出聲。
    element.load();
    wanted.current = song.id;
    setTrial({ id: song.id, sounding: false });
    try {
      const linked = await bundledSound(song.id);
      if (wanted.current !== song.id) return;
      await playFrom(element, mediaUrl(linked)!, linked.info.startTime + song.from, () => wanted.current === song.id);
      if (wanted.current === song.id) setTrial({ id: song.id, sounding: true });
    } catch (error) {
      if (wanted.current !== song.id) return;
      stop();
      toast(error instanceof DOMException ? "手機沒讓它放出聲音：再按一次「試聽」。" : reason(error), "error");
    }
  };

  return { trial, listen, stop };
}

/** 加背景音樂：內建的（用到才下載）或手機裡的檔案 → 鋪到片尾（一筆可以復原）→ 連結。 */
export function AddMusic({ controller, view, playhead, active }: { controller: SessionController; view: ProjectView; playhead: number; active: boolean }) {
  const session = controller.session!;
  const [songId, setSongId] = useState<string>(SONGS[0].id);
  const [volume, setVolume] = useState<number>(0.3);
  const [from, setFrom] = useState<"start" | "playhead">("start");
  const [loop, setLoop] = useState<"loop" | "once">("loop");
  const [busy, setBusy] = useState<string | null>(null);
  const { trial, listen, stop } = useTrial(active);
  // 讀檔、下載要幾秒：期間專案可能又被改過，算位置時用最新的。
  const latest = useRef({ view, playhead });
  latest.current = { view, playhead };
  const song = songById(songId)!;
  const start = from === "playhead" ? playhead : 0;

  /** 放進專案並連結檔案。手機裡選的另外存一份；內建的隨時抓得回來，不用佔空間。 */
  const put = (linked: LinkedMedia, bundled: BundledSong | null) => {
    const { view: current, playhead: head } = latest.current;
    const picked = bundled ? songToAdd(bundled, linked.info) : { name: linked.file.name, info: linked.info };
    const plan = planMusic(current, picked, { start: from === "playhead" ? head : 0, volume, loop: loop === "loop" });
    if (!plan.ok) {
      toast(plan.error, "error");
      return;
    }
    // 失敗時 controller 會顯示原因；沒加成功就不連結、不存副本。
    if (!controller.edit(plan.command)) return;
    (bundled ? linkMedia : rememberMedia)(session.key, [[plan.assetId, linked]]);
    toast(`${musicSummary(plan, volume)}要調大小聲：點時間軸上的綠色片段。`, "success");
  };

  const addSong = async () => {
    stop();
    setBusy(`下載「${song.label}」…`);
    try {
      put(await bundledSound(song.id), song);
    } catch (error) {
      toast(reason(error), "error");
    } finally {
      setBusy(null);
    }
  };

  const addFile = async (files: File[]) => {
    stop();
    setBusy("讀取音樂…");
    try {
      const { usable, failed } = await readPicked(files.slice(0, 1), () => setBusy("讀取音樂…"));
      if (usable[0]) put(usable[0], null);
      else toast(`讀不到這個音樂檔。${describeProblems(failed)}`, "error");
    } catch (error) {
      toast(`加入音樂時出錯：${reason(error)}。請重新整理後再試一次。`, "error");
    } finally {
      setBusy(null);
    }
  };

  const disabled = busy !== null || !view.editable.timeline;
  /** 這個時間已經有一首開始放：會換掉它，不是疊上去。 */
  const replacing = musicOf(view).some(({ segments }) => Math.abs(segments[0]!.start - start) < 0.5 / view.fps);
  return (
    <Section title="背景音樂" testId="add-music" busy={busy !== null} onToggle={(open) => (open ? undefined : stop())}>
      <Choice
        label="內建配樂"
        value={songId}
        disabled={disabled}
        options={SONGS.map((one) => ({ value: one.id, label: songChoice(one) }))}
        onChange={(id) => {
          setSongId(id);
          // 正在試聽時換一首：接著放新的，一首一首比較時不用每次再按。
          if (trial) void listen(songById(id)!);
        }}
      />
      <p className="text-xs text-slate-400">都沒有人唱，免費、可以商用（CC0）。第一次用到才下載，這首 {songMegabytes(song)}。</p>
      <div className="grid grid-cols-2 gap-2">
        <Choice label="從哪裡開始" value={from} disabled={disabled} onChange={setFrom} options={[{ value: "start", label: "影片開頭" }, { value: "playhead", label: `播放頭 ${formatClock(playhead)}` }]} />
        <Choice label="音樂音量" value={volume} disabled={disabled} onChange={setVolume} options={MUSIC_VOLUMES} />
      </div>
      <Choice label="音樂比影片短的時候" value={loop} disabled={disabled} onChange={setLoop} options={[{ value: "loop", label: "從頭再放，一路接到片尾" }, { value: "once", label: "放完就停" }]} />
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={() => (trial ? stop() : void listen(song))}>{!trial ? "▶ 試聽" : trial.sounding ? "■ 停止" : "下載中…"}</Button>
        <Button tone="primary" disabled={disabled} onClick={addSong}>{replacing ? "換成這首" : "加上這首"}</Button>
      </div>
      <FilePickButton accept={MUSIC_ACCEPT} what="音樂檔" multiple={false} disabled={disabled} onFiles={addFile} testId="add-music-input" className="w-full">＋ 選音樂檔（用自己的）</FilePickButton>
      {busy ? <p className="text-slate-400" role="status">{busy}</p> : null}
      <Help summary="可以用哪些音樂？會放多長？">
        <p>內建的 12 首是公眾領域的音樂（CC0），商用也不用付錢、不用寫出處。YouTube、IG 這些平台的自動比對有時會認錯，被標記時可以申訴。</p>
        <p>用自己的：先把音樂存在「檔案」App（例如從電腦傳過來的 MP3、M4A）。Apple Music 下載的歌有版權保護，網頁讀不到。</p>
        <p>選「一路接到片尾」時，影片之後剪短、加長、換順序，音樂都會自動跟著改到剛好；接的地方會交叉淡入淡出。</p>
        <p>有人講話時，輸出的影片會自動把音樂壓低（這裡的預覽聽不出來）。</p>
      </Help>
    </Section>
  );
}

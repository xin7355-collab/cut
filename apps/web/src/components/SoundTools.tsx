import { VOICE_CHANGES } from "@cut/director-protocol";
import { formatClock, NARRATION_ROLE, type ClipView, type ProjectView, type VoiceKind } from "@cut/project-adapter";
import { MIN_LOOP_SECONDS } from "@cut/editor-core";
import type { SessionController } from "../state/useSession";
import { songOf } from "../media/addMusic";
import { useMedia } from "../media/library";
import { NARRATION_DUCKS } from "../media/narration";
import { soundRole } from "../media/plan";
import { changeVoices, voicedClips } from "../media/voices";
import { shareFiles } from "../lib/share";
import { toast } from "../lib/toast";
import { Button, CheckField, Choice, Help, RangeSlider, Section } from "./ui";

const EPSILON = 1e-6;

export function VolumeSlider({ controller, clip }: { controller: SessionController; clip: ClipView }) {
  return (
    <RangeSlider
      label="音量"
      value={Math.round(clip.volume * 100)}
      min={0}
      max={200}
      step={5}
      format={(value) => `${value}%`}
      disabled={!clip.analysis.canMove}
      onCommit={(value) => {
        if (Math.abs(value / 100 - clip.volume) > EPSILON) controller.edit({ type: "set_clip_volume", clipId: clip.id, volume: value / 100 });
      }}
    />
  );
}

type Voice = keyof typeof VOICE_CHANGES;
const VOICES = Object.entries(VOICE_CHANGES).map(([value, label]) => ({ value: value as Voice, label }));
const kindOf = (voice: Voice): VoiceKind | null => (voice === "none" ? null : voice);

/** 這一段的變聲。 */
export function VoiceChoice({ controller, clip }: { controller: SessionController; clip: ClipView }) {
  return (
    <div className="space-y-1">
      <Choice
        label="變聲"
        value={clip.voice ?? "none"}
        panel
        disabled={!clip.analysis.canMove}
        options={VOICES}
        onChange={(voice) => controller.edit({ type: "batch", label: `變聲：${VOICE_CHANGES[voice]}`, commands: [{ type: "set_clip_own", clipId: clip.id, patch: { voice: kindOf(voice) } }] })}
      />
      {clip.voice ? <p className="text-xs text-slate-400">按播放聽聽看。整支一起變：到「聲音」的「變聲」。</p> : null}
    </div>
  );
}

/** 整支影片的人聲（影片、旁白）一起變聲。 */
export function ChangeVoices({ controller, view }: { controller: SessionController; view: ProjectView }) {
  const clips = voicedClips(view);
  const now = new Set(clips.map(({ voice }) => voice ?? "none"));
  const mixed = now.size > 1;
  const change = (voice: Voice) => {
    const { commands, locked } = changeVoices(clips, kindOf(voice));
    const left = locked ? `${locked} 段在電腦上鎖住了，沒有變。` : "";
    if (!commands.length) toast(left || "本來就是這樣。", "info");
    else if (controller.edit({ type: "batch", label: `整支變聲：${VOICE_CHANGES[voice]}`, commands })) toast(`${commands.length} 段的聲音改成「${VOICE_CHANGES[voice]}」了，按播放聽聽看。${left}`, "success");
  };
  return (
    <Section title="變聲：低沉、可愛、電話、機器人" testId="change-voices">
      {clips.length ? (
        <Choice<Voice | "mixed">
          label="整支影片的人聲（旁白也會變）"
          value={mixed ? "mixed" : [...now][0]!}
          disabled={!view.editable.timeline}
          options={[...(mixed ? [{ value: "mixed" as const, label: "每一段不一樣", disabled: true }] : []), ...VOICES]}
          onChange={(voice) => {
            if (voice !== "mixed") change(voice);
          }}
        />
      ) : <p>現在沒有人聲可以變：加影片，或用「錄旁白、提詞機」錄一段。</p>}
      <p>只變其中一段：點那一段，在「剪接」最下面。</p>
      <Help summary="會怎麼變？哪些不會變？">
        <p>低沉、可愛是把聲音變低、變高，講話快慢不變。電話像從話筒裡聽到的。機器人是同一個音高、平平的聲音。</p>
        <p>只能變得不一樣，不能變成某個人的聲音，也不保證別人完全認不出來。</p>
        <p>影片裡的現場聲和人聲錄在一起，會跟著變；背景音樂、音效不變。自動字幕、剪掉空白聽的都是原本的聲音，不受影響。</p>
        <p>變聲只有掌鏡有：存成專案檔、用電腦版 Editkin 打開，聽到的是原本的聲音。</p>
      </Help>
    </Section>
  );
}

/** 比影片短就從頭再放。代號不能和片段 id 一樣，所以另外取一個（editor-core 的 music.ts）。 */
function LoopToggle({ controller, clip, onOff }: { controller: SessionController; clip: ClipView; onOff?: () => void }) {
  return (
    <CheckField
      label="比影片短就從頭再放，一路接到片尾"
      checked={clip.loop !== null}
      disabled={!clip.analysis.canMove}
      onChange={(checked) => {
        if (controller.edit({ type: "set_clip_own", clipId: clip.id, patch: { loop: checked ? `song-${crypto.randomUUID()}` : null } }) && !checked) onOff?.();
      }}
    />
  );
}

/** 自動接到片尾的背景音樂：時間軸上好幾段，其實是同一首，當成一個東西來調。 */
export function MusicPanel({ controller, view, clip, playhead, onSelect, onClose }: {
  controller: SessionController;
  view: ProjectView;
  clip: ClipView;
  playhead: number;
  onSelect: (clipId: string) => void;
  onClose: () => void;
}) {
  const pieces = songOf(view, clip);
  const first = pieces[0]!;
  const last = pieces.at(-1)!;
  const skip = playhead - first.start;
  const canSkip = skip > EPSILON && playhead < first.end - MIN_LOOP_SECONDS;
  return (
    <div className="space-y-3" data-testid="music-panel">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">♪ {view.assetById.get(clip.assetId)?.name ?? "背景音樂"}</div>
          <div className="text-xs text-slate-400 tabular-nums">{formatClock(first.start)} → {formatClock(last.end)}{pieces.length > 1 ? `・從頭接了 ${pieces.length - 1} 次` : ""}</div>
        </div>
        <Button onClick={onClose}>完成</Button>
      </div>
      <VolumeSlider controller={controller} clip={first} />
      <LoopToggle controller={controller} clip={first} onOff={() => onSelect(first.id)} />
      <div className="grid grid-cols-2 gap-2">
        <Button disabled={!first.analysis.canMove || Math.abs(skip) < EPSILON} onClick={() => controller.edit({ type: "move_clip", clipId: first.id, timelineStart: playhead })}>移到播放頭開始</Button>
        <Button disabled={!first.analysis.canRetime || !canSkip} onClick={() => controller.edit({ type: "trim_clip_start", clipId: first.id, seconds: skip })}>跳過前奏</Button>
        <Button
          tone="danger"
          className="col-span-2"
          disabled={!first.analysis.canDelete}
          onClick={() => {
            if (controller.edit({ type: "delete_clip", clipId: first.id })) onClose();
          }}
        >刪除這首音樂</Button>
      </div>
      <Help summary="「跳過前奏」是什麼？">
        <p>前奏太長的歌：把播放頭移到旋律真正開始的地方，按「跳過前奏」。音樂在影片裡開始的時間不變，但一開始就從那段旋律放起；之後重複時也一樣。</p>
        <p>關掉「一路接到片尾」後會變成一般的片段，就可以自己分割、變速。</p>
      </Help>
    </div>
  );
}

/** 聲音軌上的片段多出來的設定：背景音樂要不要重複放；旁白講話時影片要多大聲、把錄音另外存一份。 */
export function SoundOptions({ controller, view, clip }: { controller: SessionController; view: ProjectView; clip: ClipView }) {
  const media = useMedia(controller.session!.key);
  const asset = view.assetById.get(clip.assetId);
  if (soundRole(asset) === "music") return clip.timing ? null : <LoopToggle controller={controller} clip={clip} />;
  if (asset?.role !== NARRATION_ROLE) return null;
  const linked = media.get(clip.assetId);
  const duck = clip.duck ?? 1;
  const known = NARRATION_DUCKS.some((option) => option.value === duck);
  return (
    <div className="grid grid-cols-2 items-end gap-2">
      <Choice
        label="講話時，影片原本的聲音"
        value={duck}
        panel
        disabled={!clip.analysis.canMove}
        options={[...(known ? [] : [{ value: duck, label: `${Math.round(duck * 100)}%`, disabled: true }]), ...NARRATION_DUCKS]}
        onChange={(value) => controller.edit({ type: "set_clip_own", clipId: clip.id, patch: { duck: value < 1 ? value : null } })}
      />
      <Button disabled={!linked} onClick={() => linked && void shareFiles([linked.file])}>存錄音檔</Button>
    </div>
  );
}

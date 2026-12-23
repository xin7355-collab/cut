import { formatClock, NARRATION_ROLE, type ClipView, type ProjectView } from "@cut/project-adapter";
import { MIN_LOOP_SECONDS } from "@cut/editor-core";
import type { SessionController } from "../state/useSession";
import { songOf } from "../media/addMusic";
import { useMedia } from "../media/library";
import { NARRATION_DUCKS } from "../media/narration";
import { soundRole } from "../media/plan";
import { shareFiles } from "../lib/share";
import { Button, CheckField, Choice, Help, RangeSlider } from "./ui";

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

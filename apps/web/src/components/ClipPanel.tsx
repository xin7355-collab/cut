import { hasUnknownTimedContainers } from "@cut/editor-core";
import { formatClock, formatTimecode, type ClipView, type ProjectView } from "@cut/project-adapter";
import type { Selection, Span } from "../state/selection";
import type { SessionController } from "../state/useSession";
import { mainVideoTrack, overlayTracks } from "../media/plan";
import { hasVoice } from "../media/voices";
import { ColorPicker } from "./ColorPicker";
import { CutoutPicker } from "./CutoutPicker";
import { ClipFramePicker } from "./FramePicker";
import { OverlayFramePicker } from "./OverlayFramePicker";
import { SidePicker } from "./SidePicker";
import { MusicPanel, SoundOptions, VoiceChoice, VolumeSlider } from "./SoundTools";
import { SpeedPicker } from "./SpeedPicker";
import { TransitionPicker } from "./TransitionPicker";
import { Button, Help, ToolTabs } from "./ui";

const EPSILON = 1e-6;

/** 選了片段之後的工具。on：哪些軌道的片段才有（any 都有；picture 是看得到畫面的；main 只有主畫面）。 */
const CLIP_TOOLS = [
  { id: "cut", label: "剪接", on: "any" },
  { id: "speed", label: "速度", on: "any" },
  { id: "transition", label: "轉場", on: "main" },
  { id: "color", label: "濾鏡", on: "picture" },
  { id: "frame", label: "畫面", on: "picture" },
  { id: "side", label: "並排", on: "main" },
  { id: "cutout", label: "去背", on: "picture" },
] as const;
export type ClipTool = (typeof CLIP_TOOLS)[number]["id"];

/** 片段在哪裡：主畫面、疊在上面、聲音軌。 */
export type ClipPlace = "main" | "overlay" | "sound";

export function placeOfClip(view: ProjectView, clipId: string): ClipPlace {
  const has = (track: { clips: readonly ClipView[] } | null) => track?.clips.some((clip) => clip.id === clipId) ?? false;
  if (has(mainVideoTrack(view))) return "main";
  return overlayTracks(view).some(has) ? "overlay" : "sound";
}

export function ClipPanel({ controller, view, clip, playhead, tool, setTool, onSelect, onShow, onClose }: {
  controller: SessionController;
  view: ProjectView;
  clip: ClipView;
  playhead: number;
  tool: ClipTool;
  setTool: (tool: ClipTool) => void;
  onSelect: (clipId: string) => void;
  /** 選起來，播放頭移到看得到它的地方。 */
  onShow: (selection: Selection, span: Span) => void;
  onClose: () => void;
}) {
  if (clip.loop) return <MusicPanel controller={controller} view={view} clip={clip} playhead={playhead} onSelect={onSelect} onClose={onClose} />;
  const { fps } = view;
  const { analysis } = clip;
  const place = placeOfClip(view, clip.id);
  const asset = view.assetById.get(clip.assetId);
  const tools = CLIP_TOOLS.filter((item) => item.on === "any" || place === "main" || (item.on === "picture" && place === "overlay"));
  const active = tools.some((item) => item.id === tool) ? tool : "cut";

  return (
    <div className="space-y-3" data-testid="clip-panel">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{asset?.name ?? clip.assetId}{clip.side ? `，旁邊還有 ${clip.side.others.length} 個` : ""}</div>
          <div className="font-mono text-xs text-slate-400 tabular-nums">
            {formatTimecode(clip.start, fps)} → {formatTimecode(clip.end, fps)}（{formatClock(clip.duration)}）{asset?.kind === "image" ? "" : `・素材 ${formatClock(clip.sourceStart)} 起`}
          </div>
        </div>
        <Button onClick={onClose}>完成</Button>
      </div>
      {clip.hidden ? <p className="rounded-xl bg-amber-950/40 p-3 text-sm text-amber-200">這段在電腦上設成不顯示（圖層關掉，或只用來控制別的圖層）：預覽和輸出都不會出現，和電腦版一樣。</p> : null}
      <ToolTabs label="片段工具" tools={tools} value={active} onChange={setTool} />
      {active === "cut" ? <CutTools controller={controller} view={view} clip={clip} place={place} playhead={playhead} onShow={onShow} onDeleted={onClose} /> : null}
      {active === "speed" ? <SpeedPicker controller={controller} view={view} clip={clip} playhead={playhead} /> : null}
      {active === "transition" ? <TransitionPicker controller={controller} view={view} clip={clip} /> : null}
      {active === "color" ? <ColorPicker controller={controller} view={view} clip={clip} place={place} /> : null}
      {active === "side" ? <SidePicker controller={controller} view={view} clip={clip} onShow={onShow} /> : null}
      {active === "cutout" ? <CutoutPicker controller={controller} view={view} clip={clip} place={place} playhead={playhead} /> : null}
      {active === "frame" && place === "main" ? <ClipFramePicker controller={controller} view={view} clip={clip} /> : null}
      {active === "frame" && place === "overlay" ? <OverlayFramePicker controller={controller} view={view} clip={clip} playhead={playhead} /> : null}
      {analysis.blockers.length ? (
        <div className="rounded-xl bg-amber-950/40 p-3 text-sm text-amber-200">
          <div className="mb-1 font-medium">有些動作要在電腦上做：</div>
          <ul className="list-disc space-y-1 pl-5">{analysis.blockers.map((blocker) => <li key={blocker.code}>{blocker.message}</li>)}</ul>
        </div>
      ) : null}
      {analysis.templateBound ? <p className="text-xs text-slate-400">這個片段套用了電影模板；手機上改過後，電腦上的「移除模板」可能無法完整還原它的效果。</p> : null}
    </div>
  );
}

/** 分割、修剪、對調、複製、刪除、音量、變聲；少用的（一格一格移、留空隙刪除）收在下面。 */
function CutTools({ controller, view, clip, place, playhead, onShow, onDeleted }: {
  controller: SessionController;
  view: ProjectView;
  clip: ClipView;
  place: ClipPlace;
  playhead: number;
  onShow: (selection: Selection, span: Span) => void;
  onDeleted: () => void;
}) {
  const { fps } = view;
  const { analysis } = clip;
  const frameOf = (seconds: number) => Math.round(seconds * fps);
  const inside = playhead > clip.start + EPSILON && playhead < clip.end - EPSILON;
  const outside = "把播放頭移到片段中間";
  // 換順序只有主畫面軌：其他軌道（音樂、音效、子母畫面）沒有「前一段、後一段」的意思。
  const order = [...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start).map((item) => item.id);
  const index = order.indexOf(clip.id);
  const photo = view.assetById.get(clip.assetId)?.kind === "image";

  const run = (command: Parameters<SessionController["edit"]>[0]) => controller.edit(command);
  const remove = (ripple: boolean) => {
    if (run({ type: ripple ? "ripple_delete_clip" : "delete_clip", clipId: clip.id })) onDeleted();
  };
  /**
   * 剪掉播放頭的前面（後面）。主畫面剪完後面跟著往前補：留一段空的，輸出就是黑畫面。
   * 其他軌道的東西是對著畫面放的，留在原位；有手機不認識的時間元素的新版專案不能往前補，也留在原位。
   */
  const cutAway = (edge: "start" | "end") => {
    const label = edge === "start" ? "剪掉播放頭之前" : "剪掉播放頭之後";
    if (place === "main" && !hasUnknownTimedContainers(controller.session!.history.present)) {
      const seconds = edge === "start" ? clip.end - playhead : playhead - clip.start;
      const done = run({ type: "batch", label, commands: [{ type: "resize_clip", clipId: clip.id, edge, seconds }] });
      // 播放頭底下的畫面現在在這一段的開頭：跟過去，不然看到的會跳到後面。
      if (done && edge === "start") onShow({ kind: "clip", id: clip.id }, { start: clip.start, duration: 0 });
      return;
    }
    run({
      type: "batch",
      label,
      commands: edge === "start"
        ? [{ type: "trim_clip_start", clipId: clip.id, seconds: playhead - clip.start }, { type: "move_clip", clipId: clip.id, timelineStart: playhead }]
        : [{ type: "trim_clip_end", clipId: clip.id, seconds: clip.end - playhead }],
    });
  };
  const swap = (direction: -1 | 1) => {
    const next = [...order];
    [next[index], next[index + direction]] = [next[index + direction]!, next[index]!];
    run({ type: "batch", label: direction < 0 ? "和前一段對調" : "和後一段對調", commands: [{ type: "reorder_clips", order: next }] });
  };

  return (
    <div className="space-y-3" data-testid="cut-tools">
      <div className="grid grid-cols-2 gap-2">
        <Button tone="primary" disabled={!analysis.canRetime || !inside} title={inside ? undefined : outside} onClick={() => run({ type: "split_clip", clipId: clip.id, at: playhead })}>在播放頭分割</Button>
        <Button disabled={!analysis.canRetime} onClick={() => run({ type: "duplicate_clip", clipId: clip.id })}>複製這一段</Button>
        <Button disabled={!analysis.canRetime || !inside} onClick={() => cutAway("start")}>剪掉播放頭之前</Button>
        <Button disabled={!analysis.canRetime || !inside} onClick={() => cutAway("end")}>剪掉播放頭之後</Button>
        {index >= 0 ? (
          <>
            <Button disabled={!analysis.canMove || index === 0} onClick={() => swap(-1)}>和前一段對調</Button>
            <Button disabled={!analysis.canMove || index === order.length - 1} onClick={() => swap(1)}>和後一段對調</Button>
          </>
        ) : null}
        {/* 其他軌道不補位：後面的音樂、音效、子母畫面是對著畫面放的，往前移就對不上了。 */}
        <Button tone="danger" className="col-span-2" disabled={!analysis.canDelete} onClick={() => remove(place === "main")}>{place === "main" ? "刪除並補位" : "刪除"}</Button>
      </div>
      {photo ? null : <VolumeSlider controller={controller} clip={clip} />}
      {hasVoice(view, clip) ? <VoiceChoice controller={controller} clip={clip} /> : null}
      {place === "sound" ? <SoundOptions controller={controller} view={view} clip={clip} /> : null}
      {place === "overlay" && !photo ? <p className="text-xs text-slate-400">子母畫面加進來時是靜音的。調大之後，這裡的預覽還是聽不到它，輸出的影片才會有聲音。</p> : null}
      <Help summary={place === "main" ? "一格一格移、刪掉但留空隙" : "一格一格移"}>
        <div className="grid grid-cols-2 gap-2">
          <Button disabled={!analysis.canMove || frameOf(clip.start) < 1} onClick={() => run({ type: "move_clip", clipId: clip.id, timelineStart: (frameOf(clip.start) - 1) / fps })}>往前移 1 格</Button>
          <Button disabled={!analysis.canMove} onClick={() => run({ type: "move_clip", clipId: clip.id, timelineStart: (frameOf(clip.start) + 1) / fps })}>往後移 1 格</Button>
          <Button disabled={!analysis.canMove} onClick={() => run({ type: "move_clip", clipId: clip.id, timelineStart: playhead })}>移到播放頭</Button>
          {place === "main" ? <Button tone="danger" disabled={!analysis.canDelete} onClick={() => remove(false)}>刪除（留空隙）</Button> : null}
        </div>
        {place === "main" ? (
          <>
            <p>留空隙：只拿掉這個片段，後面的東西位置不變（中間會是黑畫面）。「匯出」的「輸出前先檢查」找得到黑畫面，可以一次補起來。</p>
            <p>補位：後面的片段往前補上，字幕、字卡、導演台註記也會一起往前移（和 Editkin 的波紋刪除相同）。剪掉播放頭之前、之後也會這樣補。</p>
          </>
        ) : null}
      </Help>
    </div>
  );
}

import { useLayoutEffect, useState } from "react";
import { formatClock, formatTimecode, type ClipView, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { mainVideoTrack, overlayTracks } from "../media/plan";
import { ColorPicker } from "./ColorPicker";
import { ClipFramePicker } from "./FramePicker";
import { OverlayFramePicker } from "./OverlayFramePicker";
import { SpeedPicker } from "./SpeedPicker";
import { TransitionPicker } from "./TransitionPicker";
import { Button, Help, ToolTabs, useNativeChange } from "./ui";

const EPSILON = 1e-6;

/** 選了片段之後的工具。on：哪些軌道的片段才有（any 都有；picture 是看得到畫面的；main 只有主畫面）。 */
const CLIP_TOOLS = [
  { id: "cut", label: "剪接", on: "any" },
  { id: "speed", label: "速度", on: "any" },
  { id: "transition", label: "轉場", on: "main" },
  { id: "color", label: "濾鏡", on: "picture" },
  { id: "frame", label: "畫面", on: "picture" },
] as const;
export type ClipTool = (typeof CLIP_TOOLS)[number]["id"];

/** 片段在哪裡：主畫面、疊在上面、聲音軌。 */
export type ClipPlace = "main" | "overlay" | "sound";

export function placeOfClip(view: ProjectView, clipId: string): ClipPlace {
  const has = (track: { clips: readonly ClipView[] } | null) => track?.clips.some((clip) => clip.id === clipId) ?? false;
  if (has(mainVideoTrack(view))) return "main";
  return overlayTracks(view).some(has) ? "overlay" : "sound";
}

export function ClipPanel({ controller, view, clip, playhead, tool, setTool, onClose }: {
  controller: SessionController;
  view: ProjectView;
  clip: ClipView;
  playhead: number;
  tool: ClipTool;
  setTool: (tool: ClipTool) => void;
  onClose: () => void;
}) {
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
          <div className="truncate font-medium">{asset?.name ?? clip.assetId}</div>
          <div className="font-mono text-xs text-slate-400 tabular-nums">
            {formatTimecode(clip.start, fps)} → {formatTimecode(clip.end, fps)}（{formatClock(clip.duration)}）{asset?.kind === "image" ? "" : `・素材 ${formatClock(clip.sourceStart)} 起`}
          </div>
        </div>
        <Button onClick={onClose}>完成</Button>
      </div>
      {clip.hidden ? <p className="rounded-xl bg-amber-950/40 p-3 text-sm text-amber-200">這段在電腦上設成不顯示（圖層關掉，或只用來控制別的圖層）：預覽和輸出都不會出現，和電腦版一樣。</p> : null}
      <ToolTabs label="片段工具" tools={tools} value={active} onChange={setTool} />
      {active === "cut" ? <CutTools controller={controller} view={view} clip={clip} place={place} playhead={playhead} onDeleted={onClose} /> : null}
      {active === "speed" ? <SpeedPicker controller={controller} view={view} clip={clip} playhead={playhead} /> : null}
      {active === "transition" ? <TransitionPicker controller={controller} view={view} clip={clip} /> : null}
      {active === "color" ? <ColorPicker controller={controller} view={view} clip={clip} place={place} /> : null}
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

/** 分割、修剪、對調、複製、刪除、音量；少用的（一格一格移、留空隙刪除）收在下面。 */
function CutTools({ controller, view, clip, place, playhead, onDeleted }: { controller: SessionController; view: ProjectView; clip: ClipView; place: ClipPlace; playhead: number; onDeleted: () => void }) {
  const { fps } = view;
  const { analysis } = clip;
  const frameOf = (seconds: number) => Math.round(seconds * fps);
  const inside = playhead > clip.start + EPSILON && playhead < clip.end - EPSILON;
  const [volume, setVolume] = useState(Math.round(clip.volume * 100));
  const volumeRef = useNativeChange<HTMLInputElement>((value) => {
    const next = Number(value) / 100;
    if (Math.abs(next - clip.volume) > EPSILON) controller.edit({ type: "set_clip_volume", clipId: clip.id, volume: next });
  });
  useLayoutEffect(() => setVolume(Math.round(clip.volume * 100)), [clip.volume]);
  const outside = "把播放頭移到片段中間";
  // 換順序只有主畫面軌：其他軌道（音樂、音效、子母畫面）沒有「前一段、後一段」的意思。
  const order = [...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start).map((item) => item.id);
  const index = order.indexOf(clip.id);
  const photo = view.assetById.get(clip.assetId)?.kind === "image";

  const run = (command: Parameters<SessionController["edit"]>[0]) => controller.edit(command);
  const remove = (ripple: boolean) => {
    if (run({ type: ripple ? "ripple_delete_clip" : "delete_clip", clipId: clip.id })) onDeleted();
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
        <Button
          disabled={!analysis.canRetime || !inside}
          onClick={() => run({
            type: "batch",
            label: "剪掉播放頭之前",
            commands: [
              { type: "trim_clip_start", clipId: clip.id, seconds: playhead - clip.start },
              { type: "move_clip", clipId: clip.id, timelineStart: playhead },
            ],
          })}
        >剪掉播放頭之前</Button>
        <Button disabled={!analysis.canRetime || !inside} onClick={() => run({ type: "trim_clip_end", clipId: clip.id, seconds: clip.end - playhead })}>剪掉播放頭之後</Button>
        {index >= 0 ? (
          <>
            <Button disabled={!analysis.canMove || index === 0} onClick={() => swap(-1)}>和前一段對調</Button>
            <Button disabled={!analysis.canMove || index === order.length - 1} onClick={() => swap(1)}>和後一段對調</Button>
          </>
        ) : null}
        {/* 其他軌道不補位：後面的音樂、音效、子母畫面是對著畫面放的，往前移就對不上了。 */}
        <Button tone="danger" className="col-span-2" disabled={!analysis.canDelete} onClick={() => remove(place === "main")}>{place === "main" ? "刪除並補位" : "刪除"}</Button>
      </div>
      {photo ? null : (
        <label className="block text-sm">
          <span className="flex justify-between text-slate-300"><span>音量</span><span className="tabular-nums">{volume}%</span></span>
          <input ref={volumeRef} type="range" min={0} max={200} step={5} value={volume} disabled={!analysis.canMove} onChange={(event) => setVolume(Number(event.target.value))} className="w-full accent-amber-400" aria-label="音量" />
        </label>
      )}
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
            <p>留空隙：只拿掉這個片段，後面的東西位置不變（中間會是黑畫面）。</p>
            <p>補位：後面的片段往前補上，字幕、字卡、導演台註記也會一起往前移（和 Editkin 的波紋刪除相同）。</p>
          </>
        ) : null}
      </Help>
    </div>
  );
}

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { alignTime, formatClock, formatTimecode, type ClipView, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { useMedia } from "../media/library";
import { mainVideoTrack, visualSegments } from "../media/plan";
import type { TimeRange } from "../media/silence";
import { CopyProgress, MediaNotice } from "./media";
import { AIDirector } from "./AIDirector";
import { AddMedia } from "./AddMedia";
import { ClipOrder } from "./ClipOrder";
import { ColorPicker } from "./ColorPicker";
import { CoverPhoto } from "./CoverPhoto";
import { CanvasPicker, ClipFramePicker } from "./FramePicker";
import { MyStyles } from "./MyStyles";
import { PreviewPlayer } from "./PreviewPlayer";
import { SilenceCut } from "./SilenceCut";
import { speedBadge, SpeedPicker } from "./SpeedPicker";
import { TransitionPicker } from "./TransitionPicker";
import { Button, Card, Help, ToolTabs, useNativeChange } from "./ui";
import { Versions } from "./Versions";

const RULER_HEIGHT = 22;
const ROW_HEIGHT = 48;
const CAPTION_ROW_HEIGHT = 40;
const ZOOM_LEVELS = [2, 4, 8, 16, 32, 64, 128, 256, 512];
const EPSILON = 1e-6;

/** 選了片段之後的工具。main：只有主畫面軌才有的（其他軌道手機不輸出畫面，改了也看不到）。 */
const CLIP_TOOLS = [
  { id: "cut", label: "剪接", main: false },
  { id: "speed", label: "速度", main: false },
  { id: "transition", label: "轉場", main: true },
  { id: "color", label: "濾鏡", main: true },
  { id: "frame", label: "畫面", main: true },
] as const;
export type ClipTool = (typeof CLIP_TOOLS)[number]["id"];

/** 沒有選片段時的工具：對整支影片做的事。 */
export type ProjectTool = "add" | "order" | "whole" | "auto";

interface TimelineProps {
  controller: SessionController;
  view: ProjectView;
  playhead: number;
  setPlayhead: (seconds: number) => void;
  selectedClipId: string | null;
  setSelectedClipId: (id: string | null) => void;
  clipTool: ClipTool;
  setClipTool: (tool: ClipTool) => void;
  projectTool: ProjectTool;
  setProjectTool: (tool: ProjectTool) => void;
  openCaption: (id: string) => void;
}

function frameOf(seconds: number, fps: number): number {
  return Math.round(seconds * fps);
}

/** 剪接點：片段與字幕的頭尾。手機上用「跳到上／下一個剪接點」比用手指拖更準。 */
function editPoints(view: ProjectView): number[] {
  const points = new Set<number>([0, view.duration]);
  for (const track of view.tracks) for (const clip of track.clips) points.add(clip.start).add(clip.end);
  for (const caption of view.captions) points.add(caption.start).add(caption.end);
  return [...points].sort((a, b) => a - b);
}

function rulerStep(pps: number): number {
  return [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((step) => step * pps >= 64) ?? 1200;
}

function fitZoom(duration: number, width: number): number {
  const ideal = (Math.max(width, 280) * 1.5) / Math.max(duration, 1);
  return ZOOM_LEVELS.reduce((best, level) => (Math.abs(Math.log(level / ideal)) < Math.abs(Math.log(best / ideal)) ? level : best), ZOOM_LEVELS[0]!);
}

export function TimelineTab(props: TimelineProps) {
  const { view, playhead, setPlayhead, controller } = props;
  const fps = view.fps;
  const [zoom, setZoom] = useState(() => fitZoom(view.duration, typeof window === "undefined" ? 360 : window.innerWidth));
  const points = useMemo(() => editPoints(view), [view]);
  const selected = useMemo(() => {
    for (const track of view.tracks) {
      const clip = track.clips.find((item) => item.id === props.selectedClipId);
      if (clip) return { clip, track };
    }
    return null;
  }, [view, props.selectedClipId]);

  const stepFrames = (frames: number) => setPlayhead(Math.min(view.duration, Math.max(0, (frameOf(playhead, fps) + frames) / fps)));
  const jump = (direction: -1 | 1) => {
    const current = alignTime(playhead, fps);
    const target = direction < 0 ? [...points].reverse().find((point) => point < current - EPSILON) : points.find((point) => point > current + EPSILON);
    if (target !== undefined) setPlayhead(target);
  };
  const zoomIndex = ZOOM_LEVELS.indexOf(zoom);
  const session = controller.session!;
  const media = useMedia(session.key);
  const segments = useMemo(() => visualSegments(view), [view]);
  const linkedAny = segments.some((segment) => media.has(segment.assetId));
  /**
   * 自動剪空白、AI 剪輯導演算出來、還沒套用的「會被剪掉的地方」：畫在主畫面軌上讓使用者先看。
   * 兩個工具各一格：一個收掉預覽時不會把另一個的也清掉。
   */
  const [previews, setPreviews] = useState<{ silence: TimeRange[] | null; director: TimeRange[] | null }>({ silence: null, director: null });
  const previewSilence = useCallback((ranges: TimeRange[] | null) => setPreviews((current) => ({ ...current, silence: ranges })), []);
  const previewDirector = useCallback((ranges: TimeRange[] | null) => setPreviews((current) => ({ ...current, director: ranges })), []);
  const cutPreview = useMemo(() => [...(previews.director ?? []), ...(previews.silence ?? [])], [previews]);

  const hasClips = Boolean(mainVideoTrack(view)?.clips.length);
  // 電腦專案沒連結影片時不能加素材（加進來也沒有檔案可以帶回電腦），整組不顯示。
  const groups: Array<{ id: ProjectTool; label: string }> = [
    ...(linkedAny ? [{ id: "add" as const, label: "加入" }] : []),
    { id: "order", label: "順序" },
    { id: "whole", label: "整支" },
    ...(hasClips ? [{ id: "auto" as const, label: "自動" }] : []),
  ];
  const group = groups.some((item) => item.id === props.projectTool) ? props.projectTool : groups[0]!.id;

  return (
    <Card className="space-y-3 px-0 pb-3">
      {/* 有連結影片才顯示預覽；電腦專案沒有影片時不佔版面。手機專案重新整理後提示重新選影片。 */}
      {linkedAny ? (
        <>
          <PreviewPlayer sessionKey={session.key} view={view} doc={session.history.present} playhead={playhead} setPlayhead={setPlayhead} />
          <CopyProgress sessionKey={session.key} />
        </>
      ) : session.origin === "phone" && segments.length ? (
        <div className="px-4"><MediaNotice sessionKey={session.key} view={view} /></div>
      ) : null}
      <div className="px-4">
        <div className="flex items-baseline justify-between">
          <div className="font-mono text-3xl tabular-nums" data-testid="timecode">{formatTimecode(alignTime(playhead, fps), fps)}</div>
          <div className="font-mono text-sm text-slate-400 tabular-nums">/ {formatTimecode(view.duration, fps)}</div>
        </div>
        {/* 窄螢幕（iPhone SE 320px）六顆按鈕也要排成一列：拿掉左右內距、不換行。 */}
        <div className="mt-2 grid grid-cols-6 gap-1 [&>button]:whitespace-nowrap [&>button]:px-0! [&>button]:text-sm!">
          <Button aria-label="上一個剪接點" onClick={() => jump(-1)}>⇤</Button>
          <Button aria-label="往前 1 秒" onClick={() => stepFrames(-Math.round(fps))}>-1秒</Button>
          <Button aria-label="往前 1 格" onClick={() => stepFrames(-1)}>-1格</Button>
          <Button aria-label="往後 1 格" onClick={() => stepFrames(1)}>+1格</Button>
          <Button aria-label="往後 1 秒" onClick={() => stepFrames(Math.round(fps))}>+1秒</Button>
          <Button aria-label="下一個剪接點" onClick={() => jump(1)}>⇥</Button>
        </div>
      </div>
      <Timeline {...props} pps={zoom} cutPreview={cutPreview} />
      <div className="flex items-center justify-between gap-2 px-4">
        <Button tone="ghost" aria-label="縮小時間軸" disabled={zoomIndex <= 0} onClick={() => setZoom(ZOOM_LEVELS[zoomIndex - 1] ?? zoom)}>－</Button>
        <span className="text-xs text-slate-400">左右滑動時間軸移動播放頭</span>
        <Button tone="ghost" aria-label="放大時間軸" disabled={zoomIndex >= ZOOM_LEVELS.length - 1} onClick={() => setZoom(ZOOM_LEVELS[zoomIndex + 1] ?? zoom)}>＋</Button>
      </div>
      {selected ? (
        <div className="px-4">
          <ClipPanel
            key={selected.clip.id}
            controller={controller}
            view={view}
            clip={selected.clip}
            playhead={alignTime(playhead, fps)}
            tool={props.clipTool}
            setTool={props.setClipTool}
            onClose={() => props.setSelectedClipId(null)}
          />
        </div>
      ) : null}
      {/* 選了片段、換到別組時只是藏起來、不拆掉：分析到一半的聲音、AI 已經給的建議（用掉了免費次數）才不會不見。 */}
      <div className="space-y-3 px-4" hidden={selected !== null} data-testid="project-tools">
        <p className="text-sm text-slate-400">點時間軸上的片段，可以分割、變速、加轉場和濾鏡；點紫色方塊改字幕。</p>
        <ToolTabs label="整支影片的工具" tools={groups} value={group} onChange={props.setProjectTool} />
        {linkedAny ? <div hidden={group !== "add"}><AddMedia controller={controller} view={view} playhead={alignTime(playhead, fps)} /></div> : null}
        <div hidden={group !== "order"}>
          <ClipOrder
            controller={controller}
            view={view}
            onSelect={(clip) => {
              props.setSelectedClipId(clip.id);
              setPlayhead(clip.start);
            }}
          />
        </div>
        <div className="space-y-2" hidden={group !== "whole"}>
          {hasClips ? <CanvasPicker controller={controller} view={view} /> : null}
          <MyStyles controller={controller} view={view} />
          {linkedAny ? <CoverPhoto sessionKey={session.key} view={view} doc={session.history.present} playhead={alignTime(playhead, fps)} /> : null}
          <Versions controller={controller} view={view} />
        </div>
        <div className="space-y-2" hidden={group !== "auto"}>
          {/* 看字幕挑句子不需要影片：電腦專案也能用（剪完帶回電腦用 Editkin 輸出）。先挑句子、再剪空白，所以排在前面。 */}
          {hasClips ? <AIDirector controller={controller} view={view} onPreview={previewDirector} /> : null}
          {/* 要有連結的影片才量得到聲音。 */}
          {linkedAny ? <SilenceCut controller={controller} view={view} onPreview={previewSilence} /> : null}
        </div>
      </div>
      {!view.editable.timeline ? <p className="px-4 text-sm text-amber-300">⛔ {view.editable.reasons[0]}</p> : null}
    </Card>
  );
}

function Timeline({ view, pps, playhead, setPlayhead, selectedClipId, setSelectedClipId, openCaption, cutPreview }: TimelineProps & { pps: number; cutPreview: readonly TimeRange[] }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const playheadRef = useRef(playhead);
  playheadRef.current = playhead;
  const frame = useRef(0);
  // 只有使用者真的在滑（手指移動、滾輪、鍵盤）時，捲動才代表「移動播放頭」。
  // 轉向、Safari 工具列收合、鍵盤彈出、內容變短都會讓瀏覽器自己改捲動位置，那些不能反過來改播放頭。
  const gesture = useRef({ active: false, touching: false, idle: undefined as ReturnType<typeof setTimeout> | undefined });

  useEffect(() => () => clearTimeout(gesture.current.idle), []);

  /** 手指放開後慣性捲動還會持續一陣子：最後一次捲動後 250ms 才算滑完。 */
  const settleSoon = () => {
    const state = gesture.current;
    clearTimeout(state.idle);
    state.idle = setTimeout(() => {
      if (!state.touching) state.active = false;
    }, 250);
  };
  const startGesture = () => {
    gesture.current.active = true;
    settleSoon();
  };

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const update = () => setWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !width) return;
    const target = playhead * pps;
    if (Math.abs(element.scrollLeft - target) >= 1) element.scrollLeft = target;
  }, [playhead, pps, width]);

  const onScroll = () => {
    if (gesture.current.active && !gesture.current.touching) settleSoon();
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const element = scroller.current;
      if (!element) return;
      const expected = playheadRef.current * pps;
      // 不到 1 像素的差距不算：否則「+1 格」在縮小的時間軸上會被捲動位置吃掉。
      if (Math.abs(element.scrollLeft - expected) < 1) return;
      if (!gesture.current.active) {
        element.scrollLeft = expected;
        return;
      }
      setPlayhead(Math.min(view.duration, Math.max(0, element.scrollLeft / pps)));
    });
  };

  const tracks = view.tracks.filter((track) => track.kind !== "caption" || track.clips.length);
  const mainId = mainVideoTrack(view)?.id;
  const content = Math.max(view.duration, 0.5) * pps;
  const step = rulerStep(pps);
  const ticks = Array.from({ length: Math.floor(view.duration / step) + 1 }, (_, index) => index * step);

  return (
    <div className="relative select-none">
      <div
        ref={scroller}
        onScroll={onScroll}
        onTouchStart={() => {
          gesture.current.touching = true;
        }}
        onTouchMove={() => {
          gesture.current.active = true;
          clearTimeout(gesture.current.idle);
        }}
        onTouchEnd={() => {
          gesture.current.touching = false;
          settleSoon();
        }}
        onTouchCancel={() => {
          gesture.current.touching = false;
          settleSoon();
        }}
        onWheel={startGesture}
        onKeyDown={startGesture}
        className="no-scrollbar overflow-x-auto overscroll-x-contain"
        data-testid="timeline-scroller"
      >
        <div style={{ width: content + width, paddingLeft: width / 2, boxSizing: "border-box" }}>
          <div className="relative" style={{ width: content }}>
            <div className="relative border-b border-slate-800" style={{ height: RULER_HEIGHT }}>
              {ticks.map((tick) => (
                <span key={tick} className="absolute top-0 h-full border-l border-slate-700 pl-1 text-[10px] text-slate-400" style={{ left: tick * pps }}>{formatClock(tick)}</span>
              ))}
            </div>
            {tracks.map((track) => (
              <div key={track.id} className="relative border-b border-slate-800/70" style={{ height: ROW_HEIGHT }}>
                {track.clips.map((clip) => (
                  <ClipBlock key={clip.id} clip={clip} pps={pps} kind={track.kind} photo={view.assetById.get(clip.assetId)?.kind === "image"} locked={track.locked} name={view.assetById.get(clip.assetId)?.name ?? clip.assetId} selected={clip.id === selectedClipId} onSelect={() => setSelectedClipId(clip.id === selectedClipId ? null : clip.id)} />
                ))}
                {/* 斜線紅底：不只靠顏色分辨（色弱也看得出來）；不擋手指，照樣點得到底下的片段。 */}
                {track.id === mainId ? cutPreview.map((range, index) => (
                  <span
                    key={`${index}-${range.start}`}
                    data-testid="cut-mark"
                    className="pointer-events-none absolute top-0 bottom-0 z-20 border-x border-rose-300 bg-[repeating-linear-gradient(135deg,rgba(244,63,94,0.75)_0_4px,rgba(244,63,94,0.35)_4px_8px)]"
                    style={{ left: range.start * pps, width: Math.max(2, (range.end - range.start) * pps) }}
                  />
                )) : null}
              </div>
            ))}
            <div className="relative" style={{ height: CAPTION_ROW_HEIGHT }}>
              {view.captions.map((caption) => (
                <button
                  key={caption.id}
                  type="button"
                  className="absolute top-1 bottom-1 overflow-hidden rounded-md bg-violet-700/90 px-1 text-left text-[11px] text-violet-50"
                  style={{ left: caption.start * pps, width: Math.max(3, caption.duration * pps) }}
                  onClick={() => openCaption(caption.id)}
                  aria-label={`字幕：${caption.text}`}
                >
                  {caption.duration * pps > 24 ? <span className="block truncate">{caption.text}</span> : null}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
      <div className="pointer-events-none absolute left-1 top-0">
        {tracks.map((track, index) => (
          <span key={track.id} className="absolute whitespace-nowrap rounded bg-slate-950/80 px-1 text-[10px] text-slate-300" style={{ top: RULER_HEIGHT + index * ROW_HEIGHT + 2 }}>
            {track.kind === "audio" ? "♪" : "▶"} {track.name}{track.locked ? " 🔒" : ""}
          </span>
        ))}
        <span className="absolute whitespace-nowrap rounded bg-slate-950/80 px-1 text-[10px] text-slate-300" style={{ top: RULER_HEIGHT + tracks.length * ROW_HEIGHT + 2 }}>字幕</span>
      </div>
      <div className="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.8)]" />
    </div>
  );
}

function ClipBlock({ clip, pps, kind, photo, locked, name, selected, onSelect }: { clip: ClipView; pps: number; kind: string; photo: boolean; locked: boolean; name: string; selected: boolean; onSelect: () => void }) {
  // 照片和影片在同一條軌：換個顏色加圖示，一眼分得出哪段是靜止的照片。
  const color = kind === "audio" ? "bg-emerald-700/90 text-emerald-50" : photo ? "bg-indigo-700/90 text-indigo-50" : kind === "video" ? "bg-sky-700/90 text-sky-50" : "bg-slate-600 text-slate-50";
  const limited = !clip.analysis.canRetime;
  const speed = speedBadge(clip);
  return (
    <button
      type="button"
      data-testid={`clip-${clip.id}`}
      aria-pressed={selected}
      aria-label={`片段：${name}`}
      onClick={onSelect}
      className={`absolute top-1 bottom-1 overflow-hidden rounded-md px-1 text-left text-[11px] leading-tight ${color} ${selected ? "z-10 ring-2 ring-white" : ""} ${locked ? "opacity-50" : ""} ${limited ? "border border-dashed border-amber-300/80" : ""}`}
      style={{ left: clip.start * pps, width: Math.max(2, clip.duration * pps) }}
    >
      {clip.transitionIn ? <span className="absolute inset-y-0 left-0 w-1.5 bg-gradient-to-r from-amber-300/90 to-transparent" /> : null}
      {clip.transitionOut ? <span className="absolute inset-y-0 right-0 w-1.5 bg-gradient-to-l from-amber-300/90 to-transparent" /> : null}
      {clip.duration * pps > 30 ? <span className="block truncate pt-0.5">{photo ? "🖼 " : ""}{name}</span> : null}
      {clip.duration * pps > 60 ? <span className="block truncate opacity-80">{formatClock(clip.duration)}{speed ? `・${speed}` : ""}</span> : null}
    </button>
  );
}

function ClipPanel({ controller, view, clip, playhead, tool, setTool, onClose }: {
  controller: SessionController;
  view: ProjectView;
  clip: ClipView;
  playhead: number;
  tool: ClipTool;
  setTool: (tool: ClipTool) => void;
  onClose: () => void;
}) {
  const fps = view.fps;
  const analysis = clip.analysis;
  const asset = view.assetById.get(clip.assetId);
  const onMain = mainVideoTrack(view)?.clips.some((item) => item.id === clip.id) ?? false;
  const tools = CLIP_TOOLS.filter((item) => onMain || !item.main);
  const active = tools.some((item) => item.id === tool) ? tool : "cut";

  return (
    <div className="space-y-3" data-testid="clip-panel">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{asset?.name ?? clip.assetId}</div>
          <div className="font-mono text-xs text-slate-400 tabular-nums">
            {formatTimecode(clip.start, fps)} → {formatTimecode(clip.end, fps)}（{formatClock(clip.duration)}）・素材 {formatClock(clip.sourceStart)} 起
          </div>
        </div>
        <Button onClick={onClose}>完成</Button>
      </div>
      <ToolTabs label="片段工具" tools={tools} value={active} onChange={setTool} />
      {active === "cut" ? <CutTools controller={controller} view={view} clip={clip} playhead={playhead} onDeleted={onClose} /> : null}
      {active === "speed" ? <SpeedPicker controller={controller} view={view} clip={clip} playhead={playhead} /> : null}
      {active === "transition" ? <TransitionPicker controller={controller} view={view} clip={clip} /> : null}
      {active === "color" ? <ColorPicker controller={controller} view={view} clip={clip} /> : null}
      {active === "frame" ? <ClipFramePicker controller={controller} view={view} clip={clip} /> : null}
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
function CutTools({ controller, view, clip, playhead, onDeleted }: { controller: SessionController; view: ProjectView; clip: ClipView; playhead: number; onDeleted: () => void }) {
  const fps = view.fps;
  const analysis = clip.analysis;
  const inside = playhead > clip.start + EPSILON && playhead < clip.end - EPSILON;
  const [volume, setVolume] = useState(Math.round(clip.volume * 100));
  const volumeRef = useNativeChange<HTMLInputElement>((value) => {
    const next = Number(value) / 100;
    if (Math.abs(next - clip.volume) > EPSILON) controller.edit({ type: "set_clip_volume", clipId: clip.id, volume: next });
  });
  useLayoutEffect(() => setVolume(Math.round(clip.volume * 100)), [clip.volume]);
  const outside = "把播放頭移到片段中間";
  // 換順序只有主畫面軌：其他軌道（音樂、音效）沒有「前一段、後一段」的意思。
  const order = [...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start).map((item) => item.id);
  const index = order.indexOf(clip.id);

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
        <Button tone="danger" className="col-span-2" disabled={!analysis.canDelete} onClick={() => remove(true)}>刪除並補位</Button>
      </div>
      <label className="block text-sm">
        <span className="flex justify-between text-slate-300"><span>音量</span><span className="tabular-nums">{volume}%</span></span>
        <input ref={volumeRef} type="range" min={0} max={200} step={5} value={volume} disabled={!analysis.canMove} onChange={(event) => setVolume(Number(event.target.value))} className="w-full accent-amber-400" aria-label="音量" />
      </label>
      <Help summary="一格一格移、刪掉但留空隙">
        <div className="grid grid-cols-2 gap-2">
          <Button disabled={!analysis.canMove || frameOf(clip.start, fps) < 1} onClick={() => run({ type: "move_clip", clipId: clip.id, timelineStart: (frameOf(clip.start, fps) - 1) / fps })}>往前移 1 格</Button>
          <Button disabled={!analysis.canMove} onClick={() => run({ type: "move_clip", clipId: clip.id, timelineStart: (frameOf(clip.start, fps) + 1) / fps })}>往後移 1 格</Button>
          <Button disabled={!analysis.canMove} onClick={() => run({ type: "move_clip", clipId: clip.id, timelineStart: playhead })}>移到播放頭</Button>
          <Button tone="danger" disabled={!analysis.canDelete} onClick={() => remove(false)}>刪除（留空隙）</Button>
        </div>
        <p>留空隙：只拿掉這個片段，後面的東西位置不變（中間會是黑畫面）。</p>
        <p>補位：後面的片段往前補上；如果是主畫面軌，字幕、動態圖卡、導演台註記也會一起往前移（和 Editkin 的波紋刪除相同）。</p>
      </Help>
    </div>
  );
}

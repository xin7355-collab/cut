import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatClock, type ClipView, type GraphicView, type ProjectView, type TrackView } from "@cut/project-adapter";
import { lanesOf } from "../lib/lanes";
import type { TimelineBeat } from "../media/beatCuts";
import { mainVideoTrack } from "../media/plan";
import type { TimeRange } from "../media/silence";
import { titleNoun } from "../media/titleStyles";
import { isSelected, type Selection } from "../state/selection";
import { speedBadge } from "./SpeedPicker";

const RULER_HEIGHT = 22;
const ROW_HEIGHT = 48;
/** 聲音軌矮一點：配樂、音效、旁白都加的話有好幾條，照畫面那麼高會把工具擠出畫面。 */
const SOUND_ROW_HEIGHT = 32;
const CAPTION_ROW_HEIGHT = 40;
const TITLE_LANE_HEIGHT = 32;
/** 字卡最多排幾列：再多時間軸會把下面的工具擠出畫面。 */
const MAX_TITLE_LANES = 4;

function rulerStep(pps: number): number {
  return [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600].find((step) => step * pps >= 64) ?? 1200;
}

/** 有東西的軌道才佔一列（音樂、音效刪光了就收起來）；主畫面軌一定留著。 */
function visibleTracks(view: ProjectView): TrackView[] {
  const main = mainVideoTrack(view);
  return view.tracks.filter((track) => track.clips.length > 0 || track === main);
}

const rowHeight = (track: TrackView) => (track.kind === "audio" ? SOUND_ROW_HEIGHT : ROW_HEIGHT);

/** 時間軸：左右滑就是移動播放頭；點片段、字卡選起來，點字幕去改字。 */
export function Timeline({ view, pps, playhead, setPlayhead, selection, onSelectClip, onSelectTitle, openCaption, cutPreview, beats }: {
  view: ProjectView;
  /** 一秒幾個像素。 */
  pps: number;
  playhead: number;
  setPlayhead: (seconds: number) => void;
  selection: Selection | null;
  onSelectClip: (clip: ClipView, track: TrackView) => void;
  onSelectTitle: (title: GraphicView) => void;
  openCaption: (id: string) => void;
  cutPreview: readonly TimeRange[];
  /** 找到的音樂拍子（卡點）：標在時間尺上，自己剪的時候也看得到拍子在哪。 */
  beats: readonly TimelineBeat[] | null;
}) {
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

  const tracks = visibleTracks(view);
  const mainId = mainVideoTrack(view)?.id;
  const lanes = useMemo(() => lanesOf(view.graphics, MAX_TITLE_LANES), [view.graphics]);
  const laneCount = view.graphics.length ? Math.max(...lanes) + 1 : 0;
  const content = Math.max(view.duration, 0.5) * pps;
  const step = rulerStep(pps);
  const ticks = Array.from({ length: Math.floor(view.duration / step) + 1 }, (_, index) => index * step);
  /** 每一列從哪裡開始；最後一個是字幕列。 */
  const tops = tracks.reduce((list, track) => [...list, list.at(-1)! + rowHeight(track)], [RULER_HEIGHT]);
  const captionTop = tops.at(-1)!;
  // 自動接到片尾的音樂有好幾段，其實是同一首：選了就整首一起亮。
  const song = selection?.kind === "clip" ? tracks.flatMap((track) => track.clips).find((clip) => clip.id === selection.id)?.loop?.song : undefined;

  return (
    // isolate：裡面的 z-10、z-20 只在時間軸裡比高低，才不會蓋到捲動時停在上面的預覽和頁首。
    <div className="relative isolate select-none">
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
              {beats?.length ? <BeatMarks beats={beats} pps={pps} width={content} /> : null}
            </div>
            {tracks.map((track) => (
              <div key={track.id} className="relative border-b border-slate-800/70" style={{ height: rowHeight(track) }}>
                {track.clips.map((clip) => (
                  <ClipBlock key={clip.id} clip={clip} pps={pps} kind={track.kind} photo={view.assetById.get(clip.assetId)?.kind === "image"} locked={track.locked} name={view.assetById.get(clip.assetId)?.name ?? clip.assetId} selected={isSelected(selection, "clip", clip.id) || (song !== undefined && clip.loop?.song === song)} onSelect={() => onSelectClip(clip, track)} />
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
            {laneCount ? (
              <div className="relative border-t border-slate-800/70" style={{ height: laneCount * TITLE_LANE_HEIGHT }}>
                {view.graphics.map((title, index) => (
                  <TitleBlock key={title.id} title={title} pps={pps} lane={lanes[index]!} selected={isSelected(selection, "graphic", title.id)} onSelect={() => onSelectTitle(title)} />
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
      <div className="pointer-events-none absolute left-1 top-0">
        {tracks.map((track, index) => (
          <RowLabel key={track.id} top={tops[index]!}>{track.kind === "audio" ? "♪" : "▶"} {track.name}{track.locked ? " 🔒" : ""}</RowLabel>
        ))}
        <RowLabel top={captionTop}>字幕</RowLabel>
        {laneCount ? <RowLabel top={captionTop + CAPTION_ROW_HEIGHT}>字卡</RowLabel> : null}
      </div>
      <div className="pointer-events-none absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.8)]" />
    </div>
  );
}

/** 標記至少要隔這麼多像素，再擠就糊成一片。 */
const MIN_MARK_GAP = 5;

/** 拍子：小節的第一拍長一點。縮小時只畫小節、每四小節。一首歌好幾百拍，畫成一條路徑才不會讓時間軸變慢。 */
const BeatMarks = memo(function BeatMarks({ beats, pps, width }: { beats: readonly TimelineBeat[]; pps: number; width: number }) {
  const gap = ((beats.at(-1)!.time - beats[0]!.time) / Math.max(1, beats.length - 1)) * pps;
  const every = [1, 4, 16].find((step) => step * gap >= MIN_MARK_GAP);
  if (!every) return null;
  const path = beats.filter((beat) => beat.order % every === 0).map((beat) => `M${(beat.time * pps).toFixed(1)} ${RULER_HEIGHT}v${beat.order % 4 === 0 ? -10 : -5}`).join("");
  return (
    <svg className="pointer-events-none absolute inset-0 text-amber-300" width={width} height={RULER_HEIGHT} data-testid="beat-marks" aria-hidden>
      <path d={path} stroke="currentColor" strokeWidth={1.5} />
    </svg>
  );
});

function RowLabel({ top, children }: { top: number; children: ReactNode }) {
  return <span className="absolute whitespace-nowrap rounded bg-slate-950/80 px-1 text-[10px] text-slate-300" style={{ top: top + 2 }}>{children}</span>;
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
      {clip.duration * pps > 60 && kind !== "audio" ? <span className="block truncate opacity-80">{formatClock(clip.duration)}{speed ? `・${speed}` : ""}</span> : null}
    </button>
  );
}

function TitleBlock({ title, pps, lane, selected, onSelect }: { title: GraphicView; pps: number; lane: number; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      data-testid={`title-${title.id}`}
      aria-pressed={selected}
      aria-label={`${titleNoun(title)}：${title.text}`}
      onClick={onSelect}
      className={`absolute overflow-hidden rounded-md bg-fuchsia-800/90 px-1 text-left text-[11px] text-fuchsia-50 ${selected ? "z-10 ring-2 ring-white" : ""} ${title.supported ? "" : "border border-dashed border-amber-300/80"}`}
      style={{ left: title.start * pps, width: Math.max(3, title.duration * pps), top: lane * TITLE_LANE_HEIGHT + 2, height: TITLE_LANE_HEIGHT - 4 }}
    >
      {title.duration * pps > 20 ? <span className="block truncate">{title.text}</span> : null}
    </button>
  );
}

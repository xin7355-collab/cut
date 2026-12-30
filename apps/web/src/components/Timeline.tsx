import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatClock, type ClipView, type GraphicView, type ProjectView, type TrackView } from "@cut/project-adapter";
import { lanesOf } from "../lib/lanes";
import type { TimelineBeat } from "../media/beatCuts";
import { TILE } from "../media/filmstrip";
import { restStrips } from "../media/filmstripLoader";
import type { LinkedMedia } from "../media/library";
import { mainVideoTrack } from "../media/plan";
import type { TimeRange } from "../media/silence";
import { titleNoun } from "../media/titleStyles";
import { isSelected, type Selection } from "../state/selection";
import { ClipHandles, type ClipResizing } from "./ClipHandles";
import { ClipPictures, ClipWave, stripRange } from "./ClipStrip";
import { speedBadge } from "./SpeedPicker";

const RULER_HEIGHT = 22;
/** 片段上下各留幾個像素。 */
const CLIP_INSET = 4;
const ROW_HEIGHT = TILE + 2 * CLIP_INSET;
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

/** 正在拉片段的頭尾：時間軸本身不捲，用位移讓東西停在該停的地方。 */
interface Drag {
  /** 開始拉之前整條多長（像素）：變短時先不縮，瀏覽器才不會自己改捲動位置。 */
  content: number;
  shift: number;
}

/** 時間軸：左右滑就是移動播放頭；點片段、字卡選起來，點字幕去改字；選到的片段兩頭有把手可以拉長拉短。 */
export function Timeline({ view, media, pps, playhead, setPlayhead, selection, onSelectClip, onSelectTitle, openCaption, cutPreview, beats, resizing }: {
  /** 拉頭尾的時候是「現在放開會變成的樣子」。 */
  view: ProjectView;
  /** 手機上的檔案：有連結的片段才畫得出縮圖、波形。 */
  media: ReadonlyMap<string, LinkedMedia>;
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
  /** 選到的片段可以拉頭尾時才有。 */
  resizing: ClipResizing | null;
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
  // 縮圖從播放頭附近開始畫；播放頭還在動的時候先不畫。
  useEffect(() => restStrips(playhead), [playhead]);

  const [drag, setDrag] = useState<Drag | null>(null);
  const picked = selection?.kind === "clip" ? view.tracks.flatMap((track) => track.clips).find((clip) => clip.id === selection.id) : undefined;

  const taps = useRef(onSelectClip);
  taps.current = onSelectClip;
  /** 固定的函式：播放頭每動一下，片段才不用全部跟著重畫。 */
  const tapClip = useCallback((clip: ClipView, track: TrackView) => taps.current(clip, track), []);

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
  const song = picked?.loop?.song;
  const shift = drag?.shift ?? 0;
  /** 縮圖、波形只畫畫面上看得到的，加上前後各四分之三個畫面：滑過去時已經在了，也不用一直重畫。 */
  const page = width ? Math.round((playhead * pps - shift) / width) : 0;
  const [viewFrom, viewTo] = [(page - 1.25) * width, (page + 1.25) * width];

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
        <div style={{ width: Math.max(content, drag?.content ?? 0) + width, paddingLeft: width / 2, boxSizing: "border-box" }}>
          <div className="relative" style={{ width: content, transform: shift ? `translateX(${shift}px)` : undefined }}>
            <div className="relative border-b border-slate-800" style={{ height: RULER_HEIGHT }}>
              {ticks.map((tick) => (
                <span key={tick} className="absolute top-0 h-full border-l border-slate-700 pl-1 text-[10px] text-slate-400" style={{ left: tick * pps }}>{formatClock(tick)}</span>
              ))}
              {beats?.length ? <BeatMarks beats={beats} pps={pps} width={content} /> : null}
            </div>
            {tracks.map((track) => (
              <div key={track.id} className="relative border-b border-slate-800/70" style={{ height: rowHeight(track) }}>
                {track.clips.map((clip) => {
                  const range = stripRange(clip.start * pps, clip.duration * pps, viewFrom, viewTo);
                  return (
                    <ClipBlock
                      key={clip.id}
                      clip={clip}
                      track={track}
                      pps={pps}
                      fps={view.fps}
                      photo={view.assetById.get(clip.assetId)?.kind === "image"}
                      name={view.assetById.get(clip.assetId)?.name ?? clip.assetId}
                      selected={isSelected(selection, "clip", clip.id) || (song !== undefined && clip.loop?.song === song)}
                      linked={range ? media.get(clip.assetId) : undefined}
                      from={range?.from ?? 0}
                      to={range?.to ?? 0}
                      onTap={tapClip}
                    />
                  );
                })}
                {/* 斜線紅底：不只靠顏色分辨（色弱也看得出來）；不擋手指，照樣點得到底下的片段。 */}
                {track.id === mainId ? cutPreview.map((range, index) => (
                  <span
                    key={`${index}-${range.start}`}
                    data-testid="cut-mark"
                    className="pointer-events-none absolute top-0 bottom-0 z-20 border-x border-rose-300 bg-[repeating-linear-gradient(135deg,rgba(244,63,94,0.75)_0_4px,rgba(244,63,94,0.35)_4px_8px)]"
                    style={{ left: range.start * pps, width: Math.max(2, (range.end - range.start) * pps) }}
                  />
                )) : null}
                {resizing && picked?.trackId === track.id ? (
                  <ClipHandles
                    clip={picked}
                    name={view.assetById.get(picked.assetId)?.name ?? picked.assetId}
                    pps={pps}
                    fps={view.fps}
                    playhead={playhead}
                    frame={scroller}
                    ranges={resizing.ranges}
                    onGrab={resizing.onGrab}
                    onDrag={(edge, result, pan) => {
                      resizing.onDrag(edge, result, pan);
                      // 拉主畫面的開頭：後面的不動，前面的跟著手指走（片段在時間軸的起點其實沒變，是整條往右移）。
                      const moved = track.id === mainId && edge === "start" ? (resizing.length - result.seconds) * pps : 0;
                      setDrag((current) => ({ content: current?.content ?? content, shift: moved - pan }));
                    }}
                    onDrop={(edge, seconds) => {
                      setDrag(null);
                      resizing.onDrop(edge, seconds);
                    }}
                  />
                ) : null}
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
      {/* 放在時間尺上：手指擋住片段、下面又可能被分頁列蓋住，這裡才看得到。 */}
      {resizing?.text ? (
        <p className="pointer-events-none absolute inset-x-0 top-0 z-30 text-center text-xs text-amber-100 tabular-nums" role="status" data-testid="resize-text">
          <span className="inline-block rounded-md bg-slate-950/95 px-2 py-0.5 ring-1 ring-amber-400/60">{resizing.text}</span>
        </p>
      ) : null}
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

const ClipBlock = memo(function ClipBlock({ clip, track, pps, fps, photo, name, selected, linked, from, to, onTap }: {
  clip: ClipView;
  track: TrackView;
  pps: number;
  fps: number;
  photo: boolean;
  name: string;
  selected: boolean;
  /** 在畫面附近、檔案有連結的才有：畫縮圖或波形，from～to 是要畫的範圍。 */
  linked: LinkedMedia | undefined;
  from: number;
  to: number;
  onTap: (clip: ClipView, track: TrackView) => void;
}) {
  const { kind, locked } = track;
  const width = clip.duration * pps;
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
      onClick={() => onTap(clip, track)}
      className={`absolute overflow-hidden rounded-md px-1 text-left text-[11px] leading-tight ${color} ${selected ? "z-10 ring-2 ring-white" : ""} ${locked ? "opacity-50" : ""} ${limited ? "border border-dashed border-amber-300/80" : ""}`}
      style={{ left: clip.start * pps, width: Math.max(2, width), top: CLIP_INSET, bottom: CLIP_INSET }}
    >
      {!linked ? null : kind === "audio" ? (
        <ClipWave clip={clip} linked={linked} pps={pps} fps={fps} from={from} to={to} height={SOUND_ROW_HEIGHT - 2 * CLIP_INSET} />
      ) : (
        <ClipPictures clip={clip} linked={linked} pps={pps} fps={fps} from={from} to={to} />
      )}
      {clip.transitionIn ? <span className="absolute inset-y-0 left-0 w-1.5 bg-gradient-to-r from-amber-300/90 to-transparent" /> : null}
      {clip.transitionOut ? <span className="absolute inset-y-0 right-0 w-1.5 bg-gradient-to-l from-amber-300/90 to-transparent" /> : null}
      {/* 有縮圖就不寫檔名（IMG_1234 看不出是什麼，還會蓋住畫面）；聲音沒有畫面，名字要留著。 */}
      {width > 30 ? <span className={`relative block truncate pt-0.5 ${kind === "audio" ? "[text-shadow:0_0_3px_#022c22,0_0_3px_#022c22]" : "peer-data-drawn:hidden"}`}>{photo ? "🖼 " : ""}{name}</span> : null}
      {width > 60 && kind !== "audio" ? (
        <span className="block w-fit max-w-full truncate opacity-80 peer-data-drawn:absolute peer-data-drawn:bottom-0.5 peer-data-drawn:left-0.5 peer-data-drawn:rounded peer-data-drawn:bg-black/60 peer-data-drawn:px-1 peer-data-drawn:text-[10px] peer-data-drawn:opacity-100">
          {formatClock(clip.duration)}{clip.side ? `・並排 ${clip.side.others.length + 1}` : ""}{speed ? `・${speed}` : ""}
        </span>
      ) : null}
    </button>
  );
});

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

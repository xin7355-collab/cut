import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { alignTime, formatTimecode, type ClipView, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { songOf } from "../media/addMusic";
import type { TimelineBeat } from "../media/beatCuts";
import { useMedia } from "../media/library";
import { clipCentrePatch } from "../media/overlayPlace";
import { mainVideoTrack, visualSegments } from "../media/plan";
import type { ToolPlace } from "../media/preflight";
import { loadShortPrefs, saveShortPrefs, type ShortPrefs } from "../media/shortPrefs";
import type { TimeRange } from "../media/silence";
import { moveTitlePatch, titleNoun } from "../media/titleStyles";
import { measureText } from "../media/titles";
import { revealBelow, uncover } from "../lib/scroll";
import { playheadToShow, type Selection, type Span } from "../state/selection";
import { useClipResize } from "../state/useResize";
import { CopyProgress, MediaNotice } from "./media";
import { AIDirector } from "./AIDirector";
import { AutoShort } from "./AutoShort";
import { AddMedia } from "./AddMedia";
import { AddMusic } from "./AddMusic";
import { AddSound } from "./AddSound";
import { BadTakes } from "./BadTakes";
import { BeatCut } from "./BeatCut";
import { ClipOrder } from "./ClipOrder";
import { ClipPanel, placeOfClip, type ClipTool } from "./ClipPanel";
import { StripsHeld } from "./ClipStrip";
import { CoverPhoto } from "./CoverPhoto";
import { EditOrders } from "./EditOrders";
import { FollowAll } from "./FollowPeople";
import { CanvasPicker } from "./FramePicker";
import { Mosaic } from "./Mosaic";
import { MyStyles } from "./MyStyles";
import { OverlayTools } from "./OverlayTools";
import { PreviewPlayer, type PreviewControls } from "./PreviewPlayer";
import { Prompter } from "./Prompter";
import { recordingBar, RecordingCountdown, RecordVoice, useNarration } from "./RecordVoice";
import { ChangeVoices } from "./SoundTools";
import { PairPhotos } from "./SidePicker";
import { SilenceCut } from "./SilenceCut";
import { SlowZoomAll } from "./SlowZoom";
import { SteadyAll } from "./Steady";
import { Timeline } from "./Timeline";
import { TitlePanel } from "./TitlePanel";
import { Button, Card, STICKY_PREVIEW, ToolTabs } from "./ui";
import { Versions } from "./Versions";

const ZOOM_LEVELS = [2, 4, 8, 16, 32, 64, 128, 256, 512];
const EPSILON = 1e-6;

/** 沒有選東西時的工具：對整支影片做的事。 */
export type ProjectTool = "add" | "sound" | "overlay" | "order" | "whole" | "auto";

interface TimelineProps {
  controller: SessionController;
  view: ProjectView;
  playhead: number;
  setPlayhead: (seconds: number) => void;
  selection: Selection | null;
  setSelection: (selection: Selection | null) => void;
  clipTool: ClipTool;
  setClipTool: (tool: ClipTool) => void;
  projectTool: ProjectTool;
  setProjectTool: (tool: ProjectTool) => void;
  /** 打開時直接到這個工具（到了就設回 null）。 */
  toTool: RefObject<ToolPlace | null>;
  openCaption: (id: string) => void;
}

/** 剪接點：片段、字幕、字卡的頭尾。手機上用「跳到上／下一個剪接點」比用手指拖更準。 */
function editPoints(view: ProjectView): number[] {
  const points = new Set<number>([0, view.duration]);
  const add = (items: readonly { start: number; end: number }[]) => items.forEach((item) => points.add(item.start).add(item.end));
  for (const track of view.tracks) add(track.clips);
  add(view.captions);
  add(view.graphics);
  return [...points].sort((a, b) => a - b);
}

function fitZoom(duration: number, width: number): number {
  const ideal = (Math.max(width, 280) * 1.5) / Math.max(duration, 1);
  return ZOOM_LEVELS.reduce((best, level) => (Math.abs(Math.log(level / ideal)) < Math.abs(Math.log(best / ideal)) ? level : best), ZOOM_LEVELS[0]!);
}

export function TimelineTab(props: TimelineProps) {
  const { view, playhead, setPlayhead, controller, selection, setSelection } = props;
  const { fps } = view;
  const [zoom, setZoom] = useState(() => fitZoom(view.duration, typeof window === "undefined" ? 360 : window.innerWidth));
  const points = useMemo(() => editPoints(view), [view]);
  const clip = useMemo(() => (selection?.kind === "clip" ? view.tracks.flatMap((track) => track.clips).find((item) => item.id === selection.id) : undefined), [view, selection]);
  const title = useMemo(() => (selection?.kind === "graphic" ? view.graphics.find((item) => item.id === selection.id) : undefined), [view, selection]);
  const selected = clip !== undefined || title !== undefined;
  const aligned = alignTime(playhead, fps);

  const stepFrames = (frames: number) => setPlayhead(Math.min(view.duration, Math.max(0, (Math.round(playhead * fps) + frames) / fps)));
  const jump = (direction: -1 | 1) => {
    const target = direction < 0 ? [...points].reverse().find((point) => point < aligned - EPSILON) : points.find((point) => point > aligned + EPSILON);
    if (target !== undefined) setPlayhead(target);
  };
  const zoomIndex = ZOOM_LEVELS.indexOf(zoom);
  const session = controller.session!;
  const media = useMedia(session.key);
  const segments = useMemo(() => visualSegments(view), [view]);
  const linkedAny = segments.some((segment) => media.has(segment.assetId));
  /**
   * 自動剪空白、AI 剪輯導演、卡點、找拍壞的算出來、還沒套用的「會被剪掉的地方」：畫在主畫面軌上讓使用者先看。
   * 每個工具各一格：一個收掉預覽時不會把別的也清掉。
   */
  const [previews, setPreviews] = useState<Partial<Record<"silence" | "director" | "beat" | "bad", TimeRange[] | null>>>({});
  const previewSilence = useCallback((ranges: TimeRange[] | null) => setPreviews((current) => ({ ...current, silence: ranges })), []);
  const previewDirector = useCallback((ranges: TimeRange[] | null) => setPreviews((current) => ({ ...current, director: ranges })), []);
  const previewBeat = useCallback((ranges: TimeRange[] | null) => setPreviews((current) => ({ ...current, beat: ranges })), []);
  const previewBad = useCallback((ranges: TimeRange[] | null) => setPreviews((current) => ({ ...current, bad: ranges })), []);
  const cutPreview = useMemo(() => Object.values(previews).flatMap((ranges) => ranges ?? []), [previews]);
  const [beats, setBeats] = useState<TimelineBeat[] | null>(null);
  /** 這一組工具正在列要自己看的東西（拍壞的畫面、剛剪好的結果、沒遮好的地方）：預覽要停在上方，按「看」才看得到。 */
  const [reviewing, setReviewing] = useState<Partial<Record<ProjectTool, boolean>>>({});
  const [shortPrefs, setShortPrefs] = useState(() => loadShortPrefs());
  const chooseShort = useCallback((next: ShortPrefs) => {
    setShortPrefs(next);
    saveShortPrefs(next);
  }, []);

  const player = useRef<PreviewControls>(null);
  const narration = useNarration(controller, view, aligned, setPlayhead, player);
  // 錄旁白時不能拉：時間軸的長度一變，正在錄的聲音就對不上了。
  const { draft, resizing } = useClipResize({ controller, view, clip: narration.phase.kind === "idle" ? clip : undefined, setPlayhead, stop: () => player.current?.stop() });
  /** 時間軸和預覽畫的：拉到一半時是「現在放開會變成的樣子」。 */
  const shown = draft?.view ?? view;
  const shownAt = draft?.time ?? aligned;

  /** 選了東西時停在畫面上方的預覽，和它下面的編輯面板。 */
  const preview = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const reveal = useRef(false);
  // 剛加上的東西：面板出現在原本那一排工具的位置，上半部會被停住的預覽擋到。捲一下讓整個面板露出來，才看得到可以改什麼。
  // 點片段選起來的：預覽停到上方時可能剛好蓋住時間軸，剛點的片段不見了，也拉不到它的頭尾。
  useLayoutEffect(() => {
    if (reveal.current && panel.current) revealBelow(panel.current, preview.current);
    else if (selection && rows.current) uncover(rows.current, preview.current);
    reveal.current = false;
  }, [selection]);

  const tools = useRef<HTMLDivElement>(null);
  const mosaic = useRef<HTMLDivElement>(null);
  const { toTool } = props;
  const [arrive] = useState(() => toTool.current);
  // 換分頁時整頁會先回到頂端（App 的 layout effect），這裡要等它做完。
  useEffect(() => {
    const place = arrive === "sound" ? tools.current : arrive ? mosaic.current : null;
    if (place) revealBelow(place, null);
    toTool.current = null;
  }, [arrive, toTool]);

  /** 列出找到的東西時預覽停在上方：把清單捲到預覽下面，才不會被蓋住。 */
  const review = useCallback((tool: ProjectTool, list: HTMLElement | null) => {
    setReviewing((before) => ({ ...before, [tool]: list !== null }));
    if (list) requestAnimationFrame(() => revealBelow(list, preview.current));
  }, []);
  const reviewAuto = useCallback((list: HTMLElement | null) => review("auto", list), [review]);
  const reviewWhole = useCallback((list: HTMLElement | null) => review("whole", list), [review]);

  /** 按「看」：播放頭移過去。小螢幕的預覽不會停在上方，捲回去才看得到。 */
  const lookAt = (time: number) => {
    setPlayhead(alignTime(time, fps));
    const box = preview.current;
    if (box && getComputedStyle(box).position !== "sticky") revealBelow(box, null);
  };

  /** 整支換成剪好的短影音：從頭看，時間軸的縮放也重新調到剛好（十分鐘的刻度看不到 30 秒的片段）。 */
  const startOver = (seconds: number) => {
    lookAt(0);
    setZoom(fitZoom(seconds, window.innerWidth));
  };

  /** 字卡、疊加的畫面：選起來，順便把播放頭移到看得到它的地方。 */
  const show = (next: Selection, span: Span) => {
    setSelection(next);
    setPlayhead(playheadToShow(span, playhead));
  };
  const added = (next: Selection, span: Span) => {
    reveal.current = true;
    if (next.kind === "clip") props.setClipTool("frame");
    show(next, span);
  };
  const toggleClip = (tapped: ClipView) => {
    // 自動接到片尾的音樂，點哪一段都是選整首；後面幾段會隨影片長度增減，選第一段才不會突然不見。
    const picked = songOf(view, tapped)[0]!;
    if (picked.id === clip?.id) setSelection(null);
    else if (placeOfClip(view, picked.id) === "overlay") show({ kind: "clip", id: picked.id }, picked);
    else setSelection({ kind: "clip", id: picked.id });
  };

  /** 在預覽上拖著移動：放開手指時存成一筆修改。 */
  const move = (target: Selection, dx: number, dy: number) => {
    if (target.kind === "graphic") {
      const moved = view.graphics.find((item) => item.id === target.id);
      if (moved) controller.edit({ type: "batch", label: `移動${titleNoun(moved)}`, commands: [{ type: "update_motion_graphic", graphicId: moved.id, patch: moveTitlePatch(moved, dx, dy, view, measureText) }] });
      return;
    }
    const moved = view.tracks.flatMap((track) => track.clips).find((item) => item.id === target.id);
    if (!moved) return;
    const patch = clipCentrePatch(view.width / 2 + moved.transform.x + dx, view.height / 2 + moved.transform.y + dy, view);
    controller.edit({ type: "batch", label: "移動畫面", commands: [{ type: "update_clip_transform", clipId: moved.id, patch }] });
  };

  const hasClips = Boolean(mainVideoTrack(view)?.clips.length);
  // 電腦專案沒連結影片時不能加素材（加進來也沒有檔案可以帶回電腦），整組不顯示。
  const groups: Array<{ id: ProjectTool; label: string }> = [
    ...(linkedAny ? [{ id: "add" as const, label: "加入" }] : []),
    ...(hasClips && linkedAny ? [{ id: "sound" as const, label: "聲音" }] : []),
    ...(hasClips ? [{ id: "overlay" as const, label: "疊加" }] : []),
    { id: "order", label: "順序" },
    { id: "whole", label: "整支" },
    ...(hasClips ? [{ id: "auto" as const, label: "自動" }] : []),
  ];
  const group = groups.some((item) => item.id === props.projectTool) ? props.projectTool : groups[0]!.id;

  return (
    <Card className="group/tab space-y-3 px-0 pb-3">
      {/* 有連結影片才顯示預覽；電腦專案沒有影片時不佔版面。手機專案重新整理後提示重新選影片。 */}
      {linkedAny ? (
        <>
          <div ref={preview} className={selected || reviewing[group] ? STICKY_PREVIEW : ""}>
            <PreviewPlayer
              sessionKey={session.key}
              view={shown}
              doc={draft?.doc ?? session.history.present}
              playhead={draft?.time ?? playhead}
              setPlayhead={setPlayhead}
              selection={selection}
              onSelect={setSelection}
              onMove={move}
              controls={player}
              overlay={<RecordingCountdown phase={narration.phase} />}
              bar={recordingBar(narration)}
            />
          </div>
          {narration.prompt ? <Prompter prompt={narration.prompt} onJump={narration.jump} /> : null}
          <CopyProgress sessionKey={session.key} />
        </>
      ) : session.origin === "phone" && segments.length ? (
        <div className="px-4"><MediaNotice sessionKey={session.key} view={view} /></div>
      ) : null}
      <div className="px-4">
        <div className="flex items-baseline justify-between">
          <div className="font-mono text-3xl tabular-nums" data-testid="timecode">{formatTimecode(shownAt, fps)}</div>
          <div className="font-mono text-sm text-slate-400 tabular-nums">/ {formatTimecode(shown.duration, fps)}</div>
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
      <div ref={rows}>
        <Timeline
          view={shown}
          media={media}
          pps={zoom}
          playhead={playhead}
          setPlayhead={setPlayhead}
          selection={selection}
          onSelectClip={toggleClip}
          onSelectTitle={(picked) => (picked.id === title?.id ? setSelection(null) : show({ kind: "graphic", id: picked.id }, picked))}
          openCaption={props.openCaption}
          cutPreview={cutPreview}
          beats={beats}
          resizing={resizing}
        />
      </div>
      <div className="flex items-center justify-between gap-2 px-4">
        <Button tone="ghost" aria-label="縮小時間軸" disabled={zoomIndex <= 0} onClick={() => setZoom(ZOOM_LEVELS[zoomIndex - 1] ?? zoom)}>－</Button>
        <span className="text-xs text-slate-400">{resizing ? "拉片段兩頭的白色把手，調整長短" : "左右滑動時間軸移動播放頭"}</span>
        <Button tone="ghost" aria-label="放大時間軸" disabled={zoomIndex >= ZOOM_LEVELS.length - 1} onClick={() => setZoom(ZOOM_LEVELS[zoomIndex + 1] ?? zoom)}>＋</Button>
      </div>
      {linkedAny ? <StripsHeld /> : null}
      {selected ? (
        <div ref={panel} className="px-4">
          {clip ? (
            <ClipPanel key={clip.id} controller={controller} view={view} clip={clip} playhead={aligned} tool={props.clipTool} setTool={props.setClipTool} onSelect={(id) => setSelection({ kind: "clip", id })} onShow={show} onClose={() => setSelection(null)} />
          ) : title ? (
            <TitlePanel key={title.id} controller={controller} view={view} title={title} playhead={aligned} onAdded={added} onClose={() => setSelection(null)} />
          ) : null}
        </div>
      ) : null}
      {/* 選了東西、換到別組時只是藏起來、不拆掉：分析到一半的聲音、AI 已經給的建議（用掉了免費次數）才不會不見。 */}
      <div ref={tools} className="space-y-3 px-4" hidden={selected} data-testid="project-tools">
        <p className="text-sm text-slate-400">點時間軸上的片段，可以分割、變速、加轉場和濾鏡；點紫色方塊改字幕。</p>
        <ToolTabs label="整支影片的工具" tools={groups} value={group} onChange={props.setProjectTool} />
        {linkedAny ? <div hidden={group !== "add"}><AddMedia controller={controller} view={view} playhead={aligned} /></div> : null}
        {hasClips && linkedAny ? (
          <div className="space-y-2" hidden={group !== "sound"}>
            <AddMusic controller={controller} view={view} playhead={aligned} active={group === "sound" && !selected} />
            <BeatCut controller={controller} view={view} active={group === "sound" && !selected} onPreview={previewBeat} onBeats={setBeats} />
            <AddSound controller={controller} view={view} playhead={aligned} />
            <RecordVoice controller={controller} narration={narration} view={view} playhead={aligned} />
            <ChangeVoices controller={controller} view={view} />
          </div>
        ) : null}
        {hasClips ? <div hidden={group !== "overlay"}><OverlayTools controller={controller} view={view} playhead={aligned} linked={linkedAny} onAdded={added} /></div> : null}
        <div hidden={group !== "order"}>
          <ClipOrder
            controller={controller}
            view={view}
            onSelect={(picked) => {
              setSelection({ kind: "clip", id: picked.id });
              setPlayhead(picked.start);
            }}
          />
        </div>
        <div className="space-y-2" hidden={group !== "whole"}>
          {hasClips ? <CanvasPicker controller={controller} view={view} /> : null}
          {hasClips ? <PairPhotos controller={controller} view={view} /> : null}
          {hasClips && linkedAny ? <FollowAll controller={controller} view={view} /> : null}
          {hasClips && linkedAny ? <SteadyAll controller={controller} view={view} /> : null}
          {hasClips ? <SlowZoomAll controller={controller} view={view} /> : null}
          {hasClips && linkedAny ? <div ref={mosaic}><Mosaic controller={controller} view={view} playhead={aligned} setPlayhead={setPlayhead} onShow={lookAt} onReview={reviewWhole} arrive={arrive} /></div> : null}
          <MyStyles controller={controller} view={view} />
          {linkedAny ? <CoverPhoto controller={controller} view={view} playhead={aligned} setPlayhead={setPlayhead} /> : null}
          <Versions controller={controller} view={view} />
        </div>
        <div className="space-y-2" hidden={group !== "auto"}>
          {hasClips && linkedAny ? <AutoShort controller={controller} view={view} prefs={shortPrefs} onPrefs={chooseShort} onReview={reviewAuto} onDone={startOver} /> : null}
          {/* 字幕、順序、風格這些不用看影片也能改：電腦專案沒連結影片也能用。 */}
          {hasClips ? <EditOrders controller={controller} view={view} prefs={shortPrefs} onPrefs={chooseShort} onReview={reviewAuto} onDone={startOver} /> : null}
          {/* 看字幕挑句子不需要影片：電腦專案也能用（剪完帶回電腦用 Editkin 輸出）。先挑句子、再剪空白，所以排在前面。 */}
          {hasClips ? <AIDirector controller={controller} view={view} onPreview={previewDirector} /> : null}
          {/* 要有連結的影片才量得到聲音。 */}
          {linkedAny ? <SilenceCut controller={controller} view={view} onPreview={previewSilence} /> : null}
          {linkedAny ? <BadTakes controller={controller} view={view} onPreview={previewBad} onReview={reviewAuto} onShow={lookAt} /> : null}
        </div>
      </div>
      {!view.editable.timeline ? <p className="px-4 text-sm text-amber-300">⛔ {view.editable.reasons[0]}</p> : null}
    </Card>
  );
}

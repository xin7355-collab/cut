import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type MouseEvent, type ReactNode, type Ref } from "react";
import { timelineOffsetAt, type GraphicView, type JsonObject, type ProjectView } from "@cut/project-adapter";
import { takeSound } from "../media/audioOut";
import { captionDrawStyle } from "../media/captions";
import { gradeKey } from "../media/color";
import { GraderPool } from "../media/colorGl";
import { mediaUrl, useMedia, type LinkedMedia } from "../media/library";
import { duckGain } from "../media/mastering";
import { blockedNote, guardPlayback, retryPreview, useMediaServerVersion } from "../media/mediaServer";
import { clipBox, hits, placeOf, titleBox, type PlacedBox } from "../media/overlayPlace";
import {
  besideOf, duckWindows, isAnimated, isStepped, mainSounds, needsPerson, overlaySegments, segmentIndexAt, sourceSizeOf, sourceTimeAt, titlesOf, trackSounds, visualSegments, type Segment, type VisualSegment,
} from "../media/plan";
import { PLAYER_COUNT, PreviewSounds, setPlaybackSpeed } from "../media/previewSounds";
import { PreviewCaptions, PreviewOverlays, PreviewTitles } from "../media/previewOverlays";
import { CPU_PREVIEW_INTERVAL_MS, CPU_PREVIEW_PIXELS, PREVIEW_PIXELS, PreviewStage, previewPixels } from "../media/previewStage";
import { cssPlacementOf, type Size } from "../media/placement";
import { labelFonts } from "../media/sidePicture";
import { framingAt, needsStage, segmentEffectAt } from "../media/stage";
import { isUnder, measureText, underAt } from "../media/titles";
import { containRect, NO_EFFECT, outward, type Rect } from "../media/transitions";
import { useFonts } from "../media/useFonts";
import { useVoice } from "../media/useVoice";
import { isSelected, type Selection } from "../state/selection";
import { toast } from "../lib/toast";
import { useFrameBox } from "../lib/useFrameBox";
import { PreviewHandle } from "./PreviewHandle";
import { Button } from "./ui";
import { VisionNote } from "./VisionNote";

/** 從外面控制預覽（錄旁白時一邊播一邊錄）。 */
export interface PreviewControls {
  /** 一定要在點擊當下呼叫：iPhone 只在那時允許網頁之後自己開始播、開始出聲。 */
  unlock(): void;
  /**
   * 從第 time 秒播到最後。silent：都不出聲（喇叭的聲音才不會又被錄進去）。
   * 換片段時頓了一下就跳過那一點點：照實際的時間走，錄的聲音和畫面才不會越差越多。
   */
  play(time: number, silent: boolean): boolean;
  stop(): void;
  playing(): boolean;
  /** 播到第幾秒（shown），是什麼時候看到的（at，performance.now()）；畫面還沒開始動、沒在播是 null。 */
  position(): { shown: number; at: number } | null;
}

interface PreviewProps {
  sessionKey: string;
  view: ProjectView;
  doc: JsonObject;
  playhead: number;
  setPlayhead: (seconds: number) => void;
  selection: Selection | null;
  /** 在畫面上點選字卡、圖片、子母畫面。沒有給就只能看（字幕分頁）。 */
  onSelect?: (selection: Selection | null) => void;
  /** 把選到的拖到別的位置（專案像素）。 */
  onMove?: (selection: Selection, dx: number, dy: number) => void;
  controls?: Ref<PreviewControls>;
  /** 蓋在畫面上的東西（錄音前的倒數）。 */
  overlay?: ReactNode;
  /** 有給就換掉下面的播放鈕（錄音中的狀態與停止鈕）。 */
  bar?: ReactNode;
}

/** 疊在主畫面上、可以在預覽上點選、拖動的東西。 */
interface Placed {
  selection: Selection;
  box: PlacedBox;
  label: string;
  movable: boolean;
}

/** 影片、照片放進預覽框佔的範圍；還沒讀到它的大小是 null。 */
function pictureRect(element: HTMLVideoElement | HTMLImageElement | null, box: Size): Rect | null {
  const video = element instanceof HTMLVideoElement;
  const width = video ? element.videoWidth : (element?.naturalWidth ?? 0);
  const height = video ? element.videoHeight : (element?.naturalHeight ?? 0);
  return width && height && box.width ? outward(containRect(width, height, box)) : null;
}

const px = ({ x, y, width, height }: Rect) => ({ left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });

/** 播放時更新播放頭的間隔：每格都更新會讓整條時間軸跟著重畫，舊 iPhone 會掉格。 */
const REPORT_INTERVAL_MS = 66;
/** 使用者在播放中自己拖了時間軸（差距超過這個秒數）就停下來，讓他看停住的畫面。 */
const SCRUB_THRESHOLD = 0.3;

/**
 * video：<video> 在播一段影片，時間跟著影片走。
 * timer：照片、空隙、還沒連結的片段——畫面不會動，用時鐘讓時間自己走；index 是正在顯示的那一段（空隙是 -1）。
 * 倒轉和定格也用時鐘：<video> 不會倒著播，倒轉是一格一格往回跳（預覽會一頓一頓的，輸出是順的）。
 */
type Mode = { kind: "video"; index: number } | { kind: "timer"; index: number; wallStart: number; timeStart: number };

/**
 * 預覽：停住時顯示播放頭那一格，播放時一段接一段播。用同一個 <video> 換來源，
 * iPhone 只要第一次是使用者按下播放，之後換片段自動接著播也不會被擋。照片用 <img> 整段顯示同一張；
 * 聲音軌（音樂、旁白、音效）另外跟著播放頭走（PreviewSounds）。疊在上面的畫面、字卡各畫在一張透明的畫布上（previewOverlays.ts）。
 * 只是「看起來對」的預覽：換段時可能停頓一下，正式畫質以輸出的 MP4 為準。
 */
export function PreviewPlayer({ sessionKey, view, doc, playhead, setPlayhead, selection, onSelect, onMove, controls, overlay, bar }: PreviewProps) {
  const media = useMedia(sessionKey);
  /** 影片網址能不能用、哪支改回 blob: 了：變了就重新載入停住時的那一格（mediaServer.ts）。 */
  const serverVersion = useMediaServerVersion();
  const segments = useMemo(() => visualSegments(view), [view]);
  const sounds = useMemo(() => trackSounds(view), [view]);
  /** 主畫面每一段影片本身的聲音怎麼放。 */
  const videoSounds = useMemo(() => mainSounds(view), [view]);
  const ducks = useMemo(() => duckWindows(view), [view]);
  const overlays = useMemo(() => overlaySegments(view), [view]);
  const titles = useMemo(() => titlesOf(view), [view]);
  const staged = useMemo(() => needsStage(segments, view, ({ assetId }) => sourceSizeOf(view, media, assetId), titles), [segments, view, media, titles]);
  const style = useMemo(() => captionDrawStyle(doc), [doc]);
  const words = useMemo(() => [...titles, ...labelFonts(segments)], [titles, segments]);
  const fontEpoch = useFonts(style, view.captions, words);
  const { captions, karaoke } = view;
  const voice = useVoice(view, media, karaoke !== null && captions.length > 0);
  const looks = useMemo(() => ({ style, karaoke, voice }), [style, karaoke, voice]);
  const { wrapper, box } = useFrameBox(view);
  const video = useRef<HTMLVideoElement>(null);
  /** 聲音軌的播放器（不顯示）放在這裡面。 */
  const soundHost = useRef<HTMLDivElement>(null);
  const soundPlayer = useRef<PreviewSounds | null>(null);
  const captionCanvas = useRef<HTMLCanvasElement>(null);
  const captionPlayer = useRef<PreviewCaptions | null>(null);
  /** 子母畫面、圖片、浮水印：畫布，和放看不見的 <video> 的地方。 */
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const overlayHost = useRef<HTMLDivElement>(null);
  const overlayPlayer = useRef<PreviewOverlays | null>(null);
  const titleCanvas = useRef<HTMLCanvasElement>(null);
  const titlePlayer = useRef<PreviewTitles | null>(null);
  /** 正在預覽上拖著的東西移了多少（專案像素）：放開手指才寫進專案。 */
  const drag = useRef<{ selection: Selection; dx: number; dy: number } | null>(null);
  /** 影片和照片外面那一層：片段的位置（縮放、旋轉、位移、不透明度）與轉場效果套在這層。 */
  const layer = useRef<HTMLDivElement>(null);
  const flash = useRef<HTMLDivElement>(null);
  const photo = useRef<HTMLImageElement>(null);
  /** 套了濾鏡的畫面（蓋在影片或照片上面）。 */
  const graded = useRef<HTMLCanvasElement>(null);
  const graders = useRef<GraderPool | null>(null);
  /** 整個畫面用畫布畫（有滑動、溶解這類轉場、去背時）。 */
  const stageCanvas = useRef<HTMLCanvasElement>(null);
  /** 並排的其他格，看不見的 <video> 放在這裡面。 */
  const stageHost = useRef<HTMLDivElement>(null);
  const stage = useRef<PreviewStage | null>(null);
  /** 最後畫的是哪個來源、哪個時間點、哪組濾鏡：沒變就不重畫。 */
  const gradeState = useRef({ stamp: "", source: "", lastCpu: 0 });
  const [playing, setPlaying] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  /** 正在顯示的照片網址（不是照片時是 null）。 */
  const [still, setStill] = useState<string | null>(null);
  const state = useRef({
    mode: null as Mode | null, frame: 0, lastReport: 0, reported: playhead, pendingSeek: null as number | null,
    /** 從第幾秒開始播；畫面真的動了之後，最後播到第幾秒、什麼時候。剛按下播放時影片會先頓一下，還沒動的不算。 */
    from: 0, shown: null as { shown: number; at: number } | null,
    /** 錄旁白時：不出聲；照實際的時間走（keepTime），起點是畫面開始動的那一刻（clock）。 */
    silent: false, keepTime: false, clock: null as { shown: number; at: number } | null,
  });
  /** 停住時看哪一格：播放頭在最尾端（剛播完、跳到結尾）時那裡已經沒有畫面，看最後一格，不要一片黑。 */
  const shown = Math.min(playhead, Math.max(0, view.duration - 1 / view.fps));
  const latest = useRef({ segments, overlays, titles, looks, sounds, videoSounds, ducks, media, view, setPlayhead, box, shown });
  latest.current = { segments, overlays, titles, looks, sounds, videoSounds, ducks, media, view, setPlayhead, box, shown };

  const anyLinked = segments.some((segment) => media.has(segment.assetId));
  const current = segmentIndexAt(segments, shown);
  const currentSegment = current >= 0 ? segments[current]! : null;
  const currentMissing = currentSegment !== null && !media.has(currentSegment.assetId);
  /** 並排的其他格有的還沒連結（自己那一格有）。 */
  const besideMissing = !currentMissing && currentSegment !== null && besideOf(currentSegment).some(({ assetId }) => !media.has(assetId));
  // 每次畫面更新都重算（serverVersion 變了也會重畫）：太大先不預覽時，說明原因和還能做什麼。
  const currentBlocked = (currentSegment ? [currentSegment, ...besideOf(currentSegment)] : []).reduce<ReturnType<typeof blockedNote>>((note, { assetId }) => {
    const linked = media.get(assetId);
    return note ?? (linked ? blockedNote(linked.file, linked.info.kind) : null);
  }, null);
  /** 播放頭這一刻有要用 AI 去背的畫面；有要躲在人後面的字。 */
  const cutsPerson = [currentSegment, ...overlays.map((list) => list[segmentIndexAt(list, shown)])].some((segment) => segment?.person);
  const hidesTitle = currentSegment !== null && needsPerson(currentSegment, underAt(titles, shown).length > 0);

  const seek = useCallback((element: HTMLVideoElement, target: number) => {
    // 還在讀檔或上一次跳轉還沒完成時先記著：連續拖動時只跳到最後的位置，不排一長串跳轉。
    if (element.readyState < HTMLMediaElement.HAVE_METADATA || element.seeking) {
      state.current.pendingSeek = target;
      return;
    }
    state.current.pendingSeek = null;
    if (Math.abs(element.currentTime - target) > 0.001) element.currentTime = target;
  }, []);

  /**
   * 濾鏡：把正在顯示的影片或照片畫進一張畫布、套上色彩表（和輸出同一套 color.ts），蓋在原本的畫面上。
   * 原本的 <video>／<img> 只是變透明、繼續播放：藏起來（display: none）的話，iPhone 可能不再更新影片畫面。
   */
  const paintGrade = useCallback((time: number, force = false) => {
    const canvas = graded.current;
    if (!canvas) return;
    const { segments: list, box: size } = latest.current;
    const index = segmentIndexAt(list, time);
    const segment: VisualSegment | null = index >= 0 ? list[index]! : null;
    const source = segment?.kind === "image" ? photo.current : segment ? video.current : null;
    const memo = gradeState.current;
    if (!segment?.grade || !source || !size.width) {
      canvas.style.display = "none";
      delete canvas.dataset.graded;
      if (video.current) video.current.style.opacity = "";
      if (photo.current) photo.current.style.opacity = "";
      memo.stamp = "";
      return;
    }
    // 有濾鏡就一直蓋著：剛換來源、畫面還沒讀好時，寧可短暫黑一下，也不要閃一下沒調色的畫面。
    source.style.opacity = "0";
    canvas.style.display = "block";
    const isVideo = source instanceof HTMLVideoElement;
    const rect = pictureRect(source, size);
    const ready = isVideo ? source.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !source.seeking : source.complete;
    const sourceKey = `${isVideo ? "video" : "photo"}:${source.currentSrc}`;
    if (!rect || !ready) {
      // 換了來源還沒讀好：清掉上一個來源的畫面。讀好時（loadeddata、seeked、load）會再畫一次。
      if (memo.source !== sourceKey) canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      memo.stamp = "";
      return;
    }
    const engine = (graders.current ??= new GraderPool()).get("main");
    const playingNow = state.current.mode !== null;
    if (engine.cpu && playingNow && !force && performance.now() - memo.lastCpu < CPU_PREVIEW_INTERVAL_MS) return;
    const { width: pixelsWide, height: pixelsHigh } = previewPixels(rect, engine.cpu ? CPU_PREVIEW_PIXELS : PREVIEW_PIXELS);
    const stamp = [sourceKey, isVideo ? source.currentTime : 0, gradeKey(segment.grade), pixelsWide, pixelsHigh, rect.x, rect.y].join("|");
    if (!force && stamp === memo.stamp) return;
    try {
      engine.begin(pixelsWide, pixelsHigh).drawImage(source, 0, 0, pixelsWide, pixelsHigh);
      const result = engine.finish(segment.grade);
      if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
        canvas.width = pixelsWide;
        canvas.height = pixelsHigh;
      }
      canvas.getContext("2d")?.drawImage(result, 0, 0);
    } catch {
      // 畫不出來（例如照片檔壞了）：改顯示原本的畫面，不讓預覽整個黑掉。
      canvas.style.display = "none";
      source.style.opacity = "";
      memo.stamp = "";
      return;
    }
    Object.assign(canvas.style, px(rect));
    canvas.dataset.graded = engine.cpu ? "cpu" : "gpu";
    memo.stamp = stamp;
    memo.source = sourceKey;
    if (engine.cpu) memo.lastCpu = performance.now();
  }, []);

  /** 字卡；正在拖的那一張照手指的位置。 */
  const movedTitles = useCallback((): readonly GraphicView[] => {
    const { titles: cards, view: project } = latest.current;
    const move = drag.current;
    return move ? cards.map((card) => (isSelected(move.selection, "graphic", card.id) ? { ...card, x: card.x + move.dx / project.width, y: card.y + move.dy / project.height } : card)) : cards;
  }, []);

  /** 疊在主畫面上的東西：子母畫面、圖片，再上面是字幕、字卡。正在拖的那一個照手指的位置畫。 */
  const paintOver = useCallback((time: number) => {
    const { overlays: tracks, media: library, view: project, box: size } = latest.current;
    const move = drag.current;
    const shifted = (segment: VisualSegment): VisualSegment => {
      if (!move || !isSelected(move.selection, "clip", segment.clipId)) return segment;
      const place = placeOf(segment.transform);
      return { ...segment, transform: { ...place, x: place.x + move.dx, y: place.y + move.dy } };
    };
    overlayPlayer.current?.paint({
      tracks: move ? tracks.map((list) => list.map(shifted)) : tracks,
      media: library,
      time,
      box: size,
      project,
      playing: state.current.mode !== null,
    });
    captionPlayer.current?.paint(project.captions, latest.current.looks, time, size, project, state.current.mode !== null);
    titlePlayer.current?.paint(movedTitles(), time, size, project, state.current.mode !== null);
  }, [movedTitles]);

  /**
   * 套上播放頭那一格的位置（縮放、旋轉、位移、不透明度）與轉場效果（和輸出同一套公式：placement.ts、transitions.ts）。
   * 播放中每一格都直接改樣式，不經過 React 重畫：轉場只有零點幾秒，跟著 66 毫秒一次的播放頭更新會一頓一頓的。
   */
  const paint = useCallback((time: number, force = false) => {
    const target = layer.current;
    const glow = flash.current;
    if (!target || !glow) return;
    const { segments: list, box: size, view: project } = latest.current;
    const index = segmentIndexAt(list, time);
    const segment: VisualSegment | null = index >= 0 ? list[index]! : null;
    const effect = segment ? segmentEffectAt(segment, time) : NO_EFFECT;
    const linked = segment ? latest.current.media.get(segment.assetId) : undefined;
    const { width: wide, height: high } = linked?.info ?? {};
    const placed = cssPlacementOf(effect, segment ? framingAt(segment, wide && high ? { width: wide, height: high } : null, project, time, effect.scale) : undefined, project);
    target.dataset.alpha = placed.opacity.toFixed(3);
    target.dataset.flash = effect.flash.toFixed(3);
    paintOver(time);
    if (stage.current) {
      // 位置、濾鏡、轉場都在畫布上畫好了：外面這層不能再套一次。
      stage.current.paint({
        segments: list,
        media: latest.current.media,
        time,
        box: size,
        project,
        element: segment?.kind === "image" ? photo.current : video.current,
        expected: Boolean(linked && mediaUrl(linked)),
        playing: state.current.mode !== null,
        titles: movedTitles(),
      });
      return;
    }
    paintGrade(time, force);
    const element = segment?.kind === "image" ? photo.current : video.current;
    const rect = pictureRect(element, size);
    // 讀到大小之前照 CSS 的 object-contain 擺。
    if (element) Object.assign(element.style, rect ? { ...px(rect), objectFit: "fill" } : { left: "", top: "", width: "", height: "", objectFit: "" });
    target.style.opacity = placed.opacity === 1 ? "" : String(placed.opacity);
    target.style.transform = placed.transform;
    // 閃白只加亮畫面內容、不含黑邊（和輸出一樣）。
    if (effect.flash <= 0 || !rect) glow.style.display = "none";
    else Object.assign(glow.style, px(rect), { display: "block", opacity: String(effect.flash) });
  }, [movedTitles, paintGrade, paintOver]);

  // 換成用畫布畫（或換回來）：畫布蓋在影片上面，影片變透明但繼續播。
  useEffect(() => {
    const canvas = stageCanvas.current;
    const host = stageHost.current;
    const target = layer.current;
    if (!staged || !canvas || !host || !target) return;
    const player = new PreviewStage(canvas, host, (graders.current ??= new GraderPool()), () => {
      if (state.current.mode === null) paint(latest.current.shown, true);
    });
    stage.current = player;
    target.style.opacity = "";
    target.style.transform = "";
    if (graded.current) graded.current.style.display = "none";
    if (flash.current) flash.current.style.display = "none";
    gradeState.current.stamp = "";
    paint(latest.current.shown, true);
    return () => {
      stage.current = null;
      player.dispose();
      paint(latest.current.shown, true);
    };
  }, [staged, paint]);

  // 有疊加的畫面、字幕、字卡才建立那幾張畫布的畫法：沒用到的人不多吃記憶體。
  const hasOverlays = overlays.length > 0;
  useEffect(() => {
    if (!hasOverlays || !overlayCanvas.current || !overlayHost.current) return;
    const player = new PreviewOverlays(overlayCanvas.current, overlayHost.current, (graders.current ??= new GraderPool()), () => {
      if (state.current.mode === null) paintOver(latest.current.shown);
    });
    overlayPlayer.current = player;
    paintOver(latest.current.shown);
    return () => {
      overlayPlayer.current = null;
      player.dispose();
    };
  }, [hasOverlays, paintOver]);
  const hasCaptions = captions.length > 0;
  useEffect(() => {
    if (!hasCaptions || !captionCanvas.current) return;
    const player = new PreviewCaptions(captionCanvas.current);
    captionPlayer.current = player;
    paintOver(latest.current.shown);
    return () => {
      captionPlayer.current = null;
      player.dispose();
    };
  }, [hasCaptions, paintOver]);
  const hasTitles = titles.length > 0;
  useEffect(() => {
    if (!hasTitles || !titleCanvas.current) return;
    const player = new PreviewTitles(titleCanvas.current);
    titlePlayer.current = player;
    paintOver(latest.current.shown);
    return () => {
      titlePlayer.current = null;
      player.dispose();
    };
  }, [hasTitles, paintOver]);

  /** 把 <video> 換成某個片段、跳到對應位置。回傳 null 代表這段沒有可播的檔案（沒連結，或太大先不預覽）。 */
  const load = useCallback((segment: Segment, time: number): LinkedMedia | null => {
    const element = video.current;
    const linked = latest.current.media.get(segment.assetId);
    if (!element || !linked) return null;
    const url = mediaUrl(linked);
    if (!url) {
      if (element.getAttribute("src")) {
        element.removeAttribute("src");
        element.load();
      }
      return null;
    }
    // 出錯過的播放器不會自己好：再按一次播放、移到別的地方時重新讀檔。
    if (element.getAttribute("src") !== url || element.error) {
      element.setAttribute("src", url);
      element.load();
    }
    seek(element, linked.info.startTime + sourceTimeAt(segment, time, 1 / latest.current.view.fps));
    return linked;
  }, [seek]);

  /** 照片那一段要顯示的網址（沒連結就是 null，畫面顯示「還沒連結」）。 */
  const photoUrl = useCallback((segment: Segment | null | undefined): string | null => {
    const linked = segment ? latest.current.media.get(segment.assetId) : undefined;
    return linked && linked.info.kind === "image" ? mediaUrl(linked) : null;
  }, []);

  const stop = useCallback(() => {
    cancelAnimationFrame(state.current.frame);
    Object.assign(state.current, { mode: null, silent: false, keepTime: false, clock: null, shown: null });
    video.current?.pause();
    stage.current?.stop();
    overlayPlayer.current?.stop();
    soundPlayer.current?.pause();
    setPlaying(false);
  }, []);

  /** 影片這一刻的速度、大小聲、變聲。 */
  const playSound = useCallback((element: HTMLVideoElement, segment: Segment, time: number) => {
    const { volume: level = 1, voice = null } = latest.current.videoSounds.get(segment.clipId) ?? {};
    const volume = level * duckGain(latest.current.ducks, time);
    setPlaybackSpeed(element, segment, time, state.current.silent || volume === 0);
    soundPlayer.current?.setVideoSound(volume, voice);
  }, []);

  const report = useCallback((time: number, force = false) => {
    const now = performance.now();
    if (!force && now - state.current.lastReport < REPORT_INTERVAL_MS) return;
    state.current.lastReport = now;
    state.current.reported = time;
    latest.current.setPlayhead(time);
  }, []);

  /** 從 time 開始播：影片就播影片；照片、空隙、沒連結的片段讓時間自己走。 */
  const enter = useCallback((time: number): boolean => {
    const { segments: list, view: project } = latest.current;
    if (time >= project.duration - 1e-3) return false;
    const index = segmentIndexAt(list, time);
    const segment = index >= 0 ? list[index]! : null;
    const element = video.current;
    if (segment?.kind === "video" && element && load(segment, time)) {
      setShowVideo(true);
      setStill(null);
      if (isStepped(segment)) {
        element.pause();
        state.current.mode = { kind: "timer", index, wallStart: performance.now(), timeStart: time };
        return true;
      }
      state.current.mode = { kind: "video", index };
      playSound(element, segment, time);
      element.play().catch((error: unknown) => {
        // 檔案讀不出來（NotSupportedError）：正在重讀，還是不行會另外說明（onBroken）。
        if (error instanceof DOMException && ["AbortError", "NotSupportedError"].includes(error.name)) return;
        toast("iPhone 沒讓影片播放：請再按一次播放。若開著靜音模式，影片會沒有聲音。", "info");
        stop();
      });
    } else {
      element?.pause();
      state.current.mode = { kind: "timer", index, wallStart: performance.now(), timeStart: time };
      setShowVideo(false);
      setStill(segment?.kind === "image" ? photoUrl(segment) : null);
    }
    return true;
  }, [load, photoUrl, playSound, stop]);

  const tick = useCallback(() => {
    const mode = state.current.mode;
    const element = video.current;
    if (!mode || !element) return;
    const { segments: list, sounds: tracks, media: library, view: project } = latest.current;
    const { clock } = state.current;
    /** 錄旁白時換到下一段：頓掉的時間跳過去。 */
    const onTime = (value: number) => (clock ? Math.max(value, clock.shown + (performance.now() - clock.at) / 1000) : value);
    let time: number;
    if (mode.kind === "video") {
      const segment = list[mode.index];
      const linked = segment ? library.get(segment.assetId) : undefined;
      if (!segment || !linked) {
        stop();
        return;
      }
      // 剛換片段、還在跳轉時 currentTime 是舊值；還沒讀到檔頭時（剛換網址）currentTime 是 0：先不動播放頭，免得時間軸往回閃一下。
      if (element.seeking || state.current.pendingSeek !== null || element.readyState < HTMLMediaElement.HAVE_METADATA) {
        // 子母畫面、並排的其他格也停一下：自己繼續放會跑到前面去，回頭還要再跳一次。
        stage.current?.stop();
        overlayPlayer.current?.stop();
        state.current.frame = requestAnimationFrame(tick);
        return;
      }
      time = segment.start + timelineOffsetAt(segment.timing ?? null, segment.end - segment.start, element.currentTime - linked.info.startTime - segment.sourceStart);
      playSound(element, segment, time);
      if (time >= segment.end - 1 / (2 * project.fps) || element.ended) {
        time = onTime(segment.end);
        if (!enter(time)) {
          report(project.duration, true);
          stop();
          return;
        }
      }
    } else {
      time = mode.timeStart + (performance.now() - mode.wallStart) / 1000;
      if (time >= project.duration) {
        report(project.duration, true);
        stop();
        return;
      }
      // 走到下一段（或照片放完進到空隙）就換：從那一段的開頭開始，不因為畫面更新的間隔跳過開頭。
      // 用「正在顯示哪一段」判斷，不是找「下一段的開頭」：沒連結的片段才不會一直重新進入、時間卡住。
      const index = segmentIndexAt(list, time);
      if (index !== mode.index) {
        if (index >= 0) time = onTime(list[index]!.start);
        enter(time);
      } else if (index >= 0 && isStepped(list[index]!)) {
        load(list[index]!, time);
      }
    }
    const clamped = Math.max(0, Math.min(project.duration, time));
    if (state.current.shown || clamped > state.current.from + 1e-3) {
      state.current.shown = { shown: clamped, at: performance.now() };
      if (state.current.keepTime) state.current.clock ??= state.current.shown;
    }
    if (!state.current.silent) soundPlayer.current?.sync(tracks, library, clamped);
    paint(clamped);
    report(clamped);
    state.current.frame = requestAnimationFrame(tick);
  }, [enter, load, paint, playSound, report, stop]);

  /** 聲音軌、調過大小聲或變了聲的影片要另外準備才出得了聲：只有真的用得到才開。 */
  const unlockSound = () => {
    const adjusted = ducks.length > 0 || [...videoSounds.values()].some(({ volume, voice }) => voice !== null || (volume !== 0 && volume !== 1));
    if (!video.current || !soundHost.current || !(adjusted || sounds.some((segment) => media.has(segment.assetId)))) return;
    soundPlayer.current ??= new PreviewSounds([...soundHost.current.querySelectorAll("audio")], video.current, () => {
      toast("變聲的程式沒有下載成功（多半是網路斷了），預覽先放原本的聲音。輸出的影片還是會變聲。", "info");
    });
    const voiced = [...videoSounds.values(), ...sounds].some(({ voice }) => Boolean(voice));
    soundPlayer.current.unlock({ adjusted, voiced });
  };

  const begin = (start: number): boolean => {
    takeSound(stop);
    if (start !== playhead) report(start, true);
    Object.assign(state.current, { reported: start, from: start });
    if (!enter(start)) return false;
    setPlaying(true);
    state.current.frame = requestAnimationFrame(tick);
    return true;
  };

  const toggle = () => {
    if (playing) {
      stop();
      return;
    }
    // 必須在點擊當下呼叫 play()（unlockSound 與 enter 裡），iPhone 才承認是使用者要播放。
    unlockSound();
    if (begin(playhead >= view.duration - 1e-3 ? 0 : playhead)) soundPlayer.current?.sync(sounds, media, state.current.reported);
    else soundPlayer.current?.pause();
  };

  useImperativeHandle(controls, () => ({
    unlock() {
      takeSound(stop);
      unlockSound();
      soundPlayer.current?.pause();
      video.current?.play().catch(() => undefined);
      video.current?.pause();
    },
    play(time, silent) {
      stop();
      Object.assign(state.current, { silent, keepTime: true });
      return begin(time);
    },
    stop,
    playing: () => state.current.mode !== null,
    position: () => state.current.shown,
  }));

  // 停住時：播放頭移到哪就顯示哪一格（照片就顯示那張）。
  useEffect(() => {
    if (playing) return;
    const index = segmentIndexAt(segments, shown);
    const segment = index >= 0 ? segments[index]! : null;
    if (segment?.kind === "image") {
      setStill(photoUrl(segment));
      setShowVideo(false);
      return;
    }
    setStill(null);
    setShowVideo(segment !== null && load(segment, shown) !== null);
  }, [playing, shown, segments, media, load, photoUrl, serverVersion]);

  // 字型剛下載好：字幕要重新排版；字卡是先畫好再貼的圖，要整張重畫才會換掉備援字型。
  useEffect(() => {
    captionPlayer.current?.refresh();
    titlePlayer.current?.refresh();
    stage.current?.refresh();
  }, [fontEpoch]);

  // 停住時、片段或畫面大小改了：照播放頭那一格重新畫。
  useEffect(() => {
    if (!playing) paint(shown);
  }, [playing, shown, segments, overlays, captions, looks, titles, media, box, still, showVideo, fontEpoch, serverVersion, paint]);

  // 播放中使用者自己拖了時間軸、按了 ±1 格：停下來。
  useEffect(() => {
    if (playing && Math.abs(playhead - state.current.reported) > SCRUB_THRESHOLD) stop();
  }, [playing, playhead, stop]);

  // 片段被改（分割、刪除）、換了檔案、離開這個分頁時停止播放。
  useEffect(() => stop, [segments, media, stop]);
  useEffect(() => () => {
    // iPhone 同時能開的 WebGL 有限：離開時就還回去。
    graders.current?.dispose();
    graders.current = null;
  }, []);

  // 沒有片段時播放器不在畫面上，有了才看著：影片網址播放出錯時自動改用 blob: 網址接著播（mediaServer.ts）。
  // 播放器不見了，接在它們上面的聲音也要一起收掉，下次播放再重新接到新的播放器。
  const hasSegments = segments.length > 0;
  useEffect(() => {
    const element = video.current;
    if (!hasSegments || !element) return;
    const unguard = guardPlayback(element);
    /** 重讀過還是讀不出來（順序：guardPlayback 先處理）：停下來說明，不然畫面停在那裡、音樂一直放，看不出怎麼了。 */
    const onBroken = () => {
      if (!element.error || state.current.mode === null) return;
      stop();
      toast("影片播到這裡讀不出來。再按一次播放試試；每次都停在同一個地方，就是檔案那一段壞了，可以把那一段剪掉。", "error");
    };
    element.addEventListener("error", onBroken);
    return () => {
      element.removeEventListener("error", onBroken);
      unguard();
      soundPlayer.current?.dispose();
      soundPlayer.current = null;
    };
  }, [hasSegments, stop]);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const flush = () => {
      const target = state.current.pendingSeek;
      if (target !== null) seek(element, target);
    };
    // 停住時影片畫面讀好了（跳轉完成）：重畫濾鏡、畫布。播放中每一格本來就會畫。
    const regrade = () => {
      if (state.current.mode === null) paint(latest.current.shown, true);
    };
    element.addEventListener("loadedmetadata", flush);
    element.addEventListener("seeked", flush);
    element.addEventListener("seeked", regrade);
    element.addEventListener("loadeddata", regrade);
    return () => {
      element.removeEventListener("loadedmetadata", flush);
      element.removeEventListener("seeked", flush);
      element.removeEventListener("seeked", regrade);
      element.removeEventListener("loadeddata", regrade);
    };
  }, [seek, paint]);

  /** 播放頭這一刻看得到的疊加畫面、字卡，後面的在上面。 */
  const placedAt = (time: number): Placed[] => [
    ...overlays.flatMap((list): Placed[] => {
      const segment = list[segmentIndexAt(list, time)];
      const info = segment && media.get(segment.assetId)?.info;
      const clip = segment && view.tracks.flatMap((track) => track.clips).find((item) => item.id === segment.clipId);
      if (!segment || !clip || !info?.width || !info.height) return [];
      return [{
        selection: { kind: "clip", id: segment.clipId },
        box: clipBox(placeOf(segment.transform), segment.shape ?? null, { width: info.width, height: info.height }, view),
        label: view.assetById.get(segment.assetId)?.name ?? "疊加的畫面",
        movable: clip.analysis.canMove && !isAnimated(clip),
      }];
    }),
    ...titles.filter((title) => time >= title.start && time < title.end).map((title): Placed => ({
      selection: { kind: "graphic", id: title.id },
      box: titleBox(title, view, measureText),
      label: title.text,
      movable: view.editable.timeline,
    })),
  ];
  const chosen = selection && !playing && box.width ? placedAt(shown).find((item) => isSelected(selection, item.selection.kind, item.selection.id)) : undefined;
  const chosenTitle = chosen && titles.find(({ id }) => id === chosen.selection.id);
  const scale = box.width / view.width;

  /** 點畫面上的字卡、圖片就選它；點空白的地方取消。主畫面的片段在時間軸上選。 */
  const pick = (event: MouseEvent<HTMLDivElement>) => {
    if (playing || !box.width || !onSelect) return;
    const frame = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - frame.left) / scale;
    const y = (event.clientY - frame.top) / scale;
    const hit = placedAt(shown).reverse().find((item) => hits(item.box, x, y, 8 / scale));
    if (hit) onSelect(hit.selection);
    else if (chosen) onSelect(null);
  };

  if (!segments.length) return null;
  return (
    <div className="px-4" data-testid="preview">
      <div ref={wrapper}>
      <div className="relative mx-auto overflow-hidden rounded-xl bg-black" onClick={pick} data-testid="preview-box" style={{ width: box.width || "100%", height: box.height || undefined, aspectRatio: box.width ? undefined : `${view.width} / ${view.height}` }}>
        {/* isolation：閃白的「加亮」只和這一層的畫面混合，不會加到外面的黑底或字幕上。片段的位置與轉場效果套在這一層（paint）。 */}
        <div ref={layer} className="absolute inset-0 [isolation:isolate]" data-testid="preview-layer">
          <video
            ref={video}
            className={`absolute inset-0 h-full w-full object-contain ${showVideo ? "" : "invisible"} ${staged ? "opacity-0" : ""}`}
            playsInline
            preload="auto"
            disablePictureInPicture
            data-testid="preview-video"
          />
          {still ? (
            <img
              ref={photo}
              src={still}
              alt=""
              className={`absolute inset-0 h-full w-full object-contain ${staged ? "opacity-0" : ""}`}
              data-testid="preview-photo"
              onLoad={() => {
                if (state.current.mode === null) paint(latest.current.shown, true);
              }}
            />
          ) : null}
          {/* 濾鏡：位置與大小由 paintGrade 設成畫面內容的範圍（不含黑邊）。 */}
          <canvas ref={graded} className="pointer-events-none absolute hidden" aria-hidden="true" data-testid="preview-graded" />
          {/* 閃白：plus-lighter 是把顏色加上去（和輸出一樣，不是蓋一層白）；Safari 9.1、Chrome 100 起支援（MDN 相容性資料）。 */}
          <div ref={flash} className="pointer-events-none absolute hidden bg-white [mix-blend-mode:plus-lighter]" aria-hidden="true" />
          {/* 滑動、溶解、模糊這類轉場、去背、並排、字躲在人後面：整個畫面用畫布畫（PreviewStage），蓋在影片上面。 */}
          {staged ? (
            <>
              <div ref={stageHost} className="pointer-events-none absolute inset-0 opacity-0" aria-hidden="true" data-testid="preview-beside" />
              <canvas ref={stageCanvas} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" data-testid="preview-stage" />
            </>
          ) : null}
        </div>
        {hasOverlays ? (
          <>
            <div ref={overlayHost} className="pointer-events-none absolute inset-0 opacity-0" aria-hidden="true" />
            <canvas ref={overlayCanvas} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" data-testid="preview-overlays" />
          </>
        ) : null}
        {hasCaptions ? <canvas ref={captionCanvas} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" data-testid="preview-captions" /> : null}
        {hasTitles ? <canvas ref={titleCanvas} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" data-testid="preview-titles" /> : null}
        {chosen ? (
          <PreviewHandle
            key={chosen.selection.id}
            box={chosen.box}
            project={view}
            scale={scale}
            movable={chosen.movable}
            label={chosen.label}
            onDrag={(move) => {
              drag.current = move && { selection: chosen.selection, ...move };
              // 躲在人後面的字和主畫面畫在同一張畫布上：要整個重畫。
              if (chosenTitle && isUnder(chosenTitle)) paint(shown, true);
              else paintOver(shown);
            }}
            onDrop={(dx, dy) => onMove?.(chosen.selection, dx, dy)}
          />
        ) : null}
        {/* 說明放在外框上面：剛加上去的字卡是選起來的，外框蓋住「再試一次」就按不到。 */}
        {cutsPerson || hidesTitle ? <VisionNote title={!cutsPerson} onRetry={() => paint(latest.current.shown, true)} /> : null}
        {!anyLinked ? (
          <p className="pointer-events-none absolute inset-x-3 top-1/2 -translate-y-1/2 text-center text-sm text-slate-300">選好手機裡的影片後，這裡會顯示畫面</p>
        ) : currentMissing || besideMissing ? (
          <p className="pointer-events-none absolute inset-x-3 top-1/2 -translate-y-1/2 text-center text-sm text-amber-200">{besideMissing ? "並排的畫面有一個還沒連結" : currentSegment?.kind === "image" ? "這張照片還沒連結" : "這段影片還沒連結"}</p>
        ) : currentBlocked ? (
          <div className="absolute inset-x-3 top-1/2 -translate-y-1/2 space-y-2 text-center text-sm text-amber-200" data-testid="preview-blocked">
            <p>{currentBlocked.text}</p>
            {currentBlocked.retry ? <Button onClick={retryPreview}>再試一次預覽</Button> : null}
          </div>
        ) : null}
        {overlay}
      </div>
      </div>
      {/* 音樂、旁白：不顯示，只出聲（PreviewSounds 控制）。 */}
      <div ref={soundHost} className="hidden">
        {Array.from({ length: PLAYER_COUNT }, (_, index) => <audio key={index} preload="auto" data-testid="preview-sound" />)}
      </div>
      <div className="mt-2 flex items-center justify-center">
        {bar ?? (
          <Button tone={playing ? "neutral" : "primary"} aria-label={playing ? "暫停預覽" : "播放預覽"} disabled={!anyLinked} onClick={toggle} className="min-w-28">
            {playing ? "❚❚ 暫停" : "▶ 播放"}
          </Button>
        )}
      </div>
    </div>
  );
}

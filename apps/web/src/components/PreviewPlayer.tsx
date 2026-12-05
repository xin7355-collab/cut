import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { JsonObject, ProjectView } from "@cut/project-adapter";
import { activeCaptions, captionDrawStyle, drawCaptionLayout, layoutCaptions } from "../media/captions";
import { mediaUrl, useMedia, type LinkedMedia } from "../media/library";
import { segmentIndexAt, sourceTimeAt, videoSegments, type Segment } from "../media/plan";
import { useCaptionFonts } from "../media/useCaptionFonts";
import { toast } from "../lib/toast";
import { Button } from "./ui";

interface PreviewProps {
  sessionKey: string;
  view: ProjectView;
  doc: JsonObject;
  playhead: number;
  setPlayhead: (seconds: number) => void;
}

/** 播放時更新播放頭的間隔：每格都更新會讓整條時間軸跟著重畫，舊 iPhone 會掉格。 */
const REPORT_INTERVAL_MS = 66;
/** 使用者在播放中自己拖了時間軸（差距超過這個秒數）就停下來，讓他看停住的畫面。 */
const SCRUB_THRESHOLD = 0.3;

type Mode = { kind: "clip"; index: number } | { kind: "gap"; wallStart: number; timeStart: number };

/**
 * 預覽：停住時顯示播放頭那一格，播放時一段接一段播。用同一個 <video> 換來源，
 * iPhone 只要第一次是使用者按下播放，之後換片段自動接著播也不會被擋。
 * 只是「看起來對」的預覽：換段時可能停頓一下，正式畫質以輸出的 MP4 為準。
 */
export function PreviewPlayer({ sessionKey, view, doc, playhead, setPlayhead }: PreviewProps) {
  const media = useMedia(sessionKey);
  const segments = useMemo(() => videoSegments(view), [view]);
  const style = useMemo(() => captionDrawStyle(doc), [doc]);
  const fontEpoch = useCaptionFonts(style, view.captions);
  const wrapper = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [playing, setPlaying] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  const state = useRef({ mode: null as Mode | null, frame: 0, lastReport: 0, reported: playhead, pendingSeek: null as number | null });
  const latest = useRef({ segments, media, view, setPlayhead });
  latest.current = { segments, media, view, setPlayhead };

  const anyLinked = segments.some((segment) => media.has(segment.assetId));
  const current = segmentIndexAt(segments, playhead);
  const currentMissing = current >= 0 && !media.has(segments[current]!.assetId);

  // 畫面大小照專案比例，最高佔螢幕 38%，直式影片也不會把時間軸擠到看不見。
  useLayoutEffect(() => {
    const element = wrapper.current;
    if (!element) return;
    const update = () => {
      const scale = Math.min(element.clientWidth / view.width, (window.innerHeight * 0.38) / view.height);
      setBox({ width: Math.floor(view.width * scale), height: Math.floor(view.height * scale) });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [view.width, view.height]);

  const seek = useCallback((element: HTMLVideoElement, target: number) => {
    // 還在讀檔或上一次跳轉還沒完成時先記著：連續拖動時只跳到最後的位置，不排一長串跳轉。
    if (element.readyState < HTMLMediaElement.HAVE_METADATA || element.seeking) {
      state.current.pendingSeek = target;
      return;
    }
    state.current.pendingSeek = null;
    if (Math.abs(element.currentTime - target) > 0.001) element.currentTime = target;
  }, []);

  /** 把 <video> 換成某個片段、跳到對應位置。回傳 false 代表這段沒有可播的檔案。 */
  const load = useCallback((segment: Segment, time: number): LinkedMedia | null => {
    const element = video.current;
    const linked = latest.current.media.get(segment.assetId);
    if (!element || !linked) return null;
    const url = mediaUrl(linked);
    if (element.getAttribute("src") !== url) {
      element.setAttribute("src", url);
      element.load();
    }
    seek(element, linked.info.startTime + sourceTimeAt(segment, time));
    return linked;
  }, [seek]);

  const stop = useCallback(() => {
    cancelAnimationFrame(state.current.frame);
    state.current.mode = null;
    video.current?.pause();
    setPlaying(false);
  }, []);

  const report = useCallback((time: number, force = false) => {
    const now = performance.now();
    if (!force && now - state.current.lastReport < REPORT_INTERVAL_MS) return;
    state.current.lastReport = now;
    state.current.reported = time;
    latest.current.setPlayhead(time);
  }, []);

  /** 從 time 開始播：有片段就播片段，在空隙裡就讓時間自己走（畫面黑的）。 */
  const enter = useCallback((time: number): boolean => {
    const { segments: list, view: project } = latest.current;
    if (time >= project.duration - 1e-3) return false;
    const index = segmentIndexAt(list, time);
    const element = video.current;
    if (index >= 0 && element && load(list[index]!, time)) {
      state.current.mode = { kind: "clip", index };
      setShowVideo(true);
      element.play().catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        toast("iPhone 沒讓影片播放：請再按一次播放。若開著靜音模式，影片會沒有聲音。", "info");
        stop();
      });
    } else {
      element?.pause();
      state.current.mode = { kind: "gap", wallStart: performance.now(), timeStart: time };
      setShowVideo(false);
    }
    return true;
  }, [load, stop]);

  const tick = useCallback(() => {
    const mode = state.current.mode;
    const element = video.current;
    if (!mode || !element) return;
    const { segments: list, media: library, view: project } = latest.current;
    let time: number;
    if (mode.kind === "clip") {
      const segment = list[mode.index];
      const linked = segment ? library.get(segment.assetId) : undefined;
      if (!segment || !linked) {
        stop();
        return;
      }
      // 剛換片段、還在跳轉時 currentTime 是舊值：先不動播放頭，免得時間軸往回閃一下。
      if (element.seeking || state.current.pendingSeek !== null) {
        state.current.frame = requestAnimationFrame(tick);
        return;
      }
      time = segment.start + (element.currentTime - linked.info.startTime - segment.sourceStart);
      if (time >= segment.end - 1 / (2 * project.fps) || element.ended) {
        time = segment.end;
        if (!enter(time)) {
          report(project.duration, true);
          stop();
          return;
        }
      }
    } else {
      time = mode.timeStart + (performance.now() - mode.wallStart) / 1000;
      const next = list.find((segment) => segment.start > mode.timeStart - 1e-6 && segment.start <= time);
      if (time >= project.duration) {
        report(project.duration, true);
        stop();
        return;
      }
      if (next) {
        time = next.start;
        enter(time);
      }
    }
    report(Math.max(0, Math.min(project.duration, time)));
    state.current.frame = requestAnimationFrame(tick);
  }, [enter, report, stop]);

  const toggle = () => {
    if (playing) {
      stop();
      return;
    }
    const start = playhead >= view.duration - 1e-3 ? 0 : playhead;
    if (start !== playhead) report(start, true);
    state.current.reported = start;
    // 必須在點擊當下呼叫 play()（enter 裡），iPhone 才承認是使用者要播放。
    if (!enter(start)) return;
    setPlaying(true);
    state.current.frame = requestAnimationFrame(tick);
  };

  // 停住時：播放頭移到哪就顯示哪一格。
  useEffect(() => {
    if (playing) return;
    const index = segmentIndexAt(segments, playhead);
    const ok = index >= 0 && load(segments[index]!, playhead) !== null;
    setShowVideo(ok);
  }, [playing, playhead, segments, media, load]);

  // 播放中使用者自己拖了時間軸、按了 ±1 格：停下來。
  useEffect(() => {
    if (playing && Math.abs(playhead - state.current.reported) > SCRUB_THRESHOLD) stop();
  }, [playing, playhead, stop]);

  // 片段被改（分割、刪除）、換了檔案、離開這個分頁時停止播放。
  useEffect(() => stop, [segments, media, stop]);

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const flush = () => {
      const target = state.current.pendingSeek;
      if (target !== null) seek(element, target);
    };
    element.addEventListener("loadedmetadata", flush);
    element.addEventListener("seeked", flush);
    return () => {
      element.removeEventListener("loadedmetadata", flush);
      element.removeEventListener("seeked", flush);
    };
  }, [seek]);

  // 字幕畫在影片上面的畫布：和輸出用同一套排版，所以這裡看到的位置、大小、換行就是輸出的樣子。
  // fontEpoch 在字型下載完成時改變：畫布不會自己換字型，要重畫一次才會從備援字型換成選的字型。
  useEffect(() => {
    const canvas = overlay.current;
    if (!canvas || !box.width) return;
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = Math.round(box.width * ratio);
    canvas.height = Math.round(box.height * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const items = activeCaptions(view.captions, playhead);
    if (!items.length || !style) return;
    const layout = layoutCaptions(items, style, { width: canvas.width, height: canvas.height }, view.height, (text, font) => {
      ctx.font = font;
      return ctx.measureText(text).width;
    });
    if (layout) drawCaptionLayout(ctx, layout);
  }, [box, playhead, view.captions, view.height, style, fontEpoch]);

  if (!segments.length) return null;
  return (
    <div className="px-4" data-testid="preview">
      {/* 量寬度的元素不能有內距：clientWidth 會把內距算進去，畫面就會超出卡片。 */}
      <div ref={wrapper}>
      <div className="relative mx-auto overflow-hidden rounded-xl bg-black" style={{ width: box.width || "100%", height: box.height || undefined, aspectRatio: box.width ? undefined : `${view.width} / ${view.height}` }}>
        <video
          ref={video}
          className={`absolute inset-0 h-full w-full object-contain ${showVideo ? "" : "invisible"}`}
          playsInline
          preload="auto"
          disablePictureInPicture
          data-testid="preview-video"
        />
        <canvas ref={overlay} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" />
        {!anyLinked ? (
          <p className="absolute inset-x-3 top-1/2 -translate-y-1/2 text-center text-sm text-slate-300">選好手機裡的影片後，這裡會顯示畫面</p>
        ) : currentMissing ? (
          <p className="absolute inset-x-3 top-1/2 -translate-y-1/2 text-center text-sm text-amber-200">這段影片還沒連結</p>
        ) : null}
      </div>
      </div>
      <div className="mt-2 flex items-center justify-center">
        <Button tone={playing ? "neutral" : "primary"} aria-label={playing ? "暫停預覽" : "播放預覽"} disabled={!anyLinked} onClick={toggle} className="min-w-28">
          {playing ? "❚❚ 暫停" : "▶ 播放"}
        </Button>
      </div>
    </div>
  );
}

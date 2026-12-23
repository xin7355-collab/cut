import { useEffect, useMemo, useRef } from "react";
import type { JsonObject, ProjectView } from "@cut/project-adapter";
import { activeCaptions, captionDrawStyle } from "../media/captions";
import { PreviewCaptions } from "../media/previewOverlays";
import { useFonts } from "../media/useFonts";
import { useFrameBox } from "../lib/useFrameBox";

/**
 * 沒有影片畫面可以看時（電腦專案沒連結影片、正在辨識字幕要省記憶體）的字幕預覽：
 * 位置、大小、換行和輸出同一套排版（captionPainter.ts），只是後面沒有影片。
 */
export function CaptionPreview({ view, doc, time }: { view: ProjectView; doc: JsonObject; time: number }) {
  const { captions, karaoke } = view;
  const { wrapper, box } = useFrameBox(view);
  const canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<PreviewCaptions | null>(null);
  const style = useMemo(() => captionDrawStyle(doc), [doc]);
  const looks = useMemo(() => ({ style, karaoke }), [style, karaoke]);
  const fontEpoch = useFonts(style, captions);
  const shown = activeCaptions(captions, time);

  useEffect(() => {
    if (!canvas.current) return;
    const created = new PreviewCaptions(canvas.current);
    player.current = created;
    return () => {
      player.current = null;
      created.dispose();
    };
  }, []);
  // 字型剛下載好：字寬變了，要重新排版。
  useEffect(() => player.current?.refresh(), [fontEpoch]);
  useEffect(() => player.current?.paint(captions, looks, time, box, view, false), [captions, looks, time, box, view, fontEpoch]);

  return (
    <div ref={wrapper}>
      <div
        className="relative mx-auto overflow-hidden rounded-xl bg-gradient-to-br from-slate-700 via-slate-800 to-slate-900"
        style={{ width: box.width || "100%", height: box.height || undefined, aspectRatio: box.width ? undefined : `${view.width} / ${view.height}` }}
        role="img"
        aria-label={`字幕預覽：${shown.map((caption) => caption.text).join("；") || "這個位置沒有字幕"}`}
        data-testid="caption-preview"
      >
        <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
        {shown.length ? null : <p className="absolute inset-x-3 top-1/2 -translate-y-1/2 text-center text-sm text-slate-300">這個位置沒有字幕</p>}
      </div>
    </div>
  );
}

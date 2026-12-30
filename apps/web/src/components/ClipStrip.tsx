import { memo, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { ClipView } from "@cut/project-adapter";
import { VOICE_CHUNK } from "../media/captionWords";
import { BAR, barHeight, stripMarks, TILE, tileTime } from "../media/filmstrip";
import { drawPicture, loudestBetween, pictureWant, retryStrips, soundWant, stripsHeld, useStripVersion, wantStrip } from "../media/filmstripLoader";
import type { LinkedMedia } from "../media/library";
import { Button } from "./ui";

/** 太窄的片段不畫：看不出是什麼，縮小整條時間軸時還會有好幾百段。 */
const MIN_WIDTH = 8;
/** 要畫的範圍對齊到幾格：拉片段時不用每一格都換大小。 */
const RANGE_TILES = 4;

/** 片段裡要畫的範圍（從片段開頭算的像素）：畫面上看得到的，加上前後一小段；完全看不到是 null。 */
export function stripRange(left: number, width: number, viewFrom: number, viewTo: number): { from: number; to: number } | null {
  const step = TILE * RANGE_TILES;
  const from = Math.max(0, Math.floor((viewFrom - left) / step) * step);
  const to = Math.min(width, Math.ceil((viewTo - left) / step) * step);
  return width >= MIN_WIDTH && to > from ? { from, to } : null;
}

interface StripProps {
  clip: ClipView;
  linked: LinkedMedia;
  pps: number;
  fps: number;
  from: number;
  to: number;
}

/** 畫布只有看得到的那一段那麼寬：整條時間軸畫成一張的話，放大後一支長影片就要好幾百 MB。 */
function useStripCanvas({ from, to }: Pick<StripProps, "from" | "to">, height: number, draw: (ctx: CanvasRenderingContext2D) => boolean) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const version = useStripVersion();
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const [width, tall] = [Math.max(1, Math.round((to - from) * ratio)), height * ratio];
    // 大小一樣就清掉重畫：重設大小會重新要一塊記憶體。
    if (element.width !== width || element.height !== tall) Object.assign(element, { width, height: tall });
    const ctx = element.getContext("2d")!;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, tall);
    ctx.setTransform(ratio, 0, 0, ratio, -from * ratio, 0);
    if (draw(ctx)) element.dataset.drawn = "";
    else delete element.dataset.drawn;
  }, [version, from, to, height, draw]);
  return <canvas ref={canvas} className="peer pointer-events-none absolute top-0" style={{ left: from, width: to - from, height }} aria-hidden="true" data-testid="clip-strip" />;
}

/** 影片、照片的片段：一格一格的縮圖。還沒解好的地方留著原本的顏色。 */
export const ClipPictures = memo(function ClipPictures({ clip, linked, pps, fps, from, to }: StripProps) {
  const tiles = useMemo(() => {
    const photo = linked.info.kind === "image";
    return stripMarks(clip, { pitch: TILE, pps, fps, from, to }).map((mark) => ({
      left: mark.left,
      time: photo ? 0 : tileTime(mark, clip, fps),
      span: photo ? 0 : Math.abs(mark.to - mark.from),
    }));
  }, [clip, linked, pps, fps, from, to]);
  useEffect(() => wantStrip(tiles.map((tile) => pictureWant(linked, tile.time, tile.span, clip.start + tile.left / pps))), [tiles, linked, clip.start, pps]);
  const draw = useMemo(() => (ctx: CanvasRenderingContext2D) => tiles.map((tile) => drawPicture(ctx, linked.file, tile.time, tile.span * 2, tile.left, 0)).some(Boolean), [tiles, linked]);
  return useStripCanvas({ from, to }, TILE, draw);
});

/** 聲音的片段：大小聲的波形。量不到（iOS 26 以前）就只有原本的顏色。 */
export const ClipWave = memo(function ClipWave({ clip, linked, pps, fps, from, to, height }: StripProps & { height: number }) {
  const bars = useMemo(() => stripMarks(clip, { pitch: BAR, pps, fps, from, to }), [clip, pps, fps, from, to]);
  useEffect(() => {
    const chunks = new Map<number, number>();
    for (const bar of bars) {
      const chunk = Math.max(0, Math.floor(bar.from / VOICE_CHUNK));
      if (!chunks.has(chunk)) chunks.set(chunk, clip.start + bar.left / pps);
    }
    return wantStrip([...chunks].map(([chunk, at]) => soundWant(linked, chunk, at)));
  }, [bars, linked, clip.start, pps]);
  const draw = useMemo(() => (ctx: CanvasRenderingContext2D) => {
    ctx.fillStyle = "rgba(209, 250, 229, 0.75)";
    let drawn = false;
    for (const bar of bars) {
      const level = loudestBetween(linked.file, Math.min(bar.from, bar.to), Math.max(bar.from, bar.to));
      if (level === null) continue;
      drawn = true;
      const tall = Math.max(1, barHeight(level) * (height - 4));
      ctx.fillRect(bar.left, (height - tall) / 2, BAR - 1, tall);
    }
    return drawn;
  }, [bars, linked, height]);
  return useStripCanvas({ from, to }, height, draw);
});

/** 上次畫縮圖時網頁被關掉了，這次先不畫：說清楚，也讓人可以再試。 */
export function StripsHeld() {
  useStripVersion();
  if (!stripsHeld()) return null;
  return (
    <div className="mx-4 flex items-center gap-3 rounded-xl bg-amber-950/40 p-3 text-sm text-amber-200" data-testid="strips-held">
      <p className="flex-1">上次畫時間軸的縮圖時，網頁被 iPhone 關掉了，這次先不畫。剪輯、預覽、輸出都照常。</p>
      <Button onClick={retryStrips}>再試一次</Button>
    </div>
  );
}

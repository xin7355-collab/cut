import { mosaicAt, type MosaicBox } from "@cut/project-adapter";
import type { LinkedMedia } from "./library";
import type { MosaicItem } from "./mosaicEdit";
import type { Size } from "./placement";

/** 找到的臉、框起來的東西各一張小圖，讓使用者看是誰、是什麼。只在這支手機上，不存進專案。 */

/** 小圖多大（像素）。 */
const SIDE = 144;
/** 比框大幾倍：看得到頭髮、旁邊一點點，比較認得出是誰。 */
const AROUND = 1.9;
/** 照片先縮到長邊這麼大再裁。 */
const PHOTO_SIZE = 1600;
/** 去背的圖，透明的地方墊這個顏色。 */
const BEHIND = "#334155";

/** 以框為中心、裁一塊正方形；靠邊的往內移，不會裁到畫面外面。 */
export function squareAround({ x, y, width, height }: MosaicBox, picture: Size): { x: number; y: number; side: number } {
  const side = Math.min(picture.width, picture.height, AROUND * Math.max(width * picture.width, height * picture.height));
  const inside = (centre: number, whole: number) => Math.min(whole - side, Math.max(0, centre - side / 2));
  return { x: inside(x * picture.width, picture.width), y: inside(y * picture.height, picture.height), side };
}

/** 裁過的留著：每改一次專案不用再解一次影片。影片重新連結就重看。 */
const known = new WeakMap<LinkedMedia, Map<string, string>>();
const nameOf = ({ track: { kind, best, data } }: MosaicItem) => `${kind}|${best}|${data.from}|${data.path.length}|${data.path.slice(0, 48)}`;

/** 每一張的小圖（data: 網址），好一張給一張（onPicture）；解不出來的略過。 */
export async function cropPictures(items: readonly MosaicItem[], media: ReadonlyMap<string, LinkedMedia>, signal: AbortSignal, onPicture: (key: string, url: string) => void): Promise<void> {
  const wanted = new Map<LinkedMedia, MosaicItem[]>();
  for (const item of items) {
    const linked = media.get(item.asset.id);
    if (!linked) continue;
    const url = known.get(linked)?.get(nameOf(item));
    if (url) onPicture(item.key, url);
    else wanted.set(linked, [...(wanted.get(linked) ?? []), item]);
  }
  if (!wanted.size) return;
  const { canvasOf, rasterizeImage, releaseCanvas } = await import("./image");
  const { canvas, ctx } = canvasOf({ width: SIDE, height: SIDE });
  ctx.imageSmoothingQuality = "high";
  const keep = (linked: LinkedMedia, item: MosaicItem) => {
    const url = canvas.toDataURL("image/jpeg", 0.8);
    known.set(linked, (known.get(linked) ?? new Map<string, string>()).set(nameOf(item), url));
    if (!signal.aborted) onPicture(item.key, url);
  };
  try {
    for (const [linked, mine] of wanted) {
      if (signal.aborted) return;
      if (linked.info.kind === "image") {
        const { canvas: photo } = await rasterizeImage(linked.file, linked.file.name, { width: PHOTO_SIZE, height: PHOTO_SIZE });
        for (const item of mine) {
          const { x, y, side } = squareAround(mosaicAt(item.track.path, item.track.best)!, photo);
          // 每一張小圖用同一塊畫布：不先墊底色的話，透明的地方會看到上一張。
          ctx.fillStyle = BEHIND;
          ctx.fillRect(0, 0, SIDE, SIDE);
          ctx.drawImage(photo, x, y, side, side, 0, 0, SIDE, SIDE);
          keep(linked, item);
        }
        releaseCanvas(photo);
        continue;
      }
      const { openAsset } = await import("./decode");
      const asset = await openAsset(linked);
      try {
        // 照時間排：解碼器一路往前就好，不用跳來跳去。
        const line = [...mine].sort((a, b) => a.track.best - b.track.best);
        let index = 0;
        for await (const sample of asset.videoSink?.samplesAtTimestamps(line.map(({ track }) => asset.startTime + track.best)) ?? []) {
          const item = line[index]!;
          index += 1;
          try {
            if (signal.aborted) return;
            const { path, best } = item.track;
            const box = mosaicAt(path, best);
            if (!sample || !box) continue;
            const { x, y, side } = squareAround(box, { width: sample.displayWidth, height: sample.displayHeight });
            sample.draw(ctx, x, y, side, side, 0, 0, SIDE, SIDE);
            keep(linked, item);
          } finally {
            sample?.close();
          }
        }
      } finally {
        asset.input.dispose();
      }
    }
  } finally {
    releaseCanvas(canvas);
  }
}

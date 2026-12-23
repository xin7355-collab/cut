import type { ColorValues } from "@cut/editor-core";
import type { FrameGrader } from "./colorGl";
import type { Size } from "./placement";

/** 照片解不開時的說明（訊息裡有可以怎麼做）。 */
export class ImageError extends Error {
  override name = "ImageError";
}

/** 一張先解好、縮放好的靜止畫面。 */
export interface Raster {
  canvas: HTMLCanvasElement;
  /** 原本（轉正後）的大小：決定等比放進畫面的範圍，用縮放後的整數大小算會差一點點。 */
  width: number;
  height: number;
}

/** 一張靜止畫面最多幾個像素、多寬：4K 就夠任何輸出用；舊 iPhone 的顯示晶片一張材質最寬 4096。 */
const MAX_RASTER_PIXELS = 3840 * 2160;
const MAX_RASTER_SIDE = 4096;

/**
 * 靜止畫面要先縮成多大：剛好夠輸出用，不比原圖大。zoom 是片段放大幾倍（例如橫的照片填滿直的畫面是 3 倍多）：
 * 照放大後的大小解才不會糊，只解「放得進畫面」的大小再放大的話，畫質會少掉三分之二。
 */
export function rasterSize(source: Size, box: Size, zoom: number): Size {
  const fit = Math.min(box.width / source.width, box.height / source.height) * Math.max(1, zoom);
  const scale = Math.min(1, fit, Math.sqrt(MAX_RASTER_PIXELS / (source.width * source.height)), MAX_RASTER_SIDE / Math.max(source.width, source.height));
  return { width: Math.max(1, Math.round(source.width * scale)), height: Math.max(1, Math.round(source.height * scale)) };
}

export function canvasOf(size: Size): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new ImageError("瀏覽器不讓網頁建立畫布：請關掉其他分頁、重新整理後再試。");
  return { canvas, ctx };
}

/**
 * 把照片縮成輸出用得到的大小。輸出時每一格直接貼這張就好：每格都重新縮放一張 2400 萬畫素的照片，舊 iPhone 會慢到像當機。
 * 用 <img> 解碼：照片的旋轉資訊（直拍）由瀏覽器處理，和畫面上看到的方向一致。
 * 原圖解開約 100 MB，畫完就放掉；同一時間只解一張。
 */
export async function rasterizeImage(file: Blob, name: string, box: Size, zoom = 1): Promise<Raster> {
  const url = URL.createObjectURL(file);
  const image = new Image();
  try {
    image.src = url;
    try {
      await image.decode();
    } catch {
      throw new ImageError(`「${name}」這張照片解不開：請到「專案」重新選擇它；還是不行，可以先截圖再把截圖加進來。`);
    }
    // 選的時候量過尺寸，但副本可能被系統清掉後換成別的檔：大小 0 時縮放比例是無限大，什麼都畫不出來還不會報錯。
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height) throw new ImageError(`「${name}」這張照片的大小是 0，可能已損壞：請換一張。`);
    const { canvas, ctx } = canvasOf(rasterSize({ width, height }, box, zoom));
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { canvas, width, height };
  } finally {
    image.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

/** 靜止畫面整段同一張：濾鏡只套一次、直接改在原本的畫布上，之後每格直接貼。 */
export function gradeRaster(raster: Raster, grade: ColorValues, grader: FrameGrader): void {
  const { canvas } = raster;
  grader.begin(canvas.width, canvas.height).drawImage(canvas, 0, 0);
  canvas.getContext("2d")!.drawImage(grader.finish(grade), 0, 0);
}

/** 用完的畫布設成 0×0：iOS 的 Safari 等垃圾回收才放記憶體，太慢；縮成 0 會立刻放掉。 */
export function releaseCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

import { containRect, type Rect } from "./transitions";

/** 照片解不開時的說明（訊息裡有可以怎麼做）。 */
export class ImageError extends Error {
  override name = "ImageError";
}

/**
 * 把照片等比例縮放、置中畫到一張輸出大小的畫布上（比例不同時上下或左右留黑邊，和影片一樣）。
 * 輸出時每一格直接貼這張就好：每格都重新縮放一張 2400 萬畫素的照片，舊 iPhone 會慢到像當機。
 * 用 <img> 解碼：照片的旋轉資訊（直拍）由瀏覽器處理，和畫面上看到的方向一致。
 * 原圖解開約 100 MB，畫完就放掉；同一時間只解一張。
 * content 是照片實際佔的範圍（不含黑邊）：閃白轉場只加亮這個範圍，和 Editkin 一樣黑邊維持黑色。
 */
export async function rasterizeImage(file: Blob, name: string, size: { width: number; height: number }): Promise<{ canvas: HTMLCanvasElement; content: Rect }> {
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
    if (!image.naturalWidth || !image.naturalHeight) throw new ImageError(`「${name}」這張照片的大小是 0，可能已損壞：請換一張。`);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new ImageError("瀏覽器不讓網頁建立畫布：請關掉其他分頁、重新整理後再試。");
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, size.width, size.height);
    const content = containRect(image.naturalWidth, image.naturalHeight, size);
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, content.x, content.y, content.width, content.height);
    return { canvas, content };
  } finally {
    image.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

/** 用完的畫布設成 0×0：iOS 的 Safari 等垃圾回收才放記憶體，太慢；縮成 0 會立刻放掉。 */
export function releaseCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

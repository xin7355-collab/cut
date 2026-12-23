import { rasterizeImage, releaseCanvas } from "./image";
import type { LinkedMedia } from "./library";
import type { Size } from "./placement";

/** 縮小的一格畫面（RGBA）。 */
export interface Sample extends Size {
  /** 要的是第幾秒（照片是 0）。 */
  time: number;
  pixels: Uint8ClampedArray;
}

/**
 * 看素材的幾個時間點（從影片開頭算起的秒數），縮進 box 後讀出顏色；解不出來的時間點略過。照片不看時間，就是那一張。
 * onEach：每看一個時間點叫一次（報進度；丟出錯誤就停在那裡）。
 */
export async function sampleMedia(linked: LinkedMedia, times: readonly number[], box: Size, onEach?: () => void): Promise<Sample[]> {
  const samples: Sample[] = [];
  const read = (canvas: HTMLCanvasElement, time: number) => {
    const { width, height } = canvas;
    samples.push({ time, pixels: canvas.getContext("2d")!.getImageData(0, 0, width, height).data, width, height });
    releaseCanvas(canvas);
  };
  if (linked.info.kind === "image") {
    onEach?.();
    read((await rasterizeImage(linked.file, linked.file.name, box)).canvas, 0);
    return samples;
  }
  // 解影片的程式比較大，用到才下載。
  const [{ openAsset }, { rasterizeFrame }] = await Promise.all([import("./decode"), import("./frames")]);
  const asset = await openAsset(linked);
  try {
    for (const time of asset.videoSink ? times : []) {
      onEach?.();
      const raster = await rasterizeFrame(asset.videoSink!, asset.startTime + time, box);
      if (raster) read(raster.canvas, time);
    }
    return samples;
  } finally {
    asset.input.dispose();
  }
}

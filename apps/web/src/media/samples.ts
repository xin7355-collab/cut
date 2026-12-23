import { rasterizeImage, releaseCanvas } from "./image";
import type { LinkedMedia } from "./library";
import type { Size } from "./placement";

/** 縮小的一格畫面（RGBA）。 */
export interface Sample extends Size {
  pixels: Uint8ClampedArray;
}

/** 看素材的幾個時間點（從影片開頭算起的秒數），縮進 box 後讀出顏色；解不出來的時間點略過。照片不看時間，就是那一張。 */
export async function sampleMedia(linked: LinkedMedia, times: readonly number[], box: Size): Promise<Sample[]> {
  const samples: Sample[] = [];
  const read = (canvas: HTMLCanvasElement) => {
    const { width, height } = canvas;
    samples.push({ pixels: canvas.getContext("2d")!.getImageData(0, 0, width, height).data, width, height });
    releaseCanvas(canvas);
  };
  if (linked.info.kind === "image") {
    read((await rasterizeImage(linked.file, linked.file.name, box)).canvas);
    return samples;
  }
  // 解影片的程式比較大，用到才下載。
  const [{ openAsset }, { rasterizeFrame }] = await Promise.all([import("./decode"), import("./frames")]);
  const asset = await openAsset(linked);
  try {
    for (const time of asset.videoSink ? times : []) {
      const raster = await rasterizeFrame(asset.videoSink!, asset.startTime + time, box);
      if (raster) read(raster.canvas);
    }
    return samples;
  } finally {
    asset.input.dispose();
  }
}

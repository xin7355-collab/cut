import type { Page } from "@playwright/test";
import { expect } from "./helpers";
import { cropRgb } from "./media";

/** 量字幕的字：什麼顏色、在左邊還是右邊、多高。素材是藍色的（media.blue），這幾種顏色只會是字。 */

/** 720p 輸出裡字幕那一條（預設樣式離底部 72/1080）；夠寬才看得出是左邊還是右邊的字變色。 */
const BAND = { x: 0, y: 540, width: 1280, height: 180 };

export interface Ink {
  /** 這種顏色的像素有幾個、左右的平均位置（0～1）、上下佔幾個像素高。 */
  count: number;
  x: number;
  tall: number;
}

export type InkColor = "green" | "white" | "yellow" | "red";
type Range = readonly [number, number];
const COLORS: Record<InkColor, readonly [Range, Range, Range]> = {
  green: [[0, 110], [180, 255], [0, 110]],
  white: [[215, 255], [215, 255], [215, 255]],
  yellow: [[200, 255], [175, 255], [0, 130]],
  red: [[190, 255], [0, 110], [0, 110]],
};

/** pixels 每個像素 step 個數字（RGB 是 3、RGBA 是 4，半透明的邊緣不算）。 */
function inkOf(pixels: ArrayLike<number>, width: number, step: 3 | 4, color: InkColor): Ink {
  const wanted = COLORS[color];
  let [count, sum, top, bottom] = [0, 0, Infinity, -1];
  for (let pixel = 0; pixel * step + 2 < pixels.length; pixel += 1) {
    if (step === 4 && pixels[pixel * 4 + 3]! < 200) continue;
    if (!wanted.every(([low, high], channel) => pixels[pixel * step + channel]! >= low && pixels[pixel * step + channel]! <= high)) continue;
    const y = Math.floor(pixel / width);
    count += 1;
    sum += pixel % width;
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { count, x: count ? sum / count / width : 0, tall: count ? bottom - top + 1 : 0 };
}

/** 輸出影片某一秒，字幕那一條裡某種顏色的字在哪裡。 */
export const inkIn = (file: string, seconds: number, color: InkColor): Ink => inkOf(cropRgb(file, seconds, BAND), BAND.width, 3, color);

/** 預覽上某種顏色的字在哪裡；幾乎沒有這種顏色是 null。 */
export async function previewInk(page: Page, color: InkColor): Promise<Ink | null> {
  const { width, pixels } = await page.getByTestId("preview-captions").evaluate((canvas: HTMLCanvasElement) => {
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    // 整張傳回來很大：只傳不透明的那幾列。
    let [first, last] = [canvas.height, 0];
    for (let index = 3; index < data.length; index += 4) {
      if (data[index]! < 200) continue;
      const y = Math.floor(index / 4 / canvas.width);
      first = Math.min(first, y);
      last = Math.max(last, y + 1);
    }
    return { width: canvas.width, pixels: first < last ? Array.from(data.subarray(first * canvas.width * 4, last * canvas.width * 4)) : [] };
  });
  const ink = inkOf(pixels, width, 4, color);
  return ink.count > 5 ? ink : null;
}

export async function addCaption(page: Page, text: string): Promise<void> {
  await page.getByRole("button", { name: "＋ 在播放頭新增字幕" }).click();
  await page.getByRole("textbox", { name: "字幕文字" }).fill(text);
  await page.getByTestId("caption-editor").getByRole("button", { name: "完成", exact: true }).click();
  await expect(page.getByTestId("caption-list")).toContainText(text);
}

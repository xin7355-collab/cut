import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser } from "@playwright/test";
import { test as mediaTest } from "./media";

/**
 * 測去背、找人用的影片：人是用程式畫的（有深淺、五官、肩膀），真的 AI 模型認得出來——
 * 不用把真人的照片放進 repo，也不用假的辨識器。
 */

/** 畫面大小；人的圖是正方形，貼在畫面裡，中心就是人的中心。 */
export const FRAME = { width: 1280, height: 720 };
const PERSON = 720;
/** 上衣大概的顏色：檢查「人還在」用。 */
export const SHIRT = [45, 70, 110] as const;
/** 胸口在畫面高度的幾成；只有頭、沒有肩膀的那一條（從左到右）從哪裡到哪裡。 */
export const CHEST_Y = 0.75;
export const HEAD_BAND = [0.2, 1, 0.3] as const;
/** 頭頂（頭髮）在畫面高度的幾成；頭最寬的地方是畫面寬度的幾成。 */
export const HEAD_TOP = 0.108;
export const HEAD_WIDTH = 0.14;

/** 站在 x 的人，眼睛那一小條在畫面的哪裡（0～1 的左、上、右、下）：一樣高、站在最下面，人縮小成 scale 倍時眼睛就低一點。 */
export const eyesOf = (x: number, scale = 1): readonly [number, number, number, number] => {
  const [middle, wide, high] = [1 - 0.7314 * scale, 0.0326 * scale, 0.0095 * scale];
  return [x - wide, middle - high, x + wide, middle + high];
};

async function drawPerson(browser: Browser, dir: string): Promise<string> {
  const page = await browser.newPage();
  const url = await page.evaluate((size) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    const s = size * 0.92;
    const [cx, top] = [size / 2, size - s * 0.98];
    const fill = (style: string | CanvasGradient, shape: () => void) => {
      ctx.fillStyle = style;
      ctx.beginPath();
      shape();
      ctx.fill();
    };
    const oval = (x: number, y: number, rx: number, ry: number) => ctx.ellipse(cx + x * s, top + y * s, rx * s, ry * s, 0, 0, 7);
    const shirt = ctx.createLinearGradient(cx - s * 0.3, 0, cx + s * 0.3, 0);
    [["#1f2f4a", 0], ["#33507d", 0.5], ["#1b2942", 1]].forEach(([color, at]) => shirt.addColorStop(at as number, color as string));
    fill(shirt, () => {
      ctx.moveTo(cx - s * 0.08, top + s * 0.36);
      ctx.bezierCurveTo(cx - s * 0.2, top + s * 0.4, cx - s * 0.3, top + s * 0.42, cx - s * 0.33, top + s * 0.6);
      ctx.lineTo(cx - s * 0.36, size);
      ctx.lineTo(cx + s * 0.36, size);
      ctx.lineTo(cx + s * 0.33, top + s * 0.6);
      ctx.bezierCurveTo(cx + s * 0.3, top + s * 0.42, cx + s * 0.2, top + s * 0.4, cx + s * 0.08, top + s * 0.36);
    });
    ctx.fillStyle = "#c08660";
    ctx.fillRect(cx - s * 0.06, top + s * 0.28, s * 0.12, s * 0.12);
    const skin = ctx.createRadialGradient(cx - s * 0.03, top + s * 0.17, s * 0.02, cx, top + s * 0.2, s * 0.17);
    skin.addColorStop(0, "#f3c9a5");
    skin.addColorStop(1, "#c98f68");
    fill("#2b1d16", () => oval(0, 0.17, 0.135, 0.16));
    fill(skin, () => oval(0, 0.2, 0.11, 0.14));
    fill("#2b1d16", () => oval(0, 0.08, 0.115, 0.05));
    for (const side of [-1, 1]) {
      fill("#ffffff", () => oval(side * 0.043, 0.185, 0.02, 0.011));
      fill("#20140e", () => oval(side * 0.043, 0.185, 0.009, 0.009));
      ctx.strokeStyle = "#2b1d16";
      ctx.lineWidth = s * 0.009;
      ctx.beginPath();
      ctx.moveTo(cx + side * s * 0.02, top + s * 0.157);
      ctx.quadraticCurveTo(cx + side * s * 0.045, top + s * 0.147, cx + side * s * 0.068, top + s * 0.16);
      ctx.stroke();
    }
    ctx.strokeStyle = "#a56c4c";
    ctx.lineWidth = s * 0.007;
    ctx.beginPath();
    ctx.moveTo(cx, top + s * 0.19);
    ctx.lineTo(cx - s * 0.012, top + s * 0.235);
    ctx.lineTo(cx + s * 0.01, top + s * 0.238);
    ctx.stroke();
    fill("#a8443f", () => oval(0, 0.275, 0.036, 0.011));
    return canvas.toDataURL("image/png");
  }, PERSON);
  await page.close();
  const path = join(dir, "person.png");
  writeFileSync(path, Buffer.from(url.split(",")[1]!, "base64"));
  return path;
}

interface PersonVideo {
  background: string;
  /** 人的中心在畫面寬度的幾成，可以是 ffmpeg 的式子（t = 秒）。 */
  x: string;
  seconds: number;
  tone: number;
  /** 後面還站著一個小小的路人，在畫面寬度的幾成。 */
  passer?: number;
  /** 有一塊板子擋在臉前面：從第幾秒到第幾秒。 */
  board?: readonly [from: number, to: number];
}

/** 路人縮成幾倍大。 */
export const PASSER = 0.45;

/** 一個人站（走）在單色背景前面。 */
function personVideo(dir: string, person: string, name: string, { background, x, seconds, tone, passer, board }: PersonVideo): string {
  const path = join(dir, name);
  const small = Math.round(PERSON * PASSER);
  const extra = [
    ...(passer === undefined ? [] : [`[1]scale=${small}:${small}[small];[scene][small]overlay=x=${passer}*W-w/2:y=H-h:shortest=1[scene]`]),
    // 板子蓋住整個頭，跟牆不同顏色。
    ...(board ? [`[scene]drawbox=x=iw*(${x})-130:y=40:w=260:h=300:color=0x5A6B3C:t=fill:enable='between(t,${board[0]},${board[1]})'[scene]`] : []),
  ].map((step) => `;${step}`).join("");
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `color=c=${background}:s=${FRAME.width}x${FRAME.height}:r=30:d=${seconds}`,
    "-loop", "1", "-framerate", "30", "-t", String(seconds), "-i", person,
    "-f", "lavfi", "-i", `sine=frequency=${tone}:sample_rate=44100:duration=${seconds}`,
    "-filter_complex", `[0][1]overlay=x='(${x})*W-w/2':y=0:shortest=1[scene]${extra};[scene]format=yuv420p[picture]`,
    "-map", "[picture]", "-map", "2:a", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", path,
  ]);
  return path;
}

export interface People {
  /** 站在淺藍色牆前面，在畫面左邊三分之一。 */
  stand: string;
  /** 站在綠幕前面，在畫面中間。 */
  green: string;
  /** 1～4 秒從左邊（0.25）走到右邊（0.75），頭尾站著。 */
  walk: string;
  /** 照片：和 stand 同一個畫面。 */
  photo: string;
  /** 站在左邊（0.3）的人很大，右邊（0.78）遠遠站著一個小小的路人。 */
  passer: string;
  /** 8 秒，站在左邊三分之一；2～7 秒臉被一塊板子擋住。 */
  blocked: string;
}

export const test = mediaTest.extend<object, { people: People }>({
  people: [
    async ({ browser, media }, use) => {
      const person = await drawPerson(browser, media.dir);
      const stand = personVideo(media.dir, person, "stand.mp4", { background: "0x8FB3C9", x: "0.35", seconds: 2, tone: 440 });
      const photo = join(media.dir, "portrait.png");
      execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", "1", "-i", stand, "-frames:v", "1", photo]);
      await use({
        stand,
        photo,
        passer: personVideo(media.dir, person, "passer.mp4", { background: "0x8FB3C9", x: "0.3", seconds: 2, tone: 440, passer: 0.78 }),
        blocked: personVideo(media.dir, person, "blocked.mp4", { background: "0x8FB3C9", x: "0.35", seconds: 8, tone: 440, board: [2, 7] }),
        green: personVideo(media.dir, person, "green.mp4", { background: "0x10A848", x: "0.5", seconds: 2, tone: 550 }),
        walk: personVideo(media.dir, person, "walk.mp4", { background: "0xC9B48F", x: "0.25+0.5*min(1,max(0,(t-1)/3))", seconds: 5, tone: 660 }),
      });
    },
    { scope: "worker" },
  ],
});

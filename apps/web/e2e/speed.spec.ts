import { copyFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openTool, seekSeconds, selectClip } from "./helpers";
import { averageColor, downloadVideo, exportVideo, makePhoto, makeVideo, probe, test, tone } from "./media";

/**
 * 亮度 = 時間的影片（第 t 秒的灰階約是 58×t）：看輸出的某一秒多亮，就知道那裡放的是素材的第幾秒，
 * 變速、倒轉、定格放對了沒有可以直接算出來。
 */
const LEVEL_PER_SECOND = (50 * 255) / 219;
const RAMP = "geq=lum='16+T*50':cb=128:cr=128";

function makeRamps(dir: string, count: number): string[] {
  const first = makeVideo(dir, "ramp-1.mp4", { color: "black", tone: 440, seconds: 4, width: 320, height: 180, draw: RAMP });
  return Array.from({ length: count }, (_, index) => {
    if (index === 0) return first;
    const path = join(dir, `ramp-${index + 1}.mp4`);
    copyFileSync(first, path);
    return path;
  });
}

/** 輸出的第 seconds 秒放的是素材的第幾秒。 */
function sourceTime(file: string, seconds: number): number {
  const [red, green, blue] = averageColor(file, seconds);
  expect(Math.abs(red - green) + Math.abs(green - blue), `第 ${seconds} 秒是灰階（實際 ${[red, green, blue]}）`).toBeLessThan(12);
  return green / LEVEL_PER_SECOND;
}

function expectSource(file: string, seconds: number, wanted: number) {
  const actual = sourceTime(file, seconds);
  // 一格約 0.033 秒（2 倍速時 0.067 秒）；再加上重新編碼的誤差。
  expect(Math.abs(actual - wanted), `輸出第 ${seconds} 秒應該是素材第 ${wanted} 秒（實際約 ${actual.toFixed(2)}）`).toBeLessThan(0.1);
}

const previewTime = (page: Page) => page.getByTestId("preview-video").evaluate((element) => (element as HTMLVideoElement).currentTime);

test("變速、倒轉、定格：時間軸長度、預覽位置、輸出的畫面和聲音都對；復原回到原樣", async ({ page, media }) => {
  test.setTimeout(240_000);
  const [first, second, third] = makeRamps(media.dir, 3) as [string, string, string];
  await page.goto("./");
  // 4 秒（漸亮）｜藍 3 秒 880 Hz｜4 秒（漸亮）｜4 秒（漸亮）
  await page.getByTestId("video-input").setInputFiles([first, media.blue, second, third]);
  await expect(clipButtons(page)).toHaveCount(4);
  await expect(page.getByText("/ 00:15:00")).toBeVisible();
  const picker = page.getByTestId("speed-picker");

  // 第一段 2 倍：剩 2 秒，後面往前補。
  await selectClip(page, 0);
  await openTool(page, "速度");
  await picker.getByLabel("速度", { exact: true }).selectOption("2");
  await expect(page.getByRole("button", { name: "復原：變速" })).toBeVisible();
  await expect(page.getByText("/ 00:13:00")).toBeVisible();
  await expect(picker.getByTestId("speed-summary")).toContainText("素材 0:04.0 → 變速後 0:02.0");

  // 第二段 0.5 倍、聲音跟著變低：3 秒變 6 秒。
  await selectClip(page, 1);
  await picker.getByLabel("速度", { exact: true }).selectOption("0.5");
  await picker.getByLabel("變速後的聲音").selectOption("tape");
  await expect(page.getByText("/ 00:16:00")).toBeVisible();

  // 第三段倒著播：長度不變，不再問聲音怎麼處理。
  await selectClip(page, 2);
  await picker.getByLabel("倒著播（沒有聲音）").check();
  await expect(page.getByText("/ 00:16:00")).toBeVisible();
  await expect(picker.getByLabel("變速後的聲音")).toHaveCount(0);

  // 第四段（12 秒開始）在它的第 1 秒停住 1 秒：切成三段，總長多 1 秒。
  await seekSeconds(page, 13);
  await selectClip(page, 3);
  await picker.getByLabel("定格幾秒").selectOption("1");
  await picker.getByRole("button", { name: "在播放頭停住" }).click();
  await expect(clipButtons(page)).toHaveCount(6);
  await expect(page.getByText("/ 00:17:00")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // 預覽停在哪一格：影片跳到對應的素材時間。
  const back = page.getByRole("button", { name: "往前 1 秒" });
  await expect.poll(() => previewTime(page), { message: "13 秒是定格：素材的第 1 秒" }).toBeCloseTo(1, 1);
  for (let index = 0; index < 4; index += 1) await back.click();
  await expect(page.getByTestId("timecode")).toHaveText("00:09:00");
  await expect.poll(() => previewTime(page), { message: "9 秒是倒著播的第 1 秒：素材的第 3 秒" }).toBeCloseTo(3 - 1 / 30, 1);
  for (let index = 0; index < 8; index += 1) await back.click();
  await expect(page.getByTestId("timecode")).toHaveText("00:01:00");
  await expect.poll(() => previewTime(page), { message: "1 秒是 2 倍速：素材的第 2 秒" }).toBeCloseTo(2, 1);

  // 播放：影片真的用 2 倍速播，播放頭照時間軸走。
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect.poll(() => page.getByTestId("preview-video").evaluate((element) => (element as HTMLVideoElement).playbackRate)).toBe(2);
  await expect.poll(() => page.getByTestId("preview-video").evaluate((element) => (element as HTMLVideoElement).playbackRate), { message: "播到第二段換成 0.5 倍" }).toBe(0.5);
  await expect(page.getByTestId("preview-video")).toHaveJSProperty("preservesPitch", false);
  await page.getByRole("button", { name: "暫停預覽" }).click();

  // 聲音照原音輸出，音量才好比較。
  await exportVideo(page, "720p", { sound: "original" });
  const file = await downloadVideo(page);
  const info = probe(file);
  expect(Math.abs(info.duration - 17), `長度 17 秒（實際 ${info.duration}）`).toBeLessThan(0.1);

  expectSource(file, 0.5, 1);
  expectSource(file, 1.5, 3);
  const [, , blue] = averageColor(file, 5);
  expect(blue, "第二段是藍色").toBeGreaterThan(200);
  expectSource(file, 8.5, 3.5);
  expectSource(file, 11.5, 0.5);
  expectSource(file, 12.5, 0.5);
  for (const time of [13.1, 13.5, 13.9]) expectSource(file, time, 1);
  expectSource(file, 14.5, 1.5);
  expectSource(file, 16.5, 3.5);

  // 聲音：2 倍速維持原本的音高（440 Hz）；0.5 倍選「跟著變低」是一半的音高（880 → 440 Hz）；倒轉和定格沒有聲音。
  expect(Math.abs(tone(file, 0.3, 1.7).frequency - 440), `維持音高（實際 ${tone(file, 0.3, 1.7).frequency}）`).toBeLessThan(8);
  expect(tone(file, 0.3, 1.7).rms, "變速後音量差不多").toBeGreaterThan(0.06);
  expect(Math.abs(tone(file, 2.5, 7.5).frequency - 440), `音高變一半（實際 ${tone(file, 2.5, 7.5).frequency}）`).toBeLessThan(4);
  expect(tone(file, 8.3, 11.7).rms, "倒著播沒有聲音").toBeLessThan(0.002);
  expect(tone(file, 13.1, 13.9).rms, "定格沒有聲音").toBeLessThan(0.002);
  expect(Math.abs(tone(file, 14.3, 16.7).frequency - 440)).toBeLessThan(4);

  // 專案檔：說清楚電腦版看不懂變速、放慢的那段會打不開。
  await expect(page.getByTestId("speed-warning")).toContainText("有 1 段放慢或定格後比原本的影片長");

  // 改回 1 倍：第二段回到 3 秒，資料也拿掉了。
  await nav(page, "時間軸").click();
  await selectClip(page, 1);
  await picker.getByLabel("速度", { exact: true }).selectOption("1");
  await expect(page.getByText("/ 00:14:00")).toBeVisible();
  await expect(picker.getByTestId("speed-summary")).toHaveCount(0);
});

test("曲線變速：選一種就看得到曲線，微調後變成自訂；輸出照曲線走", async ({ page, media }) => {
  test.setTimeout(180_000);
  const [ramp] = makeRamps(media.dir, 1) as [string];
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([ramp]);
  await expect(clipButtons(page)).toHaveCount(1);
  await selectClip(page, 0);
  await openTool(page, "速度");
  const picker = page.getByTestId("speed-picker");
  const speed = picker.getByLabel("速度", { exact: true });
  await speed.selectOption("curve:slow-middle");
  // 平均 1.225 倍：4 秒變 98 格（3.27 秒）。
  await expect(page.getByText("/ 00:03:08")).toBeVisible();
  await expect(picker.getByTestId("speed-summary")).toContainText("平均 1.23 倍");

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  // 左右對稱的曲線：中間那一刻剛好用掉一半的素材；頭尾快、中間慢。
  const length = 98 / 30;
  expectSource(file, length / 2, 2);
  const early = sourceTime(file, length * 0.25) - sourceTime(file, length * 0.05);
  const middle = sourceTime(file, length * 0.6) - sourceTime(file, length * 0.4);
  expect(early, `前段走得比中間快（前 ${early.toFixed(2)}、中 ${middle.toFixed(2)}）`).toBeGreaterThan(middle * 2);

  await nav(page, "時間軸").click();
  await picker.getByTestId("speed-curve").locator("summary").click();
  // 拉桿是 2 的次方：−2 = 0.25 倍。
  await picker.getByLabel("中間", { exact: true }).fill("-2");
  await expect(speed).toHaveValue("curve:custom");
  await expect(page.getByRole("button", { name: "復原：變速" })).toBeVisible();
});

test("照片可以改停留多久，後面的片段跟著移", async ({ page, media }) => {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red]);
  await expect(clipButtons(page)).toHaveCount(1);
  const panel = page.getByTestId("add-media");
  await panel.getByText("加入影片、照片、背景音樂").click();
  await panel.getByTestId("add-photo-input").setInputFiles([makePhoto(media.dir, "still.jpg", "green", 640, 360)]);
  await expect(clipButtons(page)).toHaveCount(2);
  await selectClip(page, 1);
  await openTool(page, "速度");
  await page.getByTestId("speed-picker").getByLabel("停留多久").selectOption("8");
  await expect(page.getByText("/ 00:11:00")).toBeVisible();
  await page.getByRole("button", { name: "復原：停留時間" }).click();
  await expect(page.getByText("/ 00:06:00")).toBeVisible();
});

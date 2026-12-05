import type { Locator, Page } from "@playwright/test";
import { clipButtons, expect, nav } from "./helpers";
import { CAPTION_AREA, RENDER_TIMEOUT, cropRgb, downloadVideo, exportVideo, maxGreen, strongDiff, test } from "./media";

/** 字型檔（切片的 woff2）：用來模擬「字型還在路上」與「沒網路下載不到」。 */
const FONT_FILES = /\.woff2(\?|$)/;

/**
 * 預覽畫布的像素指紋：有字的像素數＋整張圖的雜湊。同一句字幕換了字型，筆畫不同，指紋就會不同。
 * 在頁面裡算好才傳回來，失敗訊息不會印出一大串圖片資料。
 */
async function canvasPrint(canvas: Locator): Promise<{ ink: number; hash: string }> {
  return canvas.evaluate((element: HTMLCanvasElement) => {
    const data = element.getContext("2d")!.getImageData(0, 0, element.width, element.height).data;
    let hash = 2166136261;
    let ink = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (data[index + 3]! > 0) ink += 1;
      hash = Math.imul(hash ^ data[index]! ^ (data[index + 1]! << 8) ^ (data[index + 2]! << 16) ^ (data[index + 3]! << 24), 16777619);
    }
    return { ink, hash: (hash >>> 0).toString(16) };
  });
}

async function addCaptionAtStart(page: Page) {
  await nav(page, "字幕").click();
  await page.getByRole("button", { name: "＋ 在播放頭新增字幕" }).click();
  await expect(page.getByTestId("caption-list")).toContainText("新字幕");
}

async function chooseFont(page: Page, font: "Noto Sans TC" | "Noto Serif TC") {
  await nav(page, "字幕").click();
  await page.getByText("字幕樣式（整部片共用）").click();
  await page.getByLabel("字型").selectOption(font);
  await expect(page.getByLabel("字型")).toHaveValue(font);
}

test("字幕字型：預覽真的用選的字型畫，字型晚到也會重畫", async ({ page, media }) => {
  // 先把字型檔卡住：拍下「字型還沒到」的樣子（手機內建字型），放行後畫面一定要換掉，
  // 證明預覽會下載字型、下載完會重畫，而不是一直停在內建字型。
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(FONT_FILES, async (route) => {
    await gate;
    await route.continue();
  });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red]);
  // 等專案建好（會自動跳到時間軸）再切分頁：太早按「字幕」會被建好時的自動跳轉蓋掉，測試就等不到字幕的按鈕。
  await expect(clipButtons(page)).toHaveCount(1);
  await addCaptionAtStart(page);
  await nav(page, "時間軸").click();
  const overlay = page.getByTestId("preview-captions");
  await expect.poll(async () => (await canvasPrint(overlay)).ink, { message: "預覽上有畫出字幕" }).toBeGreaterThan(50);
  const fallback = (await canvasPrint(overlay)).hash;

  release();
  await expect.poll(async () => (await canvasPrint(overlay)).hash, { message: "Noto Sans TC 下載完要重畫", timeout: 15_000 }).not.toBe(fallback);
  const sans = (await canvasPrint(overlay)).hash;

  await chooseFont(page, "Noto Serif TC");
  await nav(page, "時間軸").click();
  await expect.poll(async () => {
    const { hash } = await canvasPrint(overlay);
    return hash !== sans && hash !== fallback;
  }, { message: "Noto Serif TC 要和 Noto Sans TC、內建字型都不一樣", timeout: 15_000 }).toBe(true);
});

test("字幕字型：輸出的影片用選的字型；下載不到字型時改用內建字型輸出並說明，連上網路再輸出就好了", async ({ page, media, errors }) => {
  test.setTimeout(180_000);
  // 模擬沒網路：字型檔全部下載失敗。
  await page.route(FONT_FILES, (route) => route.abort("internetdisconnected"));
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red]);
  // 等專案建好（會自動跳到時間軸）再切分頁：太早按「字幕」會被建好時的自動跳轉蓋掉，測試就等不到字幕的按鈕。
  await expect(clipButtons(page)).toHaveCount(1);
  await addCaptionAtStart(page);
  await chooseFont(page, "Noto Serif TC");

  const offline = await exportVideo(page, "720p");
  await expect(offline, "要說明字型沒下載到、改用內建字型").toContainText("字幕字型「Noto Serif TC」沒下載成功");
  const offlineFile = await downloadVideo(page);
  expect(maxGreen(offlineFile, 1, CAPTION_AREA), "下載不到字型時，字幕照樣要出現").toBeGreaterThan(180);
  const fallback = cropRgb(offlineFile, 1, CAPTION_AREA);

  // 網路恢復（但很慢）：同一個頁面再輸出一次就要用到選的字型（不用重新整理、不用重選影片），
  // 等字型的時候要說在做什麼，不是停在 0% 讓人以為當掉。
  await page.unroute(FONT_FILES);
  let release!: () => void;
  const slowNetwork = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(FONT_FILES, async (route) => {
    await slowNetwork;
    await route.continue();
  });
  await nav(page, "字幕").click();
  await nav(page, "匯出").click();
  await page.getByLabel("輸出畫質").selectOption("720p");
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  await expect(page.getByText("下載字幕字型中…")).toBeVisible();
  release();
  const serifDone = page.getByTestId("render-done");
  await expect(serifDone).toBeVisible({ timeout: RENDER_TIMEOUT });
  await expect(serifDone).not.toContainText("字幕字型");
  const serif = cropRgb(await downloadVideo(page), 1, CAPTION_AREA);
  expect(strongDiff(serif, fallback), "Noto Serif TC 和內建字型畫出來要不一樣").toBeGreaterThan(150);

  await chooseFont(page, "Noto Sans TC");
  const sansDone = await exportVideo(page, "720p");
  await expect(sansDone).not.toContainText("字幕字型");
  const sans = cropRgb(await downloadVideo(page), 1, CAPTION_AREA);
  expect(strongDiff(sans, serif), "Noto Sans TC 和 Noto Serif TC 畫出來要不一樣").toBeGreaterThan(150);
  expect(strongDiff(sans, fallback), "Noto Sans TC 和內建字型畫出來要不一樣").toBeGreaterThan(150);

  // 剛才故意讓字型下載失敗，瀏覽器會在主控台記下載失敗：那是這個測試造成的，其他錯誤照樣要抓。
  const unexpected = errors.filter((message) => !message.includes("net::ERR_INTERNET_DISCONNECTED"));
  errors.splice(0, errors.length, ...unexpected);
});

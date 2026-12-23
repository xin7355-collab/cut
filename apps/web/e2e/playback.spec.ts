import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Browser, Page } from "@playwright/test";
import { clipButtons, expect, seekSeconds, test } from "./helpers";
import { makeBigVideo } from "./media";

/**
 * 大影片預覽改走背景程式的網址（src/sw.ts＋src/media/mediaServer.ts）：iPhone 用 blob: 網址播大影片，會把整支讀進記憶體、
 * 網頁被系統關掉。這台機器只有 Chromium，但 playwright.config.ts 用的是 iPhone 的瀏覽器名稱，走的是和 iPhone 一樣的路
 * （16 MiB 以上的影音用新網址）：檢查分段回應、播放與跳轉、背景程式被關掉重開、讀不到時退回 blob:，以及網頁被關掉後
 * 再打開時的說明、先不預覽與診斷資訊。記憶體到底有沒有省下來，要在真的 WebKit 量（docs/DECISIONS.md）。
 */
const MiB = 1024 * 1024;
const MEDIA_URL = /\/cut\/__media\/[0-9a-f]{32}\.mp4$/;

let dir: string;
let big: string;
let size: number;

test.beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "cut-e2e-play-"));
  big = makeBigVideo(dir, "big-secret-name.mp4", 20 * MiB);
  size = statSync(big).size;
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

test.use({ serviceWorkers: "allow" });

/** 打開 App 並等背景程式接管（第一次打開時裝好就接管，不用重新整理：sw.ts 的 clients.claim）。 */
async function openControlled(page: Page) {
  await page.goto("./");
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { message: "背景程式接管頁面" }).toBe(true);
}

async function pickBig(page: Page) {
  await page.getByTestId("video-input").setInputFiles(big);
  await expect(clipButtons(page)).toHaveCount(1);
}

interface Answer {
  status: number;
  length: number;
  contentRange: string | null;
  contentLength: string | null;
  acceptRanges: string | null;
  cacheControl: string | null;
}

/** 在頁面裡照播放器的方式要一段。 */
function rangeOf(page: Page, url: string, range: string): Promise<Answer> {
  return page.evaluate(async ({ url, range }) => {
    const response = await fetch(url, { headers: { Range: range } });
    const body = await response.arrayBuffer();
    const header = (name: string) => response.headers.get(name);
    return {
      status: response.status,
      length: body.byteLength,
      contentRange: header("content-range"),
      contentLength: header("content-length"),
      acceptRanges: header("accept-ranges"),
      cacheControl: header("cache-control"),
    };
  }, { url, range });
}

const previewVideo = (page: Page) => page.getByTestId("preview-video");

function videoState(page: Page) {
  return previewVideo(page).evaluate((video: HTMLVideoElement) => ({
    readyState: video.readyState,
    duration: video.duration,
    currentTime: video.currentTime,
    seeking: video.seeking,
    error: video.error?.code ?? null,
  }));
}

/** 讀不到檔案的情況（例如檔案被刪掉）：頁面收到背景程式轉交的讀取時，直接回「找不到」並計數。在 App 的程式之前裝好。 */
async function failMediaReads(page: Page) {
  await page.addInitScript(() => {
    const counter = window as unknown as { __failedReads: number };
    counter.__failedReads = 0;
    navigator.serviceWorker.addEventListener("message", (event) => {
      const data = event.data as { type?: string } | null;
      if (data?.type !== "cut-media-read" || !event.ports[0]) return;
      event.stopImmediatePropagation();
      counter.__failedReads += 1;
      event.ports[0].postMessage({ type: "cut-media-missing", reason: "測試：讀不到" });
    });
  });
}

/** 測試故意要不到的那幾次（404、416），瀏覽器會在主控台印一行錯誤：不算頁面出錯。 */
function dropExpected(errors: string[], status: 404 | 416) {
  const unexpected = errors.filter((message) => !message.includes(`status of ${status}`));
  errors.splice(0, errors.length, ...unexpected);
}

/**
 * 分頁真的被砍掉：和 iPhone 記憶體不夠時一樣，網頁收不到任何離開的事件。這時只有這個分頁（和它的背景程式）開著，
 * 直接砍掉瀏覽器裡所有網頁程序。不用 CDP 的 Page.crash：無頭 Chromium 會連整個瀏覽器一起關掉。
 */
async function crash(browser: Browser, page: Page) {
  const crashed = new Promise<void>((resolve) => page.once("crash", () => resolve()));
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  await session.detach();
  for (const { id } of processInfo.filter((info) => info.type === "renderer")) process.kill(id, "SIGKILL");
  await crashed;
}

test("iPhone 上的大影片用背景程式的網址預覽：網址不含檔名、一次最多回 8 MiB、播得動、跳得過去，背景程式重開也照常", async ({ page, context, errors }) => {
  await openControlled(page);
  await pickBig(page);
  await expect(previewVideo(page), "16 MiB 以上改用新網址").toHaveAttribute("src", MEDIA_URL);
  const src = (await previewVideo(page).getAttribute("src"))!;
  expect(src, "網址不含檔名").not.toContain("secret");

  // 播放器要「從頭到尾」：只回 8 MiB，總長度寫在 Content-Range，播放器自己再要下一段（iPhone 的 blob: 會一次整支收進記憶體）。
  expect(await rangeOf(page, src, "bytes=0-")).toEqual({
    status: 206,
    length: 8 * MiB,
    contentRange: `bytes 0-${8 * MiB - 1}/${size}`,
    contentLength: String(8 * MiB),
    acceptRanges: "bytes",
    cacheControl: "no-store",
  });
  expect(await rangeOf(page, src, "bytes=-100")).toMatchObject({ status: 206, length: 100, contentRange: `bytes ${size - 100}-${size - 1}/${size}` });
  expect(await rangeOf(page, src, `bytes=${size}-`)).toMatchObject({ status: 416, length: 0, contentRange: `bytes */${size}` });

  await expect.poll(async () => (await videoState(page)).readyState, { message: "讀得到檔頭" }).toBeGreaterThanOrEqual(1);
  expect((await videoState(page)).duration).toBeCloseTo(2, 0);
  await seekSeconds(page, 1);
  await expect.poll(async () => {
    const state = await videoState(page);
    return !state.seeking && Math.abs(state.currentTime - 1) < 0.1 && state.readyState >= 2;
  }, { message: "跳到第 1 秒、有畫面" }).toBe(true);
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect.poll(async () => (await videoState(page)).currentTime, { message: "從第 1 秒接著播得動" }).toBeGreaterThan(1.3);
  await page.getByRole("button", { name: "暫停預覽" }).click();
  expect((await videoState(page)).error).toBeNull();

  // iPhone 隨時會關掉沒在用的背景程式：重開後不記得任何東西，照樣問頁面要資料。
  const session = await context.newCDPSession(page);
  await session.send("ServiceWorker.enable");
  await session.send("ServiceWorker.stopAllWorkers");
  expect(await rangeOf(page, src, "bytes=100-199")).toMatchObject({ status: 206, length: 100, contentRange: `bytes 100-199/${size}` });
  await expect(previewVideo(page)).toHaveAttribute("src", src);
  dropExpected(errors, 416);
});

test("背景程式的網址讀不到時，自動改用 blob: 網址接著預覽", async ({ page, errors }) => {
  await failMediaReads(page);
  await openControlled(page);
  await pickBig(page);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __failedReads: number }).__failedReads), { message: "先用了新網址" }).toBeGreaterThan(0);
  await expect(previewVideo(page), "讀不到就退回 blob:").toHaveAttribute("src", /^blob:/);
  await expect.poll(async () => (await videoState(page)).readyState, { message: "blob: 網址播得動" }).toBeGreaterThanOrEqual(1);
  expect((await videoState(page)).error).toBeNull();
  await expect(page.getByTestId("preview-blocked")).toHaveCount(0);
  dropExpected(errors, 404);
});

test("大影片播到一半出錯：用同一個網址重讀、從同一個地方接著播，不退回 blob:（會整支讀進記憶體；再大一點的，之後都不能預覽）", async ({ page }) => {
  await openControlled(page);
  await pickBig(page);
  await expect(previewVideo(page)).toHaveAttribute("src", MEDIA_URL);
  const src = (await previewVideo(page).getAttribute("src"))!;
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect.poll(async () => (await videoState(page)).currentTime, { message: "播得動" }).toBeGreaterThan(0.4);
  // 記下重讀了幾次、重讀之後從第幾秒開始播。
  await previewVideo(page).evaluate((video: HTMLVideoElement) => {
    video.addEventListener("loadstart", () => {
      video.dataset.reads = String(Number(video.dataset.reads ?? 0) + 1);
      video.addEventListener("playing", () => (video.dataset.resumed = String(video.currentTime)), { once: true });
    });
    video.dataset.broke = String(video.currentTime);
    video.dispatchEvent(new Event("error"));
  });
  await expect(previewVideo(page), "接著播").toHaveAttribute("data-resumed", /./);
  const { reads, broke, resumed } = await previewVideo(page).evaluate((video: HTMLVideoElement) => ({ ...video.dataset }));
  expect(reads).toBe("1");
  expect(Math.abs(Number(resumed) - Number(broke)), "從同一個地方").toBeLessThan(0.3);
  await expect(previewVideo(page)).toHaveAttribute("src", src);
});

test("預覽大影片時網頁被關掉：再打開時說清楚、差不多大的先不預覽（按「再試一次預覽」才載入），診斷資訊不含檔名", async ({ page, context, browser }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openControlled(page);
  await pickBig(page);
  await expect(previewVideo(page)).toHaveAttribute("src", MEDIA_URL);
  // 等副本存完，只剩「正在預覽」（兩件同時在做的說法由單元測試檢查）。
  await expect.poll(() => page.evaluate(() => (JSON.parse(localStorage.getItem("cut.steps") ?? "[]") as Array<{ kind: string }>).map((step) => step.kind)), { message: "記下正在預覽" }).toEqual(["preview"]);
  await crash(browser, page);

  const again = await context.newPage();
  await again.goto("./");
  const alert = again.getByRole("alert");
  await expect(alert).toContainText("上次預覽 20 MB 的影片的時候，網頁沒有正常結束");
  await expect(alert).toContainText("再試一次預覽");
  await alert.getByRole("button", { name: "複製診斷資訊" }).click();
  await expect(again.getByRole("status")).toContainText("已複製");
  const report = await again.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain("・預覽 20 MB 的影片：");
  expect(report).toContain("影片網址");
  expect(report).not.toContain("secret");

  // 專案頁最下面留著同一份紀錄（通知會消失）。
  await again.getByText("上次網頁沒有正常結束的紀錄").click();
  await expect(again.getByTestId("crash-report")).toHaveText(report);

  await pickBig(again);
  const blocked = again.getByTestId("preview-blocked");
  await expect(blocked).toContainText("上次預覽差不多大的檔案時，網頁被 iPhone 關掉了");
  await expect(previewVideo(again), "先不載入").not.toHaveAttribute("src", /./);
  await blocked.getByRole("button", { name: "再試一次預覽" }).click();
  await expect(previewVideo(again)).toHaveAttribute("src", MEDIA_URL);
  await expect(blocked).toHaveCount(0);

  // 自己重新整理不算被關掉：不會再說一次。
  await again.reload();
  await expect(again.getByRole("heading", { name: "這台手機上改過的專案" })).toBeVisible();
  await expect(again.getByRole("alert")).toHaveCount(0);
  await expect(again.getByText("上次網頁沒有正常結束的紀錄")).toHaveCount(0);
});

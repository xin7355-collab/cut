import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav } from "./helpers";
import { areaColor, makeVideo, probe, RENDER_TIMEOUT, type Area } from "./media";
import { CHEST_Y, SHIRT, test } from "./person";

/** 匯出頁一次輸出好幾種比例：每一支真的編碼出來，下載後檢查畫面。 */

type Rgb = readonly [number, number, number];
const GREEN: Rgb = [0, 255, 0];
const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];
/** 左邊五分之一綠、右邊五分之一藍、中間紅：看得出兩邊有沒有被裁掉。 */
const EDGES = "drawbox=x=0:y=0:w=iw/5:h=ih:color=lime:t=fill,drawbox=x=iw*4/5:y=0:w=iw/5:h=ih:color=blue:t=fill";

const card = (page: Page) => page.getByTestId("video-export");
const done = (page: Page) => page.getByTestId("render-done");

/** 畫面上相對位置（0～1）那一小塊的顏色。 */
function colorAt(file: string, seconds: number, x: number, y: number): Rgb {
  const { width = 0, height = 0 } = probe(file).streams.find((stream) => stream.codec_type === "video") ?? {};
  const area: Area = { x: Math.round(width * x) - 6, y: Math.round(height * y) - 6, width: 12, height: 12 };
  return areaColor(file, seconds, area);
}

/** 只看是哪一塊（紅綠藍差很多），容許值放寬：ffmpeg 做的小影片沒標色彩規格，瀏覽器解出來的綠色會暗一點。 */
function expectColor(actual: Rgb, expected: Rgb, what: string) {
  expect(Math.max(...actual.map((value, index) => Math.abs(value - expected[index]!))), `${what}（實際 ${actual}、應為 ${expected}）`).toBeLessThanOrEqual(60);
}

/** 勾要輸出哪幾種比例，畫質 720p（測試跑得快）。 */
async function chooseFormats(page: Page, ...labels: RegExp[]) {
  await nav(page, "匯出").click();
  const picker = page.getByTestId("export-formats");
  await picker.locator("summary").first().click();
  for (const label of labels) await picker.getByLabel(label).check();
  await page.getByLabel("輸出畫質").selectOption("720p");
  return picker;
}

/** 切到某一支、下載它。 */
async function downloadOne(page: Page, name: string): Promise<{ file: string; fileName: string }> {
  await done(page).getByLabel("看哪一支").selectOption({ label: name });
  const waiting = page.waitForEvent("download");
  await done(page).getByRole("button", { name: "只存這一支" }).click();
  const download = await waiting;
  return { file: await download.path(), fileName: download.suggestedFilename() };
}

const sizeOf = (file: string) => {
  const { width, height } = probe(file).streams.find((stream) => stream.codec_type === "video")!;
  return [width, height];
};

/** 手機暫存空間裡的輸出檔。 */
const tempFiles = (page: Page) => page.evaluate(async () => {
  const names: string[] = [];
  for await (const name of (await navigator.storage.getDirectory() as unknown as { keys(): AsyncIterable<string> }).keys()) if (name.startsWith("cut-export")) names.push(name);
  return names.sort();
});

test("一次輸出橫式、直式、方形：每一支的大小、畫面都對，可以一支一支存或一起存；專案不會被改到", async ({ page, media }) => {
  test.setTimeout(240_000);
  const video = makeVideo(media.dir, "edges.mp4", { color: "red", tone: 440, seconds: 3, draw: EDGES });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([video]);
  await expect(clipButtons(page)).toHaveCount(1);

  const picker = await chooseFormats(page, /^9:16 直式/, /^1:1 正方形/);
  await expect(picker.locator("summary").first()).toContainText("畫面比例：16:9 橫式、9:16 直式、1:1 正方形");
  await expect(picker.getByLabel("換了比例，畫面放不下的時候")).toHaveValue("fill");
  await expectNoHorizontalOverflow(page);
  await expect(card(page)).toContainText("3 支一共約");
  await page.getByRole("button", { name: "開始輸出 3 支影片" }).click();
  await expect(page.getByTestId("render-version")).toContainText("／3 支：");
  await expect(done(page)).toContainText("做好 3 支影片", { timeout: RENDER_TIMEOUT });
  await expect(done(page).getByText("做好 3 支影片"), "做完時焦點移到「完成」").toBeFocused();
  await expectNoHorizontalOverflow(page);
  expect(await tempFiles(page), "每一支各用各的暫存檔，先做好的不會被蓋掉").toEqual(["cut-export-2.mp4", "cut-export-3.mp4", "cut-export.mp4"]);

  const wide = await downloadOne(page, "16:9 橫式");
  expect(wide.fileName).toMatch(/-16x9\.mp4$/);
  expect(sizeOf(wide.file)).toEqual([1280, 720]);
  for (const [x, color] of [[0.05, GREEN], [0.5, RED], [0.95, BLUE]] as const) expectColor(colorAt(wide.file, 1, x, 0.5), color, `橫式 ${x}`);

  for (const [name, suffix, size] of [["9:16 直式", "-9x16.mp4", [720, 1280]], ["1:1 正方形", "-1x1.mp4", [720, 720]]] as const) {
    const { file, fileName } = await downloadOne(page, name);
    await expect(done(page).getByTestId("render-facts")).toContainText(`${size[0]}×${size[1]}`);
    expect(fileName.endsWith(suffix), fileName).toBe(true);
    expect(sizeOf(file)).toEqual(size);
    // 填滿：上下左右都是影片中間的紅色，兩邊的綠、藍裁掉了。
    for (const [x, y] of [[0.03, 0.03], [0.97, 0.03], [0.5, 0.5], [0.03, 0.97], [0.97, 0.97]] as const) expectColor(colorAt(file, 1, x, y), RED, `${name} (${x}, ${y})`);
    const streams = probe(file).streams;
    expect(streams.map(({ codec_type }) => codec_type).sort(), "每一支都有聲音").toEqual(["audio", "video"]);
    expect(Math.abs(probe(file).duration - 3)).toBeLessThan(0.15);
  }

  const downloads: string[] = [];
  page.on("download", (download) => downloads.push(download.suggestedFilename()));
  await done(page).getByRole("button", { name: "3 支一起存到相簿／分享" }).click();
  await expect.poll(() => downloads.length).toBe(3);

  // 專案還是橫的、沒有多出復原紀錄；重新輸出時暫存檔都清掉。
  await done(page).getByRole("button", { name: "重新輸出" }).click();
  await expect(page.getByRole("button", { name: "開始輸出 3 支影片" })).toBeFocused();
  await expect.poll(() => tempFiles(page)).toEqual([]);
  await nav(page, "時間軸").click();
  await expect(page.getByRole("button", { name: /^復原/ })).toBeDisabled();
});

test("留著整個畫面、空的地方放模糊背景；其中一支做不出來，其他的照樣做好並說明；一種都不勾不能開始", async ({ page, media }) => {
  test.setTimeout(180_000);
  // 這支手機編不了 720×720（模擬）：方形那一支會失敗。
  await page.addInitScript(() => {
    const real = VideoEncoder.isConfigSupported.bind(VideoEncoder);
    VideoEncoder.isConfigSupported = async (config) => (config.width === config.height ? { supported: false, config } : real(config));
  });
  const video = makeVideo(media.dir, "edges.mp4", { color: "red", tone: 440, seconds: 2, draw: EDGES });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([video]);
  await expect(clipButtons(page)).toHaveCount(1);

  const picker = await chooseFormats(page, /^9:16 直式/, /^1:1 正方形/);
  await picker.getByLabel("換了比例，畫面放不下的時候").selectOption("blur");
  await picker.getByLabel(/專案現在的比例/).uncheck();
  await expect(page.getByRole("button", { name: "開始輸出 2 支影片" })).toBeEnabled();
  for (const label of [/^9:16 直式/, /^1:1 正方形/]) await picker.getByLabel(label).uncheck();
  await expect(page.getByRole("button", { name: "開始輸出影片" })).toBeDisabled();
  await expect(card(page)).toContainText("勾至少一種");
  for (const label of [/^9:16 直式/, /^1:1 正方形/]) await picker.getByLabel(label).check();

  await page.getByRole("button", { name: "開始輸出 2 支影片" }).click();
  await expect(done(page)).toContainText("完成：", { timeout: RENDER_TIMEOUT });
  await expect(done(page)).toContainText("1:1 正方形沒做成：這個瀏覽器不能在網頁裡編碼 720×720");
  const waiting = page.waitForEvent("download");
  await done(page).getByRole("button", { name: "存到相簿／分享" }).click();
  const file = await (await waiting).path();
  expect(sizeOf(file)).toEqual([720, 1280]);
  // 中間那一條是整個畫面：兩邊的綠、藍都在。
  for (const [x, color] of [[0.05, GREEN], [0.5, RED], [0.95, BLUE]] as const) expectColor(colorAt(file, 1, x, 0.5), color, `中間 ${x}`);
  // 上下空的地方不是黑的：是放大、模糊過的同一個畫面（放大填滿後左右只剩中間的紅色）。
  for (const y of [0.05, 0.95]) {
    const [red, green, blue] = colorAt(file, 1, 0.5, y);
    expect(red, `上下是模糊的紅色，不是黑的（${red}, ${green}, ${blue}）`).toBeGreaterThan(80);
  }
});

test("做到第二支時取消：第一支還在、可以存", async ({ page, media }) => {
  test.setTimeout(180_000);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([makeVideo(media.dir, "ten.mp4", { color: "red", tone: 440, seconds: 10 })]);
  await expect(clipButtons(page)).toHaveCount(1);
  await chooseFormats(page, /^9:16 直式/);
  await page.getByRole("button", { name: "開始輸出 2 支影片" }).click();
  await expect(page.getByTestId("render-version")).toContainText("第 2／2 支：9:16 直式", { timeout: RENDER_TIMEOUT });
  await page.getByRole("button", { name: "取消（做好的會留著）" }).click();
  await expect(page.getByText("已取消。先做好的 1 支還在，可以存。")).toBeVisible();
  await expect(done(page)).toContainText("-16x9.mp4");
  await expect(done(page)).toContainText("1280×720");
  await expect.poll(() => tempFiles(page), { message: "沒做完的那一支不留暫存檔" }).toEqual(["cut-export.mp4"]);

  // 還沒存，網頁就關掉了（iPhone 記憶體不夠、切去別的 App）：再打開還在，可以直接存，不用重新輸出。
  const kept = page.getByTestId("last-export");
  await page.reload();
  await page.getByRole("listitem").filter({ hasText: "手機剪輯" }).getByRole("button", { name: /^手機剪輯/ }).click();
  await nav(page, "匯出").click();
  await expect(kept).toContainText(/上次做好的檔案還在手機裡：.*-16x9\.mp4（.+，.+做好）/);
  await expectNoHorizontalOverflow(page);
  await kept.getByRole("button", { name: "打開來存" }).click();
  await expect(done(page)).toContainText("1280×720");
  await expect(done(page).getByTestId("big-file"), "小檔案不用提醒").toHaveCount(0);
  const waiting = page.waitForEvent("download");
  await done(page).getByRole("button", { name: "存到相簿／分享" }).click();
  const download = await waiting;
  expect(download.suggestedFilename()).toMatch(/-16x9\.mp4$/);
  const again = probe(await download.path());
  expect(Math.abs(again.duration - 10)).toBeLessThan(0.15);

  // 切去別的分頁再回來也還在；刪掉就不佔手機空間，也不會再出現。
  await nav(page, "時間軸").click();
  await nav(page, "匯出").click();
  await kept.getByRole("button", { name: "刪掉" }).click();
  await expect(kept).toHaveCount(0);
  await expect.poll(() => tempFiles(page)).toEqual([]);
  await nav(page, "時間軸").click();
  await nav(page, "匯出").click();
  await expect(page.getByRole("button", { name: "開始輸出影片" })).toBeVisible();
  await expect(kept).toHaveCount(0);
});

test("做好的影片很大：先說分享可能會讓網頁關掉、影片還在；Safari 裡可以改用下載，主畫面打開的 App 不行", async ({ page, media }) => {
  test.setTimeout(120_000);
  const BIG = 230 * 1024 * 1024;
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red]);
  await expect(clipButtons(page)).toHaveCount(1);
  await nav(page, "匯出").click();
  await page.getByLabel("輸出畫質").selectOption("720p");
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  await expect(done(page)).toBeVisible({ timeout: RENDER_TIMEOUT });
  // 真的輸出這麼大的影片要好幾分鐘：把做好的那一支後面補零到 230 MB，紀錄裡的大小也一起改。
  await page.evaluate(async (bytes) => {
    const handle = await (await navigator.storage.getDirectory()).getFileHandle("cut-export.mp4");
    const writable = await handle.createWritable({ keepExistingData: true });
    await writable.truncate(bytes);
    await writable.close();
    const saved = JSON.parse(localStorage.getItem("cut.lastExport")!) as { files: { bytes: number }[] };
    saved.files[0]!.bytes = bytes;
    localStorage.setItem("cut.lastExport", JSON.stringify(saved));
  }, BIG);
  await nav(page, "時間軸").click();
  await nav(page, "匯出").click();
  await page.getByTestId("last-export").getByRole("button", { name: "打開來存" }).click();
  const big = done(page).getByTestId("big-file");
  await expect(big).toContainText("重新打開掌鏡、到「匯出」就能再存一次");
  await expectNoHorizontalOverflow(page);
  const waiting = page.waitForEvent("download");
  await big.getByRole("button", { name: "改用下載（存到「檔案」App）" }).click();
  expect((await waiting).suggestedFilename()).toMatch(/\.mp4$/);
  await expect(page.getByText(/到「檔案」App 打開它/)).toBeVisible();

  // 分享時會記一筆「正在分享」；分享完就拿掉，不然下次打開會誤報。
  const steps = () => page.evaluate(() => localStorage.getItem("cut.steps"));
  await page.evaluate(() => {
    const shared = { files: 0, finish: () => {} };
    Object.assign(window, { shared });
    navigator.canShare = () => true;
    navigator.share = ({ files }: ShareData = {}) => new Promise<void>((resolve) => {
      shared.files = files?.length ?? 0;
      shared.finish = resolve;
    });
  });
  await done(page).getByRole("button", { name: "存到相簿／分享" }).click();
  expect(await steps()).toContain('"kind":"share"');
  await page.evaluate(() => (window as unknown as { shared: { finish: () => void } }).shared.finish());
  await expect(page.getByText(/已交給分享選單/)).toBeVisible();
  await expect.poll(async () => (await steps())?.includes("share") ?? false).toBe(false);

  // 從主畫面打開的 App：iOS 的下載在那裡不可靠，不給這顆按鈕。
  await page.evaluate(() => Object.defineProperty(navigator, "standalone", { value: true }));
  await nav(page, "時間軸").click();
  await nav(page, "匯出").click();
  await page.getByTestId("last-export").getByRole("button", { name: "打開來存" }).click();
  await expect(big).toContainText("再存一次");
  await expect(big.getByRole("button")).toHaveCount(0);
});

test("直式那一支對著人：人走到旁邊也在中間", async ({ page, people }) => {
  test.setTimeout(240_000);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([people.walk]);
  await expect(clipButtons(page)).toHaveCount(1);
  const picker = await chooseFormats(page, /^9:16 直式/);
  await picker.getByLabel(/專案現在的比例/).uncheck();
  await picker.getByLabel("換了比例，畫面放不下的時候").selectOption("follow");
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  await expect(done(page)).toBeVisible({ timeout: RENDER_TIMEOUT });
  const waiting = page.waitForEvent("download");
  await done(page).getByRole("button", { name: "存到相簿／分享" }).click();
  const file = await (await waiting).path();
  expect(sizeOf(file)).toEqual([720, 1280]);
  // 人從畫面的 0.25 走到 0.75：只裁中間的話，頭尾都看不到人。
  for (const seconds of [0.3, 4.7]) expectColor(colorAt(file, seconds, 0.5, CHEST_Y), SHIRT, `第 ${seconds} 秒：人在中間`);
});

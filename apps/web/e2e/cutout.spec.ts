import type { Page } from "@playwright/test";
import { join } from "node:path";
import { clipButtons, expect, expectNoHorizontalOverflow, openProjectTool, openTool, pickColor, seekSeconds, selectClip } from "./helpers";
import { areaColor, cropRgb, downloadVideo, exportVideo, makePhoto, probe, type Area } from "./media";
import { CHEST_Y, HEAD_BAND, SHIRT, test } from "./person";

/** 去背、畫面跟著人：用真的引擎和模型（跟使用者用的同一份檔案），人是畫出來的（person.ts）。 */

type Rgb = readonly [number, number, number];
type Bounds = readonly [number, number, number, number];

const distance = (a: Rgb, b: Rgb) => Math.max(...a.map((value, index) => Math.abs(value - b[index]!)));

/** 畫面上相對位置（0～1）圍出的一塊。 */
const region = (file: string, [x0, y0, x1, y1]: Bounds): Area => {
  const { width = 0, height = 0 } = probe(file).streams[0] ?? {};
  return { x: Math.round(width * x0), y: Math.round(height * y0), width: Math.round(width * (x1 - x0)), height: Math.round(height * (y1 - y0)) };
};
const colorAt = (file: string, bounds: Bounds, seconds = 0) => areaColor(file, seconds, region(file, bounds));

function expectColor(actual: Rgb, expected: Rgb, tolerance: number, what: string) {
  expect(distance(actual, expected), `${what}（實際 ${actual}、應為 ${expected}）`).toBeLessThanOrEqual(tolerance);
}

/** 以 x 為中心的一小塊：檢查那裡是臉、是衣服還是背景。 */
const around = (x: number, y: number, half = 0.03): Bounds => [x - half, y - half, x + half, y + half];

async function previewShot(page: Page, dir: string, name: string): Promise<string> {
  const file = join(dir, `${name}.png`);
  await page.getByTestId("preview-box").screenshot({ path: file });
  return file;
}

/** 選影片、選第一段、打開去背。 */
async function openCutout(page: Page, file: string) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(file);
  await expect(clipButtons(page)).toHaveCount(1);
  await selectClip(page, 0);
  await openTool(page, "去背");
  return page.getByTestId("cutout-picker");
}

const cutDone = (page: Page) => expect(page.getByTestId("preview-stage")).toHaveAttribute("data-cutout", "done", { timeout: 60_000 });

const YELLOW: Rgb = [255, 255, 0];
const RED: Rgb = [255, 0, 0];
const WALL: Rgb = [143, 179, 201];
const WARM_WALL: Rgb = [201, 180, 143];

/** 預覽截圖最外面這麼多像素不看：預覽框的左邊落在半個點上時，截圖會連外面的底色一起截進來（3 倍螢幕的 1 點）。 */
const SHOT_EDGE = 3;

/** 頭在畫面寬度的幾成（頭那一條裡，不是牆的顏色的部分的中間）；左右兩邊的邊緣都要是牆，不能有黑線。 */
function headAt(file: string, seconds: number, what: string): number {
  const whole = region(file, [0, ...HEAD_BAND]);
  const edge = file.endsWith(".png") ? SHOT_EDGE : 0;
  const area = { ...whole, x: edge, width: whole.width - edge * 2 };
  const raw = cropRgb(file, seconds, area);
  const wall = (column: number) => {
    const at = (Math.floor(area.height / 2) * area.width + column) * 3;
    return distance([raw[at]!, raw[at + 1]!, raw[at + 2]!], WARM_WALL) <= 24;
  };
  expect([wall(0), wall(area.width - 1)], `${what}：左右兩邊是牆，沒有黑線`).toEqual([true, true]);
  const head = Array.from({ length: area.width }, (_, column) => column).filter((column) => !wall(column));
  expect(head.length, `${what}：看得到頭`).toBeGreaterThan(area.width * 0.2);
  return head.reduce((sum, column) => sum + column, 0) / head.length / area.width;
}

test("只留下人：背景換成顏色、照片，預覽和輸出一樣；改回不去背就是原本的畫面", async ({ page, media, people }) => {
  test.setTimeout(240_000);
  const picker = await openCutout(page, people.stand);
  await picker.getByLabel("去背", { exact: true }).selectOption("person");
  await expect(picker.getByLabel("後面放", { exact: true })).toHaveValue("blur");
  await cutDone(page);
  await expect(page.getByTestId("vision-note")).toHaveCount(0);

  await picker.getByLabel("後面放", { exact: true }).selectOption("color");
  await pickColor(picker.getByLabel("後面的顏色", { exact: true }), "#ff0000");
  await expect(async () => {
    const shot = await previewShot(page, media.dir, "cut-red");
    for (const spot of [around(0.85, 0.3), around(0.05, 0.15), around(0.6, 0.1)]) expectColor(colorAt(shot, spot), RED, 12, "人以外都是紅色");
    expectColor(colorAt(shot, around(0.35, CHEST_Y)), SHIRT, 40, "人還在");
  }).toPass({ timeout: 10_000 });

  await page.getByTestId("behind-photo-input").setInputFiles(makePhoto(media.dir, "beach.png", "yellow", 800, 600));
  await expect(picker.getByLabel("後面放", { exact: true }).locator("option:checked")).toHaveText("照片：beach.png");
  await expect(async () => expectColor(colorAt(await previewShot(page, media.dir, "cut-photo"), around(0.85, 0.3)), YELLOW, 12, "後面是照片")).toPass({ timeout: 10_000 });
  await expectNoHorizontalOverflow(page);

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  for (const seconds of [0.1, 1, 1.8]) {
    for (const spot of [around(0.85, 0.3), around(0.05, 0.15), around(0.6, 0.1)]) expectColor(colorAt(file, spot, seconds), YELLOW, 16, `輸出第 ${seconds} 秒：人以外都是照片`);
    expectColor(colorAt(file, around(0.35, CHEST_Y), seconds), SHIRT, 40, `輸出第 ${seconds} 秒：人還在`);
  }

  await page.getByRole("navigation", { name: "分頁" }).getByRole("button", { name: "時間軸", exact: true }).click();
  await selectClip(page, 0);
  await openTool(page, "去背");
  await picker.getByLabel("去背", { exact: true }).selectOption("none");
  await expect(async () => expectColor(colorAt(await previewShot(page, media.dir, "cut-none"), around(0.85, 0.3)), WALL, 12, "原本的牆回來了")).toPass({ timeout: 10_000 });
});

test("綠幕：自動抓布幕的顏色；疊在另一支影片上面時看得到後面那支", async ({ page, media, people }) => {
  test.setTimeout(240_000);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(media.red);
  await expect(clipButtons(page)).toHaveCount(1);
  await openProjectTool(page, "疊加");
  await page.getByTestId("add-overlay").locator("summary").first().click();
  await page.getByTestId("overlay-video-input").setInputFiles(people.green);
  await expect(page.getByTestId("clip-panel")).toContainText("green.mp4");
  await openTool(page, "去背");
  const picker = page.getByTestId("cutout-picker");
  await picker.getByLabel("去背", { exact: true }).selectOption("green");
  await expect(picker.getByLabel("後面放", { exact: true })).toHaveValue("none");
  await picker.getByTestId("key-adjust").locator("summary").first().click();
  const screen = await picker.getByLabel("布幕的顏色", { exact: true }).inputValue();
  expectColor([1, 3, 5].map((at) => parseInt(screen.slice(at, at + 2), 16)) as unknown as Rgb, [16, 168, 72], 24, "抓到的布幕顏色");

  // 放在正中間、放大到整個畫面，比較好量。
  await openTool(page, "畫面");
  const frame = page.getByTestId("overlay-frame");
  await frame.getByLabel("放在哪裡").selectOption({ label: "正中間" });
  await frame.getByRole("slider", { name: "大小" }).fill("100");
  await expect(async () => {
    const shot = await previewShot(page, media.dir, "green");
    for (const spot of [around(0.08, 0.3), around(0.92, 0.3), around(0.35, 0.08)]) expectColor(colorAt(shot, spot), RED, 24, "綠幕變透明，看得到後面的紅色影片");
    expectColor(colorAt(shot, around(0.5, CHEST_Y)), SHIRT, 40, "人還在");
  }).toPass({ timeout: 10_000 });

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  for (const spot of [around(0.08, 0.3), around(0.92, 0.3), around(0.35, 0.08)]) expectColor(colorAt(file, spot, 1), RED, 24, "輸出：綠幕變透明");
  expectColor(colorAt(file, around(0.5, CHEST_Y), 1), SHIRT, 40, "輸出：人還在");
});

test("畫面跟著人：橫的影片改直式，人走到哪都在中間；換一個人、不要跟了", async ({ page, media, people }) => {
  test.setTimeout(240_000);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([people.walk, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  await openProjectTool(page, "整支");
  const follow = page.getByTestId("follow-all");
  await follow.locator("summary").first().click();
  await follow.getByRole("button", { name: "讓畫面跟著人" }).click();
  await expect(page.getByText("先在上面把「畫面比例」改成直式")).toBeVisible();

  const canvas = page.getByTestId("canvas-picker");
  await canvas.locator("summary").first().click();
  await canvas.getByLabel("畫面比例", { exact: true }).selectOption("9:16");
  await follow.getByRole("button", { name: "讓畫面跟著人" }).click();
  await expect(page.getByText("1 段會跟著人。1 段沒看到人，沒有改。")).toBeVisible({ timeout: 60_000 });
  await expect(follow.locator("summary").first()).toContainText("1 段");
  await expectNoHorizontalOverflow(page);

  /** 站著的時候人要在正中間；走動、剛停下來的時候鏡頭是平順跟上去的，可以差一點。 */
  const offCentre = (file: string, seconds: number, what: string) => Math.abs(headAt(file, seconds, what) - 0.5);
  await expect(async () => expect(offCentre(await previewShot(page, media.dir, "follow-0"), 0, "預覽開頭")).toBeLessThan(0.03)).toPass({ timeout: 10_000 });
  await seekSeconds(page, 3);
  await expect(async () => expect(offCentre(await previewShot(page, media.dir, "follow-3"), 0, "預覽走到一半")).toBeLessThan(0.12)).toPass({ timeout: 10_000 });

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  for (const seconds of [0.2, 4.8]) expect(offCentre(file, seconds, `輸出第 ${seconds} 秒`), "站著的時候").toBeLessThan(0.03);
  for (const seconds of [1.5, 2.5, 3.5, 4]) expect(offCentre(file, seconds, `輸出第 ${seconds} 秒`), "走動的時候").toBeLessThan(0.12);

  await page.getByRole("navigation", { name: "分頁" }).getByRole("button", { name: "時間軸", exact: true }).click();
  await selectClip(page, 0);
  await openTool(page, "畫面");
  const clip = page.getByTestId("follow-clip");
  await clip.getByRole("button", { name: "換一個人跟" }).click();
  await expect(page.getByText("這一段只看到一個人，沒有別人可以換。")).toBeVisible();
  await clip.getByRole("button", { name: "不要跟了" }).click();
  await expect(clip).toHaveCount(0);
  // 不跟之後畫面對著中間：走到右邊（0.75）的人已經出畫面了。
  await expect(async () => expectColor(colorAt(await previewShot(page, media.dir, "follow-off"), around(0.3, 0.25)), WARM_WALL, 16, "左邊只剩牆")).toPass({ timeout: 10_000 });
});

test("去背的程式下載失敗：照原樣顯示、說明原因，網路好了按「再試一次」就好", async ({ page, media, people, errors }) => {
  test.setTimeout(120_000);
  await page.route("**/*.tflite", (route) => route.abort());
  const picker = await openCutout(page, people.stand);
  await picker.getByLabel("去背", { exact: true }).selectOption("person");
  const note = page.getByTestId("vision-note");
  await expect(note).toContainText("還沒去背", { timeout: 40_000 });
  expectColor(colorAt(await previewShot(page, media.dir, "failed"), around(0.85, 0.7)), WALL, 40, "還沒去背就照原樣顯示");
  // 瀏覽器自己會把被擋掉的下載印成紅字。
  expect(errors.splice(0).every((line) => line.includes("Failed to load resource"))).toBe(true);

  await page.unroute("**/*.tflite");
  await note.getByRole("button", { name: "再試一次" }).click();
  await cutDone(page);
  await expect(note).toHaveCount(0);
});

test.describe("下載過就留在手機上", () => {
  test.use({ serviceWorkers: "allow" });

  test("沒網路時照樣能去背", async ({ page, context, people }) => {
    test.setTimeout(120_000);
    await page.goto("./");
    await page.evaluate(async () => void (await navigator.serviceWorker.ready));
    const choose = async () => {
      const picker = await openCutout(page, people.stand);
      await picker.getByLabel("去背", { exact: true }).selectOption("person");
      await cutDone(page);
    };
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await choose();
    await expect.poll(() => page.evaluate(async () => (await (await caches.open("vision")).keys()).length)).toBe(3);
    await context.setOffline(true);
    await choose();
    await context.setOffline(false);
  });
});

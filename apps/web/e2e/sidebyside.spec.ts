import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool, openTool, seekSeconds, selectClip, stageColor } from "./helpers";
import { areaColor, band, downloadVideo, exportVideo, LEVEL_PER_SECOND, makePhoto, makeRamp, probe, samples, test } from "./media";

/** 並排：一段裡放兩三個畫面。預覽和輸出都看每一格中間是什麼顏色。 */

type Rgb = readonly [number, number, number];
/** [左右、上下的比例 0～1, 應該是什麼顏色, 這裡是什麼]。 */
type Spot = readonly [x: number, y: number, color: Rgb, what: string];

const LIME: Rgb = [0, 255, 0];
const PINK: Rgb = [255, 0, 255];
const WHITE: Rgb = [255, 255, 255];
const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];
/** 亮度 = 時間的那支影片，放到第幾秒。 */
const ramp = (seconds: number): Rgb => [seconds * LEVEL_PER_SECOND, seconds * LEVEL_PER_SECOND, seconds * LEVEL_PER_SECOND];
const off = (actual: Rgb, wanted: Rgb) => Math.max(...actual.map((value, index) => Math.abs(value - wanted[index]!)));

const preview = (page: Page, spots: readonly Spot[]) => expect(async () => {
  for (const [x, y, color, what] of spots) {
    const actual = await stageColor(page, x, y);
    expect(off(actual, color), `預覽：${what}（實際 ${actual}、應為 ${color.map(Math.round)}）`).toBeLessThan(12);
  }
}).toPass({ timeout: 15_000 });

function exported(file: string, seconds: number, spots: readonly Spot[]) {
  const { width = 0, height = 0 } = probe(file).streams.find((stream) => stream.codec_type === "video")!;
  for (const [x, y, color, what] of spots) {
    const actual = areaColor(file, seconds, { x: Math.round(width * x) - 1, y: Math.round(height * y) - 1, width: 2, height: 2 });
    expect(off(actual, color), `輸出第 ${seconds} 秒：${what}（實際 ${actual}、應為 ${color.map(Math.round)}）`).toBeLessThan(24);
  }
}

async function start(page: Page, ...files: string[]) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(files.length);
}

/** 播放頭回到最前面。 */
const toStart = (page: Page) => expect(async () => {
  await page.getByRole("button", { name: "上一個剪接點" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:00:00", { timeout: 200 });
}).toPass();

test("直的照片放進橫的影片，兩張並排：加的時候就排好；排法、對調、露出哪裡、標字、中間的線；輸出每一格都對；拆開再一鍵排好", async ({ page, media }) => {
  test.setTimeout(240_000);
  // 綠色照片最上面一成是白的：放進格子時上下會裁掉一些，看得出有沒有露出最上面。
  const green = makePhoto(media.dir, "side-green.png", "0x00ff00", 600, 800, "drawbox=h=80:color=white:t=fill");
  const pink = makePhoto(media.dir, "side-pink.png", "0xff00ff", 600, 800);
  await start(page, media.red);
  await openProjectTool(page, "加入");
  await page.getByTestId("add-media").getByLabel("怎麼放").selectOption({ label: "兩個並排（直的照片放進橫的影片）" });
  await page.getByTestId("add-photo-input").setInputFiles([green, pink]);
  await expect(page.getByText("已加入 2 張照片，排成 1 組，接在最後面。")).toBeVisible();
  await expect(clipButtons(page)).toHaveCount(2);
  await expect(clipButtons(page).nth(1)).toContainText("並排 2");

  // 左右各一張，剛好填滿，沒有黑邊、沒有模糊的背景。
  await seekSeconds(page, 4);
  await preview(page, [[0.02, 0.5, LIME, "最左邊"], [0.47, 0.5, LIME, "左邊那張的右緣"], [0.53, 0.5, PINK, "右邊那張的左緣"], [0.98, 0.5, PINK, "最右邊"]]);
  await selectClip(page, 1);
  await openTool(page, "並排");
  const panel = page.getByTestId("side-options");
  await expectNoHorizontalOverflow(page);
  await panel.getByLabel("怎麼排").selectOption({ label: "上下排" });
  await preview(page, [[0.1, 0.25, LIME, "上面"], [0.9, 0.25, LIME, "上面"], [0.1, 0.75, PINK, "下面"], [0.9, 0.75, PINK, "下面"]]);
  await panel.getByLabel("怎麼排").selectOption({ label: "左右排" });
  await panel.getByLabel("換到哪一格").selectOption({ label: "右邊" });
  await preview(page, [[0.25, 0.5, PINK, "左邊"], [0.75, 0.5, LIME, "右邊"], [0.75, 0.08, LIME, "右邊的上緣：白的被裁掉了"]]);

  // 換過去之後，調的還是同一張：往上移，露出最上面白的。左右剛好，沒有可以移的。
  await expect(panel.getByLabel("調哪一個畫面")).toHaveValue("1");
  await expect(panel.getByRole("slider", { name: "露出左邊還是右邊" })).toBeDisabled();
  await panel.getByRole("slider", { name: "露出上面還是下面" }).fill("0");
  await preview(page, [[0.75, 0.08, WHITE, "右邊的上緣"], [0.75, 0.5, LIME, "右邊"], [0.25, 0.08, PINK, "左邊沒有跟著動"]]);

  await panel.getByLabel("中間的線").selectOption({ label: "白色" });
  await panel.getByLabel("標上文字").selectOption({ label: "自己打" });
  const label = panel.getByRole("textbox", { name: "左邊的字" });
  const sticky = () => page.getByTestId("preview-stage").evaluate((element) => {
    for (let box: HTMLElement | null = element as HTMLElement; box; box = box.parentElement) if (getComputedStyle(box).position === "sticky") return true;
    return false;
  });
  expect(await sticky(), "調整的時候預覽停在上面").toBe(true);
  await label.fill("第一天");
  expect(await sticky(), "打字的時候不停著，免得鍵盤彈出來蓋住輸入框").toBe(false);
  await label.press("Tab");
  await expect.poll(() => page.evaluate(() => [...document.fonts].some((font) => font.family.includes("Noto Sans TC") && font.weight === "700" && font.status === "loaded")), { message: "標的字用自己帶的字型，不靠手機有沒有" }).toBe(true);
  // 字框是半透明的黑：左上角比照片暗一半。
  const marked: Spot[] = [[0.25, 0.5, PINK, "左邊"], [0.75, 0.5, LIME, "右邊"], [0.5, 0.5, WHITE, "中間的線"], [0.028, 0.08, [115, 0, 115], "左上角的字框"], [0.75, 0.08, WHITE, "右邊的上緣"]];
  await preview(page, marked);

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  expect(probe(file).duration).toBeCloseTo(6, 1);
  exported(file, 1, [[0.25, 0.5, RED, "前面那段是整張的"], [0.75, 0.5, RED, "前面那段是整張的"]]);
  exported(file, 4.5, marked);

  // 拆開：每張變回自己的一段，馬上可以一鍵排回去；用說的也行。
  await nav(page, "時間軸").click();
  await page.getByRole("button", { name: "拆開，變回一段一段" }).click();
  await expect(clipButtons(page)).toHaveCount(3);
  await openProjectTool(page, "整支");
  const pair = page.getByTestId("pair-photos");
  await expect(pair).toContainText("有 2 張可以排");
  await pair.locator("summary").click();
  await pair.getByRole("button", { name: "把直的照片並排" }).click();
  await expect(clipButtons(page)).toHaveCount(2);
  await expect(pair, "都排好了就不用再問").toHaveCount(0);
  await page.getByRole("button", { name: "復原：照片並排" }).click();
  await expect(clipButtons(page)).toHaveCount(3);
  await openProjectTool(page, "自動");
  const orders = page.getByTestId("edit-orders");
  await orders.locator("summary").first().click();
  await orders.getByLabel("想怎麼改").fill("直的照片兩兩並排");
  await orders.getByRole("button", { name: "照做（1 件，可復原）" }).click();
  await expect(orders.getByTestId("edit-orders-done")).toContainText("2 張照片並排成 1 組");
  await expect(clipButtons(page)).toHaveCount(2);
});

test("影片並排：和後面那段合成一段、從手機再加一個；一起播、差幾秒記得住；聲音只有選的那一支", async ({ page, media }) => {
  test.setTimeout(240_000);
  // 藍色 880 Hz、三秒；亮度 = 時間的那支 440 Hz、四秒。
  await start(page, media.blue, makeRamp(media.dir, "side-ramp.mp4", 4));
  await selectClip(page, 0);
  await openTool(page, "並排");
  await expect(page.getByRole("button", { name: "和後面兩段並排" }), "後面只有一段").toBeDisabled();
  await page.getByRole("button", { name: "和後面那段並排" }).click();
  await expect(clipButtons(page)).toHaveCount(1);
  // 長度照短的那一支，不會有一格早早停住。
  await expect(page.getByText("/ 00:03:00", { exact: true })).toBeVisible();
  const panel = page.getByTestId("side-options");
  await page.getByTestId("side-input").setInputFiles([media.red]);
  await expect(clipButtons(page).first()).toContainText("並排 3");
  await expect(page.getByTestId("side-input"), "最多三個").toHaveCount(0);

  await toStart(page);
  await seekSeconds(page, 1);
  // 三支都是橫的：左邊一個大的，右邊上下兩個小的，裁掉的最少。
  const cells = (time: number): Spot[] => [[0.3, 0.5, BLUE, "左邊大的"], [0.8, 0.25, ramp(time), `右上那支的第 ${time} 秒`], [0.8, 0.75, RED, "右下"]];
  await preview(page, cells(1));
  await panel.getByLabel("調哪一個畫面").selectOption({ index: 1 });
  await panel.getByRole("slider", { name: "這支從第幾秒開始放" }).fill("0.5");
  await preview(page, cells(1.5));

  // 播一下再停：右上那支停在對的地方，不會各播各的。
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect(page.getByTestId("timecode")).toHaveText(/^00:02/, { timeout: 15_000 });
  await page.getByRole("button", { name: "暫停預覽" }).click();
  const [, seconds, frames] = (await page.getByTestId("timecode").textContent())!.split(":").map(Number);
  await preview(page, cells(seconds! + frames! / 30 + 0.5));

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  for (const at of [0.5, 2.5]) exported(file, at, cells(at + 0.5));
  const loud = (path: string, tone: number) => band(samples(path), 0.5, 2.5, tone);
  expect(loud(file, 880), "只有藍色那支的聲音").toBeGreaterThan(20 * loud(file, 440));

  // 換成右上那支的聲音：每一格的畫面、時間都不變。
  await nav(page, "時間軸").click();
  await panel.getByLabel("聲音用哪一支（長度也照它）").selectOption({ label: "右上：side-ramp.mp4" });
  await expect(clipButtons(page).first()).toHaveAccessibleName("片段：side-ramp.mp4");
  await exportVideo(page, "720p");
  const other = await downloadVideo(page);
  exported(other, 1.5, cells(2));
  expect(loud(other, 440), "只有右上那支的聲音").toBeGreaterThan(20 * loud(other, 880));
});

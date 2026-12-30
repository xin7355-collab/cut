import type { Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { canvasPrint, clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool, openTool, seekSeconds, selectClip } from "./helpers";
import { cropRgb, downloadVideo, exportVideo, probe } from "./media";
import { HEAD_TOP, HEAD_WIDTH, test } from "./person";

/** 標題躲在人後面：用真的引擎和模型，人是畫出來的（person.ts）。看的是「那一塊白不白」：字是白的，頭髮、臉、牆都不是。 */

type Bounds = readonly [left: number, top: number, right: number, bottom: number];

/** 畫面上相對位置（0～1）圍出的一塊裡，白色（字）佔幾成。 */
function white(file: string, [x0, y0, x1, y1]: Bounds, seconds = 0): number {
  const { width = 0, height = 0 } = probe(file).streams.find((stream) => stream.codec_type === "video")!;
  const raw = cropRgb(file, seconds, { x: Math.round(width * x0), y: Math.round(height * y0), width: Math.round(width * (x1 - x0)), height: Math.round(height * (y1 - y0)) });
  let count = 0;
  for (let at = 0; at < raw.length; at += 3) if (Math.min(raw[at]!, raw[at + 1]!, raw[at + 2]!) > 225) count += 1;
  return count / (raw.length / 3);
}

/** 頭頂到眉毛上面那一條（眼白也是白的，不要算到）。 */
const BAND = [HEAD_TOP + 0.04, HEAD_TOP + 0.13] as const;
/** 站在 x 的人的頭；頭的左右兩邊，一樣高。 */
const onHead = (x: number): Bounds => [x - HEAD_WIDTH * 0.3, BAND[0], x + HEAD_WIDTH * 0.3, BAND[1]];
const beside = (x: number, side: -1 | 1): Bounds => {
  const middle = x + side * HEAD_WIDTH * 0.85;
  return [middle - HEAD_WIDTH * 0.25, BAND[0], middle + HEAD_WIDTH * 0.25, BAND[1]];
};

/** 字在人後面：頭上沒有字、兩邊有。 */
function expectBehind(file: string, x: number, what: string, seconds = 0) {
  expect(white(file, onHead(x), seconds), `${what}：頭擋住字`).toBeLessThan(0.02);
  for (const side of [-1, 1] as const) expect(white(file, beside(x, side), seconds), `${what}：頭的${side < 0 ? "左" : "右"}邊看得到字`).toBeGreaterThan(0.15);
}
const expectInFront = (file: string, x: number, what: string, seconds = 0) => expect(white(file, onHead(x), seconds), `${what}：字在頭上面`).toBeGreaterThan(0.15);

async function shot(page: Page, dir: string, name: string): Promise<string> {
  const file = join(dir, `${name}.png`);
  await page.getByTestId("preview-box").screenshot({ path: file });
  return file;
}

async function start(page: Page, ...files: string[]) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(files.length);
}

const titlePanel = (page: Page) => page.getByTestId("title-panel");
const undoButton = (page: Page, label: string) => page.getByRole("button", { name: `復原：${label}`, exact: true });
const stage = (page: Page) => page.getByTestId("preview-stage");
const hidden = (page: Page) => expect(stage(page)).toHaveAttribute("data-under", "done", { timeout: 60_000 });

async function openTitles(page: Page) {
  await openProjectTool(page, "疊加");
  const section = page.getByTestId("add-title");
  if ((await section.getAttribute("open")) === null) await section.locator("summary").first().click();
  return section;
}

/** 加一張「大字躲在人後面」。 */
async function addBehind(page: Page, words: string) {
  const section = await openTitles(page);
  await section.getByLabel("範本").selectOption({ label: "大字躲在人後面" });
  await section.getByLabel("新字卡的文字").fill(words);
  await section.getByRole("button", { name: "在播放頭加上字卡" }).click();
  await expect(titlePanel(page)).toBeVisible({ timeout: 60_000 });
}

test("大字躲在人後面：頭擋住一點、兩邊看得到，預覽、輸出、封面都一樣；復原一次就好；關掉就回到最上面", async ({ page, media, people }) => {
  test.setTimeout(240_000);
  await start(page, people.stand);
  await addBehind(page, "夏天");
  await expect(undoButton(page, "加字卡：大字躲在人後面")).toBeVisible();
  await hidden(page);
  await expect(page.getByTestId("vision-note")).toHaveCount(0);
  await expect(async () => expectBehind(await shot(page, media.dir, "behind"), 0.35, "預覽")).toPass({ timeout: 10_000 });
  await expectNoHorizontalOverflow(page);

  // 直接在預覽上拖：字跟著走，還是在人後面；手沒放開也一樣。
  const box = (await page.getByTestId("preview-handle").boundingBox())!;
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const still = (await canvasPrint(stage(page))).hash;
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  await page.mouse.move(center.x + 12, center.y + 4, { steps: 4 });
  await expect.poll(async () => (await canvasPrint(stage(page))).hash, "拖到一半：字跟著手指").not.toBe(still);
  await expect(async () => expect(white(await shot(page, media.dir, "dragging"), onHead(0.35)), "拖到一半：頭還是擋住字").toBeLessThan(0.02)).toPass({ timeout: 10_000 });
  await page.mouse.up();
  await expect(undoButton(page, "移動字卡")).toBeVisible();
  await expect(async () => expectBehind(await shot(page, media.dir, "dragged"), 0.35, "拖過之後")).toPass({ timeout: 10_000 });
  await undoButton(page, "移動字卡").click();

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  for (const seconds of [0.6, 1, 1.4]) expectBehind(file, 0.35, `輸出第 ${seconds} 秒`, seconds);

  // 封面也是同一套畫法。
  await nav(page, "時間軸").click();
  await openProjectTool(page, "整支");
  const cover = page.getByTestId("cover-photo");
  await cover.locator("summary").first().click();
  await cover.getByRole("button", { name: /這一格做成照片$/ }).click();
  const download = page.waitForEvent("download");
  await cover.getByRole("button", { name: "存到相簿／分享" }).click();
  expectBehind(await (await download).path(), 0.35, "封面");

  await page.getByRole("button", { name: /^字卡：/ }).click();
  await titlePanel(page).getByRole("tab", { name: "位置" }).click();
  const under = titlePanel(page).getByLabel("躲在人後面");
  await expect(under).toBeChecked();
  await under.click();
  await expect(undoButton(page, "字卡：回到最上面")).toBeVisible();
  await expect(async () => expectInFront(await shot(page, media.dir, "in-front"), 0.35, "關掉之後")).toPass({ timeout: 10_000 });
  await undoButton(page, "字卡：回到最上面").click();
  await undoButton(page, "加字卡：大字躲在人後面").click();
  await expect(page.getByRole("button", { name: /^字卡：/ })).toHaveCount(0);
  await expect(stage(page)).toHaveCount(0);
});

test("已經加好的字卡打開「躲在人後面」：搬到頭頂的高度；人走開了就整個看得到", async ({ page, media, people }) => {
  test.setTimeout(240_000);
  await start(page, people.walk);
  const section = await openTitles(page);
  await section.getByLabel("範本").selectOption({ label: "大標題" });
  await section.getByLabel("新字卡的文字").fill("夏天海邊玩水去");
  await section.getByRole("button", { name: "在播放頭加上字卡" }).click();
  await titlePanel(page).getByLabel("樣式").selectOption({ label: "白字、淡淡的陰影" });
  await titlePanel(page).getByRole("slider", { name: "大小" }).fill("22");
  await titlePanel(page).getByRole("tab", { name: "時間" }).click();
  await titlePanel(page).getByLabel("整支影片都顯示").click();
  await titlePanel(page).getByRole("tab", { name: "位置" }).click();
  await titlePanel(page).getByLabel("放在哪裡").selectOption({ label: "下面中間" });
  await titlePanel(page).getByLabel("躲在人後面").click();
  await expect(undoButton(page, "字卡：躲在人後面")).toBeVisible({ timeout: 60_000 });
  await hidden(page);
  await expect(titlePanel(page).getByLabel("放在哪裡")).toHaveValue("custom");
  // 開頭站在 0.25；七個字從左邊排到右邊，頭那裡的被擋住。走到 0.75 就換右邊的被擋住。
  await expect(async () => {
    const file = await shot(page, media.dir, "walk-start");
    expect(white(file, onHead(0.25)), "預覽：頭擋住字").toBeLessThan(0.02);
    expect(white(file, onHead(0.6)), "預覽：沒有人的地方看得到字").toBeGreaterThan(0.1);
  }).toPass({ timeout: 10_000 });
  await seekSeconds(page, 4);
  await expect(async () => {
    const file = await shot(page, media.dir, "walk-end");
    expect(white(file, onHead(0.75)), "預覽：走到右邊，擋住右邊的字").toBeLessThan(0.02);
    expect(white(file, onHead(0.25)), "預覽：左邊的字又看得到了").toBeGreaterThan(0.1);
  }).toPass({ timeout: 20_000 });

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  for (const [seconds, here, gone] of [[0.6, 0.25, 0.6], [2.5, 0.5, 0.25], [4.5, 0.75, 0.25]] as const) {
    expect(white(file, onHead(here), seconds), `輸出第 ${seconds} 秒：頭擋住字`).toBeLessThan(0.02);
    expect(white(file, onHead(gone), seconds), `輸出第 ${seconds} 秒：人不在的地方看得到字`).toBeGreaterThan(0.1);
  }
});

test("並排的兩個人都擋得住字，輸出和預覽一樣", async ({ page, media, people }) => {
  test.setTimeout(240_000);
  await start(page, people.stand, people.green);
  await selectClip(page, 0);
  await openTool(page, "並排");
  await page.getByRole("button", { name: "和後面那段並排" }).click();
  await expect(clipButtons(page)).toHaveCount(1);
  await addBehind(page, "夏天海邊玩水嗨翻");
  await hidden(page);
  // 每一格是橫的影片裁成一半寬、對準中間：原本站在 0.35、0.5 的人，變成在 0.1、0.75。
  const check = (file: string, what: string, seconds = 0) => {
    for (const x of [0.1, 0.75]) expect(white(file, onHead(x), seconds), `${what}：${x} 的頭擋住字`).toBeLessThan(0.02);
    for (const spot of [beside(0.1, 1), beside(0.75, -1), beside(0.75, 1)]) expect(white(file, spot, seconds), `${what}：頭的旁邊看得到字`).toBeGreaterThan(0.15);
  };
  await expect(async () => check(await shot(page, media.dir, "beside"), "預覽")).toPass({ timeout: 20_000 });
  await exportVideo(page, "720p");
  check(await downloadVideo(page), "輸出", 1);
});

test("畫面裡沒有人：字照一般的位置放、整個看得到，並說清楚", async ({ page, media }) => {
  test.setTimeout(120_000);
  await start(page, media.red);
  await addBehind(page, "夏天");
  await expect(page.getByText("播放頭這一格沒看到人：字先照一般的位置放，畫面裡有人的時候才會躲到後面。")).toBeVisible();
  await hidden(page);
  await titlePanel(page).getByRole("tab", { name: "位置" }).click();
  await expect(titlePanel(page).getByLabel("放在哪裡").locator("option:checked")).toHaveText("上面中間");
  await expect(async () => expect(white(await shot(page, media.dir, "nobody"), [0.35, 0.05, 0.65, 0.4])).toBeGreaterThan(0.15)).toPass({ timeout: 10_000 });
});

test("找人的程式下載失敗：字先放在人前面、說明原因，網路好了按「再試一次」就躲到後面", async ({ page, media, people, errors }) => {
  test.setTimeout(120_000);
  await page.route("**/*.tflite", (route) => route.abort());
  await start(page, people.stand);
  await addBehind(page, "夏天");
  await expect(page.getByText(/看不出人在哪，字先照一般的位置放/)).toBeVisible();
  const note = page.getByTestId("vision-note");
  await expect(note).toContainText("字還在人前面", { timeout: 40_000 });
  // 說明蓋在畫面上面：看畫布本身。
  await expect(async () => {
    const url = await stage(page).evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL("image/png"));
    const file = join(media.dir, "no-ai.png");
    writeFileSync(file, Buffer.from(url.split(",")[1]!, "base64"));
    expectInFront(file, 0.35, "還沒找到人");
  }).toPass({ timeout: 10_000 });
  // 輸出不能默默交出「字在人前面」的影片：停下來，說可以怎麼做。
  await nav(page, "匯出").click();
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  await expect(page.getByText(/有字卡要躲在人後面，要先找出人在哪：.*先把字卡的「躲在人後面」關掉再輸出/)).toBeVisible({ timeout: 40_000 });
  await nav(page, "時間軸").click();
  // 瀏覽器自己會把被擋掉的下載印成紅字。
  expect(errors.splice(0).every((line) => line.includes("Failed to load resource"))).toBe(true);

  await page.unroute("**/*.tflite");
  await note.getByRole("button", { name: "再試一次" }).click();
  await hidden(page);
  await expect(note).toHaveCount(0);
  await expect(async () => expect(white(await shot(page, media.dir, "retried"), onHead(0.35)), "頭擋住字").toBeLessThan(0.02)).toPass({ timeout: 10_000 });
});

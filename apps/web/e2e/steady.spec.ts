import type { Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { makeFootage, SCENE, shake, spots, wobble } from "./footage";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool, openTool, selectClip } from "./helpers";
import { downloadVideo, exportVideo, makePhoto, test } from "./media";

/** 防手震：影片裡有一顆白點，晃多少是自己定的；輸出、預覽裡白點還晃多少就量得出來。 */

async function open(page: Page, ...files: string[]) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(files.length);
}

async function openSteady(page: Page) {
  await openProjectTool(page, "整支");
  const card = page.getByTestId("steady-all");
  if (!(await card.evaluate((element: HTMLDetailsElement) => element.open))) await card.locator("summary").first().click();
  return card;
}

/** 整支影片每一格最外面一圈裡最暗的像素：露出黑邊的話是 0（假影片裡最暗的地方是 30）。 */
function darkestEdge(file: string): number {
  const { width, height } = SCENE;
  const raw = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", file, "-vf", `scale=${width}:${height},format=gray`, "-f", "rawvideo", "-"], { maxBuffer: 1024 * 1024 * 1024 });
  let least = 255;
  for (let start = 0; start < raw.length; start += width * height) {
    for (let x = 0; x < width; x += 1) least = Math.min(least, raw[start + x]!, raw[start + (height - 1) * width + x]!);
    for (let y = 0; y < height; y += 1) least = Math.min(least, raw[start + y * width]!, raw[start + y * width + width - 1]!);
  }
  return least;
}

test("手抖的影片：防手震之後畫面不晃、沒有黑邊，預覽和輸出一樣；可以復原、換強度、關掉", async ({ page, media }) => {
  test.setTimeout(240_000);
  const shaky = makeFootage(media.dir, "shaky.mp4", { seconds: 3, move: shake(24) });
  expect(wobble(spots(shaky)), "原本真的在晃").toBeGreaterThan(12);
  await open(page, shaky, media.red);
  const card = await openSteady(page);
  await card.getByRole("button", { name: "每一段都防手震" }).click();
  // 純紅的那段沒有花紋，看不出鏡頭怎麼動：不改，並說清楚。
  await expect(page.getByText(/1 段會防手震了。1 段看不出鏡頭怎麼動/)).toBeVisible({ timeout: 60_000 });
  await expect(card.locator("summary").first()).toContainText("1 段");
  await expectNoHorizontalOverflow(page);

  /** 預覽框裡白點的位置（換算成影片的像素）。 */
  const spotInPreview = async (name: string) => {
    const file = join(media.dir, `${name}.png`);
    await page.getByTestId("preview-box").screenshot({ path: file });
    return spots(file)[0]!;
  };
  const middle = { x: SCENE.width / 2, y: SCENE.height / 2 };
  const off = ({ x, y }: { x: number; y: number }) => Math.hypot(x - middle.x, y - middle.y);
  const places = [];
  for (const second of [0, 1, 2]) {
    if (second) await page.getByRole("button", { name: "往後 1 秒" }).click();
    await expect(async () => expect(off(await spotInPreview(`steady-${second}`)), `預覽第 ${second} 秒`).toBeLessThan(5)).toPass({ timeout: 10_000 });
    places.push(await spotInPreview(`steady-${second}`));
  }
  expect(wobble(places), "預覽裡白點停在同一個地方").toBeLessThan(2);

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const steady = spots(file).slice(0, 88);
  expect(steady.every((spot) => spot !== null)).toBe(true);
  expect(wobble(steady), "輸出的影片不晃了").toBeLessThan(1);
  const cut = join(media.dir, "steady-part.mp4");
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-t", "2.9", "-an", "-c:v", "libx264", "-crf", "12", cut]);
  expect(darkestEdge(cut), "四周沒有黑邊").toBeGreaterThan(18);

  await nav(page, "時間軸").click();
  await selectClip(page, 0);
  await openTool(page, "畫面");
  const choice = page.getByTestId("steady-clip").getByLabel("防手震", { exact: true });
  await expect(choice.locator("option:checked")).toHaveText("中（建議）");
  await choice.selectOption({ label: "強（裁比較多）" });
  await expect(page.getByText("這段會防手震了")).toBeVisible();
  await expect(choice.locator("option:checked")).toHaveText("強（裁比較多）");
  await page.getByRole("button", { name: "復原" }).click();
  await expect(choice.locator("option:checked")).toHaveText("中（建議）");
  await choice.selectOption("off");
  // 關掉之後是原本的畫面：第 0 秒的白點偏離中間 13 像素以上。
  await page.getByRole("button", { name: "上一個剪接點" }).click();
  await expect(async () => expect(off(await spotInPreview("steady-off"))).toBeGreaterThan(10)).toPass({ timeout: 10_000 });
});

test("子母畫面也能防手震；本來就穩的影片說明不用開、不會白白裁掉一圈", async ({ page, media }) => {
  test.setTimeout(180_000);
  const [shaky, tripod] = [makeFootage(media.dir, "pip.mp4", { seconds: 2, move: shake(24) }), makeFootage(media.dir, "tripod.mp4", { seconds: 2 })];
  await open(page, tripod);
  const card = await openSteady(page);
  await card.getByRole("button", { name: "每一段都防手震" }).click();
  await expect(page.getByText(/沒有改。1 段本來就很穩/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "復原" })).toBeDisabled();

  await openProjectTool(page, "疊加");
  await page.getByTestId("add-overlay").locator("summary").first().click();
  await page.getByTestId("overlay-video-input").setInputFiles(shaky);
  await expect(page.getByTestId("clip-panel")).toContainText("pip.mp4");
  await openTool(page, "畫面");
  const frame = page.getByTestId("overlay-frame");
  await frame.getByLabel("放在哪裡").selectOption({ label: "正中間" });
  await frame.getByRole("slider", { name: "大小" }).fill("100");
  await frame.getByLabel("防手震", { exact: true }).selectOption({ label: "中（建議）" });
  await expect(page.getByText("這段會防手震了")).toBeVisible({ timeout: 30_000 });
  await exportVideo(page, "720p");
  expect(wobble(spots(await downloadVideo(page))), "輸出的子母畫面不晃了").toBeLessThan(1);
});

test("看到一半可以取消，什麼都沒改；照片沒有防手震這個選項", async ({ page, media }) => {
  await open(page, media.long);
  const card = await openSteady(page);
  await card.getByRole("button", { name: "每一段都防手震" }).click();
  await page.getByTestId("steady-progress").getByRole("button", { name: "取消" }).click();
  await expect(card.getByRole("button", { name: "每一段都防手震" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "復原" })).toBeDisabled();
  await selectClip(page, 0);
  await openTool(page, "畫面");
  await expect(page.getByTestId("steady-clip")).toBeVisible();
  await openProjectTool(page, "加入");
  await page.getByTestId("add-photo-input").setInputFiles(makePhoto(media.dir, "still.jpg", "yellow", 640, 360));
  await expect(clipButtons(page)).toHaveCount(2);
  await selectClip(page, 1);
  await openTool(page, "畫面");
  await expect(page.getByTestId("frame-picker")).toBeVisible();
  await expect(page.getByTestId("steady-clip")).toHaveCount(0);
});

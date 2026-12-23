import type { Page } from "@playwright/test";
import { makeFootage } from "./footage";
import { clipButtons, expect, expectNoHorizontalOverflow, openProjectTool } from "./helpers";
import { areaColor, makePhoto, probe, test } from "./media";

/** 幫忙挑封面：影片哪幾秒全黑、失焦是自己定的，挑出來的不能落在那裡。 */

async function openCover(page: Page) {
  await openProjectTool(page, "整支");
  const card = page.getByTestId("cover-photo");
  await card.locator("summary").first().click();
  return card;
}

test("挑幾張適合當封面的：避開全黑、模糊的；點一張就移過去，做成照片存起來", async ({ page, media }) => {
  test.setTimeout(120_000);
  // 前 3 秒失焦、最後 3 秒全黑，只有中間 4 秒能用；另外一張全黑的照片、一段紅色。
  const mixed = makeFootage(media.dir, "mixed.mp4", { seconds: 10, move: { x: "20*t", y: "0" }, draw: "gblur=sigma=8:enable='lt(t,3)',eq=brightness=-0.9:enable='gte(t,7)'" });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([mixed, media.red]);
  await openProjectTool(page, "加入");
  await page.getByTestId("add-photo-input").setInputFiles(makePhoto(media.dir, "pocket.jpg", "0x050505", 1280, 720));
  await expect(clipButtons(page)).toHaveCount(3);
  const card = await openCover(page);
  await card.getByRole("button", { name: "幫我挑幾張" }).click();
  const ideas = page.getByTestId("cover-ideas").getByRole("button");
  await expect(ideas.first()).toBeVisible({ timeout: 60_000 });
  await expectNoHorizontalOverflow(page);
  const times = (await ideas.allInnerTexts()).map((text) => Number(/0:(\d+\.\d)/.exec(text)![1]));
  expect(times.length).toBeGreaterThan(2);
  // 紅色那段在第 10～13 秒：沒有紋路，分數低，但看得清楚，可以列。黑照片在 13 秒之後，不能列。
  for (const time of times) expect((time >= 3 && time <= 7) || (time >= 10 && time <= 13), `挑到第 ${time} 秒`).toBe(true);
  expect(times[0], "最好的是有內容的那一段").toBeLessThan(7);

  await ideas.first().click();
  await expect(ideas.first()).toHaveAttribute("aria-pressed", "true");
  await card.getByRole("button", { name: `把 0:0${times[0]!.toFixed(1)} 這一格做成照片` }).click();
  await expect(page.getByTestId("cover-result").getByRole("img")).toBeVisible({ timeout: 30_000 });
  const download = page.waitForEvent("download");
  await card.getByRole("button", { name: "存到相簿／分享" }).click();
  const file = await (await download).path();
  expect(probe(file).streams[0]).toMatchObject({ width: 1920, height: 1080 });
  const [red, green, blue] = areaColor(file, 0, { x: 0, y: 0, width: 1920, height: 1080 });
  expect(Math.max(red, green, blue) - Math.min(red, green, blue), "灰色的那一段，不是紅色").toBeLessThan(20);
  expect(green).toBeGreaterThan(40);

  // 專案改過：剛才那幾張不是現在的樣子了，收起來重新挑。
  await page.getByRole("button", { name: /^復原/ }).click();
  await expect(clipButtons(page)).toHaveCount(2);
  await expect(page.getByTestId("cover-ideas")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "幫我挑幾張" })).toBeEnabled();
});

test("直式影片的小圖也是直的；挑到一半可以取消", async ({ page, media }) => {
  const scene = makeFootage(media.dir, "tall.mp4", { seconds: 6, move: { x: "30*t", y: "0" } });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(scene);
  await openProjectTool(page, "整支");
  const canvas = page.getByTestId("canvas-picker");
  await canvas.locator("summary").first().click();
  await canvas.getByLabel("畫面比例").selectOption("9:16");
  const card = await openCover(page);
  await card.getByRole("button", { name: "幫我挑幾張" }).click();
  await page.getByTestId("cover-progress").getByRole("button", { name: "取消" }).click();
  await expect(card.getByRole("button", { name: "幫我挑幾張" })).toBeEnabled();
  await expect(page.getByTestId("cover-ideas")).toHaveCount(0);

  await card.getByRole("button", { name: "幫我挑幾張" }).click();
  const picture = page.getByTestId("cover-ideas").locator("img").first();
  await expect(picture).toBeVisible({ timeout: 60_000 });
  const size = await picture.evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight]);
  expect(size[1]! / size[0]!).toBeCloseTo(16 / 9, 1);
});

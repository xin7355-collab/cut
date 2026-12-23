import type { Page } from "@playwright/test";
import { join } from "node:path";
import { makeFootage, SCENE, shake, spots } from "./footage";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool } from "./helpers";
import { areaColor, downloadVideo, exportVideo, makePhoto, probe, test } from "./media";

/** 找出拍壞的畫面：影片哪幾秒猛晃、失焦、全黑是自己定的，列出來的位置對不對就知道。 */

const SCREEN = { x: 0, y: 0, ...SCENE };

async function open(page: Page, ...files: string[]) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(files.length);
}

async function openBadTakes(page: Page) {
  await openProjectTool(page, "自動");
  const card = page.getByTestId("bad-takes");
  if (!(await card.evaluate((element: HTMLDetailsElement) => element.open))) await card.locator("summary").first().click();
  return card;
}

test("猛晃、失焦、全黑、拍重複的都列出來：勾選的剪掉，輸出的影片裡真的沒有；可以復原", async ({ page, media }) => {
  test.setTimeout(240_000);
  // 開頭 1.5 秒拿起手機猛晃、4～6 秒失焦、最後 1 秒放進口袋。
  const messy = makeFootage(media.dir, "messy.mp4", {
    seconds: 9, move: { x: "if(lt(t,1.5),110*sin(2*PI*2.2*t),4*sin(2*PI*1.3*t))", y: "4*sin(2*PI*1.7*t)" },
    draw: "gblur=sigma=6:enable='between(t,4,6)',eq=brightness=-0.9:enable='gte(t,8)'",
  });
  const good = makeFootage(media.dir, "good.mp4", { seconds: 4, move: shake(8), place: 3 });
  const again = makeFootage(media.dir, "again.mp4", { seconds: 3, move: { x: "30+6*sin(t)", y: "10" }, place: 3 });
  await open(page, messy, good, again);
  const card = await openBadTakes(page);
  await card.getByRole("button", { name: "幫我找" }).click();
  const result = page.getByTestId("bad-takes-result");
  await expect(result).toContainText("看了 3 段，找到 4 處", { timeout: 90_000 });
  const rows = result.getByRole("listitem");
  await expect(rows).toHaveText([/晃得很厲害.*第 1 段.*0:00.0 起 1\.[3-9] 秒/, /很模糊.*第 1 段.*0:0[34]\.[901] 起 [12]\.[90123] 秒/, /太暗.*第 1 段.*0:0[78]\.[901] 起 1\.[0-2] 秒/, /和第 2 段幾乎一樣.*第 3 段.*整段（3\.0 秒）/]);
  // 拍重複的不先勾：看起來一樣，意思可能不同。
  await expect.poll(() => result.getByRole("checkbox").evaluateAll((boxes: HTMLInputElement[]) => boxes.map((box) => box.checked))).toEqual([true, true, true, false]);
  await expect(page.getByTestId("cut-mark")).toHaveCount(3);
  await expectNoHorizontalOverflow(page);

  // 按「看」：預覽停在上方，直接看得到那一格（全黑的那裡，白點看不見了）。
  const box = page.getByTestId("preview-box");
  const shown = async () => {
    const file = join(media.dir, "bad-preview.png");
    await box.screenshot({ path: file });
    return areaColor(file, 0, { x: 100, y: 60, width: 100, height: 60 })[0];
  };
  await result.getByRole("button", { name: /^看第 1 段.*很模糊/ }).click();
  await expect(box).toBeInViewport({ ratio: 0.9 });
  await expect.poll(shown).toBeGreaterThan(40);
  await result.getByRole("button", { name: /^看第 1 段.*太暗/ }).click();
  await expect.poll(shown).toBeLessThan(10);

  // 模糊的那段留著，拍重複的剪掉。
  await result.getByRole("checkbox", { name: /很模糊/ }).uncheck();
  await result.getByRole("checkbox", { name: /和第 2 段幾乎一樣/ }).check();
  await expect(page.getByTestId("cut-mark")).toHaveCount(3);
  await result.getByRole("button", { name: /^剪掉勾選的 3 處，共 5\.\d 秒/ }).click();
  await expect(page.getByText(/已剪掉 3 處，共 5\.\d 秒/)).toBeVisible();
  await expect(clipButtons(page)).toHaveCount(2);
  await expect(page.getByTestId("cut-mark")).toHaveCount(0);

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const { duration } = probe(file);
  expect(duration).toBeGreaterThan(9.8);
  expect(duration).toBeLessThan(10.8);
  // 猛晃的最遠差 110 點；剪掉之後白點都在中間附近，也沒有一格是全黑的。
  const places = spots(file, SCENE);
  const far = places.map((place) => (place ? Math.hypot(place.x - SCENE.width / 2, place.y - SCENE.height / 2) : Infinity));
  expect(Math.max(...far)).toBeLessThan(75);

  await nav(page, "時間軸").click();
  await page.getByRole("button", { name: /^復原/ }).click();
  await expect(clipButtons(page)).toHaveCount(3);
});

test("好好的影片說沒有；專案改過要重新找，看過的不用重看", async ({ page, media }) => {
  const steady = makeFootage(media.dir, "fine.mp4", { seconds: 3, move: shake(8), place: 4 });
  await open(page, steady, media.red);
  const card = await openBadTakes(page);
  await card.getByRole("button", { name: "幫我找" }).click();
  await expect(page.getByTestId("bad-takes-result")).toContainText("看了 2 段，沒有找到拍壞的畫面。", { timeout: 60_000 });
  // 找到之後專案又改了：位置對不上，不能拿舊的來剪。
  await page.getByRole("tablist", { name: "整支影片的工具" }).getByRole("tab", { name: "整支", exact: true }).click();
  const zoom = page.getByTestId("slow-zoom");
  await zoom.locator("summary").first().click();
  await zoom.getByRole("button").first().click();
  await page.getByRole("tablist", { name: "整支影片的工具" }).getByRole("tab", { name: "自動", exact: true }).click();
  await expect(card).toContainText("請重新找一次（看過的影片不用重看）");
  await card.getByRole("button", { name: "幫我找" }).click();
  await expect(page.getByTestId("bad-takes-result")).toContainText("看了 2 段", { timeout: 5_000 });
  await card.getByRole("button", { name: "好", exact: true }).click();
  await expect(page.getByTestId("bad-takes-result")).toHaveCount(0);
});

test("照片也看；全部都是壞的不讓剪光；小螢幕按「看」會捲回預覽", async ({ page, media }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const dark = makeFootage(media.dir, "pocket.mp4", { seconds: 2, draw: "eq=brightness=-0.9" });
  await open(page, dark);
  await openProjectTool(page, "加入");
  await page.getByTestId("add-photo-input").setInputFiles(makePhoto(media.dir, "black.jpg", "0x050505", 800, 600));
  await expect(clipButtons(page)).toHaveCount(2);
  const card = await openBadTakes(page);
  await card.getByRole("button", { name: "幫我找" }).click();
  const result = page.getByTestId("bad-takes-result");
  await expect(result.getByRole("listitem")).toHaveText([/太暗.*第 1 段.*整段/, /太暗.*第 2 段.*整段/], { timeout: 60_000 });
  await expect(result).toContainText("至少留一段");
  await expect(result.getByRole("button", { name: /^剪掉勾選的/ })).toBeDisabled();
  await expectNoHorizontalOverflow(page);
  await result.getByRole("button", { name: /^看第 2 段/ }).click();
  await expect(page.getByTestId("preview-box")).toBeInViewport({ ratio: 0.9 });
  await result.getByRole("checkbox", { name: /第 2 段/ }).uncheck();
  await result.getByRole("button", { name: /^剪掉勾選的 1 處/ }).click();
  await expect(clipButtons(page)).toHaveCount(1);
});

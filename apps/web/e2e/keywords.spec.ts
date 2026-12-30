import type { Page } from "@playwright/test";
import { addCaption, inkIn, previewInk } from "./caption-ink";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openCaptionTool, openProjectTool, pickColor } from "./helpers";
import { downloadVideo, exportVideo, test } from "./media";

/** 兩段藍色影片，0～2 秒、2～4 秒各一句字幕：第一句有價錢，第二句沒有重點。 */
async function twoCaptions(page: Page, blue: string) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([blue, blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  await nav(page, "字幕").click();
  await addCaption(page, "這碗麵只要 99 元");
  await nav(page, "時間軸").click();
  // 第一句的結尾也算剪接點。
  await page.getByRole("button", { name: "下一個剪接點" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:02:00");
  await nav(page, "字幕").click();
  await addCaption(page, "平常都是走路過去");
}

const yellow = async (page: Page) => (await previewInk(page, "yellow"))?.tall ?? 0;

test("自動挑重點字：價錢變大變黃，其他字不變，輸出的影片也一樣；顏色、大小可以改，全部拿掉就恢復", async ({ page, media }) => {
  test.setTimeout(150_000);
  await twoCaptions(page, media.blue);
  await openCaptionTool(page, "樣式");
  const panel = page.getByTestId("key-words");
  await expect(panel.getByLabel("重點字的大小（和旁邊的字比）"), "還沒有重點字就不用調").toHaveCount(0);
  await expect(panel.getByRole("button", { name: "全部拿掉" })).toBeDisabled();
  await panel.getByRole("button", { name: "自動挑重點字" }).click();
  await expect(page.getByRole("button", { name: "復原：自動挑重點字" })).toBeVisible();
  // 播放頭原本停在沒有重點字的第二句：自己移到看得到的那一句。
  await expect.poll(() => yellow(page)).toBeGreaterThan(0);
  await expect(panel.getByText("重點字的顏色（現在有 1 句）")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const [price, plain] = [inkIn(file, 1, "yellow"), inkIn(file, 1, "white")];
  expect(price.count).toBeGreaterThan(200);
  expect(plain.count, "旁邊的字還是白的").toBeGreaterThan(200);
  expect(price.x, "價錢在這一句的右邊").toBeGreaterThan(plain.x + 0.05);
  expect(price.tall / plain.tall, "比旁邊的字大").toBeGreaterThan(1.15);
  expect(inkIn(file, 3, "yellow").count, "第二句沒有重點").toBeLessThan(20);
  expect(inkIn(file, 3, "white").count).toBeGreaterThan(200);

  await openCaptionTool(page, "樣式");
  const before = await yellow(page);
  await panel.getByRole("slider", { name: "重點字的大小（和旁邊的字比）" }).fill("200");
  await expect.poll(() => yellow(page), { message: "調大：更高" }).toBeGreaterThan(before * 1.2);
  await pickColor(panel.getByLabel(/^重點字的顏色/), "#00ff00");
  await expect.poll(async () => (await previewInk(page, "green"))?.tall ?? 0).toBeGreaterThan(before * 1.2);
  await expect(page.getByRole("button", { name: "復原：重點字的樣子" })).toBeVisible();
  await panel.getByRole("button", { name: /^顏色改回自動/ }).click();
  await expect.poll(() => yellow(page), { message: "大小留著，顏色回到自動" }).toBeGreaterThan(before * 1.2);
  await panel.getByRole("button", { name: "全部拿掉" }).click();
  await expect.poll(() => previewInk(page, "yellow")).toBeNull();
  await page.getByRole("button", { name: "復原：拿掉重點字" }).click();
  await expect.poll(() => yellow(page)).toBeGreaterThan(before * 1.2);
});

test("自己點要放大的詞：點一下加上、再點一下拿掉；字改掉就不再放大", async ({ page, media }) => {
  await twoCaptions(page, media.blue);
  await expect(page.getByTestId("caption-editor")).toBeVisible();
  const chips = page.getByTestId("key-word-chips");
  const walk = chips.getByRole("button", { name: "走路" });
  await expect(walk).toHaveAttribute("aria-pressed", "false");
  for (const chip of await chips.getByRole("button").all()) {
    const { width, height } = (await chip.boundingBox())!;
    expect(Math.min(width, height), "手指點得到").toBeGreaterThanOrEqual(44);
  }
  await walk.click();
  await expect(walk).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "復原：重點字：走路" })).toBeVisible();
  await expect.poll(() => yellow(page)).toBeGreaterThan(0);
  await expectNoHorizontalOverflow(page);
  await walk.click();
  await expect(walk).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => previewInk(page, "yellow")).toBeNull();

  await walk.click();
  await page.getByRole("textbox", { name: "字幕文字" }).fill("平常都是騎車過去");
  await page.getByTestId("caption-editor").getByRole("button", { name: "完成", exact: true }).click();
  await expect(chips.getByRole("button", { name: "騎車" })).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => previewInk(page, "yellow")).toBeNull();
});

test("用說的：「重點字放大，變紅色」照做；「重點字拿掉」只拿掉重點字，字幕都還在", async ({ page, media }) => {
  await twoCaptions(page, media.blue);
  await nav(page, "時間軸").click();
  await openProjectTool(page, "自動");
  const card = page.getByTestId("edit-orders");
  await card.locator("summary").first().click();
  const tell = async (text: string, heard: string, done: string) => {
    await card.getByLabel("想怎麼改").fill(text);
    await expect(card.getByRole("list", { name: "會做這些事" }).getByRole("listitem")).toContainText([heard]);
    await card.getByRole("button", { name: "照做（1 件，可復原）" }).click();
    await expect(card.getByTestId("edit-orders-done").getByRole("listitem")).toHaveText([done]);
  };
  await tell("重點字放大，變紅色", "字幕的重點字放大、變紅色", "1 句字幕的重點字放大、變紅色");
  await page.getByRole("button", { name: "上一個剪接點" }).click();
  await expect.poll(async () => (await previewInk(page, "red"))?.tall ?? 0).toBeGreaterThan(0);
  await tell("重點字拿掉", "字幕的重點字拿掉", "字幕的重點字拿掉，變回和旁邊一樣");
  await expect.poll(() => previewInk(page, "red")).toBeNull();
  await nav(page, "字幕").click();
  await expect(page.getByTestId("caption-list").getByRole("listitem")).toHaveCount(2);
});

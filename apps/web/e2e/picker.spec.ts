import type { Page } from "@playwright/test";
import { expect } from "./helpers";
import { test } from "./media";

/**
 * 「選好檔案按 ✓ 沒反應」：iPhone 交出檔案前、交回 0 個檔案、選到一半網頁被重開，畫面都要說得出發生什麼事。
 * Playwright 攔下選檔器（filechooser）就等於「選檔器開著」；cancel、change 事件照 iOS 16.4 起的行為手動送。
 */
const picking = (page: Page) => page.evaluate(() => sessionStorage.getItem("cut.picking"));

test("選檔：等手機交出檔案時有提示，取消恢復原狀，選好照常建立專案", async ({ page, media }) => {
  await page.goto("./");
  let chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "選擇影片" }).click();
  await chooser;
  // 按 ✓ 之後 iPhone 可能還在從 iCloud 下載或轉檔：按鈕要看得出在等，不能和按之前一模一樣。
  await expect(page.getByRole("button", { name: "手機準備中…" })).toBeVisible();
  expect(JSON.parse((await picking(page)) ?? "null")).toMatchObject({ what: "影片", phase: "picking" });

  await page.getByTestId("video-input").dispatchEvent("cancel");
  await expect(page.getByRole("button", { name: "選擇影片" })).toBeVisible();
  expect(await picking(page), "取消後不留記號：之後重新整理不會誤報").toBeNull();

  chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "選擇影片" }).click();
  await (await chooser).setFiles(media.red);
  await expect(page.getByText("已加入 1 支影片，照選的順序排好了。")).toBeVisible();
  await expect.poll(() => picking(page), { message: "讀完就清掉記號" }).toBeNull();
});

test("選檔：手機有回應卻交回 0 個檔案時講清楚，不是沒反應", async ({ page }) => {
  await page.goto("./");
  await page.getByTestId("video-input").dispatchEvent("change");
  await expect(page.getByRole("alert")).toContainText("手機沒有把選的影片交給網頁");
  await expect(page.getByRole("button", { name: "選擇影片" })).toBeEnabled();
});

test("選檔到一半網頁被重開：打開時提醒要重選，只提醒一次；平常重新整理不提醒", async ({ page }) => {
  await page.goto("./");
  await page.reload();
  await expect(page.getByRole("heading", { name: "開啟 Editkin 專案" })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);

  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "選擇專案檔" }).click();
  await chooser;
  // 選檔器還開著時網頁被重開（iPhone 記憶體不夠時會這樣）。
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("網頁被重新載入了：如果你有選，選的專案檔沒有收到，請再選一次");

  await page.reload();
  await expect(page.getByRole("heading", { name: "開啟 Editkin 專案" })).toBeVisible();
  await expect(page.getByRole("alert"), "同一次只提醒一次").toHaveCount(0);

  // 讀檔讀到一半被重開。
  await page.evaluate(() => sessionStorage.setItem("cut.picking", JSON.stringify({ what: "照片", phase: "reading", at: Date.now() })));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("剛才讀取選的照片時，網頁被重新載入了");
});

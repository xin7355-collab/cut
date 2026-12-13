import type { Page } from "@playwright/test";
import { expect, nav } from "./helpers";
import { test } from "./media";
import { controlCopies, fakeWakeLock, holdCopies, releaseCopies, screenState, setVisibility } from "./system";

/**
 * 螢幕保持亮著：選檔等手機準備、讀檔、存副本時都不讓螢幕暗掉（暗掉後網頁被暫停，記憶體吃緊時還會被關掉）。
 * 螢幕鎖用 system.ts 照 WebKit 規則假裝的：Chromium 自己的不用點畫面就給，測不出「打開選檔器用掉點擊」的問題。
 * 副本先擋住不寫，才停得在「正在存」這一步檢查。
 */
async function pickVideoWhileCopyHeld(page: Page, path: string) {
  await controlCopies(page);
  await page.goto("./");
  await holdCopies(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "選擇影片" }).click();
  const fileChooser = await chooser;
  // 選檔器打開時已經拿到：要在打開「之前」要，打開選檔器會用掉這次點擊，之後 Safari 就不給了。
  expect(await screenState(page)).toEqual({ requests: 1, granted: 1, denied: 0, active: 1 });
  await fileChooser.setFiles(path);
  // 建好專案、副本還在存：讀檔交棒給存副本，中間沒放開也沒重要。
  await expect(page.getByTestId("media-copy-progress")).toContainText("正在存一份影片到這支手機");
  expect(await screenState(page)).toEqual({ requests: 1, granted: 1, denied: 0, active: 1 });
}

test("螢幕不關：按「選擇影片」就讓螢幕亮著，讀檔、存副本一路亮著；切到別的 App 回來自動再要；存好才放開", async ({ page, media }) => {
  await fakeWakeLock(page, { sticky: true });
  await pickVideoWhileCopyHeld(page, media.red);

  // 切到別的 App：瀏覽器自動放開。回來時同一頁給過一次，不用再點畫面就再要到。
  await setVisibility(page, "hidden");
  await expect.poll(() => screenState(page)).toMatchObject({ active: 0 });
  await setVisibility(page, "visible");
  await expect.poll(() => screenState(page)).toEqual({ requests: 2, granted: 2, denied: 0, active: 1 });

  await releaseCopies(page);
  await expect(page.getByTestId("media-copy-progress")).toHaveCount(0);
  await expect.poll(() => screenState(page), { message: "存好就放開，不讓螢幕一直亮著" }).toMatchObject({ active: 0 });
  expect((await screenState(page)).requests).toBe(2);
});

test("螢幕不關（舊版 Safari：每次都要剛點過畫面）：回來時要不到，使用者一點畫面就再要到", async ({ page, media }) => {
  await fakeWakeLock(page, { sticky: false });
  await pickVideoWhileCopyHeld(page, media.red);

  await setVisibility(page, "hidden");
  await setVisibility(page, "visible");
  await expect.poll(() => screenState(page)).toMatchObject({ denied: 1, active: 0 });
  // 使用者點了畫面（這裡是切到「專案」頁）：剛點過，再要就給。
  await nav(page, "專案").click();
  await expect.poll(() => screenState(page)).toMatchObject({ granted: 2, active: 1 });

  await releaseCopies(page);
  await expect(page.getByTestId("media-notice").getByTestId("media-copy-note")).toContainText("已存一份在這支手機");
  await expect.poll(() => screenState(page)).toMatchObject({ active: 0 });
});

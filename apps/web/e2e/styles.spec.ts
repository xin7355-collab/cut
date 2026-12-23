import { clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool, openTool, selectClip } from "./helpers";
import { downloadAudio, exportAudio, probe, test, tone } from "./media";

test("我的風格：把字幕樣式、濾鏡、轉場存成一組，套到另一支影片；沒勾的不套；可以刪掉", async ({ page, media }) => {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  await selectClip(page, 0);
  await openTool(page, "濾鏡");
  await page.getByTestId("color-picker").getByLabel("濾鏡", { exact: true }).selectOption("warm");
  await openTool(page, "轉場");
  await page.getByTestId("transition-picker").getByLabel("轉場樣式").selectOption("cut.dissolve");
  await openProjectTool(page, "整支");
  const panel = page.getByTestId("my-styles");
  await panel.locator("summary").click();
  await expect(panel).toContainText("濾鏡「暖色」、轉場「交叉溶解」");
  await panel.getByLabel("風格名稱").fill("旅遊");
  await panel.getByRole("button", { name: "存成我的風格" }).click();
  await expect(panel.getByRole("list", { name: "存過的風格" })).toContainText("旅遊");
  await expectNoHorizontalOverflow(page);

  // 另一支影片：只套濾鏡和轉場，不動字幕樣式。
  await nav(page, "專案").click();
  await page.getByTestId("video-input").setInputFiles([media.blue, media.red]);
  await expect(clipButtons(page)).toHaveCount(2);
  await openProjectTool(page, "整支");
  if (!(await panel.getByRole("button", { name: "套用 旅遊" }).isVisible())) await panel.locator("summary").click();
  await panel.getByLabel("字幕樣式").uncheck();
  await panel.getByRole("button", { name: "套用 旅遊" }).click();
  await expect(page.getByRole("button", { name: "復原：套用風格：旅遊" })).toBeVisible();
  await selectClip(page, 1);
  await openTool(page, "濾鏡");
  await expect(page.getByTestId("color-picker").getByLabel("濾鏡", { exact: true })).toHaveValue("warm");
  await selectClip(page, 0);
  await openTool(page, "轉場");
  await expect(page.getByTestId("transition-picker").getByLabel("轉場樣式")).toHaveValue("cut.dissolve");

  await openProjectTool(page, "整支");
  page.once("dialog", (dialog) => void dialog.accept());
  await panel.getByRole("button", { name: "刪除 旅遊" }).click();
  await expect(panel.getByRole("list", { name: "存過的風格" })).toHaveCount(0);
});

test("版本：存兩個剪法隨時換；換了可以復原；重新整理後還在；移除專案時一起刪掉", async ({ page, media }) => {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  await openProjectTool(page, "整支");
  const panel = page.getByTestId("versions");
  await panel.locator("summary").click();
  await panel.getByLabel("版本名稱").fill("長版");
  await panel.getByRole("button", { name: "存成版本" }).click();
  await expect(panel.getByRole("listitem").filter({ hasText: "長版" })).toContainText("0:06.0・2 段");
  await panel.getByRole("button", { name: "存成版本" }).click();
  await expect(page.getByText("內容和「長版」一模一樣，不用再存。")).toBeVisible();

  await selectClip(page, 1);
  await page.getByTestId("cut-tools").getByRole("button", { name: "刪除並補位" }).click();
  await expect(clipButtons(page)).toHaveCount(1);
  await openProjectTool(page, "整支");
  await panel.getByLabel("版本名稱").fill("短版");
  await panel.getByRole("button", { name: "存成版本" }).click();
  await expect(panel.getByRole("listitem")).toHaveCount(2);

  await panel.getByRole("button", { name: "換成 長版" }).click();
  await expect(clipButtons(page)).toHaveCount(2);
  await page.getByRole("button", { name: "復原：回到版本「長版」" }).click();
  await expect(clipButtons(page)).toHaveCount(1);
  await page.getByRole("button", { name: "重做：回到版本「長版」" }).click();
  await expect(clipButtons(page)).toHaveCount(2);

  // 重新整理：版本和復原紀錄都還在（復原紀錄裡的版本內容不靠那份版本，刪了也一樣）。
  page.once("dialog", (dialog) => void dialog.accept());
  await panel.getByRole("button", { name: "刪除 長版" }).click();
  await expect(panel.getByRole("listitem")).toHaveCount(1);
  await nav(page, "專案").click();
  const recent = page.getByRole("listitem").filter({ hasText: "手機剪輯" });
  await expect(recent).toContainText("2 個修改");
  await page.reload();
  await recent.getByRole("button", { name: /^手機剪輯/ }).click();
  await expect(clipButtons(page)).toHaveCount(2);
  await page.getByRole("button", { name: "復原：回到版本「長版」" }).click();
  await expect(clipButtons(page)).toHaveCount(1);
  await openProjectTool(page, "整支");
  await panel.locator("summary").click();
  await expect(panel.getByRole("listitem")).toContainText("短版");

  await nav(page, "專案").click();
  page.once("dialog", (dialog) => void dialog.accept());
  await recent.getByRole("button", { name: /^移除/ }).click();
  await expect(recent).toHaveCount(0);
  const left = await page.evaluate(() => new Promise<number[]>((resolve, reject) => {
    const open = indexedDB.open("cut-relay");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(["versions", "versionTexts"]);
      const counts = ["versions", "versionTexts"].map((name) => tx.objectStore(name).count());
      tx.oncomplete = () => {
        db.close();
        resolve(counts.map((request) => request.result));
      };
    };
  }));
  expect(left, "版本跟著專案一起刪掉").toEqual([0, 0]);
});

test("只輸出聲音：不用等畫面，長度和音高都對；這個瀏覽器不能壓縮 M4A 時存成 WAV 並說明", async ({ page, media }) => {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  const done = await exportAudio(page);
  await expect(done).toContainText("改存成 WAV");
  const file = await downloadAudio(page);
  const info = probe(file);
  expect(info.streams).toHaveLength(1);
  expect(info.streams[0]).toMatchObject({ codec_type: "audio", codec_name: "pcm_s16le", sample_rate: "48000", channels: 2 });
  expect(info.duration).toBeCloseTo(6, 2);
  expect(tone(file, 0.5, 2.5).frequency).toBeCloseTo(440, -1);
  expect(tone(file, 3.5, 5.5).frequency).toBeCloseTo(880, -1);
});

test("現成的風格：套上去濾鏡、轉場、字幕樣式一起換；一次復原", async ({ page, media }) => {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue, media.red]);
  await expect(clipButtons(page)).toHaveCount(3);
  await openProjectTool(page, "整支");
  const panel = page.getByTestId("my-styles");
  await panel.locator("summary").click();
  await panel.getByLabel("現成的風格").selectOption("cinema");
  await panel.getByRole("button", { name: "套用 電影感" }).click();
  await expect(page.getByRole("button", { name: "復原：套用風格：電影感" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  for (const index of [0, 1, 2]) {
    await selectClip(page, index);
    await openTool(page, "濾鏡");
    await expect(page.getByTestId("color-picker").getByLabel("濾鏡", { exact: true })).toHaveValue("soft");
  }
  await page.getByRole("button", { name: "復原：套用風格：電影感" }).click();
  await openTool(page, "濾鏡");
  await expect(page.getByTestId("color-picker").getByLabel("濾鏡", { exact: true })).toHaveValue("");
});

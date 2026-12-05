import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";

const FIXTURES = fileURLToPath(new URL("../../../tests/fixtures/", import.meta.url));

/** 每個測試都順便檢查：頁面沒有未處理的錯誤、主控台沒有紅字。 */
const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(`console: ${message.text()}`);
      });
      await use(errors);
      expect(errors, "頁面不應有錯誤").toEqual([]);
    },
    { auto: true },
  ],
});

async function fixture(name: string): Promise<string> {
  return readFile(`${FIXTURES}${name}`, "utf8");
}

function nav(page: Page, name: string) {
  return page.getByRole("navigation", { name: "分頁" }).getByRole("button", { name, exact: true });
}

const clipButtons = (page: Page) => page.getByRole("button", { name: /^片段：/ });

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "畫面不應左右溢出").toBeLessThanOrEqual(0);
}

async function openSample(page: Page) {
  await page.goto("./");
  await page.getByRole("button", { name: "用範例專案試試看" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:00:00");
}

/** 播放頭移到第 N 秒（用按鈕，不用拖曳：點片段前先定位，免得自動捲動改到播放頭）。 */
async function seekSeconds(page: Page, seconds: number) {
  for (let index = 0; index < seconds; index += 1) await page.getByRole("button", { name: "往後 1 秒" }).click();
  await expect(page.getByTestId("timecode")).toHaveText(`00:${String(seconds).padStart(2, "0")}:00`);
}

test("首頁：不被搜尋引擎收錄、有 PWA 設定、手機畫面不溢出", async ({ page }) => {
  await page.goto("./");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  // index.html 的版本號（部署檢查靠它判斷新版是否上線）要和畫面上顯示的一致。
  const version = await page.locator('meta[name="app-version"]').getAttribute("content");
  expect(version, "index.html 要帶版本號").toMatch(/^\d+\.\d+\.\d+\+\S+$/);
  await expect(page.getByText(`版本 ${version}`)).toBeVisible();
  await expect(page.getByRole("heading", { name: "開啟 Editkin 專案" })).toBeVisible();
  await expect(nav(page, "時間軸")).toBeDisabled();
  await expectNoHorizontalOverflow(page);
});

test("範例專案：分割、復原重做、改字幕、匯出的檔案只動到改過的地方", async ({ page }) => {
  await openSample(page);
  await expectNoHorizontalOverflow(page);
  await expect(clipButtons(page)).toHaveCount(4);

  await seekSeconds(page, 7);
  await page.getByTestId("clip-clip-boat").click();
  await page.getByRole("button", { name: "在播放頭分割" }).click();
  await expect(clipButtons(page)).toHaveCount(5);
  await expect(page.getByTestId("timecode"), "點片段不應移動播放頭").toHaveText("00:07:00");

  await page.getByRole("button", { name: "復原：分割片段" }).click();
  await expect(clipButtons(page)).toHaveCount(4);
  await page.getByRole("button", { name: "重做：分割片段" }).click();
  await expect(clipButtons(page)).toHaveCount(5);

  await nav(page, "字幕").click();
  await expectNoHorizontalOverflow(page);
  await page.getByTestId("caption-list").getByRole("button", { name: /搭船出海去/ }).click();
  await page.getByRole("textbox", { name: "字幕文字" }).fill("坐船出海");
  await page.getByRole("button", { name: "完成" }).click();
  await expect(page.getByTestId("caption-list")).toContainText("坐船出海");
  await expect(page.getByTestId("caption-preview")).toContainText("坐船出海");

  await nav(page, "匯出（有修改還沒存出）").click();
  await expectNoHorizontalOverflow(page);
  await expect(page.getByTestId("export-name")).toHaveText(/^澎湖旅遊紀錄（接力 \d{8}-\d{4}）\.editkin\.json$/);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "儲存修改後的專案檔" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^澎湖旅遊紀錄（接力 \d{8}-\d{4}）\.editkin\.json$/);
  await expect(page.getByText(/^✅ 目前的修改已存出：/)).toBeVisible();
  await expect(nav(page, "匯出"), "存出後不再提醒").toBeVisible();

  const text = await readFile(await download.path(), "utf8");
  const originalText = await fixture("penghu-trip.editkin.json");
  const saved = JSON.parse(text) as Record<string, unknown>;
  const original = JSON.parse(originalText) as Record<string, unknown>;
  // Editkin 自己存檔的寫法：2 空白縮排＋結尾換行。
  expect(text).toBe(`${JSON.stringify(saved, null, 2)}\n`);
  expect(saved.revision).toBe((original.revision as number) + 1);
  expect(Object.keys(saved)).toEqual(Object.keys(original));
  for (const key of Object.keys(original)) {
    if (!["revision", "updatedAt", "tracks", "captions"].includes(key)) expect(saved[key], key).toEqual(original[key]);
  }
  const captions = saved.captions as Array<{ id: string; text: string }>;
  expect(captions.find((caption) => caption.id === "caption-2")?.text).toBe("坐船出海");
  expect(captions.filter((caption) => caption.id !== "caption-2")).toEqual(
    (original.captions as Array<{ id: string }>).filter((caption) => caption.id !== "caption-2"),
  );
  const tracks = saved.tracks as Array<{ id: string; clips: Array<{ id: string; timelineStart: number; duration: number }> }>;
  const main = tracks.find((track) => track.id === "video-main")!;
  expect(main.clips.map((clip) => [clip.timelineStart, clip.duration])).toEqual([[0, 5], [5, 2], [7, 4], [11, 10]]);
  expect(tracks.filter((track) => track.id !== "video-main")).toEqual((original.tracks as typeof tracks).filter((track) => track.id !== "video-main"));
});

test("時間軸：手指滑動會移動播放頭，版面變動造成的捲動不會", async ({ page }) => {
  await openSample(page);
  const scroller = page.getByTestId("timeline-scroller");
  const box = (await scroller.boundingBox())!;
  // 逐步送觸控事件（touchstart → touchmove × N → touchend），瀏覽器會照手指拖動真的捲動，和 iPhone 上相同。
  // （CDP 的 synthesizeScrollGesture 在無頭模式只送出點擊，不會捲動，所以不用它。）
  const cdp = await page.context().newCDPSession(page);
  const x = Math.round(box.x + box.width * 0.75);
  const y = Math.round(box.y + box.height / 2);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let step = 1; step <= 16; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - step * 10, y }] });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(page.getByTestId("timecode")).not.toHaveText("00:00:00");
  const moved = await page.getByTestId("timecode").textContent();
  const scrolled = await scroller.evaluate((element) => element.scrollLeft);
  expect(scrolled).toBeGreaterThan(100);

  // 模擬轉向、工具列收合、內容變短時瀏覽器自己改捲動位置：播放頭不能跟著跑，畫面要拉回播放頭。
  // 先等手勢收尾（放開手指後 250ms 內的捲動仍算慣性滑動）。
  await page.waitForTimeout(500);
  await scroller.evaluate((element) => {
    element.scrollLeft = 10;
  });
  await expect.poll(() => scroller.evaluate((element) => element.scrollLeft)).toBe(scrolled);
  await expect(page.getByTestId("timecode")).toHaveText(moved!);
});

test("重新整理後接續修改，復原紀錄也還在；再開同一個檔會接回同一筆", async ({ page }) => {
  await openSample(page);
  await seekSeconds(page, 7);
  await page.getByTestId("clip-clip-boat").click();
  await page.getByRole("button", { name: "在播放頭分割" }).click();
  await expect(clipButtons(page)).toHaveCount(5);

  await nav(page, "專案").click();
  const recent = page.getByRole("listitem").filter({ hasText: "澎湖旅遊紀錄" });
  await expect(recent).toHaveCount(1);
  await expect(recent).toContainText("1 個修改");

  await page.reload();
  await expect(recent).toContainText("1 個修改");
  await recent.getByRole("button", { name: /^澎湖旅遊紀錄/ }).click();
  await expect(clipButtons(page)).toHaveCount(5);
  await expect(page.getByRole("button", { name: "復原：分割片段" })).toBeEnabled();

  await nav(page, "專案").click();
  await page.getByRole("button", { name: "用範例專案試試看" }).click();
  await expect(page.getByRole("status")).toContainText("這個檔案之前改過，已接續上次的 1 個修改。");
  await expect(clipButtons(page)).toHaveCount(5);

  await page.getByRole("button", { name: "改成從頭開始" }).click();
  await expect(clipButtons(page)).toHaveCount(4);
  await nav(page, "專案").click();
  await expect(recent, "舊的修改保留在清單裡，另開一筆從頭開始").toHaveCount(2);
});

test("同一個檔案沒改過就重開，不會多存一份", async ({ page }) => {
  await openSample(page);
  await nav(page, "專案").click();
  await page.getByRole("button", { name: "用範例專案試試看" }).click();
  await expect(page.getByTestId("timecode")).toBeVisible();
  await nav(page, "專案").click();
  await expect(page.getByRole("listitem").filter({ hasText: "澎湖旅遊紀錄" })).toHaveCount(1);
});

test("新版格式：先停在相容性說明，受限的片段不能切開", async ({ page }) => {
  await page.goto("./");
  await page.getByTestId("file-input").setInputFiles({
    name: "新版.editkin.json",
    mimeType: "application/json",
    buffer: Buffer.from(await fixture("newer-schema.editkin.json")),
  });
  await expect(page.getByTestId("project-name")).toHaveText("新版格式模擬");
  await expect(page.getByTestId("compat")).toContainText("比 Editkin 0.15 新的格式");
  await expect(page.getByTestId("compat")).toContainText("種新版欄位，全部原封保留");
  await expectNoHorizontalOverflow(page);

  await page.getByRole("button", { name: "開始剪輯" }).click();
  await seekSeconds(page, 4);
  await page.getByTestId("clip-clip-speed").click();
  await expect(page.getByRole("button", { name: "在播放頭分割" })).toBeDisabled();
  await expect(page.getByTestId("clip-panel")).toContainText("有些動作要在電腦上做");
});

test("壞掉的檔案：說清楚哪裡不對、該怎麼做", async ({ page }) => {
  await page.goto("./");
  await page.getByTestId("file-input").setInputFiles({ name: "壞掉.editkin.json", mimeType: "application/json", buffer: Buffer.from("{ 不是 JSON") });
  await expect(page.getByRole("alert")).toContainText("這不是有效的 JSON 檔");
  await expect(page.getByRole("alert")).toContainText("請確認");
  await expect(nav(page, "時間軸")).toBeDisabled();
});

test("認不出的格式：可以複製不含內容的格式報告", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("./");
  const secret = "這段文字不能出現在報告裡";
  await page.getByTestId("file-input").setInputFiles({
    name: "其他.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ projectV2: { scenes: [{ caption: secret }, { caption: secret }] } })),
  });
  await expect(page.getByRole("alert")).toContainText("複製格式報告");
  await page.getByRole("alert").getByRole("button", { name: "複製格式報告" }).click();
  await expect(page.getByRole("status")).toContainText("已複製格式報告");
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain("$.projectV2.scenes[].caption string×2");
  expect(report).not.toContain(secret);
});

test.describe("PWA", () => {
  test.use({ serviceWorkers: "allow" });

  test("Service Worker 註冊成功、manifest 正確，離線也打得開", async ({ page, context }) => {
    await page.goto("./");
    const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    expect(new URL(scope).pathname).toBe("/cut/");
    const manifest = await page.evaluate(async () => {
      const href = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!.href;
      return (await fetch(href)).json() as Promise<{ name: string; start_url: string; display: string; icons: unknown[] }>;
    });
    expect(manifest).toMatchObject({ name: "接力剪", start_url: "/cut/", display: "standalone" });
    expect(manifest.icons).toHaveLength(3);

    // 等 Service Worker 接管後才測離線：iPhone 在收訊差的地方要能打開已裝好的 App。
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("heading", { name: "開啟 Editkin 專案" })).toBeVisible();
    await context.setOffline(false);
  });
});

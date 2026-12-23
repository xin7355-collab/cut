import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { canvasPrint, clipButtons, expect, expectNoHorizontalOverflow, fixture, nav, openProjectTool, openSample, seekSeconds, test } from "./helpers";
import { makeVideo } from "./media";

test("首頁：不被搜尋引擎收錄、有 PWA 設定、手機畫面不溢出", async ({ page }) => {
  await page.goto("./");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex, nofollow");
  await expect(page.locator('link[rel="manifest"]')).toHaveCount(1);
  // index.html 的版本號（部署檢查靠它判斷新版是否上線）要和畫面上顯示的一致。
  const version = await page.locator('meta[name="app-version"]').getAttribute("content");
  expect(version, "index.html 要帶版本號").toMatch(/^\d+\.\d+\.\d+\+\S+$/);
  await expect(page.getByText(`版本 ${version}`)).toBeVisible();
  // 打包進來的套件授權要附上（Mediabunny 是 MPL-2.0，散布時必須告知授權與原始碼；字幕字型是 OFL-1.1，散布字型檔時要附授權全文）。
  const licenses = await page.request.get(new URL((await page.getByRole("link", { name: "第三方授權" }).getAttribute("href"))!, page.url()).href);
  expect(licenses.ok(), "第三方授權檔要能打開").toBe(true);
  const licenseText = await licenses.text();
  expect(licenseText).toContain("mediabunny");
  expect(licenseText).toContain("MPL-2.0");
  for (const font of ["@fontsource/noto-sans-tc", "@fontsource/noto-serif-tc"]) expect(licenseText).toContain(font);
  expect(licenseText).toContain("SIL OPEN FONT LICENSE Version 1.1");
  // 自動字幕的背景執行緒是另外打包的（Vite 內建的清單會漏掉）：transformers.js 與它內嵌的套件、ONNX Runtime 都要列到。
  for (const pkg of ["@huggingface/transformers", "@huggingface/tokenizers", "@huggingface/jinja", "onnxruntime-web", "onnxruntime-common", "opencc-js"]) {
    expect(licenseText, `授權清單要有 ${pkg}`).toContain(`## ${pkg} - `);
  }
  expect(licenseText).toContain("Copyright (c) Microsoft Corporation");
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
  // 影片沒連結：預覽只畫字幕。文字給螢幕閱讀器念，畫布上也真的要有字。
  const preview = page.getByTestId("caption-preview");
  await expect(preview).toHaveAttribute("aria-label", "字幕預覽：坐船出海");
  await expect.poll(async () => (await canvasPrint(preview.locator("canvas"))).ink).toBeGreaterThan(50);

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

test("連續改好幾個地方後馬上重新整理：每一個修改都還在", async ({ page }) => {
  await openSample(page);
  await openProjectTool(page, "順序");
  // 每次隔 0.25 秒，最後一次之後也只等 0.25 秒：存檔不能等使用者停手才開始，否則整串都不見。
  for (let count = 0; count < 3; count += 1) {
    await page.getByRole("button", { name: "第 1 段往後移" }).click();
    await page.waitForTimeout(250);
  }
  await page.reload();
  await expect(page.getByRole("listitem").filter({ hasText: "澎湖旅遊紀錄" })).toContainText("3 個修改");
});

test("用鍵盤或切換控制移動焦點時，選到的按鈕不會被上方標題列或下方分頁列蓋住", async ({ page }) => {
  await openSample(page);
  await nav(page, "字幕").click();
  // 打開一句字幕的編輯區：按鈕多、頁面比螢幕長，下方的按鈕捲進畫面時最容易停在分頁列底下。
  await page.getByTestId("caption-list").getByRole("button", { name: /搭船出海去/ }).click();
  const covered: string[] = [];
  for (let index = 0; index < 30; index += 1) {
    await page.keyboard.press("Tab");
    const hidden = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      // 標題列、分頁列本身固定在畫面上，不會被自己蓋住。
      if (!element || element === document.body || element.closest("header, nav")) return null;
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return hit && (hit === element || element.contains(hit)) ? null : (element.getAttribute("aria-label") ?? element.textContent ?? element.tagName).trim().slice(0, 30);
    });
    if (hidden) covered.push(hidden);
  }
  expect(covered, "這些按鈕選到時被蓋住了").toEqual([]);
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
  // 「新版上線」的測試會改本機建置的 sw.js：同一組依序跑，別的 PWA 測試才不會半路被換新版。
  test.describe.configure({ mode: "default" });

  test("Service Worker 註冊成功、manifest 正確，離線也打得開", async ({ page, context }) => {
    await page.goto("./");
    const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
    expect(new URL(scope).pathname).toBe("/cut/");
    const manifest = await page.evaluate(async () => {
      const href = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')!.href;
      return (await fetch(href)).json() as Promise<{ name: string; start_url: string; display: string; icons: unknown[] }>;
    });
    expect(manifest).toMatchObject({ name: "掌鏡", start_url: "/cut/", display: "standalone" });
    expect(manifest.icons).toHaveLength(3);

    // 等 Service Worker 接管後才測離線：iPhone 在收訊差的地方要能打開已裝好的 App。
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole("heading", { name: "開啟 Editkin 專案" })).toBeVisible();
    await context.setOffline(false);
  });

  test("字幕字型下載過就留在手機上：沒網路時同一部片的字幕照樣用選的字型", async ({ page, context }) => {
    await page.goto("./");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    // Chromium 的 FontFace.family 會連引號一起回傳（"\"Noto Sans TC\""），比對前先拿掉。
    const loadedFaces = () => page.evaluate(() => [...document.fonts].filter((face) => face.family.replace(/["']/g, "") === "Noto Sans TC" && face.status === "loaded").length);
    const cachedFonts = () => page.evaluate(async () => (await (await caches.open("caption-fonts")).keys()).length);

    // 範例專案的字幕是 Noto Sans TC（Editkin 預設）：打開字幕分頁就會下載用到的切片，並存進快取。
    await page.getByRole("button", { name: "用範例專案試試看" }).click();
    await nav(page, "字幕").click();
    await expect.poll(loadedFaces).toBeGreaterThan(0);
    await expect.poll(cachedFonts).toBeGreaterThan(0);

    await context.setOffline(true);
    await page.reload();
    await page.getByRole("button", { name: "用範例專案試試看" }).click();
    await nav(page, "字幕").click();
    await expect.poll(loadedFaces, { message: "沒網路時從手機上的快取載入字型" }).toBeGreaterThan(0);
    await context.setOffline(false);
  });

  test("選檔器開著時剛好有新版：不重載、選的影片照常收到；離開 App 時才換新版", async ({ page }) => {
    test.skip(Boolean(process.env.E2E_BASE_URL), "要改本機建置的 sw.js 假裝部署新版，正式網址不能這樣測");
    const sw = fileURLToPath(new URL("../dist/sw.js", import.meta.url));
    const original = readFileSync(sw, "utf8");
    const dir = mkdtempSync(join(tmpdir(), "cut-e2e-sw-"));
    try {
      const video = makeVideo(dir, "red.mp4", { color: "red", tone: 440, seconds: 2 });
      await page.goto("./");
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });
      await page.reload();
      await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
      let loads = 0;
      page.on("load", () => {
        loads += 1;
      });

      // 假裝部署了新版：sw.js 內容不同，瀏覽器就當成有新版本（和真的部署一樣觸發 onNeedRefresh）。
      writeFileSync(sw, `${original}\n// 新版\n`);
      const chooser = page.waitForEvent("filechooser");
      await page.getByRole("button", { name: "選擇影片" }).click();
      const fileChooser = await chooser;
      // 和回到 App 時一樣檢查新版，等新版裝好、在等著換。
      await page.evaluate(async () => {
        await (await navigator.serviceWorker.getRegistration())?.update();
      });
      await expect.poll(() => page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting))).toBe(true);
      // 修好前：這段時間內頁面就重載了，相簿按 ✓ 後檔案送不進來、畫面沒有任何反應。
      await page.waitForTimeout(1500);
      expect(loads, "選檔器開著時不能換新版").toBe(0);

      await fileChooser.setFiles(video);
      await expect(page.getByText("已加入 1 支影片，照選的順序排好了。")).toBeVisible();
      await page.waitForTimeout(1000);
      expect(loads, "剛建好專案、還在畫面上：不換，免得跳回專案頁").toBe(0);

      // 離開 App（頁面藏到背景）時才換新版，回來就是新版；剛才的專案還在。
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect.poll(() => loads, { message: "離開 App 後換上新版" }).toBe(1);
      await expect(page.getByRole("heading", { name: "這台手機上改過的專案" })).toBeVisible();
      expect(await page.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration())?.waiting)), "新版已經接手").toBe(false);
    } finally {
      writeFileSync(sw, original);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

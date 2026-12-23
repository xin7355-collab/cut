import { clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool, seekSeconds } from "./helpers";
import { areaColor, averageColor, downloadVideo, exportVideo, makePhoto, makeVideo, probe, stampPhoto, test } from "./media";

const names = (page: Parameters<typeof clipButtons>[0]) => clipButtons(page).evaluateAll((items) => items.map((item) => item.getAttribute("aria-label")!.replace("片段：", "")));

test("換順序、複製、插在播放頭：清單和片段面板都能換；插入會切開那一段；輸出照新的順序", async ({ page, media }) => {
  test.setTimeout(150_000);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);

  await openProjectTool(page, "順序");
  const order = page.getByTestId("clip-order");
  await expect(order.getByRole("listitem")).toHaveCount(2);
  await expect(order.getByRole("button", { name: "第 1 段往前移" })).toBeDisabled();
  await order.getByRole("button", { name: "第 1 段往後移" }).click();
  await expect.poll(() => names(page)).toEqual(["blue.mov", "red.mp4"]);
  await expect(page.getByRole("button", { name: "復原：第 1 段移到第 2 個" })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // 清單點一段就選到它（播放頭也過去），直接在片段面板對調、複製。
  await order.getByRole("button", { name: "選第 1 段：blue.mov" }).click();
  const tools = page.getByTestId("cut-tools");
  await expect(tools.getByRole("button", { name: "和前一段對調" })).toBeDisabled();
  await tools.getByRole("button", { name: "和後一段對調" }).click();
  await expect.poll(() => names(page)).toEqual(["red.mp4", "blue.mov"]);
  await tools.getByRole("button", { name: "複製這一段" }).click();
  await expect.poll(() => names(page)).toEqual(["red.mp4", "blue.mov", "blue.mov"]);
  await expect(page.getByText("/ 00:09:00")).toBeVisible();

  // 播放頭在第一段藍色的第 1 秒：照片插進去，藍色被切成前後兩段。
  await seekSeconds(page, 4);
  await openProjectTool(page, "加入");
  const add = page.getByTestId("add-media");
  await add.locator("summary").first().click();
  await add.getByLabel("影片、照片加在哪裡").selectOption("playhead");
  await add.getByTestId("add-photo-input").setInputFiles([makePhoto(media.dir, "middle.jpg", "yellow", 640, 360)]);
  await expect(page.getByText("已加入 1 張照片，插在 0:04.0，後面的往後移。")).toBeVisible();
  await expect.poll(() => names(page)).toEqual(["red.mp4", "blue.mov", "middle.jpg", "blue.mov", "blue.mov"]);
  await expect(page.getByText("/ 00:12:00")).toBeVisible();

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  expect(probe(file).duration).toBeGreaterThan(11.9);
  const color = (seconds: number) => {
    const [r, g, b] = averageColor(file, seconds);
    return r > 180 && g > 180 && b < 80 ? "黃" : r > 180 && g < 60 && b < 60 ? "紅" : b > 180 && r < 60 && g < 60 ? "藍" : `${r},${g},${b}`;
  };
  expect([1.5, 3.5, 4.2, 6.8, 7.3, 11].map(color)).toEqual(["紅", "藍", "黃", "黃", "藍", "藍"]);

  // 插入（切開＋空出位置＋加入）是一筆：復原一次就回到三段。
  await nav(page, "時間軸").click();
  await page.getByRole("button", { name: "復原：加入照片" }).click();
  await expect.poll(() => names(page)).toEqual(["red.mp4", "blue.mov", "blue.mov"]);
});

test("依拍攝時間排序：影片讀檔案裡的時間、照片讀 EXIF；沒有時間的排最後並說明；重新整理後也讀得到", async ({ page, media }) => {
  test.setTimeout(90_000);
  const clip = (name: string, color: string, takenAt?: string) => makeVideo(media.dir, name, { color, tone: 440, seconds: 2, width: 320, height: 180, ...(takenAt ? { takenAt } : {}) });
  const videos = [clip("day3.mp4", "red", "2026-12-03T02:00:00Z"), clip("forwarded.mp4", "gray"), clip("day1.mp4", "blue", "2026-12-01T02:00:00Z")];
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(videos);
  await expect(clipButtons(page)).toHaveCount(3);
  await page.getByTestId("add-media").locator("summary").first().click();
  await page.getByTestId("add-photo-input").setInputFiles([stampPhoto(makePhoto(media.dir, "day2.jpg", "yellow", 320, 180), "2026:12:02 10:00:00")]);
  await expect.poll(() => names(page)).toEqual(["day3.mp4", "forwarded.mp4", "day1.mp4", "day2.jpg"]);

  await openProjectTool(page, "順序");
  await page.getByRole("button", { name: "依拍攝時間排序（早 → 晚）" }).click();
  await expect(page.getByText("1 個檔案裡沒有拍攝時間（例如通訊軟體傳來的），排在最後面。")).toBeVisible();
  await expect.poll(() => names(page)).toEqual(["day1.mp4", "day2.jpg", "day3.mp4", "forwarded.mp4"]);
  await page.getByRole("button", { name: "依拍攝時間排序（早 → 晚）" }).click();
  await expect(page.getByText("已經是照拍攝時間排的了。")).toBeVisible();

  // 重新整理後用的是存在手機裡的副本：修改時間是存的那一刻，但檔案裡記的拍攝時間還在。
  await page.getByRole("button", { name: "復原：照拍攝時間排序" }).click();
  await nav(page, "專案").click();
  await expect(page.getByRole("listitem").filter({ hasText: "手機剪輯" })).toContainText("影片副本");
  await page.reload();
  await page.getByRole("button", { name: /^手機剪輯/ }).click();
  await openProjectTool(page, "順序");
  await page.getByRole("button", { name: "依拍攝時間排序（早 → 晚）" }).click();
  await expect.poll(() => names(page)).toEqual(["day1.mp4", "day2.jpg", "day3.mp4", "forwarded.mp4"]);
});

test("封面照片：播放頭這一格（可以連字幕）存成照片，檔名用專案名稱；改名稱可以復原", async ({ page, media }) => {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  await nav(page, "專案").click();
  await page.getByRole("button", { name: "改名", exact: true }).click();
  await page.getByLabel("專案名稱").fill("澎湖三天");
  await page.getByRole("button", { name: "好", exact: true }).click();
  await expect(page.getByTestId("project-name")).toHaveText("澎湖三天");
  await expect(page.getByRole("button", { name: "復原：改名稱" })).toBeVisible();

  await nav(page, "時間軸").click();
  await seekSeconds(page, 4);
  await nav(page, "字幕").click();
  await page.getByRole("button", { name: "＋ 在播放頭新增字幕" }).click();
  await nav(page, "時間軸").click();
  await openProjectTool(page, "整支");
  const cover = page.getByTestId("cover-photo");
  await cover.locator("summary").click();
  const make = async () => {
    await cover.getByRole("button", { name: "把 0:04.0 這一格做成照片" }).click();
    await expect(page.getByTestId("cover-result").getByRole("img")).toBeVisible();
    await expect(cover.getByRole("button", { name: /這一格做成照片$/ })).toBeEnabled();
    const download = page.waitForEvent("download");
    await cover.getByRole("button", { name: "存到相簿／分享" }).click();
    const result = await download;
    expect(result.suggestedFilename()).toBe("澎湖三天-封面.jpg");
    return result.path();
  };
  /** 字幕出現的地方（1080p：置中、離底部 72）的平均綠色：純藍是 0，有白字就會大很多。 */
  const caption = { x: 800, y: 900, width: 320, height: 130 };

  const plain = await make();
  expect(probe(plain).streams[0]).toMatchObject({ width: 1920, height: 1080 });
  const [r, g, b] = areaColor(plain, 0, { x: 200, y: 200, width: 1500, height: 600 });
  expect(b > 180 && r < 60 && g < 60, `第 4 秒是藍色（實際 ${[r, g, b]}）`).toBe(true);
  expect(areaColor(plain, 0, caption)[1], "預設不含字幕").toBeLessThan(20);

  await cover.getByLabel("要不要字幕").selectOption("on");
  expect(areaColor(await make(), 0, caption)[1], "選了連字幕一起").toBeGreaterThan(30);
  await expectNoHorizontalOverflow(page);
});

import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openSample, seekSeconds, selectClip } from "./helpers";
import { CAPTION_AREA, averageColor, downloadVideo, exportVideo, makeVideo, maxGreen, probe, test, tone } from "./media";

/** 模擬 iOS 16.4～18 的 Safari：有影片編碼，沒有 AudioEncoder／AudioDecoder，也不能把檔案寫到手機儲存空間。 */
async function simulateOldIos(page: Page) {
  await page.addInitScript(() => {
    const target = window as unknown as Record<string, unknown>;
    delete target.AudioEncoder;
    delete target.AudioDecoder;
    if (typeof FileSystemFileHandle !== "undefined") delete (FileSystemFileHandle.prototype as unknown as Record<string, unknown>).createWritable;
  });
}

function inRange(value: number, min: number, max: number) {
  return value >= min && value <= max;
}

test("手機剪輯：選影片 → 分割、刪掉開頭留空隙、加字幕 → 輸出 MP4，畫面、字幕、聲音都在對的時間", async ({ page, media }) => {
  test.setTimeout(150_000);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(page.getByText("已加入 2 支影片，照選的順序排好了。")).toBeVisible();
  await expect(clipButtons(page)).toHaveCount(2);
  await expect(page.getByTestId("preview")).toBeVisible();
  await expect(page.getByTestId("preview-video")).toHaveAttribute("src", /^blob:/);
  await expectNoHorizontalOverflow(page);

  // 拿掉紅色的前 1 秒、後面留在原位：時間軸 0～1 秒變成黑畫面＋靜音，1～3 紅色（440Hz），3～6 藍色（880Hz）。
  await seekSeconds(page, 1);
  await page.getByRole("button", { name: "片段：red.mp4" }).click();
  await page.getByRole("button", { name: "在播放頭分割" }).click();
  await selectClip(page, 0);
  await page.getByTestId("cut-tools").getByText("一格一格移、刪掉但留空隙").click();
  await page.getByRole("button", { name: "刪除（留空隙）" }).click();
  await expect(clipButtons(page)).toHaveCount(2);
  for (let index = 0; index < 3; index += 1) await page.getByRole("button", { name: "往後 1 秒" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:04:00");

  await nav(page, "字幕").click();
  await page.getByRole("button", { name: "＋ 在播放頭新增字幕" }).click();
  await expect(page.getByTestId("caption-list")).toContainText("新字幕");

  const done = await exportVideo(page, "720p");
  await expectNoHorizontalOverflow(page);
  await expect(done).toContainText("1280×720");
  // 按下的「開始輸出」已經不在了：焦點要落在完成訊息上（VoiceOver 會唸出來），不是掉回頁首。
  await expect(page.getByText(/^✅ 完成：/)).toBeFocused();
  await expect(done, "Chromium 能編碼聲音，不該出現沒聲音的說明").not.toContainText("⚠️");
  await expect(done).not.toContainText("沒有聲音");
  // 成品要能在瀏覽器裡播（讀得出長度）。
  await expect.poll(() => page.getByTestId("render-preview").evaluate((video: HTMLVideoElement) => video.duration)).toBeGreaterThan(5.9);

  const file = await downloadVideo(page);
  const info = probe(file);
  const video = info.streams.find((stream) => stream.codec_type === "video");
  const audio = info.streams.find((stream) => stream.codec_type === "audio");
  expect(video).toMatchObject({ codec_name: "h264", width: 1280, height: 720, nb_frames: "180" });
  expect(audio, "要有聲音").toMatchObject({ sample_rate: "48000", channels: 2 });
  expect(inRange(info.duration, 5.95, 6.1), `長度 6 秒（實際 ${info.duration}）`).toBe(true);

  const black = averageColor(file, 0.5);
  expect(Math.max(...black), `剪掉的開頭是黑畫面（實際 ${black}）`).toBeLessThan(25);
  const [r1, g1, b1] = averageColor(file, 2);
  expect(r1 > 180 && g1 < 60 && b1 < 60, `第 2 秒是紅色（實際 ${[r1, g1, b1]}）`).toBe(true);
  const [r2, g2, b2] = averageColor(file, 3.5);
  expect(b2 > 180 && r2 < 60 && g2 < 60, `第 3.5 秒是藍色（實際 ${[r2, g2, b2]}）`).toBe(true);

  expect(maxGreen(file, 5, CAPTION_AREA), "第 5 秒有白色字幕").toBeGreaterThan(180);
  expect(maxGreen(file, 3.5, CAPTION_AREA), "字幕開始前沒有字").toBeLessThan(80);

  expect(tone(file, 0.1, 0.9).rms, "剪掉的開頭是靜音").toBeLessThan(0.003);
  const first = tone(file, 1.2, 2.8);
  expect(inRange(first.frequency, 435, 445), `1～3 秒是紅色那支的 440Hz（實際 ${first.frequency.toFixed(1)}）`).toBe(true);
  // 測試影片的音量是 1/8 滿刻度（RMS 約 0.088、約 −18.5 LUFS）：預設拉平到 −18 LUFS，輸出後應該差不多。
  expect(inRange(first.rms, 0.06, 0.11), `音量沒有被放大或變小很多（RMS ${first.rms.toFixed(3)}）`).toBe(true);
  const second = tone(file, 3.2, 5.8);
  expect(inRange(second.frequency, 875, 885), `3～6 秒是藍色那支的 880Hz（實際 ${second.frequency.toFixed(1)}）`).toBe(true);

  // 專案檔是選用的：存出來要是 Editkin 0.15 的格式，記著剛才的剪輯。
  const projectDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "儲存專案檔" }).click();
  const saved = JSON.parse(await readFile(await (await projectDownload).path(), "utf8")) as {
    schemaVersion: number;
    assets: Array<{ name: string; kind: string }>;
    tracks: Array<{ id: string; clips: Array<{ timelineStart: number; sourceStart: number; duration: number }> }>;
    captions: Array<{ text: string; start: number; duration: number }>;
  };
  expect(saved.schemaVersion).toBe(8);
  expect(saved.assets.map((asset) => asset.name)).toEqual(["red.mp4", "blue.mov"]);
  const main = saved.tracks.find((track) => track.id === "video-main")!;
  expect(main.clips.map((clip) => [clip.timelineStart, clip.sourceStart, clip.duration])).toEqual([[1, 1, 2], [3, 0, 3]]);
  expect(saved.captions).toMatchObject([{ text: "新字幕", start: 4, duration: 2 }]);
});

test("剪掉播放頭之前、之後：後面跟著往前補，不會留一段黑畫面；播放頭留在剛剪的地方；一次就能復原", async ({ page, media }) => {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  const total = (clock: string) => expect(page.getByText(`/ ${clock}`)).toBeVisible();
  await seekSeconds(page, 1);
  await page.getByRole("button", { name: "片段：red.mp4" }).click();
  await page.getByRole("button", { name: "剪掉播放頭之前" }).click();
  await total("00:05:00");
  await expect(page.getByTestId("timecode"), "剛才看的那一格現在在最前面").toHaveText("00:00:00");
  await page.getByRole("button", { name: "往後 1 秒" }).click();
  await page.getByRole("button", { name: "剪掉播放頭之後" }).click();
  await total("00:04:00");

  // 1 秒紅的接 3 秒藍的，沒有黑的。
  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const [r1, , b1] = averageColor(file, 0.5);
  expect(r1 > 180 && b1 < 60, `第 0.5 秒是紅色（實際 ${[r1, b1]}）`).toBe(true);
  const [r2, , b2] = averageColor(file, 1.2);
  expect(b2 > 180 && r2 < 60, `第 1.2 秒是藍色（實際 ${[r2, b2]}）`).toBe(true);
  expect(probe(file).duration).toBeLessThan(4.1);

  await nav(page, "時間軸").click();
  await page.getByRole("button", { name: "復原：剪掉播放頭之後" }).click();
  await total("00:05:00");
  await page.getByRole("button", { name: "復原：剪掉播放頭之前" }).click();
  await total("00:06:00");
});

test("手機剪輯：重新整理後剪輯還在；存不了影片副本（私密瀏覽）時，重選影片會照檔名配回去", async ({ page, media }) => {
  // 私密瀏覽：Safari 不給網站檔案空間，影片副本存不了，重新整理後只能重選（存得了的情況見 media-copies.spec.ts）。
  await page.addInitScript(() => {
    delete (StorageManager.prototype as unknown as Record<string, unknown>).getDirectory;
  });
  // 小螢幕（iPhone SE、放大顯示）：專案清單在畫面下方要捲動才點得到，最容易留下捲動位置。
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  await nav(page, "字幕").click();
  await page.getByRole("button", { name: "＋ 在播放頭新增字幕" }).click();
  await expect(page.getByTestId("caption-list")).toContainText("新字幕");

  // 等修改寫進手機（清單顯示 1 個修改）再重新整理。
  await nav(page, "專案").click();
  const recent = page.getByRole("listitem").filter({ hasText: "手機剪輯" });
  await expect(recent).toContainText("1 個修改");
  await page.reload();
  await recent.getByRole("button", { name: /^手機剪輯/ }).click();

  const notice = page.getByTestId("media-notice");
  // 清單在「專案」頁下方：點開後不能停在捲到一半，最上面的「選擇手機裡的影片」要看得到、不能躲在標題列底下。
  const relink = page.getByRole("button", { name: "選擇手機裡的影片" });
  await expect(relink).toBeInViewport();
  expect(await relink.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit === element || element.contains(hit);
  }), "「選擇手機裡的影片」被上方標題列蓋住了").toBe(true);
  await expect(notice).toContainText("已連結 0／2 支影片");
  await expect(notice).toContainText("red.mp4、blue.mov");
  await expect(notice).toContainText("這個瀏覽器不能把影片存在網站裡");
  await expect(page.getByTestId("preview")).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
  await nav(page, "匯出").click();
  await expect(page.getByRole("button", { name: "開始輸出影片" }), "影片還沒連結時不能輸出").toBeDisabled();
  await nav(page, "時間軸").click();

  // 故意反著選：靠檔名配對，不靠選的順序。
  await page.getByTestId("link-media-input").setInputFiles([media.blue, media.red]);
  await expect(page.getByText("已連結 2 支。")).toBeVisible();
  await expect(page.getByTestId("preview")).toBeVisible();
  await expect(page.getByRole("button", { name: "播放預覽" })).toBeEnabled();
  await nav(page, "字幕").click();
  await expect(page.getByTestId("caption-list")).toContainText("新字幕");
  await nav(page, "匯出").click();
  await expect(page.getByRole("button", { name: "開始輸出影片" })).toBeEnabled();
});

test("手機剪輯：舊版 iOS（瀏覽器不能處理聲音、不能寫檔）輸出沒聲音的影片，並說明原因", async ({ page, media }) => {
  test.setTimeout(150_000);
  await simulateOldIos(page);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);

  const done = await exportVideo(page, "720p");
  await expect(done).toContainText("沒有聲音");
  await expect(done).toContainText("還不能在網頁裡處理聲音");
  const file = await downloadVideo(page);
  const info = probe(file);
  expect(info.streams.map((stream) => stream.codec_type)).toEqual(["video"]);
  expect(info.streams[0]).toMatchObject({ codec_name: "h264", width: 1280, height: 720, nb_frames: "180" });
});

test("手機剪輯：瀏覽器不能編碼影片時，說清楚該怎麼辦，而且可以再試", async ({ page, media }) => {
  // 模擬沒有 WebCodecs 影片編碼的瀏覽器（例如 iOS 16.4 以前的 Safari）。
  await page.addInitScript(() => {
    delete (window as unknown as Record<string, unknown>).VideoEncoder;
  });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red]);
  await expect(clipButtons(page)).toHaveCount(1);
  await nav(page, "匯出").click();
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  await expect(page.getByRole("alert")).toContainText("這個瀏覽器不能在網頁裡編碼");
  await expect(page.getByRole("alert")).toContainText("請用 iPhone 的 Safari");
  await expect(page.getByRole("button", { name: "開始輸出影片" }), "失敗後可以再按一次").toBeEnabled();
  await expect(page.getByTestId("render-done")).toHaveCount(0);
});

test("手機剪輯：舊版 iOS 只能放記憶體輸出，太長時先擋下並說明，改 720p 就能做", async ({ page, media }) => {
  test.setTimeout(90_000);
  // 170 秒：1080p 估計超過記憶體上限（約 2.7 分鐘），720p 不會。畫面縮小讓產生測試影片很快。
  const longer = makeVideo(media.dir, "long-170s.mp4", { color: "purple", tone: 550, seconds: 170, width: 160, height: 90 });
  await simulateOldIos(page);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([longer]);
  await expect(clipButtons(page)).toHaveCount(1);
  await nav(page, "匯出").click();
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("影片太長");
  await expect(alert).toContainText("1080p 最多約 2 分鐘");
  await expect(alert).toContainText("改用 720p");
  await page.getByLabel("輸出畫質").selectOption("720p");
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  await expect(page.getByTestId("render-progress"), "720p 估得下就開始輸出").toBeVisible();
  await page.getByRole("button", { name: "取消輸出" }).click();
  await expect(page.getByText("已取消輸出。")).toBeVisible();
});

test("手機剪輯：壞掉的檔案講清楚是哪一支，好的照樣加進來", async ({ page, media }) => {
  const broken = { name: "壞掉.mp4", mimeType: "video/mp4", buffer: Buffer.from("這不是影片") };
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([broken]);
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("沒有可以用的影片。「壞掉.mp4」不能用：看不懂這個檔案的格式");
  await expect(nav(page, "時間軸"), "全部失敗時不建立空專案").toBeDisabled();
  // 訊息條可能蓋住鍵盤選到的按鈕：按 Esc 就能收掉。
  await page.keyboard.press("Escape");
  await expect(alert).toHaveCount(0);

  const red = { name: "red.mp4", mimeType: "video/mp4", buffer: readFileSync(media.red) };
  await page.getByTestId("video-input").setInputFiles([red, broken]);
  await expect(alert).toContainText("已加入 1 支影片。「壞掉.mp4」不能用");
  await expect(clipButtons(page)).toHaveCount(1);
});

test("手機剪輯：輸出到一半可以取消，暫存檔會清掉", async ({ page, media }) => {
  test.setTimeout(120_000);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.long]);
  await expect(clipButtons(page)).toHaveCount(1);
  await nav(page, "匯出").click();
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  const progress = page.getByRole("progressbar", { name: "輸出進度" });
  // 確定已經開始編碼（不是還在準備）才取消。
  await expect.poll(async () => Number(await progress.getAttribute("aria-valuenow")), { timeout: 30_000 }).toBeGreaterThan(0);
  const storedFiles = () => page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const names: string[] = [];
    // 只看根目錄的檔案：media 資料夾放的是影片副本（media-copies.spec.ts 另外測），不是輸出的暫存檔。
    for await (const handle of (root as unknown as { values(): AsyncIterable<FileSystemHandle> }).values()) {
      if (handle.kind === "file") names.push(handle.name);
    }
    return names;
  });
  // 先確認輸出中真的有寫到手機儲存空間，下面「取消後清掉」的檢查才有意義。
  // （Chromium 寫檔時另有一個 .crswap 暫存檔，取消後也要一起消失。）
  expect(await storedFiles()).toContain("cut-export.mp4");
  await page.getByRole("button", { name: "取消輸出" }).click();
  await expect(page.getByText("已取消輸出。")).toBeVisible();
  await expect(page.getByRole("button", { name: "開始輸出影片" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "開始輸出影片" }), "取消後焦點回到開始鈕，可以直接再按一次").toBeFocused();
  await expect(page.getByTestId("render-done")).toHaveCount(0);
  await expect.poll(storedFiles, { message: "取消後不留暫存的影片檔（會一直佔手機空間）" }).toEqual([]);
});

test("電腦專案：同樣的影片也在手機上時，連結後能預覽、能直接輸出", async ({ page, media }) => {
  await openSample(page);
  await nav(page, "專案").click();
  await page.getByText("影片也在這支手機上？").click();
  await page.getByTestId("link-media-input").setInputFiles(media.penghu);
  // 背景音樂（summer.mp3）不在手機上：要講出來，不默默略過。
  await expect(page.getByText("已連結 3 支；還缺 1 支：summer.mp3。")).toBeVisible();
  await expect(page.getByTestId("media-notice")).toContainText("3 支影片都已連結");

  await nav(page, "時間軸").click();
  await expect(page.getByTestId("preview")).toBeVisible();
  await expect(page.getByRole("button", { name: "播放預覽" })).toBeEnabled();
  await expectNoHorizontalOverflow(page);

  await nav(page, "匯出").click();
  await expect(page.getByRole("list", { name: "輸出前要知道的事" })).toContainText("手機輸出時這些效果不會出現");
  await expect(page.getByRole("button", { name: "開始輸出影片" })).toBeEnabled();
  await expectNoHorizontalOverflow(page);
});

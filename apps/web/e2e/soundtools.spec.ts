import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool, openSoundTool, openTool, seekSeconds, selectClip } from "./helpers";
import { band, downloadVideo, exportVideo, makeMusic, makePhoto, makeTalkVideo, makeVideo, probe, rmsOf, samples, test } from "./media";

async function start(page: Page, videos: string[]) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(videos);
  await expect(clipButtons(page)).toHaveCount(videos.length);
}

/** 時間軸上每一段叫這個名字的片段：[左邊, 寬度]（像素）。 */
const placesOf = (page: Page, name: RegExp) => page.getByRole("button", { name }).evaluateAll((list) => list.map((item) => [Math.round(parseFloat((item as HTMLElement).style.left)), Math.round(parseFloat((item as HTMLElement).style.width))]));

test("背景音樂比影片短：自動從頭再放、一路接到片尾；影片剪短也跟著；整首一起調、一起刪", async ({ page, media }) => {
  test.setTimeout(180_000);
  const photos = [makePhoto(media.dir, "p1.png", "white", 320, 180), makePhoto(media.dir, "p2.png", "gray", 320, 180)];
  const music = makeMusic(media.dir, "short.m4a", 1000, 6);
  await start(page, [media.red]);
  const adding = page.getByTestId("add-media");
  await adding.getByLabel("每張照片顯示").selectOption("5");
  await adding.getByTestId("add-photo-input").setInputFiles(photos);
  await expect(clipButtons(page)).toHaveCount(3);

  const tool = await openSoundTool(page, "add-music");
  await tool.getByTestId("add-music-input").setInputFiles([music]);
  // 影片 13 秒、音樂 6 秒，接的地方重疊一點：放三次。
  await expect(page.getByText("已加入背景音樂（0 秒起、放到 13 秒，音量 30%）。音樂比影片短，自動從頭接了 2 次。")).toBeVisible();
  const pieces = page.getByRole("button", { name: /^片段：short/ });
  await expect(pieces).toHaveCount(3);
  await expect(page.getByText("/ 00:13:00"), "音樂不會讓影片變長").toBeVisible();

  // 點哪一段都是選整首；音量一次改全部。
  await pieces.last().click();
  const panel = page.getByTestId("music-panel");
  await expect(panel).toContainText("從頭接了 2 次");
  await expect(pieces.first()).toHaveAttribute("aria-pressed", "true");
  await expect(pieces.last()).toHaveAttribute("aria-pressed", "true");
  await panel.getByLabel("音量").fill("50");
  await expect(page.getByRole("button", { name: /^復原：/ })).toBeEnabled();
  await expectNoHorizontalOverflow(page);
  await panel.getByRole("button", { name: "完成" }).click();

  // 刪掉中間的照片：影片剩 8 秒，音樂自己縮到兩段、剛好到片尾。
  await page.getByRole("button", { name: "片段：p1.png" }).click();
  await page.getByRole("button", { name: "刪除並補位" }).click();
  await expect(pieces).toHaveCount(2);
  await expect(page.getByText("/ 00:08:00")).toBeVisible();

  await exportVideo(page, "720p", { sound: "original" });
  const file = await downloadVideo(page);
  expect(Math.abs(probe(file).duration - 8)).toBeLessThan(0.1);
  const data = samples(file);
  // 照片那段沒人講話：接的地方（約 5 秒）也一直有聲音，不會斷掉再開始。
  const level = band(data, 3.6, 4.4, 1000);
  expect(level, "音量改成 50%").toBeGreaterThan(0.035);
  for (let time = 4.4; time < 6.6; time += 0.1) expect(band(data, time, time + 0.1, 1000) / level, `第 ${time.toFixed(1)} 秒音樂沒有斷`).toBeGreaterThan(0.4);
  expect(band(data, 7.75, 7.95, 1000) / level, "片尾淡出").toBeLessThan(0.3);

  // 關掉自動接：變成一般的片段，只放一次；再刪掉整首。
  await nav(page, "時間軸").click();
  await pieces.first().click();
  await panel.getByLabel("比影片短就從頭再放，一路接到片尾").click();
  await expect(pieces).toHaveCount(1);
  await expect(page.getByTestId("clip-panel").getByLabel("比影片短就從頭再放，一路接到片尾")).not.toBeChecked();
  await page.getByRole("button", { name: /^復原：/ }).click();
  await expect(pieces).toHaveCount(2);
  await panel.getByRole("button", { name: "刪除這首音樂" }).click();
  await expect(pieces).toHaveCount(0);
});

test("音效：放在每個轉場、對準換畫面的那一刻；不會重複加；試聽；重新整理後不用重選；抓不到檔案時講清楚", async ({ page, media, errors }) => {
  test.setTimeout(180_000);
  const photos = [makePhoto(media.dir, "s1.png", "white", 320, 180), makePhoto(media.dir, "s2.png", "gray", 320, 180)];
  await start(page, [media.red]);
  await page.getByTestId("add-photo-input").setInputFiles(photos);
  await expect(clipButtons(page)).toHaveCount(3);

  const tool = await openSoundTool(page, "add-sound");
  await expect(tool.getByLabel("放在哪裡").locator("option", { hasText: "每個轉場（還沒有）" })).toHaveAttribute("disabled", "");
  // 第二、三段（兩張照片）中間加轉場：換畫面在第 6 秒，前後都沒有別的聲音。
  await selectClip(page, 1);
  await openTool(page, "轉場");
  await page.getByTestId("transition-picker").getByLabel("轉場樣式").selectOption("cut.dissolve");
  await expect(page.getByRole("button", { name: /^復原：/ })).toBeEnabled();

  await openSoundTool(page, "add-sound");
  await tool.getByLabel("哪一類").selectOption({ label: "叮（重點、提示）" });
  await tool.getByLabel("音效").selectOption({ label: "叮（玻璃杯）" });
  await tool.getByLabel("放在哪裡").selectOption({ label: "每個轉場（1 個）" });
  await tool.getByLabel("音量").selectOption({ label: "100%（很明顯）" });
  await tool.getByRole("button", { name: "▶ 試聽" }).click();
  await expect(tool.getByRole("button", { name: "▶ 試聽" })).toBeEnabled();
  await tool.getByRole("button", { name: "加上音效" }).click();
  await expect(page.getByText("已在 1 個轉場加上「叮（玻璃杯）」。")).toBeVisible();
  const effects = page.getByRole("button", { name: /^片段：音效：/ });
  await expect(effects).toHaveCount(1);
  await tool.getByRole("button", { name: "加上音效" }).click();
  await expect(page.getByText("沒有加上音效：1 個地方已經有這個音效了。")).toBeVisible();
  await expect(effects).toHaveCount(1);
  await expectNoHorizontalOverflow(page);

  await exportVideo(page, "720p", { sound: "original" });
  const data = samples(await downloadVideo(page));
  expect(rmsOf(data, 5.2, 5.9), "換畫面之前沒有聲音").toBeLessThan(0.002);
  expect(rmsOf(data, 6, 6.15), "換畫面的那一刻叮一聲").toBeGreaterThan(0.01);

  // 重新整理：影片、照片從手機的副本接回來，內建音效自己再抓一次，都不用重選。
  await page.reload();
  await page.getByRole("listitem").filter({ hasText: "手機剪輯" }).getByRole("button", { name: /^手機剪輯/ }).click();
  await nav(page, "專案").click();
  await expect(page.getByTestId("media-notice")).toContainText("3 個影片或照片都已連結");
  await nav(page, "匯出").click();
  await expect(page.getByRole("button", { name: "開始輸出影片" })).toBeEnabled();

  // 還沒下載過的音效抓不到：說明原因，時間軸不會多一個沒有聲音的片段。
  await page.route("**/sounds/air-whoosh.mp3", (route) => route.fulfill({ status: 404, body: "" }));
  await nav(page, "時間軸").click();
  await openSoundTool(page, "add-sound");
  await tool.getByLabel("哪一類").selectOption({ label: "咻（換畫面）" });
  await tool.getByRole("button", { name: "加上音效" }).click();
  await expect(page.getByText(/網站回應 404/)).toBeVisible();
  await expect(effects).toHaveCount(1);
  // 這個 404 是故意的，瀏覽器自己會在主控台記一筆。
  expect(errors).toEqual([expect.stringContaining("404")]);
  errors.length = 0;
});

test("卡點：找出音樂的拍子、標在時間軸上；把片段剪短到拍子上，可以每幾拍換一次、可以復原", async ({ page, media }) => {
  test.setTimeout(120_000);
  // 三段長度都不在拍子上；音樂每 0.5 秒敲一下（120 BPM），從第 0 秒開始。
  const videos = ([["beat-1.mp4", "red", 2.3], ["beat-2.mp4", "blue", 3.4], ["beat-3.mp4", "green", 2.7]] as const)
    .map(([name, color, seconds]) => makeVideo(media.dir, name, { color, tone: 440, seconds, width: 320, height: 180 }));
  // 只有敲擊聲的影片檔也可以當音樂：makeTalkVideo 的式子可以寫任何聲音。
  const music = makeTalkVideo(media.dir, "clicks.mp4", 20, "'0.6*sin(2*PI*880*t)*exp(-30*mod(t,0.5))'");
  await start(page, videos);
  const cut = await openSoundTool(page, "beat-cut");
  await expect(cut).toContainText("還沒有音樂：先用上面的「背景音樂」加一首。");
  const add = await openSoundTool(page, "add-music");
  await add.getByTestId("add-music-input").setInputFiles([music]);
  await expect(clipButtons(page)).toHaveCount(4);

  await cut.getByRole("button", { name: "找出拍子" }).click();
  const result = page.getByTestId("beat-result");
  await expect(result).toContainText("這首音樂每分鐘約 120 拍", { timeout: 20_000 });
  // 2.3 → 2.0；第二段到 5.4 → 5.0；最後一段後面沒有換畫面，不剪。
  await expect(result).toContainText("2 個換畫面的地方，剪完有 2 個對準拍子");
  await expect(result).toContainText("會剪短 2 段、共 0.7 秒");
  await expect(page.getByTestId("beat-marks")).toBeVisible();
  await expect(page.getByTestId("cut-mark").first()).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // 換成每 2 拍（1 秒）換一次：不用再聽一次，馬上重算。
  await cut.getByLabel("多久換一次畫面").selectOption("2");
  await expect(result).toContainText("會剪短 3 段、共 5.4 秒");
  await expect(result).toContainText("影片約 8.4 秒 → 3.0 秒");
  await cut.getByLabel("多久換一次畫面").selectOption("nudge");

  const before = await placesOf(page, /^片段：beat-/);
  await result.getByRole("button", { name: "剪短這 2 段（可復原）" }).click();
  await expect(page.getByText("已剪短 2 段，2 個換畫面的地方對準拍子。")).toBeVisible();
  await expect(page.getByText("/ 00:07:21")).toBeVisible();
  await expect(result).toContainText("2 個換畫面的地方，有 2 個對準拍子");
  await expect(page.getByTestId("cut-mark")).toHaveCount(0);
  expect(await placesOf(page, /^片段：beat-/)).not.toEqual(before);
  await page.getByRole("button", { name: "復原：卡點" }).click();
  await expect(page.getByText("/ 00:08:12")).toBeVisible();
  expect(await placesOf(page, /^片段：beat-/)).toEqual(before);

  // 切到別組工具：紅色的預覽不留在時間軸上。
  await expect(page.getByTestId("cut-mark").first()).toBeVisible();
  await openProjectTool(page, "順序");
  await expect(page.getByTestId("cut-mark")).toHaveCount(0);
  await openSoundTool(page, "beat-cut");
  await result.getByRole("button", { name: "不剪了" }).click();
  await expect(page.getByTestId("beat-marks")).toHaveCount(0);
});

test("卡點：沒有節奏的聲音說找不到或不明顯，不亂剪", async ({ page, media }) => {
  const video = makeVideo(media.dir, "quiet-a.mp4", { color: "red", tone: 440, seconds: 2.3, width: 320, height: 180 });
  await start(page, [video, media.blue]);
  const add = await openSoundTool(page, "add-music");
  await add.getByTestId("add-music-input").setInputFiles([makeMusic(media.dir, "drone.m4a", 300, 20)]);
  await expect(clipButtons(page)).toHaveCount(3);
  const cut = await openSoundTool(page, "beat-cut");
  await cut.getByRole("button", { name: "找出拍子" }).click();
  await expect(page.getByTestId("beat-result")).toContainText(/找不到拍子|拍子不明顯/, { timeout: 20_000 });
});

test("下載音效的時候換了專案：不會加到另一個專案裡，並說明怎麼做", async ({ page, media }) => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/sounds/*.mp3", async (route) => {
    await gate;
    await route.continue();
  });
  await start(page, [media.red]);
  await seekSeconds(page, 1);
  const tool = await openSoundTool(page, "add-sound");
  await tool.getByRole("button", { name: "加上音效" }).click();
  await nav(page, "專案").click();
  await page.getByRole("button", { name: "關閉這個專案" }).click();
  await page.getByTestId("video-input").setInputFiles([media.blue]);
  await expect(page.getByRole("button", { name: "片段：blue.mov" })).toBeVisible();
  release();
  await expect(page.getByText("這中間換了專案，剛剛的動作沒有套用：回到原本的專案再做一次。")).toBeVisible();
  await expect(clipButtons(page)).toHaveCount(1);
});

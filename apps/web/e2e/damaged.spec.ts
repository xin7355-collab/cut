import type { Locator, Page } from "@playwright/test";
import { clipButtons, expect, nav, openProjectTool, openSoundTool, seekSeconds, selectClip } from "./helpers";
import { damage, downloadVideo, exportVideo, makeDamagedVideo, makeMusic, makeVideo, probe, test } from "./media";

/** 影片有一段壞掉（下載到一半、錄影被中斷），或播到一半突然讀不到：要自己接著播，或停下來說清楚能怎麼做。 */

const player = (page: Page) => page.getByTestId("preview-video");
const secondsOf = (page: Page) => player(page).evaluate((video: HTMLVideoElement) => video.currentTime);
/** 正在出聲的聲音軌播放器有幾個。 */
const sounding = (page: Page) => page.getByTestId("preview-sound").evaluateAll((all) => all.filter((sound) => !(sound as HTMLAudioElement).paused).length);

async function goTo(page: Page, seconds: number) {
  await page.getByRole("button", { name: "上一個剪接點" }).click();
  await seekSeconds(page, seconds);
}

async function begin(page: Page, video: string, song: string) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(video);
  await expect(clipButtons(page)).toHaveCount(1);
  const tool = await openSoundTool(page, "add-music");
  await tool.getByTestId("add-music-input").setInputFiles(song);
  await expect(clipButtons(page)).toHaveCount(2);
}

test("影片中間壞掉：預覽停下來說明，不會畫面停著、音樂一直放；輸出說得出是哪一支、第幾秒；把那一段剪掉就能輸出", async ({ page, media }) => {
  test.setTimeout(180_000);
  await begin(page, makeDamagedVideo(media.dir, "聚餐.mp4", { seconds: 6, from: 3, to: 4 }), makeMusic(media.dir, "damaged-song.m4a", 300, 10));
  await seekSeconds(page, 1);
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect.poll(() => sounding(page), { message: "音樂有出聲" }).toBe(1);
  const said = page.getByText("影片播到這裡讀不出來。再按一次播放試試");
  await expect(said).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "播放預覽" })).toBeVisible();
  expect(await sounding(page), "音樂也停了").toBe(0);
  const stopped = await secondsOf(page);
  expect(stopped).toBeGreaterThan(2);
  expect(stopped).toBeLessThan(4);
  // 出過錯的播放器要重新讀檔才會動：跳到後面好的地方，照樣播得動。
  await goTo(page, 4);
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect.poll(() => secondsOf(page), { message: "後面好的地方播得動" }).toBeGreaterThan(4.3);
  await page.getByRole("button", { name: "暫停預覽" }).click();

  // 看影片的工具：說得出是哪一支、第幾秒。
  await openProjectTool(page, "自動");
  await page.getByText("找出拍壞的畫面").first().click();
  await page.getByRole("button", { name: "幫我找" }).click();
  await expect(page.getByText(/「聚餐\.mp4」的第 [23]\.\d 秒附近解不開.+把那一段剪掉/)).toBeVisible({ timeout: 30_000 });

  await nav(page, "匯出").click();
  await page.getByLabel("輸出畫質").selectOption("720p");
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  await expect(page.getByTestId("video-export")).toContainText(/「聚餐\.mp4」在時間軸 0:0[23]\.\d 附近解不開，檔案那一段可能壞了.+剪掉再輸出/, { timeout: 60_000 });

  await nav(page, "時間軸").click();
  for (const [index, at] of [3, 4].entries()) {
    await goTo(page, at);
    await selectClip(page, index);
    await page.getByRole("button", { name: "在播放頭分割" }).click();
  }
  await selectClip(page, 1);
  await page.getByRole("button", { name: "刪除並補位" }).click();
  await exportVideo(page, "720p");
  expect(probe(await downloadVideo(page)).duration).toBeCloseTo(5, 1);
});

test("影片的聲音有一段壞掉：剪空白說得出是哪一支、第幾秒；照著說明把聲音關掉，就能輸出", async ({ page, media }) => {
  const video = damage(makeVideo(media.dir, "訪問.mp4", { color: "purple", tone: 440, seconds: 6, width: 320, height: 180 }), "a", 3, 4);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(video);
  await expect(clipButtons(page)).toHaveCount(1);
  await openProjectTool(page, "自動");
  const silence = page.getByTestId("silence-cut");
  await silence.getByText("自動剪掉沒講話的空白").click();
  await silence.getByRole("button", { name: "找出空白" }).click();
  await expect(silence).toContainText(/「訪問\.mp4」的聲音在時間軸 0:0[23]\.\d 附近解不開，檔案那一段可能壞了.+把那一段剪掉，再試一次。/, { timeout: 30_000 });

  await nav(page, "匯出").click();
  await page.getByLabel("輸出畫質").selectOption("720p");
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  await expect(page.getByTestId("video-export")).toContainText(/「訪問\.mp4」的聲音在時間軸 0:0[23]\.\d 附近解不開.+或把它的聲音關掉，再輸出一次/, { timeout: 60_000 });

  await nav(page, "時間軸").click();
  await selectClip(page, 0);
  await page.getByTestId("clip-panel").getByLabel("音量").fill("0");
  await exportVideo(page, "720p");
  expect(probe(await downloadVideo(page)).duration).toBeCloseTo(6, 1);
});

test("子母畫面和音樂的檔案有一段壞掉：主畫面照常播，過了那一段自己接回來；停著拉回好的地方，也看得到那裡的畫面", async ({ page, media }) => {
  await begin(page, media.long, damage(makeMusic(media.dir, "damaged-part.m4a", 300, 40), "a", 2, 3));
  await openProjectTool(page, "疊加");
  await page.getByTestId("add-overlay").locator("summary").first().click();
  await page.getByTestId("overlay-video-input").setInputFiles(makeDamagedVideo(media.dir, "inset.mp4", { seconds: 12, from: 2, to: 3 }));
  await expect(clipButtons(page)).toHaveCount(3);
  /** 播放器放到第幾秒、有沒有壞掉。 */
  const state = (one: Locator) => one.evaluate((element: HTMLMediaElement) => ({ at: element.currentTime, broken: element.error !== null }));
  const inset = page.getByTestId("preview-overlay-video"), song = page.locator('[data-testid="preview-sound"][data-clip]');
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect.poll(async () => (await state(inset)).broken, { message: "真的播到壞掉的地方", timeout: 15_000 }).toBe(true);
  for (const one of [inset, song]) await expect.poll(async () => { const { at, broken } = await state(one); return !broken && at > 5; }, { message: "接回來了", timeout: 15_000 }).toBe(true);
  await expect(page.getByRole("button", { name: "暫停預覽" })).toBeVisible();
  await expect(page.getByText("讀不出來")).toHaveCount(0);

  await page.getByRole("button", { name: "暫停預覽" }).click();
  // 一秒一秒往回，中間會經過壞掉的地方。
  for (let time = await secondsOf(page); time > 1.5; time -= 1) await page.getByRole("button", { name: "往前 1 秒" }).click();
  await expect.poll(async () => { const { at, broken } = await state(inset); return !broken && Math.abs(at - await secondsOf(page)) < 0.1; }, { message: "停著也換回好的畫面" }).toBe(true);
});

test("播到一半突然讀不到（檔案沒壞）：自己重讀，從同一個地方接著播，不用說明", async ({ page, media }) => {
  await begin(page, media.long, makeMusic(media.dir, "hiccup-song.m4a", 300, 40));
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect.poll(() => secondsOf(page), { timeout: 15_000 }).toBeGreaterThan(2);
  const before = await player(page).evaluate((video: HTMLVideoElement) => {
    video.dataset.reads = "0";
    video.addEventListener("loadstart", () => (video.dataset.reads = String(Number(video.dataset.reads) + 1)));
    video.dispatchEvent(new Event("error"));
    return video.currentTime;
  });
  await expect(player(page)).toHaveAttribute("data-reads", "1");
  await expect.poll(() => secondsOf(page), { timeout: 15_000, message: "接著播" }).toBeGreaterThan(before + 1);
  expect(await secondsOf(page), "從原本的地方接，不是從頭").toBeLessThan(before + 8);
  await expect(page.getByRole("button", { name: "暫停預覽" })).toBeVisible();
  expect(await sounding(page)).toBe(1);
  await expect(page.getByText("讀不出來")).toHaveCount(0);
});

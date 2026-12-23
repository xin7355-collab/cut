import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { makeFootage, shake } from "./footage";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool, openSoundTool } from "./helpers";
import { downloadVideo, exportVideo, makePhoto, samples, test } from "./media";

/** 內建的配樂：先試聽再加、換一首、輸出聽到的就是那一段；一鍵短影音和「用說的剪」也用它。 */

const songClips = (page: Page) => page.getByRole("button", { name: /^片段：配樂：/ });
const fileOf = (id: string) => fileURLToPath(new URL(`../public/music/${id}.mp3`, import.meta.url));

/** 試聽用的播放器不在畫面上：把播過的都記下來才看得到它。 */
async function watchPlayers(page: Page) {
  await page.addInitScript(() => {
    const played: HTMLMediaElement[] = ((window as unknown as { __played: HTMLMediaElement[] }).__played = []);
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      if (!played.includes(this)) played.push(this);
      return play.call(this);
    };
  });
}
const trial = (page: Page) => page.evaluate(() => {
  const [player] = (window as unknown as { __played: HTMLMediaElement[] }).__played.filter((element) => !element.isConnected);
  return player ? { playing: !player.paused, time: player.currentTime } : null;
});

/** 輸出的聲音第 at 秒開始那兩秒，是原本那首歌的第幾秒：在 near 前後 0.1 秒找最像的地方。 */
function placeInSong(out: Float32Array, song: Float32Array, at: number, near: number): { seconds: number; alike: number } {
  const [from, length] = [Math.round(at * 48_000), 96_000];
  let best = { seconds: 0, alike: 0 };
  for (let shift = -4800; shift <= 4800; shift += 12) {
    const start = Math.round(near * 48_000) + shift;
    let [both, mine, theirs] = [0, 0, 0];
    for (let index = 0; index < length; index += 3) {
      const [a, b] = [out[from + index]!, song[start + index]!];
      both += a * b;
      mine += a * a;
      theirs += b * b;
    }
    const alike = both / Math.sqrt(mine * theirs);
    if (alike > best.alike) best = { seconds: start / 48_000, alike };
  }
  return best;
}

test("背景音樂：試聽、加上、換成別首；輸出聽到的就是那一段；重新整理後不用重選；抓不到檔案說清楚", async ({ page, media, errors }) => {
  test.setTimeout(180_000);
  await watchPlayers(page);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red]);
  await expect(clipButtons(page)).toHaveCount(1);
  const adding = page.getByTestId("add-media");
  await adding.getByLabel("每張照片顯示").selectOption("5");
  await adding.getByTestId("add-photo-input").setInputFiles([makePhoto(media.dir, "music.png", "white", 320, 180)]);
  await expect(clipButtons(page)).toHaveCount(2);

  const tool = await openSoundTool(page, "add-music");
  await expect(tool.getByLabel("內建配樂").locator("option")).toHaveCount(12);
  await tool.getByLabel("內建配樂").selectOption("casual-afternoon");
  await expect(tool).toContainText("這首 1.4 MB");
  await expectNoHorizontalOverflow(page);

  // 試聽：從會用到的地方開始放（跳過 16 秒的前奏），專案不動。
  await tool.getByRole("button", { name: "▶ 試聽" }).click();
  await expect(tool.getByRole("button", { name: "■ 停止" })).toBeVisible();
  await expect.poll(async () => (await trial(page))!.time).toBeGreaterThan(16);
  expect((await trial(page))!.playing).toBe(true);
  await expect(clipButtons(page)).toHaveCount(2);
  // 換一首：接著放新的，不用再按。
  await tool.getByLabel("內建配樂").selectOption("happy-adventure");
  await expect.poll(async () => { const now = await trial(page); return now!.playing && now!.time < 10 && now!.time > 0; }).toBe(true);
  // 按了預覽、收起卡片：試聽都停下來，不會兩邊一起響。
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect(tool.getByRole("button", { name: "▶ 試聽" })).toBeVisible();
  expect((await trial(page))!.playing).toBe(false);
  await page.getByRole("button", { name: "暫停預覽" }).click();
  await tool.getByRole("button", { name: "▶ 試聽" }).click();
  await expect(tool.getByRole("button", { name: "■ 停止" })).toBeVisible();
  await tool.locator("summary").first().click();
  await expect.poll(async () => (await trial(page))!.playing).toBe(false);
  await tool.locator("summary").first().click();
  await expect(tool.getByRole("button", { name: "▶ 試聽" })).toBeVisible();

  await tool.getByRole("button", { name: "加上這首" }).click();
  await expect(songClips(page)).toHaveAttribute("aria-label", "片段：配樂：快樂冒險");
  await expect(page.getByText("/ 00:08:00"), "音樂不會讓影片變長").toBeVisible();
  await tool.getByLabel("內建配樂").selectOption("casual-afternoon");
  await tool.getByRole("button", { name: "換成這首" }).click();
  await expect(page.getByText(/^已把「配樂：快樂冒險」換掉/)).toBeVisible();
  await expect(songClips(page)).toHaveCount(1);
  await expect(songClips(page)).toHaveAttribute("aria-label", "片段：配樂：悠閒的午後");

  await exportVideo(page, "720p", { sound: "original" });
  // 照片那段（3～8 秒）只有音樂：和原本那首歌的第 16＋4 秒是同一段。
  const place = placeInSong(samples(await downloadVideo(page)), samples(fileOf("casual-afternoon")), 4, 20);
  expect(place.alike, "就是那首歌").toBeGreaterThan(0.95);
  expect(Math.abs(place.seconds - 20), `從第 16 秒開始放（差 ${((place.seconds - 20) * 1000).toFixed(0)} 毫秒）`).toBeLessThan(0.05);

  // 重新整理：影片、照片從手機的副本接回來，配樂自己再抓一次。
  await page.reload();
  await page.getByRole("listitem").filter({ hasText: "手機剪輯" }).getByRole("button", { name: /^手機剪輯/ }).click();
  await nav(page, "專案").click();
  await expect(page.getByTestId("media-notice")).toContainText("2 個影片或照片都已連結");
  await nav(page, "匯出").click();
  await expect(page.getByRole("button", { name: "開始輸出影片" })).toBeEnabled();

  // 沒下載過的抓不到：說是哪一首、為什麼，原本的音樂留著。
  await page.route("**/music/techno-drive.mp3", (route) => route.fulfill({ status: 404, body: "" }));
  await nav(page, "時間軸").click();
  await openSoundTool(page, "add-music");
  await tool.getByLabel("內建配樂").selectOption("techno-drive");
  await tool.getByRole("button", { name: "換成這首" }).click();
  await expect(page.getByText(/配樂「.+」.*404/)).toBeVisible();
  await expect(songClips(page)).toHaveAttribute("aria-label", "片段：配樂：悠閒的午後");
  // 這個 404 是故意的，瀏覽器自己會在主控台記一筆。
  expect(errors).toEqual([expect.stringContaining("404")]);
  errors.length = 0;
});

test("一鍵短影音：照風格配一首、換風格就換歌、不要音樂就沒有；用說的換一首；下載不了時影片不動", async ({ page, media, errors }) => {
  test.setTimeout(180_000);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([5, 6, 7].map((place) => makeFootage(media.dir, `music-${place}.mp4`, { seconds: 7, move: shake(5), place })));
  await expect(clipButtons(page)).toHaveCount(3);
  await openProjectTool(page, "自動");
  const card = page.getByTestId("auto-short");
  await card.locator("summary").first().click();
  const [music, style, result] = [card.getByLabel(/^配樂/), card.getByLabel(/^剪輯風格/), page.getByTestId("auto-short-result")];
  await card.getByLabel("剪成多長").selectOption("15");
  await style.selectOption("vlog");
  await expect(music.locator("option:checked")).toHaveText("照風格選：悠閒的午後");
  await expectNoHorizontalOverflow(page);
  await card.getByRole("button", { name: "開始剪" }).click();
  await expect(result).toContainText("配樂是「悠閒的午後」。", { timeout: 90_000 });
  await expect(page.getByText("/ 00:15:00", { exact: true })).toBeVisible();
  await expect(songClips(page)).toHaveAttribute("aria-label", "片段：配樂：悠閒的午後");

  // 換了風格，配樂跟著換；整個換掉，不會兩首疊在一起。
  await style.selectOption("cinema");
  await expect(music.locator("option:checked")).toHaveText("照風格選：交響樂終章");
  await card.getByRole("button", { name: "換一版（第 2 版）" }).click();
  await expect(result).toContainText("配樂是「交響樂終章」。", { timeout: 60_000 });
  await expect(songClips(page)).toHaveCount(1);

  // 用說的換一首：短影音不重剪，選單記得是自己換的。
  const orders = page.getByTestId("edit-orders");
  await orders.locator("summary").first().click();
  await orders.getByLabel("想怎麼改").fill("音樂換成輕快的，小聲一點");
  await expect(orders.getByRole("list", { name: "會做這些事" }).getByRole("listitem")).toHaveText(["背景音樂：放一首內建的（輕快）", "背景音樂小聲一點"]);
  await orders.getByRole("button", { name: "照做（2 件，可復原）" }).click();
  await expect(orders.getByTestId("edit-orders-done")).toContainText("配樂換成「快樂冒險」（輕快）", { timeout: 20_000 });
  await expect(songClips(page)).toHaveAttribute("aria-label", "片段：配樂：快樂冒險");
  await expect(music.locator("option:checked")).toHaveText(/^輕快：快樂冒險/);

  // 沒下載過的抓不到：不會交出一支沒有音樂的，也說怎麼辦。
  await page.route("**/music/techno-drive.mp3", (route) => route.abort("internetdisconnected"));
  await music.selectOption("techno-drive");
  await card.getByRole("button", { name: "換一版（第 3 版）" }).click();
  await expect(page.getByText(/不想等的話，把「配樂」改成「不要音樂」。/)).toBeVisible({ timeout: 60_000 });
  await expect(songClips(page)).toHaveAttribute("aria-label", "片段：配樂：快樂冒險");
  errors.length = 0;

  await music.selectOption({ label: "不要音樂" });
  await card.getByRole("button", { name: "換一版（第 3 版）" }).click();
  await expect(result).toContainText("第 3 版剪好了", { timeout: 60_000 });
  await expect(result).not.toContainText("配樂是");
  await expect(songClips(page)).toHaveCount(0);
  await expect(music.locator("option:checked")).toHaveText("不要音樂");
});

import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openSoundTool, seekSeconds } from "./helpers";
import { areaColor, averageColor, band, copyFiles, downloadVideo, exportVideo, makeMusic, makePhoto, probe, samples, test, tone } from "./media";

function inRange(value: number, min: number, max: number) {
  return value >= min && value <= max;
}

/** 用一支影片建立專案：建好會在時間軸，下面就是加影片、照片的工具。 */
async function startWith(page: Page, video: string) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([video]);
  await expect(clipButtons(page)).toHaveCount(1);
  return page.getByTestId("add-media");
}

test("加入照片和影片：照選的順序接在最後面、每次一筆可以復原；預覽顯示照片；輸出時照片整段同一張、不變形；重新整理後不用重選", async ({ page, media }) => {
  test.setTimeout(180_000);
  // 正方形照片放進橫式畫面：高度填滿、左右空出來的放模糊的同一張，不能被拉寬變形。
  const photo = makePhoto(media.dir, "photo.jpg", "yellow", 300, 300);
  const panel = await startWith(page, media.red);
  await panel.getByLabel("每張照片顯示").selectOption("2");
  await panel.getByTestId("add-photo-input").setInputFiles([photo]);
  await expect(page.getByText("已加入 1 張照片，接在最後面。")).toBeVisible();
  await panel.getByTestId("add-video-input").setInputFiles([media.blue]);
  await expect(page.getByText("已加入 1 支影片，接在最後面。")).toBeVisible();
  await expect(clipButtons(page)).toHaveCount(3);
  await expect(page.getByRole("button", { name: "片段：photo.jpg" })).toContainText("🖼");
  await expect(page.getByText("/ 00:08:00")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // 每次加入各是一筆：復原只拿掉最後加的影片，照片還在。
  await page.getByRole("button", { name: "復原：加入影片" }).click();
  await expect(clipButtons(page)).toHaveCount(2);
  await expect(page.getByText("/ 00:05:00")).toBeVisible();
  await page.getByRole("button", { name: "重做：加入影片" }).click();
  await expect(clipButtons(page)).toHaveCount(3);

  // 停在照片那段（3～5 秒）：預覽換成照片；回到影片那段換回影片。
  await seekSeconds(page, 4);
  await expect(page.getByTestId("preview-photo")).toBeVisible();
  await expect(page.getByTestId("preview-photo")).toHaveAttribute("src", /^blob:/);
  await page.getByRole("button", { name: "往後 1 秒" }).click();
  await expect(page.getByTestId("preview-photo")).toHaveCount(0);

  // 輸出：0～3 秒紅、3～5 秒照片（黃、左右是暗一點的黃、靜音）、5～8 秒藍。
  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const info = probe(file);
  expect(inRange(info.duration, 7.95, 8.1), `長度 8 秒（實際 ${info.duration}）`).toBe(true);
  const { width = 0, height = 0 } = info.streams.find((stream) => stream.codec_type === "video") ?? {};
  const middle = Math.round(height / 2 - 60);
  const center = areaColor(file, 4, { x: Math.round(width / 2 - 60), y: middle, width: 120, height: 120 });
  expect(center[0] > 180 && center[1] > 180 && center[2] < 80, `第 4 秒中間是照片的黃色（實際 ${center}）`).toBe(true);
  // 左右是模糊、暗一點的同一張：純色照片模糊後還是同一個顏色，剩四分之三亮；拉寬變形的話會和中間一樣亮。
  const side = areaColor(file, 4, { x: 8, y: middle, width: Math.round(width * 0.15), height: 120 });
  for (const channel of [0, 1]) expect(side[channel]! / center[channel]!, `第 4 秒左邊是暗一點的黃色（實際 ${side}、中間 ${center}）`).toBeCloseTo(0.75, 1);
  expect(side[2], `第 4 秒左邊沒有別的顏色（實際 ${side}）`).toBeLessThan(60);
  const [r1, g1, b1] = averageColor(file, 1.5);
  expect(r1 > 180 && g1 < 60 && b1 < 60, `第 1.5 秒是紅色（實際 ${[r1, g1, b1]}）`).toBe(true);
  const [r2, g2, b2] = averageColor(file, 6.5);
  expect(b2 > 180 && r2 < 60 && g2 < 60, `第 6.5 秒是藍色（實際 ${[r2, g2, b2]}）`).toBe(true);
  expect(tone(file, 3.2, 4.8).rms, "照片那段沒有聲音").toBeLessThan(0.003);
  expect(inRange(tone(file, 0.3, 2.7).frequency, 435, 445), "0～3 秒是紅色那支的 440Hz").toBe(true);
  expect(inRange(tone(file, 5.3, 7.7).frequency, 875, 885), "5～8 秒是藍色那支的 880Hz").toBe(true);

  // 專案檔：照片是 Editkin 的 image 素材（長度 5 秒、記著尺寸），片段照順序接好。
  const projectDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "儲存專案檔" }).click();
  const saved = JSON.parse(await readFile(await (await projectDownload).path(), "utf8")) as {
    assets: Array<{ name: string; kind: string; duration: number; width?: number; height?: number }>;
    tracks: Array<{ id: string; clips: Array<{ timelineStart: number; sourceStart: number; duration: number }> }>;
  };
  expect(saved.assets.map((asset) => [asset.name, asset.kind])).toEqual([["red.mp4", "video"], ["photo.jpg", "image"], ["blue.mov", "video"]]);
  expect(saved.assets[1]).toMatchObject({ duration: 5, width: 300, height: 300 });
  const main = saved.tracks.find((track) => track.id === "video-main")!;
  expect(main.clips.map((clip) => [clip.timelineStart, clip.sourceStart, clip.duration])).toEqual([[0, 0, 3], [3, 0, 2], [5, 0, 3]]);

  // 加進來的照片和影片也存了一份在手機：重新整理後打開專案不用重選。
  await expect.poll(() => copyFiles(page), { timeout: 15_000 }).toHaveLength(3);
  await page.reload();
  await page.getByRole("listitem").filter({ hasText: "手機剪輯" }).getByRole("button", { name: /^手機剪輯/ }).click();
  await expect(clipButtons(page)).toHaveCount(3);
  await nav(page, "專案").click();
  await expect(page.getByTestId("media-notice")).toContainText("3 個影片或照片都已連結");
});

test("背景音樂：放到影片結尾為止、照選的音量；預覽時跟著播放頭播；輸出時混進去，頭尾淡入淡出、有人講話時自動調小（和電腦版 Editkin 一樣）", async ({ page, media }) => {
  test.setTimeout(150_000);
  const photo = makePhoto(media.dir, "still.png", "white", 640, 360);
  const music = makeMusic(media.dir, "music.m4a", 1000, 20);
  const panel = await startWith(page, media.red);
  // 照片那段（3～6 秒）沒有聲音：輸出時只聽得到音樂，量得出音高和音量。
  await panel.getByTestId("add-photo-input").setInputFiles([photo]);
  await expect(clipButtons(page)).toHaveCount(2);
  const tool = await openSoundTool(page, "add-music");
  await expect(tool.getByLabel("音樂音量")).toHaveValue("0.3");
  await tool.getByTestId("add-music-input").setInputFiles([music]);
  await expect(page.getByText("已加入背景音樂（0 秒起、放到 6 秒，音量 30%）。比影片長的部分切掉了。")).toBeVisible();
  await expect(page.getByRole("button", { name: "片段：music.m4a" })).toBeVisible();
  await expect(page.getByText("/ 00:06:00"), "音樂不會讓影片變長").toBeVisible();
  await expectNoHorizontalOverflow(page);

  // 同一個時間點已經有音樂：換掉，不疊成兩首。
  await tool.getByTestId("add-music-input").setInputFiles([music]);
  await expect(page.getByText("已把「music.m4a」換掉（0 秒起、放到 6 秒，音量 30%）。")).toBeVisible();
  await expect(clipButtons(page)).toHaveCount(3);

  // 預覽：從 3 秒（照片）開始播，音樂跳到同一個位置、音量照設定。
  await seekSeconds(page, 3);
  await page.getByRole("button", { name: "播放預覽" }).click();
  const audio = page.locator('[data-testid="preview-sound"][data-clip]');
  await expect(audio).toHaveAttribute("data-volume", "0.3");
  await expect.poll(() => audio.evaluate((element: HTMLAudioElement) => !element.paused && element.currentTime > 3)).toBe(true);
  await expect(page.getByTestId("preview-photo")).toBeVisible();
  await page.getByRole("button", { name: "暫停預覽" }).click();
  await expect.poll(() => page.getByTestId("preview-sound").evaluateAll((list) => list.every((element) => (element as HTMLAudioElement).paused))).toBe(true);

  // 原音：不拉平，音樂的音量才量得準（淡入淡出與講話時調小，三種聲音處理都一樣會做）。
  await exportVideo(page, "720p", { sound: "original" });
  const file = await downloadVideo(page);
  const info = probe(file);
  expect(inRange(info.duration, 5.95, 6.1), `長度還是 6 秒（實際 ${info.duration}）`).toBe(true);
  // 照片那段沒人講話、還沒開始淡出（音樂 6 秒，最後 1.2 秒淡出）：測試音是 1/8 滿刻度（RMS 約 0.088），音量 30% 約 0.026。
  const only = tone(file, 3.5, 4.6);
  expect(inRange(only.frequency, 990, 1010), `照片那段聽得到音樂的 1000Hz（實際 ${only.frequency.toFixed(1)}）`).toBe(true);
  const data = samples(file);
  const musicLevel = band(data, 3.5, 4.6, 1000);
  expect(inRange(musicLevel, 0.02, 0.033), `音樂是 30% 的音量（RMS ${musicLevel.toFixed(4)}）`).toBe(true);
  // 紅色那支在講話（440Hz）的時候，音樂被調小（Editkin 的閃避：這個音量約小 12 dB），講話本身不受影響。
  const ducked = band(data, 0.8, 2.6, 1000) / musicLevel;
  expect(ducked, `有人講話時音樂變小（剩 ${(ducked * 100).toFixed(0)}%）`).toBeLessThan(0.5);
  const speech = band(data, 0.8, 2.6, 440);
  expect(inRange(speech, 0.07, 0.1), `講話的音量照原本（RMS ${speech.toFixed(4)}）`).toBe(true);
  // 頭尾淡入淡出：一開始（同樣被調小的情況下）比 1 秒左右小很多；結尾最後 0.2 秒幾乎聽不到。
  const fadeIn = band(data, 0.05, 0.25, 1000) / band(data, 0.8, 1, 1000);
  expect(fadeIn, `音樂從小聲開始（${(fadeIn * 100).toFixed(0)}%）`).toBeLessThan(0.4);
  const fadeOut = band(data, 5.75, 5.95, 1000) / musicLevel;
  expect(fadeOut, `音樂在結尾淡出（剩 ${(fadeOut * 100).toFixed(0)}%）`).toBeLessThan(0.3);

  // 專案檔記著這首是背景音樂（Editkin 的 role），電腦版 Editkin 輸出時也會同樣淡入淡出、閃避。
  const projectDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "儲存專案檔" }).click();
  const saved = JSON.parse(await readFile(await (await projectDownload).path(), "utf8")) as { assets: Array<{ name: string; role?: string }> };
  // 換掉的那首還留在素材清單（和刪除片段一樣）：復原時才找得回來。
  expect(saved.assets.map((asset) => [asset.name, asset.role ?? null])).toEqual([["red.mp4", null], ["still.png", null], ["music.m4a", "background-music"], ["music.m4a", "background-music"]]);
});

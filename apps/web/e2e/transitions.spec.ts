import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow } from "./helpers";
import { cropRgb, downloadVideo, exportVideo, makeVideo, probe, test, type Area } from "./media";

/** 一個區域的平均顏色。 */
function areaColor(file: string, seconds: number, area: Area): [number, number, number] {
  const raw = cropRgb(file, seconds, area);
  let [red, green, blue] = [0, 0, 0];
  for (let index = 0; index + 2 < raw.length; index += 3) {
    red += raw[index]!;
    green += raw[index + 1]!;
    blue += raw[index + 2]!;
  }
  const pixels = Math.max(1, raw.length / 3);
  return [Math.round(red / pixels), Math.round(green / pixels), Math.round(blue / pixels)];
}

function within(value: number, min: number, max: number): boolean {
  return value >= min && value <= max;
}

/** 播放頭先回到 0（用剪接點按鈕，不受點片段時自動捲動影響），再往後跳 points 個剪接點、再移 frames 格。 */
async function goTo(page: Page, points: number, frames: number, timecode: string) {
  const back = page.getByRole("button", { name: "上一個剪接點" });
  for (let index = 0; index < 8 && (await page.getByTestId("timecode").textContent()) !== "00:00:00"; index += 1) await back.click();
  await expect(page.getByTestId("timecode")).toHaveText("00:00:00");
  for (let index = 0; index < points; index += 1) await page.getByRole("button", { name: "下一個剪接點" }).click();
  // 用 aria-label 找時間軸的按鈕：片段面板也有「往前 1 格」，那顆是移動片段。
  const step = page.getByLabel(frames < 0 ? "往前 1 格" : "往後 1 格", { exact: true });
  for (let index = 0; index < Math.abs(frames); index += 1) await step.click();
  await expect(page.getByTestId("timecode")).toHaveText(timecode);
}

/** 選第 index 段，設定它和下一段之間的轉場（先選長度再選樣式，一次改兩邊）。 */
async function setTransition(page: Page, index: number, preset: string, seconds: string, label: string) {
  await clipButtons(page).nth(index).click();
  const picker = page.getByTestId("transition-picker");
  await picker.getByLabel("轉場長度").selectOption(seconds);
  await picker.getByLabel("轉場樣式").selectOption(preset);
  await expect(page.getByRole("button", { name: `復原：轉場：${label}` })).toBeVisible();
}

test("轉場：淡出淡入、甩鏡、閃白在預覽與輸出都照 Editkin 的公式；最後一段不能加；復原一次拿掉兩邊", async ({ page, media }) => {
  test.setTimeout(240_000);
  // 紅、藍、紅、藍各 3 秒：接點在 3、6、9 秒，純色讓每一格該有的亮度、位置可以算出來。
  const red2 = makeVideo(media.dir, "red-2.mp4", { color: "red", tone: 440, seconds: 3 });
  const blue2 = makeVideo(media.dir, "blue-2.mov", { color: "blue", tone: 880, seconds: 3 });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue, red2, blue2]);
  await expect(clipButtons(page)).toHaveCount(4);

  // 最後一段後面沒有片段：不能加，講清楚原因。
  await clipButtons(page).nth(3).click();
  await expect(page.getByTestId("transition-picker")).toContainText("它是最後一段");
  await expect(page.getByLabel("轉場樣式")).toHaveCount(0);

  await setTransition(page, 0, "luma_fade", "0.5", "淡出淡入（經過黑畫面）");
  await setTransition(page, 1, "chromatic_whip_cut", "0.5", "甩鏡（畫面往右滑）");
  await setTransition(page, 2, "prism_flash_cut", "0.5", "閃白");
  // 第二段開頭顯示和前一段之間的轉場；時間軸總長不變。
  await clipButtons(page).nth(1).click();
  await expect(page.getByTestId("transition-picker")).toContainText("開頭和前一段之間有「淡出淡入（經過黑畫面）」轉場");
  await expect(page.getByTestId("transition-picker").getByLabel("轉場樣式")).toHaveValue("chromatic_whip_cut");
  await expect(page.getByText("/ 00:12:00")).toBeVisible();
  await expectNoHorizontalOverflow(page);

  // 預覽：2.8 秒是第一段淡出到 40%，3 秒（第二段第一格）全黑；8.8 秒閃白加亮 0.55×60%。
  const layer = page.getByTestId("preview-layer");
  await goTo(page, 1, -6, "00:02:24");
  await expect(layer).toHaveAttribute("data-alpha", "0.400");
  await goTo(page, 1, 0, "00:03:00");
  await expect(layer).toHaveAttribute("data-alpha", "0.000");
  await goTo(page, 3, -6, "00:08:24");
  await expect(layer).toHaveAttribute("data-flash", "0.330");
  await expect(layer).toHaveAttribute("data-alpha", "1.000");

  // 輸出：認得的轉場不列成「做不到的效果」。
  await exportVideo(page, "720p");
  await expect(page.getByText("效果不會出現")).toHaveCount(0);
  const file = await downloadVideo(page);
  const info = probe(file);
  expect(within(info.duration, 11.95, 12.1), `長度 12 秒（實際 ${info.duration}）`).toBe(true);
  const { width = 0, height = 0 } = info.streams.find((stream) => stream.codec_type === "video") ?? {};
  const band = (from: number, to: number): Area => ({ x: Math.round(width * from), y: Math.round(height / 2 - 40), width: Math.round(width * (to - from)), height: 80 });
  const full = band(0.05, 0.95);

  // 淡出淡入（0.5 秒）：2 秒全紅；2.8 秒紅色剩 40%；3 秒全黑；3.2 秒藍色 40%；4 秒全藍。
  // 容許前後差一格（ffmpeg 取格的邊界）：一格差 1/15 的亮度，約 17。
  const [r20] = areaColor(file, 2, full);
  expect(r20, `2 秒全紅（實際 ${r20}）`).toBeGreaterThan(220);
  const fadeOut = areaColor(file, 2.8, full);
  expect(within(fadeOut[0], 78, 126) && fadeOut[1] < 20, `2.8 秒紅色約 102（實際 ${fadeOut}）`).toBe(true);
  const cut = areaColor(file, 3, full);
  expect(Math.max(...cut), `3 秒接點全黑（實際 ${cut}）`).toBeLessThan(30);
  const fadeIn = areaColor(file, 3.2, full);
  expect(within(fadeIn[2], 78, 126) && fadeIn[0] < 20, `3.2 秒藍色約 102（實際 ${fadeIn}）`).toBe(true);
  const [, , b40] = areaColor(file, 4, full);
  expect(b40, `4 秒全藍（實際 ${b40}）`).toBeGreaterThan(220);

  // 甩鏡：5.8 秒藍色往右滑出 60%（左邊黑、右邊藍）；6.2 秒紅色從左邊滑進來、還差 60%（左邊紅、右邊黑）。
  const leaving = { left: areaColor(file, 5.8, band(0.05, 0.45)), right: areaColor(file, 5.8, band(0.72, 0.95)) };
  expect(Math.max(...leaving.left) < 30 && leaving.right[2] > 200, `5.8 秒左黑右藍（實際 ${JSON.stringify(leaving)}）`).toBe(true);
  const entering = { left: areaColor(file, 6.2, band(0.05, 0.28)), right: areaColor(file, 6.2, band(0.55, 0.95)) };
  expect(entering.left[0] > 200 && Math.max(...entering.right) < 30, `6.2 秒左紅右黑（實際 ${JSON.stringify(entering)}）`).toBe(true);

  // 閃白：加亮是加上去的（紅色的綠、藍也跟著變亮）。8.8 秒 0.55×60%≈84；9 秒（藍的第一格）0.55≈140。
  const flashOut = areaColor(file, 8.8, full);
  expect(flashOut[0] > 230 && within(flashOut[1], 60, 112), `8.8 秒紅色加亮約 84（實際 ${flashOut}）`).toBe(true);
  const flashIn = areaColor(file, 9, full);
  expect(flashIn[2] > 230 && within(flashIn[1], 112, 165), `9 秒藍色加亮約 140（實際 ${flashIn}）`).toBe(true);
  const [r110, g110, b110] = areaColor(file, 11, full);
  expect(b110 > 220 && r110 < 30 && g110 < 30, `11 秒回到純藍（實際 ${[r110, g110, b110]}）`).toBe(true);

  // 復原：一次拿掉兩邊（第三段的離場、第四段的入場）；重做又回來。
  await page.getByRole("navigation", { name: "分頁" }).getByRole("button", { name: "時間軸", exact: true }).click();
  await page.getByRole("button", { name: "復原：轉場：閃白" }).click();
  await clipButtons(page).nth(2).click();
  await expect(page.getByTestId("transition-picker").getByLabel("轉場樣式")).toHaveValue("");
  await clipButtons(page).nth(3).click();
  await expect(page.getByTestId("transition-picker")).not.toContainText("開頭和前一段之間");
  await page.getByRole("button", { name: "重做：轉場：閃白" }).click();
  await expect(page.getByTestId("transition-picker")).toContainText("開頭和前一段之間有「閃白」轉場");

  // 改成「無」：兩邊一起拿掉。
  await clipButtons(page).nth(2).click();
  await page.getByTestId("transition-picker").getByLabel("轉場樣式").selectOption("");
  await expect(page.getByRole("button", { name: "復原：移除轉場" })).toBeVisible();
});

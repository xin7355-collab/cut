import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, openTool, selectClip } from "./helpers";
import { areaColor, downloadVideo, exportVideo, makeVideo, probe, test, type Area } from "./media";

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
  await selectClip(page, index);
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
  await selectClip(page, 3);
  await openTool(page, "轉場");
  await expect(page.getByTestId("transition-picker")).toContainText("它是最後一段");
  await expect(page.getByLabel("轉場樣式")).toHaveCount(0);

  await setTransition(page, 0, "luma_fade", "0.5", "淡出淡入（經過黑畫面）");
  await setTransition(page, 1, "chromatic_whip_cut", "0.5", "甩鏡（畫面往右滑）");
  await setTransition(page, 2, "prism_flash_cut", "0.5", "閃白");
  // 第二段開頭顯示和前一段之間的轉場；時間軸總長不變。
  await selectClip(page, 1);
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
  await selectClip(page, 2);
  await expect(page.getByTestId("transition-picker").getByLabel("轉場樣式")).toHaveValue("");
  await selectClip(page, 3);
  await expect(page.getByTestId("transition-picker")).not.toContainText("開頭和前一段之間");
  await page.getByRole("button", { name: "重做：轉場：閃白" }).click();
  await expect(page.getByTestId("transition-picker")).toContainText("開頭和前一段之間有「閃白」轉場");

  // 改成「無」：兩邊一起拿掉。
  await selectClip(page, 2);
  await page.getByTestId("transition-picker").getByLabel("轉場樣式").selectOption("");
  await expect(page.getByRole("button", { name: "復原：移除轉場" })).toBeVisible();
});

/** 畫布預覽上某個位置（寬高的比例 0～1）的顏色。 */
async function stageColor(page: Page, x: number, y: number): Promise<[number, number, number]> {
  return page.getByTestId("preview-stage").evaluate((element, [left, top]) => {
    const canvas = element as HTMLCanvasElement;
    const [red, green, blue] = canvas.getContext("2d")!.getImageData(Math.floor(canvas.width * left!), Math.floor(canvas.height * top!), 1, 1).data;
    return [red!, green!, blue!] as [number, number, number];
  }, [x, y]);
}

const isRed = ([red, green, blue]: readonly number[]) => red! > 200 && green! < 40 && blue! < 40;
const isBlue = ([red, green, blue]: readonly number[]) => blue! > 200 && green! < 40 && red! < 40;
const isMix = ([red, green, blue]: readonly number[]) => within(red!, 90, 165) && within(blue!, 90, 165) && green! < 40;

test("轉場：推、擦除、溶解、圓形、拉遠會把前後兩段合在一起；預覽和輸出一樣；一次套到所有接點", async ({ page, media }) => {
  test.setTimeout(240_000);
  // 紅、藍交替，各 1 秒：接點在 1、2、3、4、5 秒。
  const clips = Array.from({ length: 6 }, (_, index) => makeVideo(media.dir, `held-${index}.mp4`, { color: index % 2 ? "blue" : "red", tone: 440, seconds: 1 }));
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(clips);
  await expect(clipButtons(page)).toHaveCount(6);
  await selectClip(page, 0);
  await openTool(page, "轉場");
  await expect(page.getByTestId("preview-stage"), "沒有轉場時直接顯示影片").toHaveCount(0);

  // 先選一種，一次套到五個接點；再各自改掉四個。
  await setTransition(page, 0, "cut.push_left", "0.5", "往左推");
  await page.getByTestId("transition-picker").getByRole("button", { name: "把這個轉場套到所有接點（5 個）" }).click();
  await expect(page.getByText("已套用到 5 個接點。")).toBeVisible();
  await selectClip(page, 4);
  await expect(page.getByTestId("transition-picker").getByLabel("轉場樣式")).toHaveValue("cut.push_left");
  await setTransition(page, 1, "cut.wipe_down", "0.5", "往下擦除");
  await setTransition(page, 2, "cut.dissolve", "0.5", "交叉溶解");
  await setTransition(page, 3, "cut.circle", "0.5", "圓形展開");
  await setTransition(page, 4, "cut.zoom_out", "0.5", "拉遠");
  await expect(page.getByTestId("transition-picker")).toContainText("這是掌鏡自己的樣式");
  await expectNoHorizontalOverflow(page);

  // 0.5 秒的轉場，接點之後第 8 格剛好走到一半：左右（上下）各一半、溶解各半、圓形在中間。
  // 停在轉場中間時，前一段的最後一格要另外從影片解出來。
  await expect(page.getByTestId("preview-stage")).toBeVisible();
  const settled = async (points: number, timecode: string, check: () => Promise<boolean>, message: string) => {
    await goTo(page, points, 7, timecode);
    await expect.poll(check, { message }).toBe(true);
  };
  await settled(1, "00:01:07", async () => isRed(await stageColor(page, 0.25, 0.5)) && isBlue(await stageColor(page, 0.75, 0.5)), "往左推：左邊還是紅的、右邊是推進來的藍");
  await settled(2, "00:02:07", async () => isRed(await stageColor(page, 0.5, 0.25)) && isBlue(await stageColor(page, 0.5, 0.75)), "往下擦除：上半是新的紅、下半還是藍");
  await settled(3, "00:03:07", async () => isMix(await stageColor(page, 0.5, 0.5)), "溶解：各一半");
  await settled(4, "00:04:07", async () => isRed(await stageColor(page, 0.5, 0.5)) && isBlue(await stageColor(page, 0.03, 0.05)), "圓形：中間是新的紅、角落還是藍");
  await settled(5, "00:05:07", async () => isMix(await stageColor(page, 0.5, 0.5)) && isBlue(await stageColor(page, 0.03, 0.5)), "拉遠：舊的縮小變淡、旁邊露出新的");

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const at = (time: number, x: number, y: number) => areaColor(file, time, { x: Math.round(1280 * x) - 10, y: Math.round(720 * y) - 10, width: 20, height: 20 });
  // 取那一格的正中間（第 7 格 = 接點後 7/30 秒開始）。
  const half = 7.5 / 30;
  expect(isRed(at(1 + half, 0.25, 0.5)) && isBlue(at(1 + half, 0.75, 0.5)), `輸出：往左推 ${at(1 + half, 0.25, 0.5)}／${at(1 + half, 0.75, 0.5)}`).toBe(true);
  expect(isRed(at(2 + half, 0.5, 0.25)) && isBlue(at(2 + half, 0.5, 0.75)), `輸出：往下擦除 ${at(2 + half, 0.5, 0.25)}／${at(2 + half, 0.5, 0.75)}`).toBe(true);
  expect(isMix(at(3 + half, 0.5, 0.5)), `輸出：溶解 ${at(3 + half, 0.5, 0.5)}`).toBe(true);
  expect(isRed(at(4 + half, 0.5, 0.5)) && isBlue(at(4 + half, 0.03, 0.05)), `輸出：圓形 ${at(4 + half, 0.5, 0.5)}／${at(4 + half, 0.03, 0.05)}`).toBe(true);
  expect(isMix(at(5 + half, 0.5, 0.5)) && isBlue(at(5 + half, 0.03, 0.5)), `輸出：拉遠 ${at(5 + half, 0.5, 0.5)}／${at(5 + half, 0.03, 0.5)}`).toBe(true);
  // 轉場以外照樣是原本的畫面，總長不變。
  expect(isRed(at(0.8, 0.5, 0.5)) && isBlue(at(1.8, 0.5, 0.5)) && isRed(at(2.8, 0.5, 0.5))).toBe(true);
  expect(within(probe(file).duration, 5.95, 6.1)).toBe(true);
});

test("轉場：模糊會把邊緣暈開、故障感把顏色拉開，接點以外不變", async ({ page, media }) => {
  test.setTimeout(180_000);
  // 左半紅、右半藍：邊緣在正中間，看得出有沒有暈開、錯位。
  const half = (name: string) => makeVideo(media.dir, name, { color: "red", tone: 440, seconds: 1, draw: "drawbox=x=iw/2:y=0:w=iw/2:h=ih:color=blue:t=fill" });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([half("edge-1.mp4"), half("edge-2.mp4"), half("edge-3.mp4")]);
  await expect(clipButtons(page)).toHaveCount(3);
  await selectClip(page, 0);
  await openTool(page, "轉場");
  await setTransition(page, 0, "cut.blur", "0.5", "模糊");
  await setTransition(page, 1, "cut.glitch", "0.5", "故障感");

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const strip = (time: number, x: number, width: number) => areaColor(file, time, { x, y: 300, width, height: 120 });
  // 平常：邊緣左邊 15 像素是純紅。
  expect(isRed(strip(0.3, 620, 10)), `模糊之前（實際 ${strip(0.3, 620, 10)}）`).toBe(true);
  // 接點：最糊的時候標準差約 27 像素，離邊緣 15 像素的地方混進約 27%（69）的藍；很遠的地方還是紅的。
  const near = strip(1.01, 620, 10);
  expect(within(near[2], 40, 100) && within(near[0], 150, 220), `接點模糊（實際 ${near}）`).toBe(true);
  expect(isRed(strip(1.01, 200, 10)), "離邊緣很遠的地方顏色不變").toBe(true);
  expect(isRed(strip(1.7, 620, 10)), "模糊之後恢復").toBe(true);
  // 故障感：橫帶左右錯開、紅藍拉開。整條邊緣附近的顏色和平常不一樣，但不是整個畫面都變。
  const torn = areaColor(file, 2.01, { x: 560, y: 0, width: 80, height: 720 });
  const calm = areaColor(file, 1.7, { x: 560, y: 0, width: 80, height: 720 });
  expect(Math.abs(torn[0] - calm[0]) + Math.abs(torn[2] - calm[2]), `接點故障感（實際 ${torn}，平常 ${calm}）`).toBeGreaterThan(25);
  expect(isRed(areaColor(file, 2.7, { x: 560, y: 0, width: 60, height: 720 })), "故障感之後恢復").toBe(true);
});

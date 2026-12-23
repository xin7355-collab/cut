import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, fixture, nav, openProjectTool, openTool, seekSeconds } from "./helpers";
import { areaColor, downloadVideo, exportVideo, makeVideo, probe, test, type Area } from "./media";

type Rgb = [number, number, number];

const RED: Rgb = [255, 0, 0];
const BLUE: Rgb = [0, 0, 255];
const BLACK: Rgb = [0, 0, 0];
/** 左半紅、右半藍：轉 90° 後紅色在上、藍色在下（順時針），裁切後看得出留下哪一塊。 */
const SPLIT = "drawbox=x=iw/2:y=0:w=iw/2:h=ih:color=blue:t=fill";

const distance = (a: Rgb, b: Rgb) => Math.max(...a.map((value, index) => Math.abs(value - b[index]!)));

/** 畫面上相對位置（0～1）圍出的一塊。 */
const region = (width: number, height: number, [x0, y0, x1, y1]: readonly [number, number, number, number]): Area => ({
  x: Math.round(width * x0), y: Math.round(height * y0), width: Math.round(width * (x1 - x0)), height: Math.round(height * (y1 - y0)),
});

function expectColor(actual: Rgb, expected: Rgb, tolerance: number, what: string) {
  expect(distance(actual, expected), `${what}（實際 ${actual}、應為 ${expected}）`).toBeLessThanOrEqual(tolerance);
}

/** 預覽框（裁掉超出部分的那一層）的截圖：CSS 的旋轉、縮放真的畫出來是什麼樣子。 */
async function previewShot(page: Page, dir: string, name: string): Promise<{ file: string; width: number; height: number }> {
  const file = join(dir, name);
  await page.getByTestId("preview-layer").locator("..").screenshot({ path: file });
  const { width = 0, height = 0 } = probe(file).streams[0] ?? {};
  return { file, width, height };
}

test("畫面比例：橫的影片改直式、全部填滿、轉 90°、往下移又半透明；預覽與輸出一樣，換比例時填滿的照新比例重算", async ({ page, media }) => {
  test.setTimeout(240_000);
  const videos = [440, 550, 660].map((tone, index) => makeVideo(media.dir, `split-${index}.mp4`, { color: "red", tone, seconds: 3, draw: SPLIT }));
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(videos);
  await expect(clipButtons(page)).toHaveCount(3);
  const layer = page.getByTestId("preview-layer");
  const frame = layer.locator("..");

  // 第一支是橫的：畫布是 16:9。改成 9:16 直式：預覽框跟著變直，片段還是完整顯示（上下黑邊）。
  await openProjectTool(page, "整支");
  const canvas = page.getByTestId("canvas-picker");
  await expect(canvas.locator("summary")).toContainText("16:9 橫式");
  await canvas.locator("summary").click();
  await canvas.getByLabel("畫面比例", { exact: true }).selectOption("9:16");
  await expect(page.getByRole("button", { name: "復原：畫面比例：9:16 直式" })).toBeVisible();
  await expect(canvas.locator("summary")).toContainText("9:16 直式");
  const box = (await frame.boundingBox())!;
  expect(Math.abs(box.width / box.height - 9 / 16), `預覽框是直的（${box.width}×${box.height}）`).toBeLessThan(0.02);
  await expect(canvas.getByLabel("所有片段怎麼擺")).toHaveValue("fit");
  await expectNoHorizontalOverflow(page);

  // 全部填滿：橫的畫面放大到蓋滿直的畫布（約 3.16 倍）。
  await canvas.getByLabel("所有片段怎麼擺").selectOption("fill");
  await expect(page.getByRole("button", { name: "復原：擺法：填滿畫面" })).toBeVisible();
  await expect(layer).toHaveAttribute("style", /scale\(3\.1605\)/);

  // 換成正方形：填滿的片段照新比例重算（還是填滿）；復原一次回到直式。
  await canvas.getByLabel("畫面比例", { exact: true }).selectOption("1:1");
  await expect(layer).toHaveAttribute("style", /scale\(1\.7778\)/);
  await expect(canvas.getByLabel("所有片段怎麼擺")).toHaveValue("fill");
  await page.getByRole("button", { name: "復原：畫面比例：1:1 正方形" }).click();
  await expect(layer).toHaveAttribute("style", /scale\(3\.1605\)/);

  // 第一段轉 90°：照新角度重算大小（16:9 轉直剛好放滿 9:16，完整顯示就是填滿）。
  await clipButtons(page).nth(0).click();
  await openTool(page, "畫面");
  const picker = page.getByTestId("frame-picker");
  await expect(picker.getByLabel("這段的擺法")).toHaveValue("fill");
  await picker.getByRole("button", { name: "順時針轉 90 度" }).click();
  await expect(page.getByRole("button", { name: "復原：旋轉 90°" })).toBeVisible();
  await expect(layer).toHaveAttribute("style", /rotate\(90deg\) scale\(1\.7778\)/);
  await expect(picker.getByLabel("這段的擺法")).toHaveValue("fit");
  // 預覽真的畫出來：紅色（原本左邊）轉到上面、藍色到下面，四邊都沒有黑邊。
  await expect(async () => {
    const shot = await previewShot(page, media.dir, "preview-rotated.png");
    const at = (bounds: readonly [number, number, number, number]) => areaColor(shot.file, 0, region(shot.width, shot.height, bounds));
    expectColor(at([0.15, 0.08, 0.85, 0.42]), RED, 60, "預覽上半是紅色");
    expectColor(at([0.15, 0.58, 0.85, 0.92]), BLUE, 60, "預覽下半是藍色");
    expectColor(at([0.15, 0.01, 0.85, 0.04]), RED, 60, "預覽頂端沒有黑邊");
    expectColor(at([0.01, 0.15, 0.05, 0.42]), RED, 60, "預覽左邊沒有黑邊");
  }).toPass({ timeout: 10_000 });
  // 復原、重做：位置跟著回去。
  await page.getByRole("button", { name: "復原：旋轉 90°" }).click();
  await expect(layer).toHaveAttribute("style", /rotate\(0deg\) scale\(3\.1605\)/);
  await page.getByRole("button", { name: "重做：旋轉 90°" }).click();
  await expect(layer).toHaveAttribute("style", /rotate\(90deg\) scale\(1\.7778\)/);

  // 第三段往下移 1/4 畫面、不透明度 50%：擺法變成自訂，整體顯示「各段不同」。
  await seekSeconds(page, 7);
  await clipButtons(page).nth(2).click();
  await page.getByTestId("frame-adjust").locator("summary").click();
  await picker.getByLabel("上下位置").fill("25");
  await expect(page.getByRole("button", { name: "復原：位置：上下" })).toBeVisible();
  await picker.getByLabel("不透明度").fill("50");
  await expect(page.getByRole("button", { name: "復原：位置：不透明度" })).toBeVisible();
  await expect(picker.getByLabel("這段的擺法")).toHaveValue("custom");
  await expect(picker).toContainText("往下 25.0%");
  await expect(canvas.getByLabel("所有片段怎麼擺")).toHaveValue("mixed");
  await expect(layer).toHaveAttribute("style", /translate\(0%, 25%\)/);
  await expect(layer).toHaveAttribute("data-alpha", "0.500");
  await expectNoHorizontalOverflow(page);

  // 輸出 720p 直式（720×1280）：位置照 Editkin 的算法，不列成「做不到的效果」。
  await exportVideo(page, "720p");
  await expect(page.getByText("效果不會出現")).toHaveCount(0);
  const file = await downloadVideo(page);
  const stream = probe(file).streams.find((item) => item.codec_type === "video")!;
  expect([stream.width, stream.height]).toEqual([720, 1280]);
  const at = (seconds: number, bounds: readonly [number, number, number, number]) => areaColor(file, seconds, region(720, 1280, bounds));
  // 第一段（轉 90°）：紅色在上、藍色在下，頂端、左邊沒有黑邊。
  expectColor(at(1.5, [0.1, 0.08, 0.9, 0.42]), RED, 24, "第一段上半是紅色");
  expectColor(at(1.5, [0.1, 0.58, 0.9, 0.92]), BLUE, 24, "第一段下半是藍色");
  expectColor(at(1.5, [0.1, 0.004, 0.9, 0.02]), RED, 40, "第一段頂端沒有黑邊");
  expectColor(at(1.5, [0.004, 0.1, 0.03, 0.4]), RED, 40, "第一段左邊沒有黑邊");
  // 第二段（填滿）：裁掉左右，留下中間——左半紅、右半藍，上下都沒有黑邊。
  const left = at(4.5, [0.1, 0.1, 0.4, 0.9]);
  expectColor(left, RED, 24, "第二段左半是紅色");
  expectColor(at(4.5, [0.6, 0.1, 0.9, 0.9]), BLUE, 24, "第二段右半是藍色");
  expectColor(at(4.5, [0.1, 0.004, 0.4, 0.02]), RED, 40, "第二段頂端沒有黑邊");
  expectColor(at(4.5, [0.6, 0.98, 0.9, 0.996]), BLUE, 40, "第二段底部沒有黑邊");
  // 第三段：往下移了 1/4，上面露出黑底；半透明疊在黑底上，紅色剩一半亮度。
  expectColor(at(7.5, [0.1, 0.03, 0.9, 0.2]), BLACK, 12, "第三段往下移，上面是黑的");
  const faded = at(7.5, [0.1, 0.5, 0.4, 0.95]);
  expectColor(faded, [Math.round(left[0] / 2), 0, 0], 12, "第三段半透明：紅色剩一半");
});

test("電腦專案（沒連結影片）也能改畫面比例；有動畫的片段不能改位置，存出的專案檔是新的寬高與位置", async ({ page }) => {
  await page.goto("./");
  await page.getByTestId("file-input").setInputFiles({
    name: "進階.editkin.json",
    mimeType: "application/json",
    buffer: Buffer.from(await fixture("advanced.editkin.json")),
  });
  // 格式、欄位都認得，不用先看相容性說明：直接進時間軸（「開始剪輯」只會閃一下，不能拿來等）。
  await expect(page.getByTestId("timecode")).toBeVisible();

  await openProjectTool(page, "整支");
  const canvas = page.getByTestId("canvas-picker");
  await canvas.locator("summary").click();
  await canvas.getByLabel("畫面比例", { exact: true }).selectOption("9:16");
  await expect(page.getByRole("button", { name: "復原：畫面比例：9:16 直式" })).toBeVisible();
  // 全部填滿：有動畫的那段不改，講清楚幾段沒改、為什麼。
  await canvas.getByLabel("所有片段怎麼擺").selectOption("fill");
  await expect(page.getByText("已改 1 段；1 段鎖住了或有動畫，沒有改。")).toBeVisible();
  await expect(canvas.getByLabel("所有片段怎麼擺")).toHaveValue("mixed");

  await page.getByTestId("clip-clip-animated").click();
  await openTool(page, "畫面");
  const picker = page.getByTestId("frame-picker");
  await expect(picker.getByLabel("這段的擺法")).toBeDisabled();
  await expect(picker.getByRole("button", { name: "順時針轉 90 度" })).toBeDisabled();
  await expect(picker).toContainText("這段有動畫");

  await page.getByTestId("clip-clip-plain").click();
  await expect(picker.getByLabel("這段的擺法")).toHaveValue("fill");
  await page.getByTestId("frame-adjust").locator("summary").click();
  await expect(picker).toContainText("×3.16");
  await expectNoHorizontalOverflow(page);

  // 存出：電腦版打開是 1080×1920、這段放大 3.1605 倍（置中），有動畫的那段原封不動。
  await nav(page, "匯出（有修改還沒存出）").click();
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "儲存修改後的專案檔" }).click();
  const saved = JSON.parse(await readFile(await (await downloadPromise).path(), "utf8")) as {
    width: number;
    height: number;
    tracks: { clips: { id: string; transform: Record<string, number> }[] }[];
  };
  expect([saved.width, saved.height]).toEqual([1080, 1920]);
  const clips = new Map(saved.tracks.flatMap((track) => track.clips).map((clip) => [clip.id, clip.transform]));
  expect(clips.get("clip-plain")).toEqual({ x: 0, y: 0, scale: 3.1605, rotation: 0, opacity: 1 });
  expect(clips.get("clip-animated")).toEqual({ x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 });
});

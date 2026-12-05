import type { Page } from "@playwright/test";
import { NEUTRAL_COLOR, type ColorValues } from "@cut/editor-core";
import { createGrade, filterPatch, FILTER_PRESETS } from "../src/media/color";
import { clipButtons, expect, expectNoHorizontalOverflow, seekSeconds } from "./helpers";
import { cropRgb, downloadVideo, exportVideo, makePhoto, makeVideo, probe, test, type Area } from "./media";

type Rgb = [number, number, number];

const preset = (id: string) => FILTER_PRESETS.find((item) => item.id === id)!;
const gradeWith = (patch: Partial<ColorValues>): ColorValues => ({ ...NEUTRAL_COLOR, ...patch });
/** 手機的調色公式算出來的顏色（四捨五入到整數色階）。 */
const expected = (grade: ColorValues, [red, green, blue]: Rgb): Rgb => createGrade(grade)(red, green, blue).map(Math.round) as Rgb;
const distance = (a: Rgb, b: Rgb) => Math.max(...a.map((value, index) => Math.abs(value - b[index]!)));

/** 輸出影片某一秒、某個區域的平均顏色。 */
function areaColor(file: string, seconds: number, area: Area): Rgb {
  const raw = cropRgb(file, seconds, area);
  const sum: Rgb = [0, 0, 0];
  for (let index = 0; index + 2 < raw.length; index += 3) {
    sum[0] += raw[index]!;
    sum[1] += raw[index + 1]!;
    sum[2] += raw[index + 2]!;
  }
  const pixels = Math.max(1, raw.length / 3);
  return sum.map((value) => Math.round(value / pixels)) as Rgb;
}

/** 預覽：套了濾鏡的畫布中間那一點，和底下（已經透明的）影片或照片原本的顏色。純色素材，哪一點都一樣。 */
async function previewColors(page: Page): Promise<{ graded: Rgb; raw: Rgb }> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="preview-graded"]')!;
    const source = document.querySelector<HTMLImageElement>('[data-testid="preview-photo"]') ?? document.querySelector<HTMLVideoElement>('[data-testid="preview-video"]')!;
    const graded = canvas.getContext("2d")!.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data;
    const scratch = document.createElement("canvas");
    scratch.width = 8;
    scratch.height = 8;
    const context = scratch.getContext("2d")!;
    context.drawImage(source, 0, 0, 8, 8);
    const raw = context.getImageData(4, 4, 1, 1).data;
    return { graded: [graded[0]!, graded[1]!, graded[2]!], raw: [raw[0]!, raw[1]!, raw[2]!] };
  });
}

/** 預覽的顏色等於「影片原本的顏色套上手機的調色公式」（色彩表內插，差 3 階以內）。 */
async function expectPreviewGraded(page: Page, grade: ColorValues) {
  await expect(async () => {
    const { graded, raw } = await previewColors(page);
    expect(distance(graded, expected(grade, raw)), `預覽 ${graded}、原色 ${raw}、應為 ${expected(grade, raw)}`).toBeLessThanOrEqual(3);
  }).toPass({ timeout: 5_000 });
}

const centerOf = (width: number, height: number): Area => ({ x: Math.round(width * 0.4), y: Math.round(height * 0.4), width: Math.round(width * 0.2), height: Math.round(height * 0.2) });
/** 左邊黑邊裡的一塊（寬度的 2%～10%）：4:3 和正方形的內容都從更右邊才開始。 */
const leftBar = (width: number, height: number): Area => ({ x: Math.round(width * 0.02), y: Math.round(height * 0.3), width: Math.round(width * 0.08), height: Math.round(height * 0.4) });

async function exportedFile(page: Page): Promise<{ file: string; width: number; height: number }> {
  const file = await downloadVideo(page);
  const { width = 0, height = 0 } = probe(file).streams.find((stream) => stream.codec_type === "video") ?? {};
  return { file, width, height };
}

test("濾鏡：預覽與輸出照 Editkin 的調色公式；黑邊維持全黑；微調、套用到全部片段、復原", async ({ page, media }) => {
  test.setTimeout(240_000);
  // 同一個中間色（不是純色，濾鏡的每一步都看得出來）：第二段是 4:3、左右有黑邊；第三段不調色當對照。
  const tan = makeVideo(media.dir, "tan.mp4", { color: "0xB07850", tone: 440, seconds: 3 });
  const narrow = makeVideo(media.dir, "tan-4x3.mp4", { color: "0xB07850", tone: 550, seconds: 3, width: 480, height: 360 });
  const plain = makeVideo(media.dir, "tan-plain.mp4", { color: "0xB07850", tone: 660, seconds: 3 });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([tan, narrow, plain]);
  await expect(clipButtons(page)).toHaveCount(3);

  await clipButtons(page).nth(0).click();
  const picker = page.getByTestId("color-picker");
  const filter = picker.getByLabel("濾鏡", { exact: true });
  await expect(filter).toHaveValue("");
  await expect(page.getByTestId("preview-graded")).toBeHidden();

  // 暖色：預覽換成套了濾鏡的畫面（顯示晶片計算），顏色照公式。
  await filter.selectOption("warm");
  await expect(page.getByRole("button", { name: "復原：濾鏡：暖色" })).toBeVisible();
  const warm = gradeWith(filterPatch(preset("warm")));
  await expect(page.getByTestId("preview-graded")).toHaveAttribute("data-graded", "gpu");
  await expectPreviewGraded(page, warm);

  // 微調飽和度：濾鏡變成「自訂」，預覽跟著變。
  await page.getByTestId("color-adjust").locator("summary").click();
  await picker.getByLabel("飽和度").fill("1.6");
  await expect(page.getByRole("button", { name: "復原：調色：飽和度" })).toBeVisible();
  await expect(filter).toHaveValue("custom");
  const custom = { ...warm, saturation: 1.6 };
  await expectPreviewGraded(page, custom);
  await expectNoHorizontalOverflow(page);

  // 套用到全部片段：其他兩段一起改；復原一次全部拿掉。
  await picker.getByRole("button", { name: "把這段的濾鏡套用到全部片段" }).click();
  await expect(page.getByText("已套用到其他 2 段。")).toBeVisible();
  await clipButtons(page).nth(2).click();
  await expect(filter).toHaveValue("custom");
  await expect(picker.getByLabel("飽和度")).toHaveValue("1.6");
  await page.getByRole("button", { name: "復原：濾鏡套用到全部片段" }).click();
  await expect(filter).toHaveValue("");

  // 第二段（4:3）用復古（黑色拉高）：預覽的濾鏡只蓋在畫面內容上，左右黑邊不調色。
  await clipButtons(page).nth(1).click();
  // 播放頭原本在 0（第一段）：移到第二段中間，預覽才是這一段。
  await seekSeconds(page, 4);
  await filter.selectOption("vintage");
  await expect(page.getByRole("button", { name: "復原：濾鏡：復古" })).toBeVisible();
  const vintage = gradeWith(filterPatch(preset("vintage")));
  await expectPreviewGraded(page, vintage);
  const layerBox = (await page.getByTestId("preview-layer").boundingBox())!;
  const gradedBox = (await page.getByTestId("preview-graded").boundingBox())!;
  expect(Math.abs(gradedBox.width / layerBox.width - 0.75), `濾鏡畫面寬度是 4:3 內容（${gradedBox.width}／${layerBox.width}）`).toBeLessThan(0.02);

  // 輸出：認得的濾鏡不列成「做不到的效果」，也不用改用 CPU。
  await exportVideo(page, "720p");
  await expect(page.getByText("效果不會出現")).toHaveCount(0);
  await expect(page.getByText("改用 CPU 計算")).toHaveCount(0);
  const { file, width, height } = await exportedFile(page);
  const center = centerOf(width, height);
  // 第三段沒調色：經過同樣的解碼、編碼，當對照的原色。
  const original = areaColor(file, 7.5, center);
  const first = areaColor(file, 1.5, center);
  const second = areaColor(file, 4.5, center);
  // 容許 6 階：對照色本身也經過一次編碼（±2），再被對比、飽和度放大。
  expect(distance(first, expected(custom, original)), `第一段照公式（實際 ${first}、原色 ${original}、應為 ${expected(custom, original)}）`).toBeLessThanOrEqual(6);
  expect(distance(second, expected(vintage, original)), `第二段照公式（實際 ${second}、應為 ${expected(vintage, original)}）`).toBeLessThanOrEqual(6);
  // 4:3 的黑邊：內容從寬度的 1/8 開始。
  const bar = areaColor(file, 4.5, leftBar(width, height));
  expect(Math.max(...bar), `黑邊維持全黑（實際 ${bar}）`).toBeLessThan(6);
});

test("濾鏡：照片也能套（整段只算一次），預覽與輸出一樣，照片的黑邊維持全黑", async ({ page, media }) => {
  test.setTimeout(180_000);
  const tan = makeVideo(media.dir, "tan.mp4", { color: "0xB07850", tone: 440, seconds: 2 });
  // 正方形照片放進橫式畫面：左右有黑邊。第二張不調色當對照。
  const photos = [makePhoto(media.dir, "tan-a.jpg", "0xB07850", 300, 300), makePhoto(media.dir, "tan-b.jpg", "0xB07850", 300, 300)];
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([tan]);
  await expect(clipButtons(page)).toHaveCount(1);
  const panel = page.getByTestId("add-media");
  await panel.getByText("加入影片、照片、背景音樂").click();
  await panel.getByLabel("每張照片顯示").selectOption("2");
  await panel.getByTestId("add-photo-input").setInputFiles(photos);
  await expect(clipButtons(page)).toHaveCount(3);

  await page.getByRole("button", { name: "片段：tan-a.jpg" }).click();
  await seekSeconds(page, 3);
  await expect(page.getByTestId("preview-photo")).toBeVisible();
  await page.getByTestId("color-picker").getByLabel("濾鏡", { exact: true }).selectOption("cool");
  await expect(page.getByRole("button", { name: "復原：濾鏡：冷色" })).toBeVisible();
  const cool = gradeWith(filterPatch(preset("cool")));
  await expect(page.getByTestId("preview-graded")).toHaveAttribute("data-graded", "gpu");
  await expectPreviewGraded(page, cool);

  await exportVideo(page, "720p");
  const { file, width, height } = await exportedFile(page);
  const original = areaColor(file, 5, centerOf(width, height));
  const graded = areaColor(file, 3, centerOf(width, height));
  expect(distance(graded, expected(cool, original)), `冷色照公式（實際 ${graded}、原色 ${original}、應為 ${expected(cool, original)}）`).toBeLessThanOrEqual(6);
  const bar = areaColor(file, 3, leftBar(width, height));
  expect(Math.max(...bar), `照片的黑邊維持全黑（實際 ${bar}）`).toBeLessThan(6);
});

test("濾鏡：不能用顯示晶片時改用 CPU 計算，顏色一樣，輸出完成時說明", async ({ page, media }) => {
  test.setTimeout(180_000);
  // 模擬沒有 WebGL2 的瀏覽器（或被系統收回）：getContext("webgl2") 回傳 null。
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      if (type === "webgl2" || type === "webgl") return null;
      return (original as (this: HTMLCanvasElement, ...args: unknown[]) => RenderingContext | null).call(this, type, ...rest);
    } as typeof original;
  });
  const tan = makeVideo(media.dir, "tan.mp4", { color: "0xB07850", tone: 440, seconds: 2 });
  const plain = makeVideo(media.dir, "tan-plain.mp4", { color: "0xB07850", tone: 660, seconds: 2 });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([tan, plain]);
  await expect(clipButtons(page)).toHaveCount(2);
  await clipButtons(page).nth(0).click();
  await page.getByTestId("color-picker").getByLabel("濾鏡", { exact: true }).selectOption("mono");
  await expect(page.getByRole("button", { name: "復原：濾鏡：黑白" })).toBeVisible();
  const mono = gradeWith(filterPatch(preset("mono")));
  await expect(page.getByTestId("preview-graded")).toHaveAttribute("data-graded", "cpu");
  await expectPreviewGraded(page, mono);

  await exportVideo(page, "720p");
  await expect(page.getByText("改用 CPU 計算：顏色一樣，只是輸出比較慢")).toBeVisible();
  const { file, width, height } = await exportedFile(page);
  const original = areaColor(file, 3, centerOf(width, height));
  const graded = areaColor(file, 1, centerOf(width, height));
  expect(distance(graded, expected(mono, original)), `黑白照公式（實際 ${graded}、原色 ${original}）`).toBeLessThanOrEqual(6);
});

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { clipButtons, expect, nav } from "./helpers";
import { test } from "./media";

/** 自動字幕 E2E 的共同步驟（一般測試與「顯示晶片」測試兩個檔共用）。 */

export async function openAutoCaptions(page: Page, video: string) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([video]);
  // 影片讀完才會建好專案、跳到時間軸：太早切分頁會被跳回去。
  await expect(clipButtons(page)).toHaveCount(1);
  await nav(page, "字幕").click();
  const panel = page.getByTestId("auto-captions");
  await panel.getByText("自動字幕（實驗）").click();
  await expect(panel.getByRole("button", { name: "開始辨識" })).toBeEnabled();
  return panel;
}

/** 真的模型要從網路下載幾十 MB：平常的 E2E 不跑，CI 的 smoke 工作流或本機指定模型資料夾才跑。 */
export const realModelAvailable = () => Boolean(process.env.CUT_ASR_REAL || process.env.CUT_ASR_MODEL_DIR);
export const REAL_MODEL_HINT = "要下載真的模型：設 CUT_ASR_REAL=1（或 CUT_ASR_MODEL_DIR）才跑";

/**
 * 真的模型：CUT_ASR_REAL=1 時從 Hugging Face 下載（CI 的「Auto captions smoke test」工作流用）；
 * 連不到 Hugging Face 的機器可以設 CUT_ASR_MODEL_DIR=<whisper-tiny 的資料夾>，改由本機檔案回應同樣的網址
 * （那個資料夾沒有的檔回 404）。用 ffmpeg 內建的 flite 念一段英文當測試影片，確認下載、載入、辨識、時間軸都通。
 * 回傳完成畫面的文字（用了哪種運算方式、有沒有換成 CPU 都寫在上面）。
 */
export async function recognizeRealSpeech(page: Page, context: BrowserContext, dir: string, device: "auto" | "wasm"): Promise<string> {
  const localModel = process.env.CUT_ASR_MODEL_DIR;
  test.setTimeout(600_000);
  if (localModel) {
    await context.route(/^https:\/\/huggingface\.co\/onnx-community\/whisper-tiny\/resolve\/main\//, async (route) => {
      const file = join(localModel, new URL(route.request().url()).pathname.split("/resolve/main/")[1]!);
      if (!existsSync(file)) return route.fulfill({ status: 404, body: "not found" });
      return route.fulfill({ path: file });
    });
  }
  const video = join(dir, "speech.mp4");
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=gray:s=320x180:r=30:d=12",
    "-f", "lavfi", "-i", "flite=text='Hello everyone. This is a test of automatic captions. The weather is very nice today.':voice=slt",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video,
  ]);
  const panel = await openAutoCaptions(page, video);
  await panel.getByLabel("辨識模型").selectOption("tiny");
  await panel.getByLabel("辨識語言").selectOption("en");
  await panel.getByLabel("運算方式").selectOption(device);
  await panel.getByRole("button", { name: "開始辨識" }).click();
  const done = page.getByTestId("auto-captions-done");
  await expect(done.or(page.getByTestId("auto-captions-error"))).toBeVisible({ timeout: 540_000 });
  await expect(page.getByTestId("auto-captions-error")).toHaveCount(0);
  const text = (await page.getByTestId("auto-captions-preview").innerText()).toLowerCase();
  console.log(`辨識結果：${text.replace(/\s+/g, " ")}`);
  expect(text).toMatch(/test/);
  expect(text).toMatch(/weather/);
  return done.innerText();
}

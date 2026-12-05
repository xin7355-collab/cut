import { appendFileSync } from "node:fs";
import { REAL_MODEL_HINT, realModelAvailable, recognizeRealSpeech } from "./autocaptions-steps";
import { expect } from "./helpers";
import { test } from "./media";

/**
 * 顯示晶片（WebGPU）那條路的真模型測試。CI 的機器沒有顯示晶片：用 Chromium 內建、以 CPU 模擬的 SwiftShader
 * 提供 WebGPU，把「自動」整條路走一遍（探測顯示晶片 → 顯示晶片版的模型檔 → 暖機 → 辨識）。
 * iPhone（iOS 26 起有 WebGPU）預設走的就是這條路。
 * 啟動參數只能整個檔案一起設（Playwright 要為它開新的瀏覽器），所以獨立一個檔。
 */
test.skip(!realModelAvailable(), REAL_MODEL_HINT);
test.use({ launchOptions: { args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-webgpu-adapter=swiftshader"] } });

test("自動字幕（真的模型）：選「自動」先用顯示晶片（WebGPU）；那條路失敗會換 CPU 做完，並寫出原因", async ({ page, media, context }) => {
  const summary = await recognizeRealSpeech(page, context, media.dir, "auto");
  const usedGpu = summary.includes("WebGPU（顯示晶片）");
  const reason = /沒用上顯示晶片：(.+)/.exec(summary)?.[1] ?? "";
  const outcome = usedGpu ? "WebGPU 辨識成功" : `沒用上 WebGPU，換成 CPU 做完：${reason}`;
  console.log(`運算方式：${outcome}`);
  test.info().annotations.push({ type: "運算方式", description: outcome });
  // CI 上寫進這次執行的摘要頁：顯示晶片那條路有沒有真的跑通，不用翻記錄就看得到。
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- 自動字幕（顯示晶片，SwiftShader）：${outcome}\n`);
  // 一定要真的試過顯示晶片：背景執行緒看不到 WebGPU 就等於沒測到這條路。
  expect(usedGpu || reason.startsWith("WebGPU 失敗：")).toBe(true);
});

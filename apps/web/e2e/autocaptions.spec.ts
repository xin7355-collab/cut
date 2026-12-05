import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav } from "./helpers";
import { test } from "./media";

const PENDING_KEY = "cut.autoCaptions.pending";

type FakeMode = "ok" | "hang" | "fail";

/**
 * 假的辨識器（E2E 不能下載幾百 MB 的真模型）：記下收到的聲音長度、大小與設定，
 * 回傳固定的「簡體」結果，用來檢查轉台灣繁體、太長的拆開、略過 Whisper 的幻聽句子。
 */
async function installFakeSpeech(page: Page, mode: FakeMode) {
  await page.addInitScript((fakeMode: FakeMode) => {
    const calls: unknown[] = [];
    const target = window as unknown as Record<string, unknown>;
    target.__speechCalls = calls;
    target.__CUT_E2E_FAKE_SPEECH__ = async (audio: Float32Array, job: Record<string, unknown>, onProgress: (progress: unknown) => void) => {
      let sum = 0;
      for (const value of audio) sum += value * value;
      calls.push({ ...job, length: audio.length, rms: Math.sqrt(sum / Math.max(1, audio.length)) });
      onProgress({ stage: "load", device: "wasm", cached: false, loaded: 0, total: 0 });
      if (fakeMode === "hang") return new Promise(() => undefined);
      if (fakeMode === "fail") throw new Error("下載模型失敗：網路中斷或連不到 Hugging Face。請連上 Wi-Fi 後再試一次。");
      onProgress({ stage: "load", device: "wasm", cached: false, loaded: 40 * 1024 * 1024, total: 80 * 1024 * 1024 });
      onProgress({ stage: "recognize", device: "wasm", done: 1, total: 1 });
      return {
        chunks: [
          { text: " 我们用软件剪视频", timestamp: [0.2, 1.2] },
          { text: "字幕由Amara.org社区提供", timestamp: [1.2, 1.5] },
          { text: "今天天气很好，我们一起去公园散步，然后再去吃饭好不好", timestamp: [1.5, null] },
        ],
        info: {
          device: "wasm", dtypes: { encoder_model: "q8", decoder_model_merged: "q8" }, fallbackReason: "背景執行緒沒有 WebGPU",
          cached: false, downloadedBytes: 80 * 1024 * 1024, loadMs: 1200, warmupMs: 0, recognizeMs: 1500, windows: 1,
        },
      };
    };
  }, mode);
}

async function openAutoCaptions(page: Page, video: string) {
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

test("自動字幕：時間軸的聲音送去辨識，結果轉台灣繁體、太長的拆開、略過幻聽句，加進字幕後一次復原", async ({ page, media, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await installFakeSpeech(page, "ok");
  const panel = await openAutoCaptions(page, media.red);
  await expectNoHorizontalOverflow(page);
  await panel.getByRole("button", { name: "開始辨識" }).click();

  const done = page.getByTestId("auto-captions-done");
  await expect(done).toContainText("辨識出 3 句");
  // 送去辨識的是整條時間軸的聲音：3 秒 × 16 kHz 單聲道，而且真的有聲音（440 Hz 的測試音）。
  const [call] = await page.evaluate(() => (window as unknown as { __speechCalls: Array<Record<string, unknown>> }).__speechCalls);
  expect(call).toMatchObject({ length: 48_000, model: "base", language: "zh", device: "auto" });
  expect(call!.rms as number).toBeGreaterThan(0.03);

  const preview = page.getByTestId("auto-captions-preview");
  await expect(preview.getByRole("listitem")).toHaveText([/我們用軟體剪影片/, /今天天氣很好，我們一起去公園散步/, /然後再去吃飯好不好/]);
  await expect(done).not.toContainText("Amara");
  await expect(done).toContainText("略過 1 句");
  await expect(done).toContainText("沒用上顯示晶片：背景執行緒沒有 WebGPU");
  await expectNoHorizontalOverflow(page);

  await done.getByRole("button", { name: "複製測試結果" }).click();
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain("whisper-base（編碼器 q8、解碼器 q8）");
  expect(report).toContain("第一次下載 80.0 MB");
  expect(report).toContain("0:00.2 我們用軟體剪影片");

  await done.getByRole("button", { name: "加到字幕（可復原）" }).click();
  await expect(done).toContainText("已加入 3 句字幕");
  const list = page.getByTestId("caption-list");
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list).toContainText("我們用軟體剪影片");
  await expect(list).toContainText("然後再去吃飯好不好");

  // 整批算一個動作：按一次復原就全部拿掉。
  await page.getByRole("button", { name: "復原：自動字幕" }).click();
  await expect(page.getByTestId("caption-list")).toHaveCount(0);
  await expect(page.getByText("還沒有字幕。")).toBeVisible();
});

test("自動字幕：可以取代原有的字幕（可復原）", async ({ page, media }) => {
  await installFakeSpeech(page, "ok");
  const panel = await openAutoCaptions(page, media.red);
  await page.getByRole("button", { name: "＋ 在播放頭新增字幕" }).click();
  await expect(page.getByTestId("caption-list")).toContainText("新字幕");
  await panel.getByRole("button", { name: "開始辨識" }).click();
  const done = page.getByTestId("auto-captions-done");
  await done.getByRole("button", { name: "取代現有的 1 句字幕（可復原）" }).click();
  const list = page.getByTestId("caption-list");
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list).not.toContainText("新字幕");
  await page.getByRole("button", { name: "復原：自動字幕（取代原有字幕）" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("新字幕");
});

test("自動字幕：可以取消；網頁在辨識途中被關掉，下次打開會說明可能的原因", async ({ page, media }) => {
  await installFakeSpeech(page, "hang");
  const panel = await openAutoCaptions(page, media.red);
  await panel.getByRole("button", { name: "開始辨識" }).click();
  const progress = page.getByTestId("auto-captions-progress");
  await expect(progress).toContainText("連線到 Hugging Face…");
  // 辨識中會在手機上記一筆「進行中」：網頁被系統關掉時，下次才知道上次停在哪。
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), PENDING_KEY)).toContain("下載模型");
  await expect(panel.getByLabel("辨識模型"), "辨識中不能改設定").toBeDisabled();

  await progress.getByRole("button", { name: "取消" }).click();
  await expect(page.getByText("已取消自動字幕。")).toBeVisible();
  await expect(panel.getByRole("button", { name: "開始辨識" })).toBeEnabled();
  expect(await page.evaluate((key) => localStorage.getItem(key), PENDING_KEY), "取消後要清掉進行中的紀錄").toBeNull();

  // 模擬 iPhone 記憶體不夠、Safari 在辨識途中把網頁重新載入：紀錄還在，下次打開字幕分頁就說明。
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ model: "small", device: "auto", stage: "辨識中（WebGPU（顯示晶片））", at: Date.now() })), PENDING_KEY);
  await nav(page, "時間軸").click();
  await nav(page, "字幕").click();
  await page.getByTestId("auto-captions").getByText("自動字幕（實驗）").click();
  const note = page.getByTestId("auto-captions-interrupted");
  await expect(note).toContainText("whisper-small");
  await expect(note).toContainText("辨識中");
  await expect(note).toContainText("記憶體不夠");
});

test("自動字幕：辨識失敗時照實說明，可以複製錯誤資訊回報", async ({ page, media, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await installFakeSpeech(page, "fail");
  const panel = await openAutoCaptions(page, media.red);
  await panel.getByRole("button", { name: "開始辨識" }).click();
  const error = page.getByTestId("auto-captions-error");
  await expect(error).toContainText("下載模型失敗：網路中斷或連不到 Hugging Face");
  // 失敗後改了選單，回報的仍要是實際跑的那次設定（base），不是現在選的。
  await panel.getByLabel("辨識模型").selectOption("tiny");
  await error.getByRole("button", { name: "複製錯誤資訊" }).click();
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain("錯誤：下載模型失敗");
  expect(report).toContain("模型：whisper-base");
  expect(await page.evaluate((key) => localStorage.getItem(key), PENDING_KEY)).toBeNull();
});

test("自動字幕：沒有影片或片太長時不能開始，並說明原因", async ({ page, media }) => {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.long]);
  await expect(clipButtons(page)).toHaveCount(1);
  await nav(page, "字幕").click();
  const panel = page.getByTestId("auto-captions");
  await panel.getByText("自動字幕（實驗）").click();
  // 40 秒的片可以辨識（上限 10 分鐘）
  await expect(panel.getByRole("button", { name: "開始辨識" })).toBeEnabled();
  // 用範例專案（影片沒連結）：要先選影片
  await page.goto("./");
  await page.getByRole("button", { name: "用範例專案試試看" }).click();
  await nav(page, "字幕").click();
  await page.getByTestId("auto-captions").getByText("自動字幕（實驗）").click();
  await expect(page.getByTestId("auto-captions").getByRole("button", { name: "開始辨識" })).toBeDisabled();
  await expect(page.getByTestId("auto-captions")).toContainText("請先到「專案」選擇手機裡的影片");
});

test("自動字幕：真的背景執行緒在連不到 Hugging Face 時，給看得懂的錯誤", async ({ page, media, context, errors }) => {
  test.setTimeout(60_000);
  // 不用假的辨識器：走正式的 Worker（transformers.js＋ONNX Runtime），只把模型下載擋掉。
  await context.route(/huggingface\.co/, (route) => route.abort("internetdisconnected"));
  const panel = await openAutoCaptions(page, media.red);
  await panel.getByLabel("辨識模型").selectOption("tiny");
  await panel.getByRole("button", { name: "開始辨識" }).click();
  const error = page.getByTestId("auto-captions-error");
  await expect(error).toContainText("下載模型失敗：網路中斷或連不到 Hugging Face", { timeout: 45_000 });
  // 故意擋掉下載，瀏覽器會在主控台記下載失敗：那是這個測試造成的。
  const unexpected = errors.filter((message) => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(message));
  errors.splice(0, errors.length, ...unexpected);
});

/**
 * 真的模型：CUT_ASR_REAL=1 時從 Hugging Face 下載（CI 的「Auto captions smoke test」工作流用）；
 * 連不到 Hugging Face 的機器可以設 CUT_ASR_MODEL_DIR=<whisper-tiny 的資料夾>，改由本機檔案回應同樣的網址。
 * 用 ffmpeg 內建的 flite 念一段英文當測試影片，確認下載、載入、辨識、時間軸都通。
 */
test("自動字幕（真的模型）：whisper-tiny 用 CPU 辨識英文語音", async ({ page, media, context }) => {
  const localModel = process.env.CUT_ASR_MODEL_DIR;
  test.skip(!process.env.CUT_ASR_REAL && !localModel, "要下載真的模型：設 CUT_ASR_REAL=1（或 CUT_ASR_MODEL_DIR）才跑");
  test.setTimeout(600_000);
  if (localModel) {
    await context.route(/^https:\/\/huggingface\.co\/onnx-community\/whisper-tiny\/resolve\/main\//, async (route) => {
      const file = join(localModel, new URL(route.request().url()).pathname.split("/resolve/main/")[1]!);
      if (!existsSync(file)) return route.fulfill({ status: 404, body: "not found" });
      return route.fulfill({ path: file });
    });
  }
  const video = join(media.dir, "speech.mp4");
  execFileSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "color=c=gray:s=320x180:r=30:d=12",
    "-f", "lavfi", "-i", "flite=text='Hello everyone. This is a test of automatic captions. The weather is very nice today.':voice=slt",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video,
  ]);
  const panel = await openAutoCaptions(page, video);
  await panel.getByLabel("辨識模型").selectOption("tiny");
  await panel.getByLabel("辨識語言").selectOption("en");
  await panel.getByLabel("運算方式").selectOption("wasm");
  await panel.getByRole("button", { name: "開始辨識" }).click();
  const done = page.getByTestId("auto-captions-done");
  await expect(done.or(page.getByTestId("auto-captions-error"))).toBeVisible({ timeout: 540_000 });
  await expect(page.getByTestId("auto-captions-error")).toHaveCount(0);
  const text = (await page.getByTestId("auto-captions-preview").innerText()).toLowerCase();
  console.log(`辨識結果：${text.replace(/\s+/g, " ")}`);
  expect(text).toMatch(/test/);
  expect(text).toMatch(/weather/);
  await expect(done).toContainText("CPU");
});

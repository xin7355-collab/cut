import type { Page } from "@playwright/test";
import { REAL_MODEL_HINT, openAutoCaptions, realModelAvailable, recognizeRealSpeech } from "./autocaptions-steps";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openCaptionTool } from "./helpers";
import { makeMusic, test } from "./media";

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
      const MB = 1024 * 1024;
      onProgress({ stage: "download", device: "wasm", loaded: 0, total: 80 * MB, file: 1, files: 7 });
      if (fakeMode === "hang") return new Promise(() => undefined);
      if (fakeMode === "fail") throw new Error("下載模型失敗：網路中斷或連不到 Hugging Face。請連上 Wi-Fi 後再試一次。");
      onProgress({ stage: "download", device: "wasm", loaded: 40 * MB, total: 80 * MB, file: 6, files: 7 });
      onProgress({ stage: "load", device: "wasm", cached: false });
      onProgress({ stage: "recognize", device: "wasm", done: 1, total: 1 });
      return {
        chunks: [
          { text: " 我们用软件剪视频", timestamp: [0.2, 1.2] },
          { text: "字幕由Amara.org社区提供", timestamp: [1.2, 1.5] },
          { text: "今天天气很好，我们一起去公园散步，然后再去吃饭好不好", timestamp: [1.5, null] },
        ],
        info: {
          device: "wasm", dtypes: { encoder_model: "q8", decoder_model_merged: "q8" }, fallbackReason: "背景執行緒沒有 WebGPU",
          cached: false, downloadedBytes: 80 * 1024 * 1024, downloadMs: 4000, loadMs: 1200, warmupMs: 0, recognizeMs: 1500, windows: 1,
        },
      };
    };
  }, mode);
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
  expect(report).toContain("下載 80.0 MB，花了 4.0 秒");
  expect(report).toContain("0:00.2 我們用軟體剪影片");

  await done.getByRole("button", { name: "加到字幕（可復原）" }).click();
  await expect(done).toContainText("已加入 3 句字幕");
  await done.getByRole("button", { name: "看每一句、改錯字" }).click();
  const list = page.getByTestId("caption-list");
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list).toContainText("我們用軟體剪影片");
  await expect(list).toContainText("然後再去吃飯好不好");

  // 整批算一個動作：按一次復原就全部拿掉。
  await page.getByRole("button", { name: "復原：自動字幕" }).click();
  await expect(page.getByTestId("caption-list")).toHaveCount(0);
  await expect(page.getByText("還沒有字幕。")).toBeVisible();
});

test("自動字幕：加了背景音樂時預設只聽影片本身的聲音，勾選「也辨識聲音軌」才一起辨識", async ({ page, media }) => {
  await installFakeSpeech(page, "ok");
  const music = makeMusic(media.dir, "bgm.m4a", 1000, 10);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red]);
  await expect(clipButtons(page)).toHaveCount(1);
  const add = page.getByTestId("add-media");
  await add.getByText("加入影片、照片、背景音樂").click();
  // 音樂和影片一樣大聲：混在一起時送去辨識的聲音明顯比較大，量得出有沒有混進去。
  await add.getByLabel("音樂音量").selectOption("1");
  await add.getByTestId("add-music-input").setInputFiles([music]);
  await expect(clipButtons(page)).toHaveCount(2);

  await openCaptionTool(page, "自動字幕");
  const panel = page.getByTestId("auto-captions");
  const withMusic = panel.getByLabel(/也辨識聲音軌（1 段）/);
  await expect(withMusic).not.toBeChecked();
  const done = page.getByTestId("auto-captions-done");
  await panel.getByRole("button", { name: "開始辨識" }).click();
  await expect(done).toContainText("辨識出 3 句");
  await done.getByRole("button", { name: "重新辨識" }).click();
  await withMusic.check();
  await panel.getByRole("button", { name: "開始辨識" }).click();
  await expect(done).toContainText("辨識出 3 句");

  const calls = await page.evaluate(() => (window as unknown as { __speechCalls: Array<{ rms: number }> }).__speechCalls);
  expect(calls).toHaveLength(2);
  // 兩個一樣大、不同音高的測試音疊在一起，均方根是單一個的 √2 倍。
  expect(calls[1]!.rms / calls[0]!.rms, `預設只聽影片（${calls[0]!.rms.toFixed(3)}），勾選後連音樂一起（${calls[1]!.rms.toFixed(3)}）`).toBeGreaterThan(1.25);
});

test("自動字幕：可以取代原有的字幕（可復原）", async ({ page, media }) => {
  await installFakeSpeech(page, "ok");
  const panel = await openAutoCaptions(page, media.red);
  await openCaptionTool(page, "逐句");
  await page.getByRole("button", { name: "＋ 在播放頭新增字幕" }).click();
  await expect(page.getByTestId("caption-list")).toContainText("新字幕");
  await openCaptionTool(page, "自動字幕");
  await panel.getByRole("button", { name: "開始辨識" }).click();
  const done = page.getByTestId("auto-captions-done");
  await done.getByRole("button", { name: "取代現有的 1 句字幕（可復原）" }).click();
  await openCaptionTool(page, "逐句");
  const list = page.getByTestId("caption-list");
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list).not.toContainText("新字幕");
  await page.getByRole("button", { name: "復原：自動字幕（取代原有字幕）" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText("新字幕");
});

test("自動字幕：可以取消；辨識中會記下停在哪一段，取消後清掉", async ({ page, media }) => {
  await installFakeSpeech(page, "hang");
  const panel = await openAutoCaptions(page, media.red);
  await panel.getByRole("button", { name: "開始辨識" }).click();
  const progress = page.getByTestId("auto-captions-progress");
  await expect(progress).toContainText("下載模型 0.0 MB／約 80.0 MB（第 1／7 個檔）");
  // 辨識中會在手機上記一筆「進行中」：網頁被系統關掉時，下次才知道上次停在哪。
  await expect.poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "{}"), PENDING_KEY)).toMatchObject({
    v: 2, stage: "download", model: "base", choice: "auto", device: "wasm", file: { index: 1, count: 7 }, hidden: false, left: false,
  });
  await expect(panel.getByLabel("辨識模型"), "辨識中不能改設定").toBeDisabled();

  await progress.getByRole("button", { name: "取消" }).click();
  await expect(page.getByText("已取消自動字幕。")).toBeVisible();
  await expect(panel.getByRole("button", { name: "開始辨識" })).toBeEnabled();
  expect(await page.evaluate((key) => localStorage.getItem(key), PENDING_KEY), "取消後要清掉進行中的紀錄").toBeNull();
});

/** 模擬 iPhone 記憶體不夠、Safari 在辨識途中把網頁關掉：手機上留著「進行中」的紀錄，重新打開網頁。 */
async function reopenAfterCrash(page: Page, video: string, record: Record<string, unknown>) {
  await page.goto("./");
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [PENDING_KEY, JSON.stringify(record)] as const);
  await page.reload();
  await page.getByTestId("video-input").setInputFiles([video]);
  await expect(clipButtons(page)).toHaveCount(1);
  await nav(page, "字幕").click();
  return page.getByTestId("auto-captions");
}

test("自動字幕：在畫面上被系統關掉，下次打開說明停在哪、自動換成省記憶體的設定，可以複製中斷資訊", async ({ page, media, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  // 0.3.x 的舊紀錄格式（使用者手機上可能還留著）也要看得懂。
  const panel = await reopenAfterCrash(page, media.red, { model: "base", device: "auto", stage: "下載模型（WebGPU（顯示晶片））", at: Date.now() - 60_000 });
  // 有中斷紀錄時自己切到「自動字幕」，不用再點。
  const note = panel.getByTestId("auto-captions-interrupted");
  await expect(note).toContainText("載入模型到記憶體（WebGPU（顯示晶片））");
  await expect(note).toContainText("whisper-base");
  await expect(note).toContainText("已改用 tiny");
  await expect(panel.getByLabel("辨識模型")).toHaveValue("tiny");
  await expect(panel.getByLabel("運算方式")).toHaveValue("auto");
  await expectNoHorizontalOverflow(page);

  await note.getByRole("button", { name: "複製中斷資訊" }).click();
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toContain("模型：whisper-base；運算方式：自動（實際：WebGPU（顯示晶片））");
  expect(report).toContain("停在：載入模型到記憶體");
  expect(report).toContain("當時：在這個畫面上");

  // 切到別的分頁再回來：只調一次，不把使用者自己改的設定又蓋掉。
  await panel.getByLabel("辨識模型").selectOption("small");
  await nav(page, "時間軸").click();
  await nav(page, "字幕").click();
  await expect(page.getByTestId("auto-captions").getByLabel("辨識模型")).toHaveValue("small");
  await page.getByTestId("auto-captions-interrupted").getByRole("button", { name: "知道了" }).click();
  await expect(page.getByTestId("auto-captions-interrupted")).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), PENDING_KEY)).toBeNull();
});

test("自動字幕：tiny 也被關掉改只用 CPU；都試過就直說；切到背景被關掉的不改設定", async ({ page, media }) => {
  const record = { v: 2, version: "0.4.0", model: "tiny", choice: "auto", device: "webgpu", stage: "recognize", hidden: false, startedAt: 1, updatedAt: 2, left: false, applied: false };
  let panel = await reopenAfterCrash(page, media.red, record);
  await expect(panel.getByTestId("auto-captions-interrupted")).toContainText("已改成 tiny、只用 CPU");
  await expect(panel.getByLabel("運算方式")).toHaveValue("wasm");

  panel = await reopenAfterCrash(page, media.red, { ...record, choice: "wasm", device: "wasm" });
  await expect(panel.getByTestId("auto-captions-interrupted")).toContainText("已經是最省記憶體的組合");

  panel = await reopenAfterCrash(page, media.red, { ...record, model: "small", hidden: true });
  await expect(panel.getByTestId("auto-captions-interrupted")).toContainText("切到別的 App");
  await expect(panel.getByLabel("辨識模型"), "上次選 tiny（記在手機上），切到背景被關掉的不改").toHaveValue("tiny");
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
  await openCaptionTool(page, "自動字幕");
  const panel = page.getByTestId("auto-captions");
  // 40 秒的片可以辨識（上限 10 分鐘）
  await expect(panel.getByRole("button", { name: "開始辨識" })).toBeEnabled();
  // 用範例專案（影片沒連結）：要先選影片
  await page.goto("./");
  await page.getByRole("button", { name: "用範例專案試試看" }).click();
  await openCaptionTool(page, "自動字幕");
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

test("自動字幕（真的模型）：whisper-tiny 用 CPU 辨識英文語音", async ({ page, media, context }) => {
  test.skip(!realModelAvailable(), REAL_MODEL_HINT);
  const summary = await recognizeRealSpeech(page, context, media.dir, "wasm");
  expect(summary).toContain("CPU");
});

import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav } from "./helpers";
import { averageColor, downloadVideo, exportVideo, loudness, makeSoundVideo, rmsOf, samples, test } from "./media";

const RATE = 48_000;
/** 人聲降噪的 wasm（建置後檔名帶雜湊）。 */
const RNNOISE = "**/assets/rnnoise_simd-*.wasm";

/**
 * 像人聲的測試音（和 denoise.test.ts 同一種）：基頻 120～220 Hz 慢慢變、20 個諧波、每 0.6 秒一個音節，
 * 每個音節的後半（0.3～0.6 秒）完全沒聲音——那裡量得到「只有噪音」時剩多少。amplitude 0.15 約 −20 LUFS。
 */
function voice(seconds: number, amplitude: number): Float32Array {
  const data = new Float32Array(seconds * RATE);
  let phase = 0;
  for (let index = 0; index < data.length; index += 1) {
    const time = index / RATE;
    phase += (2 * Math.PI * (170 + 50 * Math.sin(2 * Math.PI * 1.3 * time))) / RATE;
    let value = 0;
    for (let harmonic = 1; harmonic <= 20; harmonic += 1) value += (Math.sin(harmonic * phase) / harmonic) * (harmonic < 6 ? 1 : 0.5);
    data[index] = amplitude * value * Math.max(0, Math.sin((2 * Math.PI * time) / 0.6)) ** 0.5;
  }
  return data;
}

/** 白噪音（固定種子，每次一樣）。 */
function noise(seconds: number, amplitude: number): Float32Array {
  let seed = 1;
  return Float32Array.from({ length: seconds * RATE }, () => {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
    return amplitude * ((seed / 0x7fffffff) * 2 - 1);
  });
}

const decibels = (ratio: number) => 20 * Math.log10(ratio);

/** 每個音節「講話中」與「後半沒講話」的音量比（dB）：只算 from～to 秒，避開音節交界。 */
function gapToSpeech(data: Float32Array, from: number, to: number): number {
  let gap = 0;
  let speech = 0;
  for (let start = from; start + 0.6 <= to; start += 0.6) {
    speech += rmsOf(data, start + 0.05, start + 0.25) ** 2;
    gap += rmsOf(data, start + 0.35, start + 0.55) ** 2;
  }
  return 10 * Math.log10(gap / speech);
}

async function open(page: Page, files: string[]) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(files.length);
}

function inRange(value: number, min: number, max: number) {
  return value >= min && value <= max;
}

test("拉平音量（預設）：太小聲的講話輸出後約 −18 LUFS（和電腦版 Editkin 一樣）；中間碰到麥克風那一下壓在 −3 dBTP，不會爆音", async ({ page, media }) => {
  test.setTimeout(120_000);
  // 小聲的講話（約 −36 LUFS，要調大約 18 dB）；第 6 秒碰到麥克風一下（0.1 秒、接近滿刻度）。
  const sound = voice(8, 0.025);
  for (let index = 6 * RATE; index < 6.1 * RATE; index += 1) sound[index]! += 0.9 * Math.sin((2 * Math.PI * 1000 * index) / RATE);
  const file = makeSoundVideo(media.dir, "quiet.mp4", sound);
  // 單聲道的檔案照 BS.1770 只算一個聲道（約 −39 LUFS）；手機輸出時左右各放一份，同樣的聲音是 −36 LUFS。
  const before = loudness(file, 0.3, 5.7).integrated;
  expect(inRange(before, -41, -37), `測試影片本身很小聲（${before} LUFS）`).toBe(true);

  await open(page, [file]);
  await nav(page, "匯出").click();
  await expect(page.getByLabel("聲音處理"), "預設拉平音量").toHaveValue("level");
  await expect(page.getByLabel("開頭結尾淡入淡出"), "預設不淡入淡出").toHaveValue("0");
  await page.getByText("聲音與淡入淡出是什麼？").click();
  await expect(page.getByText(/−18 LUFS/)).toBeVisible();
  await expectNoHorizontalOverflow(page);

  const done = await exportVideo(page, "720p");
  await expect(done).not.toContainText("⚠️");
  const out = await downloadVideo(page);
  // 講話的部分調到 −18 附近：碰麥克風那一下（壓過以後）也算進整支的響度，短片裡講話會比 −18 低一點（見 mastering.test.ts）。
  const speech = loudness(out, 0.3, 5.7).integrated;
  expect(inRange(speech, -21, -16.5), `講話調大到約 −18 LUFS（實際 ${speech}）`).toBe(true);
  // 限幅器把真實峰值壓在 −3 dBTP；壓縮編碼（Chromium 是 Opus、iPhone 是 AAC）可能讓峰值多出零點幾 dB。
  const peak = loudness(out).truePeak;
  expect(peak, `碰麥克風那一下沒有爆音（真實峰值 ${peak} dBTP）`).toBeLessThanOrEqual(-2.3);
  // 碰完之後講話照樣在（限幅器放開了，不是整段被壓小）。
  const after = loudness(out, 6.6, 8).integrated;
  expect(inRange(after, -23, -16), `碰麥克風之後的講話音量正常（實際 ${after}）`).toBe(true);
});

test("人聲降噪：講話背後的沙沙聲小很多、講話本身留著；降噪模組下載不到時照樣輸出並說明，網路恢復後再輸出就有降噪", async ({ page, media, errors }) => {
  test.setTimeout(180_000);
  const clean = voice(6, 0.15);
  const hiss = noise(6, 0.03);
  const file = makeSoundVideo(media.dir, "noisy.mp4", clean.map((value, index) => value + hiss[index]!));

  // 沒網路：降噪模組下載失敗（會重試，三次都失敗才放棄），影片照樣輸出、只是沒降噪，而且要說清楚。
  await page.route(RNNOISE, (route) => route.abort("internetdisconnected"));
  await open(page, [file]);
  const failed = await exportVideo(page, "720p", { sound: "level-denoise" });
  await expect(failed).toContainText("人聲降噪的模組載入失敗");
  const plain = samples(await downloadVideo(page));

  await page.unroute(RNNOISE);
  await page.getByRole("button", { name: "重新輸出" }).click();
  const done = await exportVideo(page, "720p", { sound: "level-denoise" });
  await expect(done).not.toContainText("⚠️");
  const denoised = samples(await downloadVideo(page));

  // 沒降噪的那支：沒講話的地方噪音約比講話小 15 dB（測試音本來的樣子）；降噪後要再小 12 dB 以上。
  const plainRatio = gapToSpeech(plain, 1.2, 5.4);
  const denoisedRatio = gapToSpeech(denoised, 1.2, 5.4);
  expect(inRange(plainRatio, -19, -11), `沒降噪時噪音還在（${plainRatio.toFixed(1)} dB）`).toBe(true);
  expect(denoisedRatio, `降噪後沒講話的地方小很多（${plainRatio.toFixed(1)} → ${denoisedRatio.toFixed(1)} dB）`).toBeLessThan(plainRatio - 12);
  // 講話本身沒被吃掉：兩支都拉平到 −18 LUFS，講話的音量差不多；而且和原本的講話對得上（波形相似、時間沒有錯開）。
  const speechChange = decibels(rmsOf(denoised, 1.25, 1.45) / rmsOf(plain, 1.25, 1.45));
  expect(Math.abs(speechChange), `講話音量差不多（差 ${speechChange.toFixed(1)} dB）`).toBeLessThan(3);
  let best = { lag: Number.NaN, correlation: 0 };
  for (let lag = -480; lag <= 480; lag += 1) {
    let cross = 0;
    let own = 0;
    let reference = 0;
    for (let index = 1.2 * RATE; index < 5.4 * RATE; index += 3) {
      cross += denoised[index + lag]! * clean[index]!;
      own += denoised[index + lag]! ** 2;
      reference += clean[index]! ** 2;
    }
    const correlation = cross / Math.sqrt(own * reference);
    if (correlation > best.correlation) best = { lag, correlation };
  }
  expect(best.correlation, `降噪後和原本的講話很像（相關係數 ${best.correlation.toFixed(3)}）`).toBeGreaterThan(0.9);
  expect(Math.abs(best.lag), `降噪後聲音和畫面沒有錯開（差 ${best.lag} 個樣本）`).toBeLessThanOrEqual(48);

  // 剛才故意讓降噪模組下載失敗，瀏覽器會在主控台記下載失敗：那是這個測試造成的，其他錯誤照樣要抓。
  const unexpected = errors.filter((message) => !message.includes("net::ERR_INTERNET_DISCONNECTED"));
  errors.splice(0, errors.length, ...unexpected);
});

test("開頭結尾淡入淡出：從黑畫面、無聲慢慢出現，結尾慢慢變黑、變安靜", async ({ page, media }) => {
  test.setTimeout(120_000);
  await open(page, [media.red, media.blue]);
  // 原音：聲音大小不被拉平，淡入淡出的比例才量得準。
  await exportVideo(page, "720p", { sound: "original", fade: 1 });
  const file = await downloadVideo(page);

  // 畫面（淡 1 秒、直線）：第一格全黑、0.5 秒一半亮、2 秒全亮；結尾反過來，最後一格幾乎全黑。
  const first = averageColor(file, 0);
  expect(Math.max(...first), `第一格是黑的（實際 ${first}）`).toBeLessThan(20);
  const half = averageColor(file, 0.5);
  expect(inRange(half[0], 90, 170) && half[1] < 40, `0.5 秒是半亮的紅（實際 ${half}）`).toBe(true);
  const full = averageColor(file, 2);
  expect(full[0], `2 秒是全亮的紅（實際 ${full}）`).toBeGreaterThan(200);
  const fading = averageColor(file, 5.5);
  expect(inRange(fading[2], 90, 170) && fading[0] < 40, `5.5 秒是半亮的藍（實際 ${fading}）`).toBe(true);
  const last = averageColor(file, 5.98);
  expect(Math.max(...last), `最後一格幾乎全黑（實際 ${last}）`).toBeLessThan(25);

  // 聲音跟著畫面淡入淡出：開頭 0.1 秒、結尾 0.1 秒幾乎聽不到，0.5 秒約一半。
  const data = samples(file);
  const steadyRed = rmsOf(data, 1.2, 2.8);
  const steadyBlue = rmsOf(data, 3.2, 4.8);
  expect(steadyRed, "中間的聲音照原本大小（原音）").toBeGreaterThan(0.06);
  expect(rmsOf(data, 0, 0.1) / steadyRed, "一開始幾乎沒聲音").toBeLessThan(0.15);
  expect(inRange(rmsOf(data, 0.45, 0.55) / steadyRed, 0.4, 0.6), "0.5 秒約一半大聲").toBe(true);
  expect(rmsOf(data, 5.9, 6) / steadyBlue, "最後幾乎沒聲音").toBeLessThan(0.15);
});

test("拉平音量要先分析一遍：顯示「分析音量中」和自己的進度條（輸出進度還沒開始），分析時也能取消", async ({ page, media }) => {
  test.setTimeout(120_000);
  await open(page, [media.long]);
  await nav(page, "匯出").click();
  // 把這個分頁的 CPU 放慢（像很舊的 iPhone），分析的那幾秒才看得到、按得到取消。
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 20 });
  await page.getByRole("button", { name: "開始輸出影片" }).click();
  await expect(page.getByText(/^分析音量中 \d+%$/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("progressbar", { name: "分析音量進度" })).toBeVisible();
  await expect(page.getByText("拉平音量要先聽過整支")).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "輸出進度" }), "還沒開始編碼，不顯示輸出進度").toHaveCount(0);
  await page.getByRole("button", { name: "取消輸出" }).click();
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  await expect(page.getByText("已取消輸出。")).toBeVisible();
  await expect(page.getByRole("button", { name: "開始輸出影片" }), "取消後可以直接再按一次").toBeFocused();
  await expect(page.getByTestId("render-done")).toHaveCount(0);
});

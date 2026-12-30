import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openSoundTool, seekSeconds, selectClip } from "./helpers";
import { band, downloadVideo, exportVideo, samples, test } from "./media";

/** 紅色的是 440 Hz、藍色的是 880 Hz，各 3 秒。低沉是 0.78 倍、可愛是 1.4 倍。 */
const DEEP = 440 * 0.78;
const CUTE = 880 * 1.4;

async function start(page: Page, videos: string[]) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(videos);
  await expect(clipButtons(page)).toHaveCount(videos.length);
}

/** 在喇叭前面接一個頻譜分析，才知道預覽真的放出什麼聲音（播放器自己報的不準：變聲是接在它後面）。 */
async function tapSpeakers(page: Page) {
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect as (this: AudioNode, to: AudioNode) => AudioNode;
    AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode) {
      if (to instanceof AudioDestinationNode) {
        const tapped = window as unknown as { tap?: AnalyserNode };
        tapped.tap ??= new AnalyserNode(this.context, { fftSize: 8192, smoothingTimeConstant: 0 });
        connect.call(this, tapped.tap);
      }
      return connect.call(this, to);
    } as typeof AudioNode.prototype.connect;
  });
}

/** 播到片尾，記下每一刻最大聲的頻率：[第幾秒, 幾 Hz（沒有聲音是 0）]。 */
async function listen(page: Page, seconds: number): Promise<Array<[number, number]>> {
  await page.getByRole("button", { name: "播放預覽" }).click();
  return page.evaluate(async (until) => {
    const heard: Array<[number, number]> = [];
    for (const began = performance.now(); performance.now() - began < until * 1000 + 6000; await new Promise((done) => setTimeout(done, 60))) {
      const [minute, second, frame] = document.querySelector('[data-testid="timecode"]')!.textContent!.split(":").map(Number);
      const time = minute! * 60 + second! + frame! / 30;
      const { tap } = window as unknown as { tap?: AnalyserNode };
      if (tap) {
        const levels = new Float32Array(tap.frequencyBinCount);
        tap.getFloatFrequencyData(levels);
        const top = levels.indexOf(Math.max(...levels));
        heard.push([time, levels[top]! > -60 ? (top * tap.context.sampleRate) / tap.fftSize : 0]);
      }
      if (time > until - 0.2) break;
    }
    return heard;
  }, seconds);
}
/** 這段時間裡聽到的頻率（取中間的那一個）。 */
function pitch(heard: ReadonlyArray<readonly [number, number]>, from: number, to: number): number {
  const list = heard.filter(([time]) => time > from && time < to).map(([, frequency]) => frequency).sort((a, b) => a - b);
  expect(list.length, `第 ${from}～${to} 秒有聽到`).toBeGreaterThan(5);
  return list[Math.floor(list.length / 2)]!;
}

test("變聲：先變一段、再整支一起變；輸出的影片真的變了，沒選的那一段照舊", async ({ page, media }) => {
  test.setTimeout(150_000);
  await start(page, [media.red, media.blue]);
  await selectClip(page, 0);
  const panel = page.getByTestId("clip-panel");
  await panel.getByLabel("變聲").selectOption({ label: "低沉" });
  await expect(panel.getByText("按播放聽聽看。")).toBeVisible();
  await expect(page.getByRole("button", { name: "復原：變聲：低沉" })).toBeEnabled();
  await expectNoHorizontalOverflow(page);

  await exportVideo(page, "720p", { sound: "original" });
  const one = samples(await downloadVideo(page));
  const level = band(one, 3.4, 5.6, 880);
  expect(level, "沒選的那一段還是原本的聲音").toBeGreaterThan(0.05);
  expect(band(one, 0.4, 2.6, DEEP) / level, "選的那一段變低了").toBeGreaterThan(0.8);
  expect(band(one, 0.4, 2.6, 440) / level, "聽不到原本的音高").toBeLessThan(0.1);
  await expect(page.getByTestId("voice-warning"), "存專案檔的地方：電腦版聽到的是原本的聲音").toContainText("原本的聲音");

  await nav(page, "時間軸").click();
  await panel.getByRole("button", { name: "完成" }).click();
  const tool = await openSoundTool(page, "change-voices");
  const choice = tool.getByLabel("整支影片的人聲（旁白也會變）");
  await expect(choice.locator("option:checked")).toHaveText("每一段不一樣");
  await choice.selectOption({ label: "可愛" });
  await expect(page.getByText("2 段的聲音改成「可愛」了，按播放聽聽看。")).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await exportVideo(page, "720p", { sound: "original" });
  const both = samples(await downloadVideo(page));
  expect(band(both, 0.4, 2.6, 440 * 1.4) / level).toBeGreaterThan(0.8);
  expect(band(both, 3.4, 5.6, CUTE) / level).toBeGreaterThan(0.8);
  expect(band(both, 3.4, 5.6, 880) / level).toBeLessThan(0.1);

  // 一次就回到前一步：第一段低沉、第二段原本的。
  await nav(page, "時間軸").click();
  await page.getByRole("button", { name: "復原：整支變聲：可愛" }).click();
  await expect(choice.locator("option:checked")).toHaveText("每一段不一樣");
});

test("變聲的預覽：播放時聽到的就是變了的聲音，輪到沒變的那一段就恢復", async ({ page, media }) => {
  test.setTimeout(90_000);
  await tapSpeakers(page);
  await start(page, [media.red, media.blue]);
  await selectClip(page, 0);
  await page.getByTestId("clip-panel").getByLabel("變聲").selectOption({ label: "低沉" });
  await seekSeconds(page, 0);
  const heard = await listen(page, 6);
  expect(Math.abs(pitch(heard, 0.8, 2.6) - DEEP), JSON.stringify(heard.slice(0, 40))).toBeLessThan(12);
  expect(Math.abs(pitch(heard, 3.6, 5.6) - 880)).toBeLessThan(12);
  // 程式載入的時候沒有聲音，不會先冒出原本的 440。
  expect(heard.filter(([time, frequency]) => time < 2.8 && Math.abs(frequency - 440) < 12)).toEqual([]);
});

test("變聲的程式下載不了（網路斷了）：預覽放原本的聲音、說一聲，影片不會變成沒聲音", async ({ page, media }) => {
  test.setTimeout(90_000);
  await tapSpeakers(page);
  // Playwright 攔不到聲音執行緒的下載：直接讓載入失敗，瀏覽器斷線時回報的就是這個錯誤。
  await page.addInitScript(() => (AudioWorklet.prototype.addModule = () => Promise.reject(new DOMException("Unable to load a worklet's module.", "AbortError"))));
  await start(page, [media.red]);
  await selectClip(page, 0);
  await page.getByTestId("clip-panel").getByLabel("變聲").selectOption({ label: "機器人" });
  const heard = await listen(page, 3);
  expect(Math.abs(pitch(heard, 0.8, 2.6) - 440)).toBeLessThan(12);
  await expect(page.getByText("變聲的程式沒有下載成功（多半是網路斷了），預覽先放原本的聲音。輸出的影片還是會變聲。")).toBeVisible();
});

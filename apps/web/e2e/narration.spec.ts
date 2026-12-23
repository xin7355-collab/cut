import type { Page } from "@playwright/test";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openSoundTool, seekSeconds } from "./helpers";
import { band, downloadVideo, exportVideo, makeVideo, probe, samples, test } from "./media";

/** 麥克風收到的嗶聲（Hz）：和影片的 660 Hz 分得開。 */
const BEEP = 1500;

interface FakeMicrophone {
  /** 每次嗶的那一刻，畫面真正播到第幾秒。 */
  __beeps: number[];
  /** App 要麥克風時給的條件。 */
  __asked: MediaStreamConstraints[];
  __microphone: () => { stream: MediaStream; beep: () => void };
}

/**
 * 假的麥克風：預覽每播過一個整數秒就嗶一聲（50 毫秒），像使用者看著畫面、到了那一秒就喊一聲。
 * 錄完看嗶聲落在輸出影片的第幾秒，就知道錄音有沒有對到畫面上。__beeps 記著嗶的那一刻畫面真正播到第幾秒
 * （測試機器忙的時候，會晚個幾十毫秒才發現過了整數秒）。
 */
async function fakeMicrophone(page: Page) {
  await page.addInitScript((frequency) => {
    const state = window as unknown as FakeMicrophone;
    state.__beeps = [];
    state.__asked = [];
    state.__microphone = () => {
      const context = new AudioContext();
      const out = context.createMediaStreamDestination();
      const gain = context.createGain();
      gain.gain.value = 0;
      const oscillator = context.createOscillator();
      oscillator.frequency.value = frequency;
      oscillator.connect(gain).connect(out);
      oscillator.start();
      return {
        stream: out.stream,
        beep() {
          gain.gain.setValueAtTime(0.5, context.currentTime);
          gain.gain.setValueAtTime(0, context.currentTime + 0.05);
        },
      };
    };
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      state.__asked.push(constraints!);
      const { stream, beep } = state.__microphone();
      let last: number | null = null;
      const watch = () => {
        const video = document.querySelector<HTMLVideoElement>('[data-testid="preview-video"]');
        const second = video && !video.paused ? Math.floor(video.currentTime) : null;
        if (second !== null && last !== null && second > last) {
          beep();
          state.__beeps.push(video!.currentTime);
        }
        last = second;
        requestAnimationFrame(watch);
      };
      watch();
      return stream;
    };
  }, BEEP);
}

/**
 * 假麥克風自己慢多少（秒）：排好的嗶聲要經過瀏覽器的聲音排程才進錄音檔，每台機器不一樣（開發機約 67 毫秒）。
 * 直接錄一小段，量嗶聲落在檔案的哪裡；不扣掉的話，量到的是測試機器的延遲，不是 App 有沒有對準。
 */
async function microphoneDelay(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const { stream, beep } = (window as unknown as FakeMicrophone).__microphone();
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const started = new Promise((resolve) => (recorder.onstart = resolve));
    recorder.start();
    await started;
    const from = performance.now();
    const beeps: number[] = [];
    for (let count = 0; count < 5; count += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      beep();
      beeps.push((performance.now() - from) / 1000);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    const stopped = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.stop();
    await stopped;
    const context = new AudioContext();
    const sound = await context.decodeAudioData(await new Blob(chunks).arrayBuffer());
    await context.close();
    const data = sound.getChannelData(0);
    const delays = beeps.map((time) => data.findIndex((value, index) => index >= time * sound.sampleRate && Math.abs(value) > 0.1) / sound.sampleRate - time);
    return delays.sort((a, b) => a - b)[2]!;
  });
}

/** near 秒附近（前後 0.4 秒）嗶聲開始的時間；沒有就是 null。 */
function beepStart(data: Float32Array, near: number): number | null {
  for (let time = near - 0.4; time < near + 0.4; time += 0.004) if (band(data, time, time + 0.012, BEEP) > 0.05) return time;
  return null;
}

async function start(page: Page, video: string) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([video]);
  await expect(clipButtons(page)).toHaveCount(1);
  return openSoundTool(page, "record-voice");
}

test("錄旁白：倒數後邊播邊錄，錄好對到畫面上、影片原聲自動變小；重錄一句只換掉那一句；切到別的 App 時先收好已經錄的", async ({ page, media }) => {
  test.setTimeout(180_000);
  await fakeMicrophone(page);
  const video = makeVideo(media.dir, "narrate.mp4", { color: "green", tone: 660, seconds: 9, width: 320, height: 180 });
  const tool = await start(page, video);
  const delay = await microphoneDelay(page);
  await seekSeconds(page, 2);
  await expectNoHorizontalOverflow(page);
  await tool.getByRole("button", { name: "● 從播放頭 0:02.0 開始錄" }).click();
  await expect(page.getByTestId("record-countdown")).toHaveText("3");
  // 錄的時候換成停止鈕和音量條，不能同時按播放。
  await expect(page.getByTestId("recording")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("button", { name: "播放預覽" })).toHaveCount(0);
  // 第 6 秒那一聲錄完再停。
  await expect(page.getByTestId("timecode")).toHaveText(/^00:(06:[12]|07:)/, { timeout: 15_000 });
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button", { name: "■ 停止錄音" }).click();
  await expect(page.getByText(/^旁白錄好了（0:02\.0～0:0[67]\.\d），按播放聽聽看。/)).toBeVisible();
  // 沒戴耳機：不開回音消除（會把人聲弄得悶悶的），錄的時候影片靜音。
  expect(await page.evaluate(() => (window as unknown as FakeMicrophone).__asked)).toEqual([{ audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: true } }]);
  const voices = page.getByRole("button", { name: /^片段：旁白-\d{8}-\d{6}\.m4a/ });
  await expect(voices).toHaveCount(1);
  const beeps = await page.evaluate(() => (window as unknown as FakeMicrophone).__beeps);
  expect(beeps.length, "3、4、5、6 秒各嗶一聲").toBeGreaterThanOrEqual(4);

  // 重錄 3 秒開始的那一句，錄到一半切到別的 App：前後沒講錯的留著。
  await page.getByRole("button", { name: "往後 1 秒" }).click();
  await expect(page.getByTestId("timecode")).toHaveText("00:03:00");
  await tool.getByRole("button", { name: "● 從播放頭 0:03.0 開始錄" }).click();
  await expect(page.getByTestId("recording")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("timecode")).toHaveText(/^00:04:/, { timeout: 15_000 });
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    delete (document as unknown as { visibilityState?: string }).visibilityState;
  });
  await expect(page.getByText("和舊的旁白重疊的地方，換成新的了。")).toBeVisible();
  await expect(voices).toHaveCount(3);

  await page.getByRole("button", { name: "復原：錄旁白" }).click();
  await expect(voices).toHaveCount(1);

  // 點旁白：可以改影片原聲要多大聲，也可以把錄音另外存一份。
  await voices.click();
  const panel = page.getByTestId("clip-panel");
  await expect(panel.getByLabel("講話時，影片原本的聲音")).toHaveValue("0.3");
  const saved = page.waitForEvent("download");
  await panel.getByRole("button", { name: "存錄音檔" }).click();
  expect((await saved).suggestedFilename()).toMatch(/^旁白-\d{8}-\d{6}\.m4a$/);

  await exportVideo(page, "720p", { sound: "original" });
  const file = await downloadVideo(page);
  expect(Math.abs(probe(file).duration - 9), "長度不變").toBeLessThan(0.1);
  const data = samples(file);
  const offsets = beeps.slice(0, 4).map((shown) => {
    const heard = beepStart(data, shown);
    expect(heard, `第 ${shown.toFixed(2)} 秒的嗶聲有錄到`).not.toBeNull();
    return heard! - shown - delay;
  });
  offsets.sort((a, b) => a - b);
  // 一格左右聽不出沒對上。取中間值：測試機器偶爾會卡一下。
  expect(Math.abs((offsets[1]! + offsets[2]!) / 2), `錄音對得上畫面（差 ${offsets.map((value) => (value * 1000).toFixed(0)).join("、")} 毫秒；假麥克風自己慢 ${(delay * 1000).toFixed(0)} 毫秒）`).toBeLessThan(0.04);
  // 影片原聲：講話時剩 30%，沒講話的地方照舊。
  const quiet = band(data, 3.2, 3.8, 660) / band(data, 0.5, 1.5, 660);
  expect(Math.abs(quiet - 0.3), `講話時影片的聲音剩 ${(quiet * 100).toFixed(0)}%`).toBeLessThan(0.05);
  const after = band(data, 8, 8.8, 660) / band(data, 0.5, 1.5, 660);
  expect(Math.abs(after - 1), `講完之後恢復（${(after * 100).toFixed(0)}%）`).toBeLessThan(0.05);
});

test("錄旁白：沒有麥克風權限時說明怎麼打開；倒數時可以取消，時間軸不會多東西", async ({ page, media }) => {
  await fakeMicrophone(page);
  const tool = await start(page, media.red);
  await page.evaluate(() => {
    const allowed = navigator.mediaDevices.getUserMedia;
    let first = true;
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (!first) return allowed(constraints);
      first = false;
      throw new DOMException("Permission denied", "NotAllowedError");
    };
  });
  const record = tool.getByRole("button", { name: "● 從播放頭 0:00.0 開始錄" });
  await record.click();
  await expect(page.getByText("沒有麥克風的權限：打開 iPhone 的「設定」")).toBeVisible();
  await record.click();
  await expect(page.getByTestId("record-countdown")).toBeVisible();
  await page.getByRole("button", { name: "不錄了" }).click();
  await expect(page.getByTestId("record-countdown")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "播放預覽" })).toBeVisible();
  await expect(clipButtons(page)).toHaveCount(1);
  await nav(page, "匯出").click();
  await expect(page.getByRole("button", { name: "開始輸出影片" })).toBeEnabled();
});

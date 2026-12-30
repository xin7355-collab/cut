import type { Page } from "@playwright/test";
import { connect, fakeService, SERVICE, type ServiceReply } from "./ai-service";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openSoundTool } from "./helpers";
import { makeVideo, test } from "./media";

/** 提詞機：稿子存在專案裡、請 AI 寫稿、錄音時跟著講話的人往上捲。 */

const LINES = ["今天要帶你們去看海。", "風很大，記得帶外套。", "這裡的水真的很清。", "下次再一起來玩吧。"];
const SCRIPT = LINES.join("\n");

/** 假的麥克風：影片播到這幾段（秒）時有人在講話，聲音忽大忽小；其他時候只有一點點雜音。 */
async function talkingMicrophone(page: Page, talk: ReadonlyArray<readonly [number, number]>) {
  await page.addInitScript((spans) => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const out = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = 300;
      gain.gain.value = 0.002;
      oscillator.connect(gain).connect(out);
      oscillator.start();
      const speak = () => {
        const video = document.querySelector<HTMLVideoElement>('[data-testid="preview-video"]');
        const at = video && !video.paused ? video.currentTime : -1;
        const talking = spans.some(([from, to]) => at >= from && at < to);
        // 一秒大約四個字：每個字中間小聲一下。
        gain.gain.value = talking ? 0.1 + 0.3 * Math.abs(Math.sin(at * Math.PI * 4)) : 0.002;
        requestAnimationFrame(speak);
      };
      speak();
      return out.stream;
    };
  }, talk);
}

async function start(page: Page, video: string) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([video]);
  await expect(clipButtons(page)).toHaveCount(1);
  return openSoundTool(page, "record-voice");
}

const current = (page: Page) => page.getByTestId("prompter").locator("[aria-current=true]");

/** 正在唸的那一句停在提詞機的框的上三分之一附近：眼睛不用上下找，也看得到接下來要唸的。 */
async function currentInPlace(page: Page) {
  const box = (await page.getByTestId("prompter").boundingBox())!;
  const line = (await current(page).boundingBox())!;
  expect((line.y - box.y) / box.height).toBeGreaterThan(0.1);
  expect((line.y - box.y) / box.height).toBeLessThan(0.4);
}

test("提詞機：稿子存在專案裡；錄的時候跟著講話的人往上捲，停下來就等，用手指捲的時候不跟你搶", async ({ page, media }) => {
  test.setTimeout(120_000);
  // 每一句唸兩秒多。第一句唸完停很久：照固定速度捲的話，這時候早就捲過頭了。
  await talkingMicrophone(page, [[0.5, 2.6], [6.4, 8.5], [9.3, 11.4]]);
  // 直的影片：預覽最高，留給提詞機的地方最少。
  const tool = await start(page, makeVideo(media.dir, "prompter.mp4", { color: "green", tone: 660, seconds: 20, width: 180, height: 320 }));
  const script = tool.getByLabel("要唸的稿子");
  const record = tool.getByRole("button", { name: "● 從播放頭 0:00.0 開始錄" });
  const cancel = page.getByRole("button", { name: "不錄了" });
  await record.click();
  await expect(page.getByTestId("record-countdown")).toBeVisible();
  await expect(page.getByTestId("prompter"), "沒有稿子就沒有提詞機").toHaveCount(0);
  await cancel.click();

  await script.fill(`${SCRIPT}\n`);
  await expect(tool.getByTestId("script-length")).toHaveText("約 33 個字，一般速度要唸 0:09.0；影片 0:20.0。");
  await expectNoHorizontalOverflow(page);
  // 不用先離開輸入框：按開始錄就存了，而且只存一筆。
  await record.click();
  await expect(page.getByTestId("record-countdown")).toBeVisible();
  // 倒數時就看得到第一句，可以先看一眼。
  await expect(page.getByTestId("prompter").getByRole("button")).toHaveText(LINES);
  await expect(current(page)).toHaveText(LINES[0]!);
  await cancel.click();
  await expect(page.getByTestId("prompter")).toHaveCount(0);
  await page.getByRole("button", { name: "復原：修改旁白稿" }).click();
  await expect(script).toHaveValue("");
  await page.getByRole("button", { name: "重做：修改旁白稿" }).click();
  await expect(script).toHaveValue(SCRIPT);

  await record.click();
  await expect(page.getByTestId("recording")).toBeVisible({ timeout: 10_000 });
  // 整塊都在下面的分頁列上面：接下來要唸的看得到。
  const bottom = await page.getByTestId("prompter").evaluate((box) => box.getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual((await page.getByRole("navigation", { name: "分頁" }).boundingBox())!.y);
  // 第一句唸完、停了兩三秒沒講話：停在第二句等。
  await expect(page.getByTestId("timecode")).toHaveText(/^00:0[56]:/, { timeout: 15_000 });
  await expect(current(page)).toHaveText(LINES[1]!);
  await currentInPlace(page);
  await expect(page.getByTestId("timecode")).toHaveText(/^00:(09|10):/, { timeout: 15_000 });
  await expect(current(page)).toHaveText(LINES[2]!);
  await expect(() => currentInPlace(page)).toPass({ timeout: 5000 });
  await expect(page.getByTestId("timecode")).toHaveText(/^00:1[23]:/, { timeout: 15_000 });
  await expect(current(page)).toHaveText(LINES[3]!);
  // 用手指往回捲：幾秒內不會自己跑掉，之後再捲回正在唸的地方。
  const moved = await page.getByTestId("prompter").evaluate(async (box) => {
    box.dispatchEvent(new TouchEvent("touchmove", { bubbles: true }));
    box.scrollTop = 0;
    for (const from = performance.now(); performance.now() - from < 2000;) {
      await new Promise(requestAnimationFrame);
      if (box.scrollTop > 2) return performance.now() - from;
    }
    return null;
  });
  expect(moved, "兩秒內沒有自己捲").toBeNull();
  await expect(() => currentInPlace(page)).toPass({ timeout: 10_000 });
  await expectNoHorizontalOverflow(page);
  await page.getByRole("button", { name: "■ 停止錄音" }).click();
  await expect(page.getByText(/^旁白錄好了（0:00\.0～/)).toBeVisible();
  await expect(page.getByTestId("prompter")).toHaveCount(0);

  // 稿子跟著專案：重新整理後還在；清空可以復原。
  await page.reload();
  await page.getByRole("listitem").filter({ hasText: "手機剪輯" }).getByRole("button", { name: /^手機剪輯/ }).click();
  const again = await openSoundTool(page, "record-voice");
  await expect(again.getByLabel("要唸的稿子")).toHaveValue(SCRIPT);
  await again.getByLabel("要唸的稿子").fill("");
  await again.getByLabel("要唸的稿子").blur();
  await expect(again.getByTestId("script-length")).toHaveCount(0);
  await page.getByRole("button", { name: "復原：修改旁白稿" }).click();
  await expect(again.getByLabel("要唸的稿子")).toHaveValue(SCRIPT);
});

test("提詞機：分兩次錄，第二次從沒唸過的那一句開始；點哪一句就從那一句唸；影片播完稿子還沒唸完會說", async ({ page, media }) => {
  test.setTimeout(120_000);
  // 第一次（0 秒開始）唸一句就停；第二次（4 秒開始）唸一句，然後到片尾。
  await talkingMicrophone(page, [[0.5, 2.6], [5, 7.2]]);
  const tool = await start(page, makeVideo(media.dir, "twice.mp4", { color: "green", tone: 660, seconds: 10, width: 320, height: 180 }));
  await tool.getByLabel("要唸的稿子").fill(SCRIPT);
  await tool.getByRole("button", { name: "● 從播放頭 0:00.0 開始錄" }).click();
  await expect(page.getByTestId("timecode")).toHaveText(/^00:0[34]:/, { timeout: 20_000 });
  await page.getByRole("button", { name: "■ 停止錄音" }).click();
  await expect(page.getByText(/^旁白錄好了（0:00\.0～0:0\d\.\d），按播放聽聽看。$/)).toBeVisible();
  await page.getByRole("button", { name: "關閉訊息" }).click();

  await expect(page.getByTestId("timecode")).toHaveText("00:00:00");
  for (let second = 0; second < 4; second += 1) await page.getByRole("button", { name: "往後 1 秒" }).click();
  await tool.getByRole("button", { name: "● 從播放頭 0:04.0 開始錄" }).click();
  await expect(current(page)).toHaveText(LINES[1]!);
  // 想從別句開始，點那一句；倒數的時候就可以點。
  await page.getByTestId("prompter").getByRole("button", { name: LINES[2]! }).click();
  await expect(current(page)).toHaveText(LINES[2]!, { timeout: 900 });
  await expect(page.getByTestId("timecode")).toHaveText(/^00:0[89]:/, { timeout: 20_000 });
  await expect(current(page)).toHaveText(LINES[3]!);
  await expect(page.getByText("影片播完時，稿子大概還有 1 句沒唸。")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("prompter")).toHaveCount(0);
});

test("提詞機：聽不到麥克風有多大聲的時候（聲音沒在跑），照一般速度自己往上捲", async ({ page, media }) => {
  // 麥克風一直很安靜：量得到的話會停在第一句等，只有「量不到」才會自己走。
  await talkingMicrophone(page, []);
  await page.addInitScript(() => Object.defineProperty(AudioContext.prototype, "state", { get: () => "suspended" }));
  const tool = await start(page, makeVideo(media.dir, "deaf.mp4", { color: "green", tone: 660, seconds: 8, width: 320, height: 180 }));
  await tool.getByLabel("要唸的稿子").fill(SCRIPT);
  await tool.getByRole("button", { name: "● 從播放頭 0:00.0 開始錄" }).click();
  await expect(page.getByTestId("timecode")).toHaveText(/^00:0[34]:/, { timeout: 20_000 });
  await expect(current(page)).toHaveText(LINES[1]!);
  await expect(page.getByTestId("recording").getByRole("meter", { name: "麥克風音量" })).toHaveAttribute("aria-valuenow", "0");
  await page.getByRole("button", { name: "■ 停止錄音" }).click();
  await expect(page.getByText(/^旁白錄好了/)).toBeVisible();
});

test("請 AI 寫旁白稿：照影片長度和語氣寫，放進稿子裡可以改、可以復原；沒寫好時原本的稿子留著；打到一半換分頁也不會不見", async ({ page, media, errors }) => {
  const written = { status: 200, body: { ok: true, reply: { lines: ["（輕快音樂）", "你看過這麼藍的海嗎？", "我們住了三天，每天都捨不得離開。", "下次換你來。"] }, used: { day: 1, month: 3 }, limits: { day: 40, month: 400 } } };
  const failed = { status: 502, body: { ok: false, code: "ai_failed", message: "AI 連續幾次都沒寫好，請再按一次。" } };
  let reply: ServiceReply = failed;
  const calls = await fakeService(page, () => reply);
  const tool = await start(page, makeVideo(media.dir, "script.mp4", { color: "blue", tone: 440, seconds: 12, width: 320, height: 180 }));
  const panel = tool.getByTestId("ask-script");
  await panel.locator("summary").first().click();
  const ask = panel.getByRole("button", { name: "請 AI 寫稿" });
  await expect(ask).toBeDisabled();
  await connect(panel);
  await expect(panel.getByTestId("ai-service-check")).toContainText("連線成功");
  await expect(panel).toContainText("AI 看不到影片，沒寫只能亂編");
  await expect(ask).toBeDisabled();
  await tool.getByLabel("要唸的稿子").fill("我自己寫的");
  await panel.getByLabel("影片在拍什麼、想講什麼").fill("全家去澎湖三天");
  await panel.getByLabel("語氣").selectOption({ label: "溫暖感性" });
  await panel.getByLabel("講多少").selectOption({ label: "從頭講到尾" });
  await expectNoHorizontalOverflow(page);
  const again = panel.getByRole("button", { name: "請 AI 重寫一份" });
  await again.click();
  await expect(panel.getByTestId("ask-script-error")).toContainText("AI 連續幾次都沒寫好", { timeout: 20_000 });
  await expect(tool.getByLabel("要唸的稿子")).toHaveValue("我自己寫的");
  errors.splice(0); // 假服務回 502，瀏覽器會在主控台記一筆，是預期的。

  reply = written;
  calls.splice(0);
  await again.click();
  await expect(tool.getByLabel("要唸的稿子")).toHaveValue("你看過這麼藍的海嗎？\n我們住了三天，每天都捨不得離開。\n下次換你來。");
  await expect(panel.getByTestId("ask-script-error")).toHaveCount(0);
  expect(calls.map(({ url, body }) => [url, body])).toEqual([[`${SERVICE}/narrate`, { v: 1, about: "全家去澎湖三天", seconds: 11, tone: "warm", lines: [] }]]);
  await expect(panel).toContainText("AI 次數：今天 1／40");
  await page.getByRole("button", { name: "復原：AI 寫旁白稿" }).click();
  await expect(tool.getByLabel("要唸的稿子")).toHaveValue("我自己寫的");

  // 打到一半直接換分頁：打的字留著，上次的說明也在。
  await tool.getByLabel("要唸的稿子").fill("我自己寫的，又加了一句");
  await nav(page, "字幕").evaluate((button: HTMLButtonElement) => button.click());
  await nav(page, "時間軸").click();
  const later = await openSoundTool(page, "record-voice");
  await expect(later.getByLabel("要唸的稿子")).toHaveValue("我自己寫的，又加了一句");
  await later.getByTestId("ask-script").locator("summary").first().click();
  await expect(later.getByLabel("影片在拍什麼、想講什麼")).toHaveValue("全家去澎湖三天");
});

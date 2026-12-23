import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { connect, fakeService, installTranscript, SERVICE } from "./ai-service";
import { openAutoCaptions } from "./autocaptions-steps";
import { makeFootage, makeLongFootage, shake } from "./footage";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool, selectClip } from "./helpers";
import { areaColor, downloadAudio, downloadVideo, exportAudio, exportVideo, makeTalkVideo, probe, test, tone } from "./media";

/** 一鍵剪成短影音：哪幾秒拍壞、每句話是什麼聲音都是自己定的，剪出來的對不對量得出來。 */

const total = (page: Page, timecode: string) => page.getByText(`/ ${timecode}`, { exact: true });
const clipNames = (page: Page) => clipButtons(page).evaluateAll((clips) => clips.map((clip) => clip.getAttribute("aria-label")));

async function openShort(page: Page) {
  await openProjectTool(page, "自動");
  const card = page.getByTestId("auto-short");
  if (!(await card.evaluate((element: HTMLDetailsElement) => element.open))) await card.locator("summary").first().click();
  return card;
}

test("照畫面剪：長度剛好、拍壞的不用、直式留模糊背景、片頭有標題；換一版不一樣；隨時恢復得回來", async ({ page, media }) => {
  test.setTimeout(300_000);
  // 開頭 1.5 秒猛晃、4～6 秒失焦、最後 1 秒全黑；其他三支都好好的。
  const messy = makeFootage(media.dir, "short-messy.mp4", {
    seconds: 9, move: { x: "if(lt(t,1.5),110*sin(2*PI*2.2*t),4*sin(2*PI*1.3*t))", y: "4*sin(2*PI*1.7*t)" },
    draw: "gblur=sigma=6:enable='between(t,4,6)',eq=brightness=-0.9:enable='gte(t,8)'",
  });
  const files = [messy, ...[2, 3, 4].map((place) => makeFootage(media.dir, `short-${place}.mp4`, { seconds: 6, move: shake(5), place }))];
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(4);
  await expect(total(page, "00:27:00")).toBeVisible();

  const card = await openShort(page);
  await card.getByLabel("剪成多長").selectOption("15");
  await card.getByLabel("畫面比例").selectOption("9:16");
  await card.getByLabel("換了比例，畫面放不下的時候").selectOption("blur");
  await card.getByLabel(/^剪輯風格/).selectOption("vlog");
  await card.getByText("更多設定").click();
  await card.getByLabel("開頭標題").fill("我們的週末");
  await expectNoHorizontalOverflow(page);

  // 取消：什麼都沒變。
  await card.getByRole("button", { name: "開始剪" }).click();
  await expect(card.getByTestId("auto-short-progress")).toBeVisible();
  await card.getByRole("button", { name: "取消" }).click();
  await expect(card.getByRole("button", { name: "開始剪" })).toBeVisible();
  await expect(clipButtons(page)).toHaveCount(4);
  await expect(page.getByRole("button", { name: /^復原/ })).toBeDisabled();

  await card.getByRole("button", { name: "開始剪" }).click();
  const result = page.getByTestId("auto-short-result");
  // 沒選音樂：照 Vlog 風格配一首內建的，換畫面也對到它的拍子。
  await expect(result).toContainText(/第 1 版剪好了：15\.0 秒、\d 段，照畫面挑；避開 3 個拍壞的地方；(\d) 次換畫面，\1 次在音樂的拍子上。配樂是「悠閒的午後」。/, { timeout: 120_000 });
  await expect(total(page, "00:15:00")).toBeVisible();
  await expect(page.getByTestId("preview-box")).toBeInViewport({ ratio: 0.9 });
  await expectNoHorizontalOverflow(page);
  const first = await clipNames(page);

  // 換一版：從剪之前的完整影片重挑，不是把 15 秒的再剪一次。
  await card.getByRole("button", { name: "換一版（第 2 版）" }).click();
  await expect(result).toContainText(/第 2 版剪好了：15\.0 秒/, { timeout: 60_000 });
  await expect(total(page, "00:15:00")).toBeVisible();
  expect(await clipNames(page), "兩版挑的畫面不一樣").not.toEqual(first);

  await card.getByRole("button", { name: "恢復剪之前的樣子" }).click();
  await expect(clipButtons(page)).toHaveCount(4);
  await expect(total(page, "00:27:00")).toBeVisible();
  await expect(result).toHaveCount(0);
  await page.getByRole("button", { name: /^復原：恢復剪之前的樣子/ }).click();
  await expect(total(page, "00:15:00")).toBeVisible();
  // 「整支 › 版本」也留了一份剪之前的。
  await openProjectTool(page, "整支");
  const versions = page.getByTestId("versions");
  await versions.locator("summary").click();
  await expect(versions.getByRole("listitem")).toHaveCount(1);
  await expect(versions.getByRole("listitem")).toContainText(/剪短之前.*0:27\.0・4 段/s);

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const { streams, duration } = probe(file);
  expect(duration).toBeCloseTo(15, 1);
  expect(streams[0]).toMatchObject({ codec_name: "h264", width: 720, height: 1280 });
  // 上下是放大的模糊背景，不是黑邊；全黑的那一秒沒有被挑進來。
  for (const time of [0.5, 4, 8, 12, 14.5]) {
    const [red, green, blue] = areaColor(file, time, { x: 0, y: 40, width: 720, height: 160 });
    expect(Math.min(red, green, blue), `第 ${time} 秒上面那塊的亮度`).toBeGreaterThan(30);
  }
  // 片頭 3 秒有白底黑字的標題（Vlog 風格的樣式），之後沒有。
  const light = (time: number) => areaColor(file, time, { x: 180, y: 135, width: 360, height: 90 }).reduce((sum, value) => sum + value, 0) / 3;
  expect(light(1.5) - light(6)).toBeGreaterThan(50);
});

/** 主畫面用了影片的第幾秒到第幾秒（從存出來的專案檔看）。 */
async function usedSeconds(page: Page): Promise<Array<[number, number]>> {
  await nav(page, "匯出").click();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "儲存專案檔" }).click();
  const saved = JSON.parse(await readFile(await (await download).path(), "utf8")) as { tracks: Array<{ id: string; clips: Array<{ sourceStart: number; duration: number }> }> };
  await nav(page, "時間軸").click();
  return saved.tracks.find(({ id }) => id === "video-main")!.clips.map(({ sourceStart, duration }) => [sourceStart, sourceStart + duration]);
}

test("影片很長：不用全部看完就剪得出來，說清楚看了多少；換一版不用重看", async ({ page, media }) => {
  test.setTimeout(150_000);
  // 看夠了、又等了一分鐘才會停：讓時鐘走快二十倍，不用真的等。
  await page.addInitScript(() => {
    const real = performance.now.bind(performance);
    performance.now = () => real() * 20;
  });
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([makeLongFootage(media.dir, "long.mp4", 240)]);
  await expect(clipButtons(page)).toHaveCount(1);
  const card = await openShort(page);
  await card.getByLabel("剪成多長").selectOption("15");
  await card.getByLabel(/^剪輯風格/).selectOption("plain");
  await card.getByRole("button", { name: "開始剪" }).click();
  await expect(card.getByTestId("auto-short-progress")).toContainText(/約剩 \d+ (分|秒)/);
  const [result, notes] = [page.getByTestId("auto-short-result"), page.getByTestId("auto-short-notes")];
  await expect(result).toContainText(/第 1 版剪好了：15\.0 秒/, { timeout: 90_000 });
  await expect(notes).toContainText(/影片很長，只挑了 [1-3] 分 \d+ 秒 來看（全部 4 分 0 秒），可能漏掉精彩的。/);
  const first = await usedSeconds(page);
  for (const [from] of first) expect(from, "前兩分鐘全黑，一個都不能用").toBeGreaterThanOrEqual(119.9);

  await openShort(page);
  await card.getByRole("button", { name: "換一版（第 2 版）" }).click();
  await expect(result).toContainText(/第 2 版剪好了：15\.0 秒/, { timeout: 60_000 });
  const second = await usedSeconds(page);
  for (const [from] of second) expect(from).toBeGreaterThanOrEqual(119.9);
  expect(second).not.toEqual(first);
});

test("剪的時候又改了專案：照樣換成剪好的，但先說清楚，改過的按復原拿得回來", async ({ page, media }) => {
  test.setTimeout(150_000);
  const files = [5, 6, 7].map((place) => makeFootage(media.dir, `busy-${place}.mp4`, { seconds: 8, move: shake(5), place }));
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(3);
  const card = await openShort(page);
  await card.getByLabel("剪成多長").selectOption("15");
  await card.getByRole("button", { name: "開始剪" }).click();
  await expect(card.getByTestId("auto-short-progress")).toBeVisible();
  await selectClip(page, 2);
  await page.getByTestId("cut-tools").getByRole("button", { name: "刪除並補位" }).click();
  await expect(clipButtons(page)).toHaveCount(2);
  await openProjectTool(page, "自動");
  await expect(page.getByTestId("auto-short-notes")).toContainText("剪的時候你又改過專案", { timeout: 90_000 });
  await expect(total(page, "00:15:00")).toBeVisible();
  await page.getByRole("button", { name: /^復原：一鍵短影音（15 秒）/ }).click();
  await expect(clipButtons(page)).toHaveCount(2);
  await page.getByRole("button", { name: /^復原/ }).click();
  await expect(clipButtons(page)).toHaveCount(3);
});

/** 第 n 句從 2.5n＋0.2 秒講 2 秒，聲音是 300＋60n Hz：剪完聽音高就知道是哪一句。 */
const SENTENCES = [
  "大家好今天帶你們去澎湖玩", "嗯", "第一站是澎湖的沙灘", "這裡的沙灘很乾淨", "記得要帶防曬", "第二站是吃澎湖的海鮮", "澎湖的海鮮很新鮮", "價錢也不會太貴",
  "然後我們去看夕陽", "夕陽真的很漂亮", "晚上去看花火節", "人很多要早點到", "第三天去玩水上活動", "小朋友玩得很開心", "澎湖三天真的很好玩", "記得按讚訂閱我們下次見",
];
const pitch = (index: number) => 300 + 60 * index;

/** 一支 40 秒、講了 16 句話的影片，字幕加好，打開卡片選 15 秒、不套風格。 */
async function openTalk(page: Page, dir: string) {
  await installTranscript(page, SENTENCES.map((text, index) => ({ text, timestamp: [2.5 * index + 0.2, 2.5 * index + 2.2] })));
  const captions = await openAutoCaptions(page, makeTalkVideo(dir, "short-talk.mp4", 40, "'0.3*sin(2*PI*(300+60*floor(t/2.5))*t)*between(mod(t,2.5),0.2,2.2)'"));
  await captions.getByRole("button", { name: "開始辨識" }).click();
  const recognized = page.getByTestId("auto-captions-done");
  await recognized.getByRole("button", { name: "加到字幕（可復原）" }).click();
  await expect(recognized).toContainText("已加入 16 句字幕");
  await nav(page, "時間軸").click();
  const card = await openShort(page);
  await card.getByLabel("剪成多長").selectOption("15");
  await card.getByLabel(/^剪輯風格/).selectOption("plain");
  return card;
}

/** 剪完剩下的每一句：在第幾秒、是哪一句（認不得、語助詞是 -1）。 */
async function captionLines(page: Page) {
  await nav(page, "字幕").click();
  const rows = page.getByTestId("caption-list").getByRole("listitem");
  return (await rows.allInnerTexts()).map((text) => {
    const [, minutes, seconds, frames] = /(\d+):(\d+):(\d+)/.exec(text)!;
    return { at: Number(minutes) * 60 + Number(seconds) + Number(frames) / 30, sentence: SENTENCES.findIndex((sentence) => sentence.length > 1 && text.includes(sentence)) };
  });
}

test("照講的話剪：句子留整句、語助詞不要；字幕跟著對，聽到的就是字幕寫的那句", async ({ page, media }) => {
  test.setTimeout(150_000);
  const card = await openTalk(page, media.dir);
  await card.getByRole("button", { name: "開始剪" }).click();
  await expect(page.getByTestId("auto-short-result")).toContainText(/第 1 版剪好了：1[3-6]\.\d 秒、\d 段，照講的話挑/, { timeout: 60_000 });

  const lines = await captionLines(page);
  expect(lines.length).toBeGreaterThanOrEqual(5);
  const kept = lines.map(({ sentence }) => sentence);
  expect(kept.includes(-1), "每一句都認得出來，而且沒有「嗯」").toBe(false);
  expect(kept, "照原本的順序").toEqual([...kept].sort((a, b) => a - b));

  await exportAudio(page);
  const file = await downloadAudio(page);
  for (const { at, sentence } of lines) {
    expect(Math.abs(tone(file, at + 0.4, at + 1.6).frequency - pitch(sentence)), `${at} 秒應該聽到「${SENTENCES[sentence]}」`).toBeLessThan(12);
  }
});

test("請 AI 看字幕挑句子：只送字幕；AI 說不要的不會出現；換一版不再問一次；AI 不能用時手機自己挑，並說清楚", async ({ page, media, errors }) => {
  test.setTimeout(150_000);
  const used = { used: { day: 1, month: 3 }, limits: { day: 40, month: 400 } };
  let reply = { status: 200, body: { ok: true, reply: { summary: "只留海鮮和水上活動", remove: [{ from: 3, to: 5, why: "離題" }, { from: 9, to: 12, why: "離題" }] }, ...used } as object };
  const calls = await fakeService(page, () => reply);
  const card = await openTalk(page, media.dir);
  await card.getByText("更多設定").click();
  await card.getByLabel("怎麼挑").selectOption("ai");
  await expect(card.getByRole("button", { name: "開始剪" })).toBeDisabled();
  await connect(card);
  await card.getByRole("button", { name: "開始剪" }).click();
  const result = page.getByTestId("auto-short-result");
  await expect(result).toContainText(/第 1 版剪好了：.*照講的話挑/, { timeout: 60_000 });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe(`${SERVICE}/plan`);
  expect(calls[0]!.body).toMatchObject({ v: 1, style: "short", target: 15, part: { index: 1, count: 1 } });
  expect((calls[0]!.body.lines as Array<{ t: string }>).map(({ t }) => t)).toEqual(SENTENCES);
  const kept = (await captionLines(page)).map(({ sentence }) => sentence);
  expect(kept.length).toBeGreaterThanOrEqual(4);
  for (const removed of [2, 3, 4, 8, 9, 10, 11]) expect(kept, `「${SENTENCES[removed]}」AI 說不要`).not.toContain(removed);

  await nav(page, "時間軸").click();
  await openShort(page);
  await card.getByRole("button", { name: "換一版（第 2 版）" }).click();
  await expect(result).toContainText("第 2 版剪好了", { timeout: 60_000 });
  expect(calls, "字幕和長度都沒變：不多用掉一次免費次數").toHaveLength(1);

  reply = { status: 429, body: { ok: false, code: "quota_day", message: "今天的 AI 次數（40 次）用完了，明天（台灣時間 0 點）恢復。" } };
  await card.getByLabel("剪成多長").selectOption("30");
  await card.getByRole("button", { name: "換一版（第 3 版）" }).click();
  await expect(result).toContainText(/第 3 版剪好了：(2[6-9]|30)\.\d 秒/, { timeout: 60_000 });
  await expect(page.getByTestId("auto-short-notes")).toContainText("AI 沒有挑成，這一版是手機自己挑的：今天的 AI 次數（40 次）用完了");
  // 429 在主控台會有一行「載入失敗」：這是故意測的，不算頁面錯誤。
  errors.splice(0, errors.length, ...errors.filter((message) => !/status of 429/.test(message)));
});

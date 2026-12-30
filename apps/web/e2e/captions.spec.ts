import type { Page } from "@playwright/test";
import { connect, fakeService, installTranscript, PASSCODE, SERVICE, type ServiceCall } from "./ai-service";
import { openAutoCaptions } from "./autocaptions-steps";
import { addCaption, inkIn, previewInk } from "./caption-ink";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openCaptionTool, pickColor } from "./helpers";
import { downloadVideo, exportVideo, test } from "./media";

test("逐字變色：預覽跟著播放頭一個字一個字變色，輸出的影片也一樣；關掉就全部同一個顏色", async ({ page, media }) => {
  test.setTimeout(150_000);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.blue]);
  await expect(clipButtons(page)).toHaveCount(1);
  await nav(page, "字幕").click();
  // 固定音高的聲音一直都一樣大：每個字平均分，2 秒 8 個字，一個字 0.25 秒。
  await addCaption(page, "一二三四五六七八");
  await expect(page.getByTestId("preview"), "字幕分頁直接看得到影片").toBeVisible();

  await openCaptionTool(page, "樣式");
  const panel = page.getByTestId("caption-style");
  await panel.getByLabel("講到哪個字，哪個字變色").selectOption({ label: "唸到的字變色" });
  await pickColor(panel.getByLabel("變成什麼顏色"), "#00ff00");
  await expect(page.getByRole("button", { name: "復原：逐字變色" })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  const green = async () => (await previewInk(page, "green"))?.x ?? null;
  await expect.poll(green, { message: "停在開頭：第一個字（左邊）是綠色" }).toBeLessThan(0.48);

  // 播到後半：綠色的字移到右邊。
  await page.getByRole("button", { name: "播放預覽" }).click();
  await expect.poll(green, { message: "播放時綠色的字往右移", intervals: [100], timeout: 10_000 }).toBeGreaterThan(0.52);
  await page.getByRole("button", { name: "暫停預覽" }).click();

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const spots = [0.12, 0.62, 1.12, 1.62].map((seconds) => inkIn(file, seconds, "green"));
  for (const [index, spot] of spots.entries()) {
    expect(spot.count, `第 ${index + 1} 個時間點有綠色的字`).toBeGreaterThan(40);
    if (index) expect(spot.x, "綠色的字一直往右").toBeGreaterThan(spots[index - 1]!.x + 0.03);
  }
  expect(inkIn(file, 0.62, "white").count, "其他字還是白色").toBeGreaterThan(200);
  expect(inkIn(file, 2.5, "green").count, "字幕結束後就沒有字").toBe(0);

  await openCaptionTool(page, "樣式");
  await panel.getByLabel("講到哪個字，哪個字變色").selectOption({ label: "不用" });
  await expect(page.getByRole("button", { name: "復原：關掉逐字變色" })).toBeVisible();
  await expect.poll(green).toBeNull();
});

test("這句的樣子：只有那一句變黃色大字，其他句不變；改回和整部片一樣就恢復", async ({ page, media }) => {
  test.setTimeout(150_000);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.blue, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  await nav(page, "字幕").click();
  await addCaption(page, "平常這一句");
  await nav(page, "時間軸").click();
  for (let index = 0; index < 3; index += 1) await page.getByRole("button", { name: "往後 1 秒" }).click();
  await nav(page, "字幕").click();
  await addCaption(page, "重點在這裡");

  const look = page.getByTestId("caption-look");
  await look.getByLabel("這句的樣子").selectOption({ label: "重點：黃色大字" });
  await expect(page.getByRole("button", { name: "復原：這句的樣式" })).toBeVisible();
  // 自己調：從剛才選的樣子接著改，不會跳回原本的。
  await look.getByLabel("這句的樣子").selectOption({ label: "自己調" });
  await expect(look.getByLabel("字的大小（和整部片比）")).not.toHaveValue("100");
  await expectNoHorizontalOverflow(page);
  await look.getByLabel("這句的樣子").selectOption({ label: "重點：黃色大字" });

  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  const plain = inkIn(file, 1, "white");
  const strong = inkIn(file, 4, "yellow");
  expect(plain.count, "第一句是白字").toBeGreaterThan(200);
  expect(inkIn(file, 1, "yellow").count, "第一句沒有變黃").toBeLessThan(20);
  expect(strong.count, "第二句是黃字").toBeGreaterThan(200);
  expect(strong.tall / plain.tall, "第二句比較大").toBeGreaterThan(1.15);

  await nav(page, "字幕").click();
  await look.getByLabel("這句的樣子").selectOption({ label: "和整部片一樣" });
  await expect(look.getByLabel("這句的樣子")).toHaveValue("same");
  await expect(look.getByLabel("字的大小（和整部片比）")).toHaveCount(0);
});

/** 45 句、每句 0.8 秒：一次最多送 40 句，所以分成兩段。 */
const LONG_TALK = Array.from({ length: 45 }, (_, index) => ({ text: `第${"一二三四五六七八九"[index % 9]}句話說${index + 1}`, timestamp: [index * 0.8, index * 0.8 + 0.7] }));

async function openTranslate(page: Page, video: string) {
  await installTranscript(page, LONG_TALK);
  const captions = await openAutoCaptions(page, video);
  await captions.getByRole("button", { name: "開始辨識" }).click();
  await page.getByTestId("auto-captions-done").getByRole("button", { name: "加到字幕（可復原）" }).click();
  await openCaptionTool(page, "翻譯");
  const panel = page.getByTestId("translate-captions");
  await connect(panel);
  await expect(panel.getByTestId("ai-service-check")).toContainText("連線成功");
  return panel;
}

const partOf = (call: ServiceCall) => call.body as { to: string; part: { index: number; count: number }; lines: Array<{ n: number; t: string }> };
const translated = (call: ServiceCall) => ({
  status: 200,
  body: { ok: true, reply: { lines: partOf(call).lines.map(({ n, t }) => ({ n, t: `Line ${t.replace(/\D/g, "")}` })) }, used: { day: 1, month: 3 }, limits: { day: 40, month: 400 } },
});
const AI_FAILED = { status: 200, body: { ok: false, code: "ai_failed", message: "AI 的回覆格式不對，這次沒有翻譯。可以再按一次。" } };

test("AI 翻譯：只送字幕文字，一段失敗時其他段照樣加上、說是哪一段，再按一次只翻剩下的；一次復原", async ({ page, media }) => {
  test.setTimeout(90_000);
  let broken = true;
  const calls = await fakeService(page, (call) => (broken && partOf(call).part.index === 2 ? AI_FAILED : translated(call)));
  const panel = await openTranslate(page, media.long);
  await panel.getByRole("button", { name: "翻譯 45 句" }).click();
  const result = page.getByTestId("translate-result");
  await expect(result).toContainText("已加上 40 句英文翻譯");
  await expect(page.getByTestId("translate-failures")).toContainText("第 2 段");
  await expect(page.getByTestId("translate-failures")).toContainText("沒有翻譯：AI 的回覆格式不對");
  await expectNoHorizontalOverflow(page);

  // 送出去的只有格式版本、語言、第幾段、每句的編號和文字；通關密語在標頭。
  expect(calls.map((call) => [call.url, call.authorization])).toEqual(Array(2).fill([`${SERVICE}/translate`, `Bearer ${PASSCODE}`]));
  const { lines, ...rest } = partOf(calls[1]!);
  expect(rest).toEqual({ v: 1, to: "en", part: { index: 2, count: 2 } });
  expect(lines).toHaveLength(5);
  expect(lines[0]).toEqual({ n: 1, t: "第五句話說41" });

  broken = false;
  await panel.getByRole("button", { name: "翻譯 5 句" }).click();
  await expect(result).toContainText("已加上 5 句英文翻譯");
  await expect(panel.getByRole("button", { name: "重新翻譯 45 句" })).toBeVisible();
  await openCaptionTool(page, "逐句");
  const items = page.getByTestId("caption-list").getByRole("listitem");
  await expect(items.nth(44)).toContainText("Line 45");
  // 播放頭在開頭：預覽上兩行都有。
  await page.getByRole("button", { name: "復原：翻譯成英文" }).click();
  await expect(items.nth(44)).not.toContainText("Line 45");
  await expect(items.nth(0)).toContainText("Line 1");
  await openCaptionTool(page, "翻譯");
  await panel.getByRole("button", { name: "拿掉全部翻譯（可復原）" }).click();
  await openCaptionTool(page, "逐句");
  await expect(items.nth(0)).not.toContainText("Line 1");
});

test("AI 翻譯：翻到一半離開字幕分頁，前面翻好的會加上；AI 服務是舊版時說要重新部署", async ({ page, media, errors }) => {
  test.setTimeout(90_000);
  let outdated = true;
  await fakeService(page, (call) => {
    if (outdated) return { status: 404, body: { ok: false, code: "not_found", message: "沒有這個路徑（可用：/health、/check、/plan）。" } };
    // 第二段永遠等不到。
    return partOf(call).part.index === 2 ? new Promise(() => undefined) : translated(call);
  });
  const panel = await openTranslate(page, media.long);
  await panel.getByRole("button", { name: "翻譯 45 句" }).click();
  await expect(page.getByTestId("translate-error")).toContainText("重新執行「Deploy AI service」");

  outdated = false;
  await panel.getByRole("button", { name: "翻譯 45 句" }).click();
  const progress = page.getByTestId("translate-progress");
  await expect(progress).toContainText("請 AI 翻譯第 2／2 段");
  // 在字幕分頁裡換到別的工具不會停。
  await openCaptionTool(page, "逐句");
  await openCaptionTool(page, "翻譯");
  await expect(progress).toBeVisible();
  await nav(page, "時間軸").click();
  await expect(page.getByText("前面翻好的 40 句已經加上")).toBeVisible();
  await openCaptionTool(page, "逐句");
  const items = page.getByTestId("caption-list").getByRole("listitem");
  await expect(items.nth(39)).toContainText("Line 40");
  await expect(items.nth(40)).not.toContainText("Line");

  // 404 在主控台會有一行「載入失敗」：這是故意測的，不算頁面錯誤。
  errors.splice(0, errors.length, ...errors.filter((message) => !message.includes("status of 404")));
});

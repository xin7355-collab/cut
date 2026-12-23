import type { Page } from "@playwright/test";
import { connect, fakeService, PASSCODE, SERVICE, type ServiceReply } from "./ai-service";
import { makeFootage, shake } from "./footage";
import { clipButtons, expect, expectNoHorizontalOverflow, openProjectTool, openTool, selectClip } from "./helpers";
import { test } from "./media";

/** 用說的剪：先列出聽到要做什麼，勾好按了才做；聽不懂的老實說，設定好 AI 服務可以請 AI 看。 */

const total = (page: Page, timecode: string) => page.getByText(`/ ${timecode}`, { exact: true });

async function open(page: Page, ...files: string[]) {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles(files);
  await expect(clipButtons(page)).toHaveCount(files.length);
  await openProjectTool(page, "自動");
  const card = page.getByTestId("edit-orders");
  await card.locator("summary").first().click();
  return card;
}

test("一次說好幾件：聽到什麼先列出來，不要的取消、做不到的說原因、聽不懂的老實說；做完一次復原", async ({ page, media }) => {
  const card = await open(page, media.red, media.blue, media.red);
  const box = card.getByLabel("想怎麼改");
  await box.fill("這是我們去澎湖拍的，第 2 段刪掉，改成方形，做成黑白，前面加上標題「三天兩夜」，字幕放大一點，幫我訂便當");
  const list = card.getByRole("list", { name: "會做這些事" });
  await expect(list.getByRole("listitem")).toHaveCount(5);
  // 還沒有字幕：不能勾，下面說怎麼辦。
  const bigger = list.getByRole("checkbox", { name: /字幕放大/ });
  await expect(bigger).toBeDisabled();
  await expect(bigger).not.toBeChecked();
  await expect(list).toContainText("還沒有字幕：到「字幕」用「自動字幕」產生。");
  await expect(card.getByTestId("edit-orders-unknown")).toContainText("沒照做「幫我訂便當」");
  await expect(card.getByTestId("edit-orders-talk")).toHaveText("聽起來只是在說明，沒有要改什麼：「這是我們去澎湖拍的」");
  await expectNoHorizontalOverflow(page);
  // 按下去之前什麼都不會動。
  await expect(clipButtons(page)).toHaveCount(3);

  await list.getByRole("checkbox", { name: /改成 1:1 正方形/ }).uncheck();
  await card.getByRole("button", { name: "照做（3 件，可復原）" }).click();
  await expect(card.getByTestId("edit-orders-done").getByRole("listitem")).toHaveText(["刪掉第 2 段", /黑白/, "開頭加標題「三天兩夜」"]);
  await expect(box, "做完就清空，可以說下一句").toHaveValue("");
  await expect(clipButtons(page)).toHaveCount(2);
  await expect(total(page, "00:06:00")).toBeVisible();
  await selectClip(page, 1);
  await openTool(page, "濾鏡");
  await expect(page.getByTestId("color-picker").getByLabel("濾鏡", { exact: true })).toHaveValue("mono");
  await openProjectTool(page, "自動");
  await expect(card.getByTestId("edit-orders-result")).toBeVisible();

  await page.getByRole("button", { name: "復原：照你說的改" }).click();
  await expect(clipButtons(page)).toHaveCount(3);
  await expect(card.getByTestId("edit-orders-result"), "復原之後不再說「做好了」").toHaveCount(0);
});

test("用講的沒有標點也一件一件列；挑例子來改；都做不到就說原因、影片不動、字留著給你改", async ({ page, media }) => {
  const card = await open(page, media.red, media.blue);
  const box = card.getByLabel("想怎麼改");
  await box.fill("第二段刪掉第一段快一點畫面調亮一點最後加上謝謝觀看");
  await expect(card.getByRole("list", { name: "會做這些事" }).getByRole("listitem")).toHaveText(["刪掉第 2 段", "第 1 段改成 1.25 倍", "自動調亮度、顏色", "最後加上「謝謝觀看」"]);
  // 說別動它：沒有要做的，不是聽不懂，更不能反過來刪掉。
  for (const nothing of ["第二段不要刪", "今天天氣真好"]) {
    await box.fill(nothing);
    await expect(card.getByTestId("edit-orders-nothing")).toHaveText("聽到了，這句沒有要改什麼。");
    await expect(card.getByTestId("edit-orders-talk")).toHaveCount(0);
  }
  await expect(card.getByRole("button", { name: /照做/ })).toHaveCount(0);
  await box.fill("");
  await expect(card.getByTestId("edit-orders-nothing")).toHaveCount(0);
  await card.getByLabel("不知道怎麼說？挑一句來改").selectOption({ label: "最後加上「謝謝觀看」" });
  await expect(box).toHaveValue("最後加上「謝謝觀看」");
  await card.getByLabel("不知道怎麼說？挑一句來改").selectOption({ label: "把沒講話的空白剪掉" });
  await expect(box).toHaveValue("最後加上「謝謝觀看」，把沒講話的空白剪掉");
  await card.getByRole("checkbox", { name: /謝謝觀看/ }).uncheck();
  await card.getByRole("button", { name: "照做（1 件，可復原）" }).click();
  const result = card.getByTestId("edit-orders-result");
  await expect(result).toContainText("都沒有做成，影片沒有變。");
  await expect(result).toContainText("沒有找到夠長的空白");
  await expect(box).toHaveValue("最後加上「謝謝觀看」，把沒講話的空白剪掉");
  await expect(page.getByRole("button", { name: /^復原/ })).toBeDisabled();
  // 改了句子，剛才的結果就收起來。
  await box.fill("最後加上謝謝觀看");
  await expect(result).toHaveCount(0);
});

test("「剪成 15 秒」再說「換一版」：和一鍵卡片同一套，兩邊接得起來", async ({ page, media }) => {
  test.setTimeout(150_000);
  const files = [2, 3, 4].map((place) => makeFootage(media.dir, `orders-${place}.mp4`, { seconds: 7, move: shake(5), place }));
  const card = await open(page, ...files);
  const box = card.getByLabel("想怎麼改");
  await box.fill("剪成 15 秒，做成電影風格");
  await card.getByRole("button", { name: "照做（2 件，可復原）" }).click();
  await expect(card.getByTestId("edit-orders-progress")).toBeVisible();
  const done = card.getByTestId("edit-orders-done");
  await expect(done).toContainText(/剪成 15\.0 秒、\d 段/, { timeout: 90_000 });
  await expect(total(page, "00:15:00")).toBeVisible();
  const names = () => clipButtons(page).evaluateAll((clips) => clips.map((clip) => clip.getAttribute("aria-label")));
  const first = await names();

  await box.fill("不滿意，換一版");
  await card.getByRole("button", { name: "照做（1 件，可復原）" }).click();
  await expect.poll(names, { timeout: 60_000 }).not.toEqual(first);
  await expect(total(page, "00:15:00")).toBeVisible();
  const short = page.getByTestId("auto-short");
  await short.locator("summary").first().click();
  await expect(short.getByRole("button", { name: "換一版（第 3 版）" })).toBeVisible();
  await expect(short.getByLabel(/^剪輯風格/)).toHaveValue("cinema");
  await short.getByRole("button", { name: "恢復剪之前的樣子" }).click();
  await expect(total(page, "00:21:00")).toBeVisible();
});

test("聽不懂的請 AI 來看：只送這句話和影片多長、幾段；AI 列的一樣要勾了按了才做；出錯說清楚", async ({ page, media, errors }) => {
  let reply: ServiceReply = { status: 401, body: { ok: false, code: "unauthorized", message: "通關密語不對" } };
  const calls = await fakeService(page, () => reply);
  const card = await open(page, media.red, media.blue);
  const box = card.getByLabel("想怎麼改");
  const sentence = "第一個鏡頭太拖，讓它俐落一點，然後開場來點氣勢";
  await box.fill(sentence);
  await expect(card.getByTestId("edit-orders-unknown")).toContainText(/^聽不懂.*也可以設定免費的 AI 服務/);
  await expect(card.getByRole("button", { name: /請 AI/ })).toHaveCount(0);
  await connect(card);
  await card.getByRole("button", { name: /請 AI/ }).click();
  await expect(card.getByTestId("edit-orders-error")).toContainText("通關密語");
  errors.splice(0); // 假服務回 401，瀏覽器會在主控台記一筆，是預期的。

  reply = {
    status: 200,
    body: { ok: true, reply: { orders: [{ do: "speed", rate: 2, clip: 1 }, { do: "title", text: "出發囉" }, { do: "song", mood: "epic" }], cannot: "沒辦法讓音樂只在開場。" }, used: { day: 2, month: 3 }, limits: { day: 40, month: 400 } },
  };
  await card.getByRole("button", { name: /請 AI/ }).click();
  await expect(card.getByText("AI 聽懂的是這些")).toBeVisible();
  await expect(card.getByRole("list", { name: "會做這些事" }).getByRole("listitem")).toHaveText([/第 1 段.*2 倍/, "開頭加標題「出發囉」", "背景音樂：放一首內建的（有氣勢）"]);
  await expect(card.getByTestId("edit-orders-hints")).toContainText("沒辦法讓音樂只在開場。");
  await expect(card.getByTestId("edit-orders-unknown")).toHaveCount(0);
  await expect(card).toContainText("AI 次數：今天 2／40");
  await expect(total(page, "00:06:00")).toBeVisible();

  const last = calls.at(-1)!;
  expect(last.url).toBe(`${SERVICE}/orders`);
  expect(last.authorization).toBe(`Bearer ${PASSCODE}`);
  expect(last.body).toEqual({ v: 1, text: sentence, film: { seconds: 6, clips: 2, captions: false, music: false } });

  await card.getByRole("button", { name: "照做（3 件，可復原）" }).click();
  await expect(total(page, "00:04:15")).toBeVisible();
  await expect(card.getByTestId("edit-orders-done").getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "片段：配樂：交響樂終章" })).toBeVisible();
});

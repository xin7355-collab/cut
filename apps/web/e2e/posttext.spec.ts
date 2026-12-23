import type { Page } from "@playwright/test";
import { connect, fakeService, SERVICE, type ServiceReply } from "./ai-service";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openCaptionTool, seekSeconds } from "./helpers";
import { areaColor, downloadVideo, exportVideo, test } from "./media";

/** 發文用的標題、簡介、Hashtag：AI 看字幕寫草稿，複製、放到片頭；草稿留著，網頁被關掉也還在。 */

const POST = {
  titles: ["澎湖三天兩夜這樣玩", "帶小孩去澎湖", "第一次去澎湖就上手"],
  description: "帶兩個小孩去澎湖玩三天，沙灘、海鮮一次滿足。",
  hashtags: ["#澎湖", "#親子旅遊", "#海鮮"],
};
const BODY = "帶兩個小孩去澎湖玩三天，沙灘、海鮮一次滿足。\n\n#澎湖 #親子旅遊 #海鮮";
const written = (used: number): ServiceReply => ({ status: 200, body: { ok: true, reply: POST, used: { day: used, month: used }, limits: { day: 40, month: 400 } } });

async function openPost(page: Page) {
  await nav(page, "匯出").click();
  const card = page.getByTestId("post-text");
  if (!(await card.evaluate((element: HTMLDetailsElement) => element.open))) await card.locator("summary").first().click();
  return card;
}

/** 播放頭現在的位置加一句。 */
async function addCaption(page: Page, text: string) {
  await openCaptionTool(page, "逐句");
  await page.getByRole("button", { name: "＋ 在播放頭新增字幕" }).click();
  await page.getByRole("textbox", { name: "字幕文字" }).fill(text);
}

test("AI 寫標題、簡介、Hashtag：送字幕和自己寫的說明；可以改、複製；重新整理後還在；專案移除就一起刪", async ({ page, media, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const calls = await fakeService(page, () => written(calls.length));
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red, media.blue]);
  await expect(clipButtons(page)).toHaveCount(2);
  let card = await openPost(page);
  const ask = card.getByRole("button", { name: "請 AI 寫標題和簡介" });
  await expect(ask).toBeDisabled();
  await expect(card).toContainText("還沒設定 AI 服務");
  await connect(page, card);
  await expect(card.getByTestId("ai-service-check")).toContainText("連線成功");
  // 沒有字幕、也沒寫在拍什麼：AI 只能亂編，不給按。
  await expect(card).toContainText("沒有東西可以給 AI 看");
  await expect(ask).toBeDisabled();

  // 後面那句先加：送出去的要照時間排。
  await nav(page, "時間軸").click();
  await seekSeconds(page, 4);
  await addCaption(page, "晚餐吃海鮮");
  await nav(page, "時間軸").click();
  for (let index = 0; index < 3; index += 1) await page.getByRole("button", { name: "往前 1 秒" }).click();
  await addCaption(page, "今天去澎湖的沙灘");
  card = await openPost(page);
  await card.getByLabel("這支影片在拍什麼").fill("帶小孩去玩三天");
  await ask.click();
  const draft = card.getByTestId("post-draft");
  await expect(draft.getByRole("radio")).toHaveCount(3);
  expect(calls.map(({ url, body }) => [url, body])).toEqual([[`${SERVICE}/describe`, { v: 1, about: "帶小孩去玩三天", lines: ["今天去澎湖的沙灘", "晚餐吃海鮮"] }]]);
  await expect(draft).toContainText("AI 次數：今天 1／40");
  await expect(draft.getByLabel("簡介和 Hashtag")).toHaveValue(BODY);
  await expectNoHorizontalOverflow(page);

  await draft.getByRole("radio", { name: "帶小孩去澎湖" }).check();
  await draft.getByRole("button", { name: "複製標題" }).click();
  await expect(page.getByText("已複製標題")).toBeVisible();
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  expect(await clipboard()).toBe("帶小孩去澎湖");
  await draft.getByLabel("簡介和 Hashtag").fill(`${BODY} #離島`);
  await draft.getByRole("button", { name: "複製簡介和 Hashtag" }).click();
  await expect(page.getByText("已複製簡介和 Hashtag")).toBeVisible();
  expect((await clipboard()).replace(/\r/g, "")).toBe(`${BODY} #離島`);

  // 切到別的 App 貼標題，回來網頁重開了：草稿、改過的字、選的標題都還在，不用再問一次。
  await nav(page, "專案").click();
  const recent = page.getByRole("listitem").filter({ hasText: "手機剪輯" });
  await expect(recent).toContainText("4 個修改");
  await page.reload();
  await recent.getByRole("button", { name: /^手機剪輯/ }).click();
  card = await openPost(page);
  await expect(card.getByRole("radio", { name: "帶小孩去澎湖" })).toBeChecked();
  await expect(card.getByLabel("簡介和 Hashtag")).toHaveValue(`${BODY} #離島`);
  await expect(card.getByLabel("這支影片在拍什麼")).toHaveValue("帶小孩去玩三天");
  expect(calls).toHaveLength(1);

  await nav(page, "專案").click();
  page.once("dialog", (dialog) => void dialog.accept());
  await recent.getByRole("button", { name: /^移除/ }).click();
  await expect(recent).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("cut.post"))).toBeNull();
});

test("放到片頭：輸出的影片裡看得到；再選別的標題是換掉，不會疊兩個；AI 失敗時說清楚、舊的草稿還在", async ({ page, media, errors }) => {
  test.setTimeout(150_000);
  let reply = written(1);
  await fakeService(page, () => reply);
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.blue]);
  await expect(clipButtons(page)).toHaveCount(1);
  const card = await openPost(page);
  await connect(page, card);
  await card.getByLabel("這支影片在拍什麼").fill("去澎湖");
  await card.getByRole("button", { name: "請 AI 寫標題和簡介" }).click();
  const draft = card.getByTestId("post-draft");
  await draft.getByRole("button", { name: "放到片頭" }).click();
  await expect(page.getByText(/^已放到影片開頭（可復原）/)).toBeVisible();
  await draft.getByRole("button", { name: "放到片頭" }).click();
  await expect(page.getByText("影片開頭已經是這個標題了。")).toBeVisible();
  await draft.getByRole("radio", { name: "帶小孩去澎湖" }).check();
  await draft.getByRole("button", { name: "放到片頭" }).click();
  await expect(page.getByText(/^影片開頭的標題換成這個了/)).toBeVisible();

  reply = { status: 502, body: { ok: false, code: "ai_failed", message: "AI 連續幾次都沒寫好，請再按一次。" } };
  await card.getByRole("button", { name: "重新寫一份" }).click();
  await expect(card.getByTestId("post-text-error")).toContainText("AI 連續幾次都沒寫好", { timeout: 20_000 });
  await expect(draft.getByRole("radio", { name: "帶小孩去澎湖" })).toBeChecked();
  errors.splice(0); // 假服務回 502，瀏覽器會在主控台記一筆，是預期的。

  await nav(page, "時間軸").click();
  await expect(page.getByRole("button", { name: /^字卡：/ })).toHaveCount(1);
  await exportVideo(page, "720p");
  const file = await downloadVideo(page);
  // 藍色影片上的黃色大標題：上面中間那塊的紅色變多；3 秒的影片只到標題結束。
  const [red] = areaColor(file, 1.5, { x: 440, y: 60, width: 400, height: 90 });
  expect(red).toBeGreaterThan(60);
});

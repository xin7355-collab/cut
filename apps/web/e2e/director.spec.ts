import type { Page, Route } from "@playwright/test";
import { openAutoCaptions } from "./autocaptions-steps";
import { clipButtons, expect, expectNoHorizontalOverflow, nav, openProjectTool } from "./helpers";
import { makeTalkVideo, test } from "./media";

/**
 * 逐字稿（30 fps 的影格上）：1 大家好 0.2–1.0、2 嗯 1.2–1.6、3 今天介紹澎湖 1.8–3.5、4 今天要介紹澎湖的海 3.7–5.8。
 * 本機規則：2 只有語助詞；3 和 4 是同一句重講（相隔 0.2 秒），剪掉前面那次。
 * 句子之間的停頓都只有 0.2 秒（不到要留的 0.25 秒），剪的範圍剛好是句子本身，秒數算得出來。
 */
const TRANSCRIPT = [
  { text: "大家好", timestamp: [0.2, 1.0] },
  { text: "嗯", timestamp: [1.2, 1.6] },
  { text: "今天介紹澎湖", timestamp: [1.8, 3.5] },
  { text: "今天要介紹澎湖的海", timestamp: [3.7, 5.8] },
];

const SERVICE = "https://ai.e2e.test";
const PASSCODE = "e2e-passcode-1234";
// 服務是別的網域：瀏覽器要看到這些標頭才肯把回應交給網頁（Authorization 不能用 * 帶過）。
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };

/** 假的辨識器：直接回上面的逐字稿（E2E 不下載真的模型）。 */
async function installTranscript(page: Page) {
  await page.addInitScript((chunks) => {
    (window as unknown as Record<string, unknown>).__CUT_E2E_FAKE_SPEECH__ = async () => ({
      chunks,
      info: {
        device: "wasm", dtypes: { encoder_model: "q8", decoder_model_merged: "q8" }, cached: true,
        downloadedBytes: 0, downloadMs: 0, loadMs: 10, warmupMs: 0, recognizeMs: 10, windows: 1,
      },
    });
  }, TRANSCRIPT);
}

/** 選一支 6 秒的影片、自動字幕加進 4 句，回到時間軸打開「AI 剪輯導演」。 */
async function openDirector(page: Page, dir: string) {
  await installTranscript(page);
  const captions = await openAutoCaptions(page, makeTalkVideo(dir, "talk.mp4", 6, "'0.1*sin(2*PI*440*t)'"));
  await captions.getByRole("button", { name: "開始辨識" }).click();
  const done = page.getByTestId("auto-captions-done");
  await done.getByRole("button", { name: "加到字幕（可復原）" }).click();
  await expect(done).toContainText("已加入 4 句字幕");
  await nav(page, "時間軸").click();
  await openProjectTool(page, "自動");
  const panel = page.getByTestId("ai-director");
  await panel.getByText("AI 剪輯導演").click();
  return panel;
}

interface PlanCall {
  body: Record<string, unknown>;
  authorization: string | undefined;
  url: string;
}

/** 假的 AI 服務：/check 回狀態、/plan 回 reply()；收到的請求記在 calls。 */
async function fakeService(page: Page, reply: () => { status: number; body: unknown }) {
  const calls: PlanCall[] = [];
  await page.route(`${SERVICE}/**`, async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const path = new URL(request.url()).pathname;
    if (path === "/check") {
      return route.fulfill({ status: 200, headers: CORS, json: { ok: true, v: 1, provider: "groq", models: 3, used: { day: 0, month: 2 }, limits: { day: 40, month: 400 } } });
    }
    calls.push({ body: request.postDataJSON() as Record<string, unknown>, authorization: request.headers().authorization, url: request.url() });
    const { status, body } = reply();
    // 真的服務等 AI 時會先送空白保持連線：網頁要能處理 JSON 前面的空白。
    return route.fulfill({ status, headers: { ...CORS, "Content-Type": "application/json" }, body: `   ${JSON.stringify(body)}` });
  });
  return calls;
}

async function connect(page: Page, panel: ReturnType<Page["getByTestId"]>, passcode = PASSCODE) {
  const settings = panel.getByTestId("ai-service-settings");
  // 已經展開時再點標題會收起來。
  if ((await settings.getAttribute("open")) === null) await settings.locator("summary").click();
  await settings.getByLabel("通關密語").fill(passcode);
  await settings.getByLabel("服務網址").fill(SERVICE);
  await settings.getByRole("button", { name: "儲存並測試連線" }).click();
  return settings;
}

test("AI 剪輯導演：本機整理挑出語助詞和重講的句子，可以逐句取消，剪完字幕跟著移、一次復原", async ({ page, media }) => {
  test.setTimeout(90_000);
  const panel = await openDirector(page, media.dir);
  await panel.getByLabel("誰來挑").selectOption("local");
  // 本機整理不需要 AI 的選項。
  await expect(panel.getByLabel("剪完大約多長")).toHaveCount(0);
  await panel.getByRole("button", { name: "產生剪輯建議" }).click();

  const rows = page.getByTestId("ai-director-lines").getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("嗯");
  await expect(rows.nth(0)).toContainText("0:01.2・只有語助詞・本機");
  await expect(rows.nth(1)).toContainText("今天介紹澎湖");
  await expect(rows.nth(1)).toContainText("重講：留下後面那次");
  const summary = page.getByTestId("ai-director-summary");
  await expect(summary).toContainText("建議剪掉 2 句；勾選的 2 句共 2.3 秒");
  await expect(summary).toContainText("影片約 6.0 秒 → 3.7 秒");
  // 兩句連在一起：時間軸上是一整段紅色。
  await expect(page.getByTestId("cut-mark")).toHaveCount(1);
  await expectNoHorizontalOverflow(page);

  // 取消勾選重講的那句：只剪語助詞 1.2～1.6 秒。
  const retake = panel.getByLabel("剪掉 0:01.8 今天介紹澎湖");
  await retake.uncheck();
  await expect(summary).toContainText("勾選的 1 句共 0.4 秒");
  await retake.check();

  await page.getByTestId("ai-director-result").getByRole("button", { name: "剪掉勾選的 2 句（可復原）" }).click();
  await expect(page.getByText("已剪掉 2 句，共 2.3 秒。")).toBeVisible();
  await expect(clipButtons(page)).toHaveCount(2);
  await expect(page.getByTestId("cut-mark")).toHaveCount(0);
  await expect(page.getByText("/ 00:03:21")).toBeVisible();

  await nav(page, "字幕").click();
  const list = page.getByTestId("caption-list");
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list.getByRole("listitem").nth(0)).toContainText("大家好");
  await expect(list.getByRole("listitem").nth(1)).toContainText("今天要介紹澎湖的海");
  // 整批（剪片段＋字幕跟著移）一次復原。
  await page.getByRole("button", { name: "復原：本機整理逐字稿" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(4);
  await nav(page, "時間軸").click();
  await expect(clipButtons(page)).toHaveCount(1);
  await expect(page.getByText("/ 00:06:00")).toBeVisible();
});

test("AI 剪輯導演：只把字幕文字和秒數送到自己的 AI 服務，AI 挑的和本機挑的一起列出", async ({ page, media }) => {
  test.setTimeout(90_000);
  const calls = await fakeService(page, () => ({
    status: 200,
    body: { ok: true, reply: { summary: "開場寒暄可以剪", remove: [{ from: 1, to: 1, why: "開場寒暄" }] }, used: { day: 1, month: 3 }, limits: { day: 40, month: 400 } },
  }));
  const panel = await openDirector(page, media.dir);
  const settings = await connect(page, panel);
  await expect(settings.getByTestId("ai-service-check")).toContainText("連線成功：groq，可用模型 3 個；今天 0／40 次、本月 2／400 次。");

  await panel.getByLabel("誰來挑").selectOption("ai");
  await panel.getByLabel("剪完大約多長").selectOption({ label: "約 30 秒" });
  await panel.getByRole("button", { name: "產生剪輯建議" }).click();

  const rows = page.getByTestId("ai-director-lines").getByRole("listitem");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("大家好");
  await expect(rows.nth(0)).toContainText("開場寒暄・AI");
  await expect(rows.nth(1)).toContainText("只有語助詞・本機");
  await expect(rows.nth(2)).toContainText("重講：留下後面那次・本機");
  await expect(page.getByTestId("ai-director-result")).toContainText("AI：開場寒暄可以剪");
  await expect(page.getByTestId("ai-director-usage")).toHaveText("AI 次數：今天 1／40 次、本月 3／400 次");
  await expect(page.getByTestId("ai-director-summary")).toContainText("勾選的 3 句共 3.3 秒");
  await expectNoHorizontalOverflow(page);

  // 送出去的只有格式版本、風格、長度、第幾段、每句的編號／秒數／文字；通關密語在標頭、不在網址。
  expect(calls).toHaveLength(1);
  expect(calls[0]!.authorization).toBe(`Bearer ${PASSCODE}`);
  expect(calls[0]!.url).toBe(`${SERVICE}/plan`);
  expect(calls[0]!.body).toEqual({
    v: 1,
    style: "highlights",
    target: 30,
    part: { index: 1, count: 1 },
    lines: [
      { n: 1, d: 0.8, t: "大家好" },
      { n: 2, d: 0.4, t: "嗯" },
      { n: 3, d: 1.7, t: "今天介紹澎湖" },
      { n: 4, d: 2.1, t: "今天要介紹澎湖的海" },
    ],
  });

  await page.getByTestId("ai-director-result").getByRole("button", { name: "剪掉勾選的 3 句（可復原）" }).click();
  await expect(page.getByText("已剪掉 3 句，共 3.3 秒。")).toBeVisible();
  await expect(page.getByText("/ 00:02:21")).toBeVisible();
  await expect(page.getByRole("button", { name: "復原：AI 剪輯導演" })).toBeVisible();
});

test("AI 剪輯導演：還沒設定、通關密語不對、次數用完、AI 失敗，都說明能做什麼", async ({ page, media, errors }) => {
  test.setTimeout(90_000);
  let reply = { status: 401, body: { ok: false, code: "unauthorized", message: "通關密語不對：到「AI 服務設定」重新輸入（要跟 GitHub Secret CUT_AI_PASSCODE 一模一樣）。" } };
  await fakeService(page, () => reply);
  const panel = await openDirector(page, media.dir);
  await panel.getByLabel("誰來挑").selectOption("ai");
  // 部署的網頁可能已經帶著服務網址：那就是缺通關密語。兩種都要擋住按鈕、說明怎麼辦。
  await expect(panel).toContainText(/還沒(設定 AI 服務|輸入通關密語)：到下面的「AI 服務設定」設定好，或先改用「本機整理」。/);
  await expect(panel.getByRole("button", { name: "產生剪輯建議" })).toBeDisabled();

  // iPhone 鍵盤的智慧型標點會把 ' 換成 ’：瀏覽器送不出這種標頭，丟的錯和斷線一樣。要說清楚原因、不送出，不能說成「連不到」。
  let sent = 0;
  page.on("request", (request) => {
    if (request.url().startsWith(SERVICE)) sent += 1;
  });
  const settings = await connect(page, panel, "it’s-my-passcode-2026");
  await expect(settings.getByTestId("ai-service-check")).toContainText("只能用英文字母、數字和符號");
  await expect(settings.getByTestId("ai-service-check")).not.toContainText("連不到");
  expect(sent).toBe(0);

  await connect(page, panel);
  await expect(settings.getByTestId("ai-service-check")).toContainText("連線成功");
  await panel.getByRole("button", { name: "產生剪輯建議" }).click();
  const error = page.getByTestId("ai-director-error");
  await expect(error).toContainText("通關密語不對");

  reply = { status: 429, body: { ok: false, code: "quota_day", message: "今天的 AI 次數（40 次）用完了，明天（台灣時間 0 點）恢復。不用 AI 的「本機整理」仍可使用。" } };
  await panel.getByRole("button", { name: "產生剪輯建議" }).click();
  await expect(error).toContainText("今天的 AI 次數（40 次）用完了");

  reply = { status: 200, body: { ok: false, code: "ai_failed", message: "AI 這次沒有回覆可用的結果，可以稍後再按一次，或先用「本機整理」。" } };
  await panel.getByRole("button", { name: "產生剪輯建議" }).click();
  await expect(error).toContainText("AI 這次沒有回覆可用的結果");
  // 一句都沒拿到時不會出現空的結果畫面。
  await expect(page.getByTestId("ai-director-result")).toHaveCount(0);

  // 錯誤回應（401、429）在主控台會有一行「載入失敗」：這是故意測的，不算頁面錯誤。
  const expected = /Failed to load resource: the server responded with a status of (401|429)/;
  errors.splice(0, errors.length, ...errors.filter((message) => !expected.test(message)));
});

test("AI 剪輯導演：還沒有字幕時說要先產生字幕", async ({ page, media }) => {
  await page.goto("./");
  await page.getByTestId("video-input").setInputFiles([media.red]);
  await expect(clipButtons(page)).toHaveCount(1);
  await openProjectTool(page, "自動");
  const panel = page.getByTestId("ai-director");
  await panel.getByText("AI 剪輯導演").click();
  await expect(page.getByTestId("ai-director-no-captions")).toContainText("先到「字幕」分頁用「自動字幕」產生");
  await expect(panel.getByRole("button", { name: "產生剪輯建議" })).toHaveCount(0);
});

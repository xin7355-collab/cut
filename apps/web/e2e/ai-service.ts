import type { Locator, Page, Route } from "@playwright/test";

/** AI 功能（剪輯導演、翻譯）E2E 共用：假的逐字稿、假的 AI 服務。 */

export const SERVICE = "https://ai.e2e.test";
export const PASSCODE = "e2e-passcode-1234";
// 服務是別的網域：瀏覽器要看到這些標頭才肯把回應交給網頁（Authorization 不能用 * 帶過）。
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };

export interface TranscriptChunk {
  text: string;
  timestamp: number[];
}

/** 假的辨識器：直接回固定的逐字稿（E2E 不下載真的模型）。 */
export async function installTranscript(page: Page, transcript: readonly TranscriptChunk[]) {
  await page.addInitScript((chunks) => {
    (window as unknown as Record<string, unknown>).__CUT_E2E_FAKE_SPEECH__ = async () => ({
      chunks,
      info: {
        device: "wasm", dtypes: { encoder_model: "q8", decoder_model_merged: "q8" }, cached: true,
        downloadedBytes: 0, downloadMs: 0, loadMs: 10, warmupMs: 0, recognizeMs: 10, windows: 1,
      },
    });
  }, transcript);
}

export interface ServiceCall {
  body: Record<string, unknown>;
  authorization: string | undefined;
  url: string;
}

export interface ServiceReply {
  status: number;
  body: unknown;
}

/** 假的 AI 服務：/check 回狀態，其他路徑回 reply()；收到的請求記在 calls。 */
export async function fakeService(page: Page, reply: (call: ServiceCall) => ServiceReply | Promise<ServiceReply>) {
  const calls: ServiceCall[] = [];
  await page.route(`${SERVICE}/**`, async (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    const path = new URL(request.url()).pathname;
    if (path === "/check") {
      return route.fulfill({ status: 200, headers: CORS, json: { ok: true, v: 1, provider: "groq", models: 3, used: { day: 0, month: 2 }, limits: { day: 40, month: 400 } } });
    }
    const call = { body: request.postDataJSON() as Record<string, unknown>, authorization: request.headers().authorization, url: request.url() };
    calls.push(call);
    const { status, body } = await reply(call);
    // 真的服務等 AI 時會先送空白保持連線：網頁要能處理 JSON 前面的空白。
    return route.fulfill({ status, headers: { ...CORS, "Content-Type": "application/json" }, body: `   ${JSON.stringify(body)}` });
  });
  return calls;
}

export async function connect(page: Page, panel: Locator, passcode = PASSCODE) {
  const settings = panel.getByTestId("ai-service-settings");
  // 已經展開時再點標題會收起來。
  if ((await settings.getAttribute("open")) === null) await settings.locator("summary").click();
  await settings.getByLabel("通關密語").fill(passcode);
  await settings.getByLabel("服務網址").fill(SERVICE);
  await settings.getByRole("button", { name: "儲存並測試連線" }).click();
  return settings;
}

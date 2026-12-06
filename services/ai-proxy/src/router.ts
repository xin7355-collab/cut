import type { Deps } from "./app";
import type { RouterOptions, RouterMessage, RouterChatOptions } from "./vendor/model_router.cjs";

/** 跟 vendor/model_router.cjs 的 ModelRouter 同形狀；測試傳真的 ModelRouter（用 require 載入）＋假的 fetch。 */
export type RouterClass = new (provider: string, options?: RouterOptions) => {
  chat(tier: "smart", messages: RouterMessage[], options: RouterChatOptions): Promise<string>;
  models(refresh?: boolean): Promise<string[]>;
};

/**
 * 一次 /plan 最多送幾次 AI 請求（含重試、換模型）。router 預設 12；這裡更低，
 * 因為每一次都佔用免費層的每分鐘額度，失敗太多次不如讓使用者稍後再按。
 */
export const MAX_CALLS = 6;

/**
 * 每個請求各自 new 一個 router：同一個 Worker 可能同時處理兩個請求，共用一個物件會共用「已送幾次」的計數。
 * 冷卻紀錄（哪個模型正在限流）由 router 放在模組層級，所以照樣跨請求共用。
 * 等級固定用 smart：挑段落要讀懂上下文；不合格時 router 會自動升級到 best。
 */
export function routerDeps(Router: RouterClass, extra: RouterOptions = {}): Pick<Deps, "chat" | "models"> {
  return {
    chat: (provider, key, messages, options) =>
      new Router(provider, { ...extra, keys: [key], maxCalls: MAX_CALLS }).chat("smart", messages, options),
    models: async (provider, key) => (await new Router(provider, { ...extra, keys: [key] }).models(true)).length,
  };
}

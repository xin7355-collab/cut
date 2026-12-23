import { vi } from "vitest";
import type { ServiceSettings } from "./aiService";

/** 單元測試用的假 AI 服務（剪輯導演、翻譯共用）。 */

export const SETTINGS: ServiceSettings = { url: "https://cut-ai.example.workers.dev", customUrl: "", passcode: "correct-horse-battery" };

type Handler = (body: Record<string, unknown> | null, init: RequestInit, url: string) => Response | Promise<Response>;

export function fakeFetch(handler: Handler) {
  const calls: Array<{ url: string; init: RequestInit; body: Record<string, unknown> | null }> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ url, init, body });
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return await handler(body, init, url);
    } finally {
      inFlight -= 1;
    }
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls, maxInFlight: () => maxInFlight };
}

/** 服務端會先送空白保持連線，最後才送 JSON。 */
export const ok = (reply: unknown, used = { day: 1, month: 1 }) =>
  new Response(`   ${JSON.stringify({ ok: true, reply, used, limits: { day: 40, month: 400 } })}`, { status: 200 });
export const failure = (status: number, code: string, message: string) => Response.json({ ok: false, code, message }, { status });

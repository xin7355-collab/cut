import { MAX_LINES } from "@cut/director-protocol";
import { describe, expect, it, vi } from "vitest";
import { planParts, type Line } from "./director";
import {
  AI_PASSCODE_KEY, AI_URL_KEY, RETRY_DELAYS_MS, ServiceError, askDirector, checkService, loadServiceSettings, normalizeServiceUrl, saveServiceSettings,
  type ServiceSettings,
} from "./directorService";

const SETTINGS: ServiceSettings = { url: "https://cut-ai.example.workers.dev", customUrl: "", passcode: "correct-horse-battery" };

function lines(count: number, prefix = "句子"): Line[] {
  return Array.from({ length: count }, (_, index) => ({ id: `c${index + 1}`, start: index * 2, end: index * 2 + 1.5, text: `${prefix}${index + 1}` }));
}

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

type Handler = (body: Record<string, unknown> | null, init: RequestInit, url: string) => Response | Promise<Response>;

function fakeFetch(handler: Handler) {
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

const ok = (reply: unknown, used = { day: 1, month: 1 }) =>
  new Response(`   ${JSON.stringify({ ok: true, reply, used, limits: { day: 40, month: 400 } })}`, { status: 200 });
const failure = (status: number, code: string, message: string) => Response.json({ ok: false, code, message }, { status });

describe("服務網址與設定", () => {
  it("只收 https 的網站根網址（本機測試可用 http://localhost）", () => {
    expect(normalizeServiceUrl(" https://cut-ai.abc.workers.dev/ ")).toBe("https://cut-ai.abc.workers.dev");
    expect(normalizeServiceUrl("http://localhost:8787")).toBe("http://localhost:8787");
    expect(normalizeServiceUrl("")).toBe("");
    expect(normalizeServiceUrl("http://cut-ai.abc.workers.dev")).toBeNull();
    expect(normalizeServiceUrl("https://evil.example/collect")).toBeNull();
    expect(normalizeServiceUrl("https://cut-ai.abc.workers.dev/?x=1")).toBeNull();
    expect(normalizeServiceUrl("cut-ai.abc.workers.dev")).toBeNull();
  });

  it("自己填的網址優先，沒填用部署時寫進網頁的；看不懂的舊值當沒填", () => {
    expect(loadServiceSettings(memoryStorage(), "https://built.in")).toEqual({ url: "https://built.in", customUrl: "", passcode: "" });
    const storage = memoryStorage({ [AI_URL_KEY]: "https://mine.example", [AI_PASSCODE_KEY]: " pass-with-spaces \n" });
    expect(loadServiceSettings(storage, "https://built.in")).toEqual({ url: "https://mine.example", customUrl: "https://mine.example", passcode: "pass-with-spaces" });
    expect(loadServiceSettings(memoryStorage({ [AI_URL_KEY]: "http://bad.example" }), "").url).toBe("");
    expect(loadServiceSettings(null, "https://built.in").url).toBe("https://built.in");
  });

  it("儲存：清空就刪掉；存不進去（私密瀏覽）回 false", () => {
    const storage = memoryStorage({ [AI_URL_KEY]: "https://old.example" });
    expect(saveServiceSettings({ customUrl: "", passcode: "abcdefghijklm" }, storage)).toBe(true);
    expect([...storage.map.entries()]).toEqual([[AI_PASSCODE_KEY, "abcdefghijklm"]]);
    const broken = { setItem: () => { throw new Error("QuotaExceededError"); }, removeItem: () => undefined };
    expect(saveServiceSettings({ customUrl: "", passcode: "x" }, broken)).toBe(false);
  });
});

describe("checkService", () => {
  it("通關密語放在標頭（不在網址），回報供應商、模型數、次數", async () => {
    const service = fakeFetch(() => Response.json({ ok: true, v: 1, provider: "groq", models: 4, used: { day: 2, month: 9 }, limits: { day: 40, month: 400 } }));
    await expect(checkService(SETTINGS, { fetch: service.fetch })).resolves.toEqual({
      provider: "groq", models: 4, used: { day: 2, month: 9 }, limits: { day: 40, month: 400 }, versionMatches: true,
    });
    const [call] = service.calls;
    expect(call!.url).toBe("https://cut-ai.example.workers.dev/check");
    expect(new Headers(call!.init.headers).get("Authorization")).toBe("Bearer correct-horse-battery");
    expect(call!.url).not.toContain("correct-horse");
  });

  it("錯誤用服務給的中文說明；網址填錯（回網頁）時說要檢查網址；還沒設定就不送", async () => {
    const denied = fakeFetch(() => failure(401, "unauthorized", "通關密語不對：到「AI 服務設定」重新輸入。"));
    await expect(checkService(SETTINGS, { fetch: denied.fetch })).rejects.toMatchObject({ code: "unauthorized", message: expect.stringContaining("通關密語不對") });
    const html = fakeFetch(() => new Response("<html>Not our service</html>", { status: 200 }));
    await expect(checkService(SETTINGS, { fetch: html.fetch })).rejects.toMatchObject({ code: "bad_response", message: expect.stringContaining("網址") });
    const unused = fakeFetch(() => Response.json({}));
    await expect(checkService({ ...SETTINGS, url: "" }, { fetch: unused.fetch })).rejects.toMatchObject({ code: "not_set" });
    await expect(checkService({ ...SETTINGS, passcode: "" }, { fetch: unused.fetch })).rejects.toMatchObject({ code: "no_passcode" });
    // 中文、彎引號的密語瀏覽器根本送不出去（丟的錯和斷線一樣）：先擋下並說原因，不當成網路問題重試。
    for (const passcode of ["掌鏡的通關密語一二三四五", "it’s-my-passcode-2026"]) {
      await expect(checkService({ ...SETTINGS, passcode }, { fetch: unused.fetch }))
        .rejects.toMatchObject({ code: "bad_passcode", retryable: false, message: expect.stringContaining("只能用英文字母、數字和符號") });
    }
    expect(unused.calls).toHaveLength(0);
    const old = fakeFetch(() => Response.json({ ok: true, v: 0, provider: "groq", models: 1, used: { day: 0, month: 0 }, limits: { day: 1, month: 1 } }));
    expect((await checkService(SETTINGS, { fetch: old.fetch })).versionMatches).toBe(false);
  });
});

describe("askDirector", () => {
  // 每段 MAX_LINES 句：3 段。
  const parts = planParts(lines(MAX_LINES * 2 + 5), "highlights", null);

  it("一段一段送（不同時送），每段的編號換回那一段的句子；只送編號、秒數、文字", async () => {
    expect(parts).toHaveLength(3);
    const service = fakeFetch((body) => ok({ summary: `第${(body!.part as { index: number }).index}段`, remove: [{ from: 1, to: 2, why: "離題" }] }));
    const answer = await askDirector(SETTINGS, parts, { fetch: service.fetch });
    expect(service.maxInFlight()).toBe(1);
    expect(service.calls.map((call) => call.body)).toEqual(parts.map((part) => part.request));
    expect(Object.keys((service.calls[0]!.body!.lines as object[])[0]!)).toEqual(["n", "d", "t"]);
    expect([...answer.verdicts.keys()]).toEqual(["c1", "c2", `c${MAX_LINES + 1}`, `c${MAX_LINES + 2}`, `c${MAX_LINES * 2 + 1}`, `c${MAX_LINES * 2 + 2}`]);
    expect(answer.verdicts.get("c1")).toEqual({ reason: "離題", source: "ai" });
    expect(answer.summaries).toEqual(["第1段", "第2段", "第3段"]);
    expect(answer.failures).toEqual([]);
    expect(answer.used).toEqual({ day: 1, month: 1 });
  });

  it("連線斷掉：等 2 秒、4 秒再試同一段（指數退避），進度會說第幾次重試", async () => {
    let attempts = 0;
    const service = fakeFetch(() => {
      attempts += 1;
      if (attempts <= 2) throw new TypeError("Load failed");
      return ok({ summary: "", remove: [] });
    });
    const sleep = vi.fn(async () => undefined);
    const progress: unknown[] = [];
    await askDirector(SETTINGS, parts.slice(0, 1), { fetch: service.fetch, sleep, onProgress: (item) => progress.push(item) });
    expect(sleep.mock.calls).toEqual(RETRY_DELAYS_MS.map((ms) => [ms]));
    expect(progress).toEqual([{ part: 1, parts: 1, retry: 0 }, { part: 1, parts: 1, retry: 1 }, { part: 1, parts: 1, retry: 2 }]);

    const down = fakeFetch(() => { throw new TypeError("Load failed"); });
    await expect(askDirector(SETTINGS, parts.slice(0, 1), { fetch: down.fetch, sleep })).rejects.toMatchObject({ code: "network" });
    expect(down.calls).toHaveLength(1 + RETRY_DELAYS_MS.length);
  });

  it("某一段 AI 回不出合格的建議：跳過那段、說是哪一段，其他段照用；手機這邊也會擋超出範圍的編號", async () => {
    const service = fakeFetch((body) => {
      const index = (body!.part as { index: number }).index;
      if (index === 2) return Response.json({ ok: false, code: "ai_failed", message: "AI 這次沒有回覆可用的結果" });
      if (index === 3) return ok({ summary: "", remove: [{ from: 1, to: 999, why: "亂講" }] });
      return ok({ summary: "", remove: [{ from: 3, to: 3, why: "重複" }] });
    });
    const answer = await askDirector(SETTINGS, parts, { fetch: service.fetch });
    expect([...answer.verdicts.keys()]).toEqual(["c3"]);
    expect(answer.failures.map((item) => [item.index, item.message])).toEqual([
      [2, "AI 這次沒有回覆可用的結果"],
      [3, "AI 的回覆格式不對，這段沒有建議。"],
    ]);
    expect(answer.failures[0]!.start).toBe(parts[1]!.lines[0]!.start);
  });

  it("每一段都失敗：丟錯誤，不交出空的結果", async () => {
    const service = fakeFetch(() => Response.json({ ok: false, code: "ai_failed", message: "AI 這次沒有回覆可用的結果" }));
    await expect(askDirector(SETTINGS, parts, { fetch: service.fetch })).rejects.toBeInstanceOf(ServiceError);
  });

  it("次數用完：第一段就用完直接說；中途用完保留前面的結果，沒送出的段落記成失敗", async () => {
    const quota = "今天的 AI 次數（40 次）用完了，明天（台灣時間 0 點）恢復。";
    const first = fakeFetch(() => failure(429, "quota_day", quota));
    await expect(askDirector(SETTINGS, parts, { fetch: first.fetch, sleep: async () => undefined })).rejects.toMatchObject({ code: "quota_day", message: quota });
    expect(first.calls).toHaveLength(1);

    const later = fakeFetch((body) => ((body!.part as { index: number }).index === 1 ? ok({ summary: "", remove: [{ from: 1, to: 1, why: "寒暄" }] }) : failure(429, "quota_day", quota)));
    const answer = await askDirector(SETTINGS, parts, { fetch: later.fetch, sleep: async () => undefined });
    expect([...answer.verdicts.keys()]).toEqual(["c1"]);
    expect(answer.failures.map((item) => item.index)).toEqual([2, 3]);
    expect(answer.failures[0]!.message).toBe(quota);
    expect(later.calls).toHaveLength(2);
  });

  it("按取消：停在目前這段，不再送下一段", async () => {
    const controller = new AbortController();
    const service = fakeFetch((_body, init) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      controller.abort();
    }));
    await expect(askDirector(SETTINGS, parts, { fetch: service.fetch, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(service.calls).toHaveLength(1);
  });
});

import { createRequire } from "node:module";
import {
  MAX_BODY_BYTES, MAX_ORDER_TOKENS, MAX_POST_TOKENS, MAX_REPLY_TOKENS, MAX_SCRIPT_TOKENS, MAX_TRANSLATE_TOKENS, ordersMessages, planMessages, postMessages, scriptMessages,
  translateMessages, type OrdersRequest, type PlanRequest, type PostRequest, type ScriptRequest, type TranslateRequest,
} from "@cut/director-protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handle, type Deps, type Env } from "./app";
import { consume, peek, type CounterStore } from "./quota";
import { MAX_CALLS, routerDeps, type RouterClass } from "./router";

const ORIGIN = "https://xin7355-collab.github.io";
const PASSCODE = "correct-horse-battery";
const VALID_REPLY = '{"summary":"剪掉語助詞","remove":[{"from":2,"to":2,"why":"只有語助詞"}]}';

function env(patch: Partial<Env> = {}): Env {
  return {
    ALLOWED_ORIGINS: `${ORIGIN}, http://localhost:4173`,
    AI_PROVIDER: "groq",
    DAILY_LIMIT: "3",
    MONTHLY_LIMIT: "10",
    CUT_AI_PASSCODE: PASSCODE,
    GROQ_API_KEY: "test-groq-key",
    ...patch,
  };
}

function memoryUsage() {
  const counts = new Map<string, number>();
  const store: CounterStore = {
    get: (period) => counts.get(period) ?? 0,
    set: (period, count) => void counts.set(period, count),
    keepOnly: (periods) => {
      for (const period of [...counts.keys()]) if (!periods.includes(period)) counts.delete(period);
    },
  };
  return { counts, stub: { consume: async (...args: Parameters<typeof consume> extends [unknown, ...infer R] ? R : never) => consume(store, ...args), peek: async (keys: Parameters<typeof peek>[1]) => peek(store, keys) } };
}

function makeDeps(patch: Partial<Deps> = {}) {
  const usage = memoryUsage();
  const chat = vi.fn<Deps["chat"]>(async () => VALID_REPLY);
  const models = vi.fn<Deps["models"]>(async () => 5);
  const deps: Deps = { now: () => Date.UTC(2026, 11, 6, 3), usage: () => usage.stub, chat, models, ...patch };
  return { deps, chat, models, counts: usage.counts };
}

function planRequest(patch: Partial<PlanRequest> = {}): PlanRequest {
  return {
    v: 1,
    style: "highlights",
    target: null,
    part: { index: 1, count: 1 },
    lines: [
      { n: 1, d: 2, t: "大家好，今天去澎湖" },
      { n: 2, d: 1, t: "嗯" },
      { n: 3, d: 3, t: "先去吉貝島玩水" },
    ],
    ...patch,
  };
}

function request(path: string, init: { method?: string; body?: string; passcode?: string | null; origin?: string | null; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { ...init.headers };
  if (init.origin !== null) headers.Origin = init.origin ?? ORIGIN;
  if (init.passcode !== null) headers.Authorization = `Bearer ${init.passcode ?? PASSCODE}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  return new Request(`https://cut-ai.example.workers.dev${path}`, { method: init.method ?? (init.body === undefined ? "GET" : "POST"), headers, body: init.body });
}

const plan = (body: unknown = planRequest(), init: Parameters<typeof request>[1] = {}) =>
  request("/plan", { ...init, method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

async function read(response: Response): Promise<{ status: number; text: string; body: Record<string, unknown> }> {
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as Record<string, unknown> };
}

describe("/health 與 CORS", () => {
  it("/health 只說準備好了沒，不需要通關密語", async () => {
    const { deps } = makeDeps();
    expect((await read(await handle(request("/health", { passcode: null }), env(), deps))).body).toEqual({ ok: true, v: 1, ready: true });
    expect((await read(await handle(request("/health"), env({ CUT_AI_PASSCODE: "short" }), deps))).body.ready).toBe(false);
    expect((await read(await handle(request("/health"), env({ GROQ_API_KEY: "" }), deps))).body.ready).toBe(false);
    expect((await read(await handle(request("/health"), env({ AI_PROVIDER: "nope" }), deps))).body.ready).toBe(false);
  });

  it("預檢只放行允許的網址；別的網站帶 Origin 來一律 403、不給 CORS 標頭", async () => {
    const { deps, chat } = makeDeps();
    const preflight = await handle(request("/plan", { method: "OPTIONS", passcode: null }), env(), deps);
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain("Authorization");

    const evil = await handle(plan(planRequest(), { origin: "https://evil.example" }), env(), deps);
    expect(evil.status).toBe(403);
    expect(evil.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect((await read(evil)).body.code).toBe("origin_not_allowed");
    expect(chat).not.toHaveBeenCalled();
  });

  it("方法或路徑不對：說明可用的", async () => {
    const { deps } = makeDeps();
    expect((await handle(request("/plan"), env(), deps)).status).toBe(405);
    expect((await handle(request("/check", { method: "POST", body: "{}" }), env(), deps)).status).toBe(405);
    const missing = await read(await handle(request("/nope"), env(), deps));
    expect(missing.status).toBe(404);
    expect(missing.body.message).toContain("/plan、/translate、/orders、/describe、/narrate");
    // 物件內建的屬性名稱不是路徑。
    expect((await handle(request("/constructor", { method: "POST", body: "{}" }), env(), deps)).status).toBe(404);
  });
});

describe("設定與通關密語", () => {
  it("先講缺通關密語、再講密語不對、最後講缺金鑰；都不會呼叫 AI 或扣次數", async () => {
    const { deps, chat, counts } = makeDeps();
    const statusOf = async (environment: Env, init: Parameters<typeof request>[1] = {}) => read(await handle(plan(planRequest(), init), environment, deps));

    const noPasscode = await statusOf(env({ CUT_AI_PASSCODE: undefined }));
    expect(noPasscode.status).toBe(503);
    expect(noPasscode.body.message).toContain("CUT_AI_PASSCODE");
    expect((await statusOf(env({ CUT_AI_PASSCODE: "12345678901" }), { passcode: "12345678901" })).status).toBe(503);
    // 中文密語手機永遠送不出來（HTTP 標頭只收 ASCII）：當成還沒設定好，說明只能用英數符號。
    const chinese = await statusOf(env({ CUT_AI_PASSCODE: "掌鏡的通關密語一二三四五" }), { passcode: null });
    expect(chinese.status).toBe(503);
    expect(chinese.body.message).toContain("只能用英文字母、數字和符號");

    const wrong = await statusOf(env(), { passcode: "correct-horse-batterY" });
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe("unauthorized");
    expect((await statusOf(env(), { passcode: null })).status).toBe(401);

    const noKey = await statusOf(env({ GROQ_API_KEY: " " }));
    expect(noKey.status).toBe(503);
    expect(noKey.body.message).toContain("GROQ_API_KEY");
    const badProvider = await statusOf(env({ AI_PROVIDER: "openai" }));
    expect(badProvider.body.message).toContain("CUT_AI_PROVIDER");

    expect(chat).not.toHaveBeenCalled();
    expect(counts.size).toBe(0);
  });

  it("GitHub Secret 頭尾多帶的空白、換行不算進通關密語", async () => {
    const { deps } = makeDeps();
    const response = await read(await handle(request("/check"), env({ CUT_AI_PASSCODE: `  ${PASSCODE}\n` }), deps));
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
  });

  it("換供應商就用那一家的金鑰", async () => {
    const { deps, chat } = makeDeps();
    const response = await handle(plan(), env({ AI_PROVIDER: "OpenRouter", OPENROUTER_API_KEY: "or-key" }), deps);
    expect((await read(response)).body.ok).toBe(true);
    expect(chat.mock.calls[0]?.slice(0, 2)).toEqual(["openrouter", "or-key"]);
  });
});

describe("/plan", () => {
  it("送出共用的提示詞、只收合格的回覆，回傳整理過的建議與次數", async () => {
    const { deps, chat } = makeDeps();
    const response = await handle(plan(), env(), deps);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect((await read(response)).body).toEqual({
      ok: true,
      reply: { summary: "剪掉語助詞", remove: [{ from: 2, to: 2, why: "只有語助詞" }] },
      used: { day: 1, month: 1 },
      limits: { day: 3, month: 10 },
    });
    const [provider, key, messages, options] = chat.mock.calls[0]!;
    expect([provider, key]).toEqual(["groq", "test-groq-key"]);
    expect(messages).toEqual(planMessages(planRequest()));
    expect(options.maxTokens).toBe(MAX_REPLY_TOKENS);
    expect(options.validate("我覺得都不錯")).toBe(false);
    expect(options.validate(VALID_REPLY)).toBe(true);
    // 只有一段時不准全部剪光。
    expect(options.validate('{"remove":[{"from":1,"to":3}]}')).toBe(false);
  });

  it("分段送時允許某一段整段剪掉", async () => {
    const { deps, chat } = makeDeps();
    await read(await handle(plan(planRequest({ part: { index: 2, count: 3 } })), env(), deps));
    expect(chat.mock.calls[0]![3].validate('{"remove":[{"from":1,"to":3}]}')).toBe(true);
  });

  it("格式不對或太大：說明怎麼辦，不呼叫 AI、不扣次數", async () => {
    const { deps, chat, counts } = makeDeps();
    const notJson = await read(await handle(plan("{壞掉"), env(), deps));
    expect([notJson.status, notJson.body.code]).toEqual([400, "bad_request"]);
    const oldVersion = await read(await handle(plan({ ...planRequest(), v: 2 }), env(), deps));
    expect(oldVersion.body.message).toContain("重新整理網頁");

    const declared = await handle(plan(planRequest(), { headers: { "Content-Length": String(MAX_BODY_BYTES + 1) } }), env(), deps);
    expect(declared.status).toBe(413);
    // 沒說長度、邊傳邊送的也要擋（讀到超過就停，不整個收進記憶體）。
    const chunk = new TextEncoder().encode("x".repeat(16 * 1024));
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent++;
        if (sent > 8) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const streamed = new Request("https://cut-ai.example.workers.dev/plan", {
      method: "POST",
      headers: { Origin: ORIGIN, Authorization: `Bearer ${PASSCODE}` },
      body: stream,
      duplex: "half",
    } as RequestInit);
    expect((await handle(streamed, env(), deps)).status).toBe(413);
    expect(sent).toBeLessThan(8);

    expect(chat).not.toHaveBeenCalled();
    expect(counts.size).toBe(0);
  });

  it("次數用完回 429 並說何時恢復、怎麼調；AI 失敗的那次也算", async () => {
    const { deps, chat } = makeDeps();
    chat.mockRejectedValueOnce(new Error("[groq] 所有模型都失敗了"));
    const failed = await read(await handle(plan(), env({ DAILY_LIMIT: "1" }), deps));
    expect(failed.body).toMatchObject({ ok: false, code: "ai_failed" });
    const blocked = await read(await handle(plan(), env({ DAILY_LIMIT: "1" }), deps));
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe("quota_day");
    expect(blocked.body.message).toContain("明天");
    expect(blocked.body.message).toContain("CUT_AI_DAILY_LIMIT");
    const month = await read(await handle(plan(), env({ DAILY_LIMIT: "9", MONTHLY_LIMIT: "1" }), deps));
    expect(month.body.code).toBe("quota_month");
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("AI 失敗：回 ok:false 和使用者能做什麼，過長的細節會截斷", async () => {
    const { deps, chat } = makeDeps();
    chat.mockRejectedValueOnce(new Error(`[groq] 所有模型都失敗了，試過：${"x".repeat(2000)}`));
    const { status, body } = await read(await handle(plan(), env(), deps));
    expect(status).toBe(200);
    expect(body.code).toBe("ai_failed");
    expect(body.message).toContain("本機整理");
    expect(body.message).toContain("所有模型都失敗了");
    expect(String(body.message).length).toBeLessThan(500);
  });

  it("等 AI 時先送空白保持連線，最後仍是合法的 JSON", async () => {
    const { deps, chat } = makeDeps({ keepAliveMs: 5 });
    chat.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(VALID_REPLY), 60)));
    const { text, body } = await read(await handle(plan(), env(), deps));
    expect(text.startsWith(" ")).toBe(true);
    expect(body.ok).toBe(true);
  });
});

describe("/translate", () => {
  const body: TranslateRequest = { v: 1, to: "en", part: { index: 1, count: 1 }, lines: [{ n: 1, t: "大家好" }, { n: 2, t: "今天去澎湖" }] };
  const translate = () => request("/translate", { method: "POST", body: JSON.stringify(body) });
  const REPLY = '{"lines":[{"n":2,"t":"Off to Penghu"},{"n":1,"t":"Hi everyone"}]}';

  it("送出翻譯的提示詞、每一句都有才收，回傳照編號排好的翻譯與次數", async () => {
    const { deps, chat } = makeDeps();
    chat.mockResolvedValueOnce(REPLY);
    expect((await read(await handle(translate(), env(), deps))).body).toEqual({
      ok: true,
      reply: { lines: [{ n: 1, t: "Hi everyone" }, { n: 2, t: "Off to Penghu" }] },
      used: { day: 1, month: 1 },
      limits: { day: 3, month: 10 },
    });
    const [, , messages, options] = chat.mock.calls[0]!;
    expect(messages).toEqual(translateMessages(body));
    expect(options.maxTokens).toBe(MAX_TRANSLATE_TOKENS);
    expect([REPLY, '{"lines":[{"n":1,"t":"Hi"}]}', '{"lines":[{"n":1,"t":"大家好"},{"n":2,"t":"今天去澎湖"}]}'].map(options.validate)).toEqual([true, false, false]);
  });

  it("通關密語、請求格式、次數和剪輯導演同一套；說明裡不提沒有的替代方法", async () => {
    const { deps, chat, counts } = makeDeps();
    expect((await handle(request("/translate", { method: "POST", body: JSON.stringify(body), passcode: "wrong-passcode-123" }), env(), deps)).status).toBe(401);
    const planBody = await read(await handle(request("/translate", { method: "POST", body: JSON.stringify(planRequest()) }), env(), deps));
    expect([planBody.status, planBody.body.message]).toEqual([400, "不認識的語言"]);
    expect(counts.size).toBe(0);

    chat.mockResolvedValue("I can't help with that");
    const failed = await read(await handle(translate(), env({ DAILY_LIMIT: "1" }), deps));
    expect(failed.body).toMatchObject({ ok: false, code: "ai_failed", message: "AI 的回覆格式不對，這次沒有翻譯。可以再按一次。" });
    const blocked = await read(await handle(translate(), env({ DAILY_LIMIT: "1" }), deps));
    expect(blocked.body).toMatchObject({ code: "quota_day", message: "今天的 AI 次數（1 次）用完了，明天（台灣時間 0 點）恢復。要提高上限就改 GitHub 的 Actions 變數 CUT_AI_DAILY_LIMIT。" });
  });
});

describe("/orders、/describe、/narrate", () => {
  it("打字叫它剪：每一件事都要看得懂、段數不能超過影片有的，才收", async () => {
    const body: OrdersRequest = { v: 1, text: "弄得有活力一點，第二段不要", film: { seconds: 40, clips: 3, captions: false, music: true } };
    const REPLY = '{"orders":[{"do":"style","style":"viral"},{"do":"delete_clip","clip":2}],"cannot":""}';
    const { deps, chat } = makeDeps();
    chat.mockResolvedValueOnce(REPLY);
    expect((await read(await handle(request("/orders", { method: "POST", body: JSON.stringify(body) }), env(), deps))).body).toMatchObject({
      ok: true, reply: { orders: [{ do: "style", style: "viral" }, { do: "delete_clip", clip: 2 }], cannot: "" }, used: { day: 1, month: 1 },
    });
    const [, , messages, options] = chat.mock.calls[0]!;
    expect(messages).toEqual(ordersMessages(body));
    expect(options.maxTokens).toBe(MAX_ORDER_TOKENS);
    expect([REPLY, '{"orders":[{"do":"delete_clip","clip":4}],"cannot":""}', '{"orders":[],"cannot":""}'].map(options.validate)).toEqual([true, false, false]);
  });

  it("寫標題簡介：三個標題、簡介、Hashtag 都有才收", async () => {
    const body: PostRequest = { v: 1, about: "全家去澎湖", lines: ["今天要去吉貝島", "海水好清澈"] };
    const REPLY = '{"titles":["帶孩子玩吉貝","澎湖的海有多清","三天兩夜這樣玩"],"description":"一家人在吉貝島玩水。","hashtags":["澎湖","#吉貝島","# 親子 旅遊"]}';
    const { deps, chat } = makeDeps();
    chat.mockResolvedValueOnce(REPLY);
    expect((await read(await handle(request("/describe", { method: "POST", body: JSON.stringify(body) }), env(), deps))).body).toMatchObject({
      ok: true, reply: { titles: ["帶孩子玩吉貝", "澎湖的海有多清", "三天兩夜這樣玩"], hashtags: ["#澎湖", "#吉貝島", "#親子旅遊"] },
    });
    const [, , messages, options] = chat.mock.calls[0]!;
    expect(messages).toEqual(postMessages(body));
    expect(options.maxTokens).toBe(MAX_POST_TOKENS);
    expect([REPLY, '{"titles":["只有一個"],"description":"有","hashtags":["#a","#b","#c"]}'].map(options.validate)).toEqual([true, false]);
  });

  it("寫旁白稿：長度要和影片差不多才收，註記拿掉", async () => {
    const body: ScriptRequest = { v: 1, about: "全家去澎湖", seconds: 10, tone: "chat", lines: [] };
    const REPLY = '{"lines":["（輕快音樂）","今天帶你們去澎湖看海。","旁白：這裡的水真的很清，小朋友玩到不想回家。"]}';
    const { deps, chat } = makeDeps();
    chat.mockResolvedValueOnce(REPLY);
    expect((await read(await handle(request("/narrate", { method: "POST", body: JSON.stringify(body) }), env(), deps))).body).toMatchObject({
      ok: true, reply: { lines: ["今天帶你們去澎湖看海。", "這裡的水真的很清，小朋友玩到不想回家。"] },
    });
    const [, , messages, options] = chat.mock.calls[0]!;
    expect(messages).toEqual(scriptMessages(body));
    expect(options.maxTokens).toBe(MAX_SCRIPT_TOKENS);
    expect([REPLY, '{"lines":["今天去看海。"]}'].map(options.validate)).toEqual([true, false]);
  });
});

describe("/check", () => {
  it("回報供應商、模型數、已用次數，不扣次數；取不到模型清單時是 0", async () => {
    const { deps, models } = makeDeps();
    await read(await handle(plan(), env(), deps));
    const checked = await read(await handle(request("/check"), env(), deps));
    expect(checked.body).toEqual({ ok: true, v: 1, provider: "groq", models: 5, used: { day: 1, month: 1 }, limits: { day: 3, month: 10 } });
    expect(models).toHaveBeenCalledWith("groq", "test-groq-key");
    models.mockRejectedValueOnce(new Error("network"));
    expect((await read(await handle(request("/check"), env(), deps))).body).toMatchObject({ models: 0, used: { day: 1 } });
    expect((await handle(request("/check", { passcode: "nope" }), env(), deps)).status).toBe(401);
  });
});

describe("接上真的 ai-model-router（假的 Groq）", () => {
  const router = createRequire(import.meta.url)("./vendor/model_router.cjs") as typeof import("./vendor/model_router.cjs");
  afterEach(() => router.resetCooldowns());

  function fakeGroq(answers: Record<string, string>) {
    const calls: Array<{ url: string; authorization: string | null; body: Record<string, unknown> | null }> = [];
    const fetch = async (url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      calls.push({ url, authorization: headers.get("Authorization"), body });
      if (url.endsWith("/models")) {
        return Response.json({ data: [{ id: "openai/gpt-oss-120b" }, { id: "openai/gpt-oss-20b" }, { id: "meta-llama/llama-4-scout-17b-16e-instruct" }] });
      }
      const model = String(body?.model);
      return Response.json({ choices: [{ message: { content: answers[model] ?? "（沒有準備這個模型的回答）" } }] });
    };
    return { calls, fetch };
  }

  it("回覆不合格時自動升級換模型；金鑰只放在標頭、不在網址", async () => {
    const groq = fakeGroq({ "openai/gpt-oss-120b": "我覺得都剪得不錯！", "meta-llama/llama-4-scout-17b-16e-instruct": VALID_REPLY });
    const deps: Deps = {
      now: () => Date.UTC(2026, 11, 6, 3),
      usage: () => memoryUsage().stub,
      ...routerDeps(router.ModelRouter as RouterClass, { fetch: groq.fetch, sleep: async () => undefined, log: () => undefined }),
    };
    const { body } = await read(await handle(plan(), env(), deps));
    expect(body).toMatchObject({ ok: true, reply: { remove: [{ from: 2, to: 2 }] } });

    const posts = groq.calls.filter((call) => call.body);
    expect(posts.map((call) => call.body?.model)).toEqual(["openai/gpt-oss-120b", "meta-llama/llama-4-scout-17b-16e-instruct"]);
    expect(posts[0]?.body?.max_tokens).toBe(MAX_REPLY_TOKENS);
    expect(posts[0]?.body?.messages).toEqual(planMessages(planRequest()));
    for (const call of groq.calls) {
      expect(call.authorization).toBe("Bearer test-groq-key");
      expect(call.url).not.toContain("test-groq-key");
    }
  });

  it("一直失敗時最多送 MAX_CALLS 次就停，回 ok:false", async () => {
    const posts: string[] = [];
    const fetch = async (url: string, init?: RequestInit) => {
      if (url.endsWith("/models")) return Response.json({ data: [{ id: "openai/gpt-oss-120b" }, { id: "meta-llama/llama-4-scout-17b-16e-instruct" }] });
      posts.push(String(init?.body));
      return new Response("busy", { status: 503 });
    };
    const deps: Deps = {
      now: () => Date.UTC(2026, 11, 6, 3),
      usage: () => memoryUsage().stub,
      ...routerDeps(router.ModelRouter as RouterClass, { fetch, sleep: async () => undefined, log: () => undefined }),
    };
    const { body } = await read(await handle(plan(), env(), deps));
    expect(body).toMatchObject({ ok: false, code: "ai_failed" });
    expect(posts.length).toBeLessThanOrEqual(MAX_CALLS);
  });
});

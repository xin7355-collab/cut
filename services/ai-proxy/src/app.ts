import {
  checkOrdersRequest, checkPlanRequest, checkPostRequest, checkScriptRequest, checkTranslateRequest, MAX_BODY_BYTES, MAX_ORDER_TOKENS, MAX_POST_TOKENS, MAX_REPLY_TOKENS,
  MAX_SCRIPT_TOKENS, MAX_TRANSLATE_TOKENS, ordersMessages, parseOrdersReply, parsePlanReply, parsePostReply, parseScriptReply, parseTranslateReply, passcodeCharsOk, planMessages,
  postMessages, PROTOCOL_VERSION, scriptMessages, translateMessages,
  type ChatMessage, type Checked, type CheckResponse, type ErrorResponse, type JobResponse,
} from "@cut/director-protocol";
import { DEFAULT_LIMITS, parseLimit, periodKeys, type ConsumeResult, type Limits, type PeriodKeys, type Usage } from "./quota";

/**
 * AI 剪輯導演、字幕翻譯、打字叫它剪、寫標題簡介、寫旁白稿的代理服務（Cloudflare Worker 的主體，純函式，測試直接呼叫）。
 * 為什麼要有這一層：AI 金鑰不能放在網頁（GitHub Pages 是公開的），手機只拿得到「通關密語」，
 * 金鑰只在這裡；也在這裡擋次數上限、檢查格式，AI 回覆不合格就換模型（ai-model-router）。
 * 隱私：只收字幕（編號、秒數、文字）和使用者打的那句話，沒有影片、聲音、檔名；不寫 log、不存內容。
 */

/** 供應商 → 金鑰的 Secret 名稱。供應商用 AI_PROVIDER 選；預設 Groq（免費層、不拿資料訓練）。 */
export const PROVIDER_KEYS = {
  groq: "GROQ_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  gemini: "GEMINI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
} as const;

export type Provider = keyof typeof PROVIDER_KEYS;

export const MIN_PASSCODE_CHARS = 12;
/** 等 AI 時每隔這麼久送一個空白：有些手機瀏覽器連線太久沒收到資料會自己斷掉（JSON 前面的空白不影響解析）。 */
export const KEEP_ALIVE_MS = 15_000;
const MAX_ERROR_CHARS = 400;

export interface Env {
  ALLOWED_ORIGINS?: string;
  DAILY_LIMIT?: string;
  MONTHLY_LIMIT?: string;
  AI_PROVIDER?: string;
  CUT_AI_PASSCODE?: string;
  GROQ_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  GEMINI_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
}

export interface UsageCounterStub {
  consume(keys: PeriodKeys, limits: Limits): Promise<ConsumeResult>;
  peek(keys: PeriodKeys): Promise<Usage>;
}

export interface ChatOptions {
  maxTokens: number;
  validate: (text: string) => boolean;
}

export interface Deps {
  now(): number;
  usage(): UsageCounterStub;
  chat(provider: Provider, key: string, messages: ChatMessage[], options: ChatOptions): Promise<string>;
  /** 供應商目前有幾個模型可用（「測試連線」用；0＝金鑰可能不對或供應商出問題）。 */
  models(provider: Provider, key: string): Promise<number>;
  keepAliveMs?: number;
}

export type ErrorCode =
  | "bad_request" | "too_large" | "unauthorized" | "origin_not_allowed" | "not_found" | "method_not_allowed"
  | "not_configured" | "quota_day" | "quota_month" | "ai_failed";

export interface Failure extends ErrorResponse {
  code: ErrorCode;
}

function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);
}

function baseHeaders(origin: string | null, env: Env): Headers {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    // no-transform：請中間的 CDN 不要壓縮或改寫，保活用的空白才會即時送到手機。
    "Cache-Control": "no-store, no-transform",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin",
  });
  if (origin && allowedOrigins(env).includes(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

function json(status: number, body: unknown, origin: string | null, env: Env): Response {
  return new Response(JSON.stringify(body), { status, headers: baseHeaders(origin, env) });
}

function fail(status: number, code: ErrorCode, message: string, origin: string | null, env: Env): Response {
  const body: Failure = { ok: false, code, message };
  return json(status, body, origin, env);
}

function providerOf(env: Env): Provider | null {
  const name = (env.AI_PROVIDER ?? "groq").trim().toLowerCase();
  return Object.hasOwn(PROVIDER_KEYS, name) ? (name as Provider) : null;
}

function limitsOf(env: Env): Limits {
  return { day: parseLimit(env.DAILY_LIMIT, DEFAULT_LIMITS.day), month: parseLimit(env.MONTHLY_LIMIT, DEFAULT_LIMITS.month) };
}

/** 頭尾空白不算：手機貼到 GitHub Secret 時常多帶一個換行，手機這邊送出前也會去掉。 */
function configuredPasscode(env: Env): string {
  return (env.CUT_AI_PASSCODE ?? "").trim();
}

/** 太短擋不住亂猜；有中文的密語手機永遠送不出來（見 passcodeCharsOk），都當成還沒設定好。 */
function passcodeReady(env: Env): boolean {
  const passcode = configuredPasscode(env);
  return Array.from(passcode).length >= MIN_PASSCODE_CHARS && passcodeCharsOk(passcode);
}

/** 比對雜湊而不是直接比字串：比較時間不會洩漏「前面幾個字對了」。 */
async function samePasscode(given: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(given)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let index = 0; index < x.length; index++) diff |= x[index]! ^ y[index]!;
  return diff === 0;
}

function bearer(request: Request): string {
  const header = request.headers.get("Authorization") ?? "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
}

/** 邊讀邊數：Content-Length 可以騙人或沒有，超過上限就不讀了，不會把超大的內容整個收進記憶體。 */
async function readLimited(request: Request, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * 先回 200、等 AI 時每隔一段時間送一個空白，最後送出 JSON。
 * 為什麼：遇到 AI 每分鐘限流時要等幾十秒，連線一直沒資料可能被手機或中間的網路設備當成斷線。
 * work 一定要 resolve（錯誤也包成 { ok: false }），因為狀態碼已經送出去了。
 */
function streamJson(work: Promise<unknown>, origin: string | null, env: Env, keepAliveMs: number): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const timer = setInterval(() => {
    writer.write(encoder.encode(" ")).catch(() => undefined);
  }, keepAliveMs);
  void work
    .then((body) => JSON.stringify(body))
    .then(async (text) => {
      clearInterval(timer);
      await writer.write(encoder.encode(text));
      await writer.close();
    })
    .catch(() => {
      // 手機已經斷線（寫不進去）：沒有人等這個結果了，收掉就好。
      clearInterval(timer);
      writer.abort().catch(() => undefined);
    });
  return new Response(readable, { status: 200, headers: baseHeaders(origin, env) });
}

/** 一種要 AI 做的事：請求怎麼檢查、怎麼問、回覆怎麼檢查。通關密語、次數、保持連線都一樣（見 aiJob）。 */
interface Job<Request, Reply> {
  check(body: unknown): Checked<Request>;
  messages(request: Request): ChatMessage[];
  /** 不合格回 null，會換更強的模型再試。 */
  parse(text: string, request: Request): Reply | null;
  maxTokens: number;
  /** AI 給的是什麼（放進「這次沒有○○」）。 */
  result: string;
  /** 沒有 AI 也能做的替代方法；沒有就是空的。 */
  withoutAi?: string;
}

function quotaMessage(result: Extract<ConsumeResult, { ok: false }>, limits: Limits, withoutAi: string): string {
  const [used, back, variable] = result.exceeded === "month"
    ? [`這個月的 AI 次數（${limits.month} 次）`, "下個月 1 號（台灣時間）", "CUT_AI_MONTHLY_LIMIT"]
    : [`今天的 AI 次數（${limits.day} 次）`, "明天（台灣時間 0 點）", "CUT_AI_DAILY_LIMIT"];
  return `${used}用完了，${back}恢復。${withoutAi ? `${withoutAi}仍可使用；` : ""}要提高上限就改 GitHub 的 Actions 變數 ${variable}。`;
}

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}…` : text;
}

/** 檢查設定與通關密語；通過就回 null。順序：先講「還沒設定」，再講「密語不對」，使用者才知道該先做哪一步。 */
async function guard(request: Request, env: Env, origin: string | null): Promise<{ provider: Provider; key: string } | Response> {
  if (!passcodeReady(env)) {
    return fail(503, "not_configured",
      `AI 服務的通關密語還沒設定好（至少 ${MIN_PASSCODE_CHARS} 個字，只能用英文字母、數字和符號）：到 GitHub repo 的 Settings → Secrets and variables → Actions 設定 Secret「CUT_AI_PASSCODE」，再重新執行「Deploy AI service」工作流。`,
      origin, env);
  }
  if (!(await samePasscode(bearer(request), configuredPasscode(env)))) {
    return fail(401, "unauthorized", "通關密語不對：到「AI 服務設定」重新輸入（要跟 GitHub Secret CUT_AI_PASSCODE 一模一樣）。", origin, env);
  }
  const provider = providerOf(env);
  if (!provider) {
    return fail(503, "not_configured",
      `AI 供應商設定「${env.AI_PROVIDER ?? ""}」看不懂：Actions 變數 CUT_AI_PROVIDER 只能填 ${Object.keys(PROVIDER_KEYS).join("、")}。`, origin, env);
  }
  const key = (env[PROVIDER_KEYS[provider]] ?? "").trim();
  if (!key) {
    return fail(503, "not_configured",
      `AI 服務還沒設定 ${provider} 的金鑰：到 GitHub repo 加 Secret「${PROVIDER_KEYS[provider]}」，再重新執行「Deploy AI service」工作流。`, origin, env);
  }
  return { provider, key };
}

type JobHandler = (request: Request, env: Env, deps: Deps, origin: string | null, provider: Provider, key: string) => Promise<Response>;

const aiJob = <Req, Reply>(job: Job<Req, Reply>): JobHandler => async (request, env, deps, origin, provider, key) => {
  const text = await readLimited(request, MAX_BODY_BYTES);
  if (text === null) {
    return fail(413, "too_large", `送來的內容太大（上限 ${MAX_BODY_BYTES / 1024} KB）：請重新整理網頁更新到最新版再試。`, origin, env);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return fail(400, "bad_request", "請求不是 JSON：請重新整理網頁更新到最新版再試。", origin, env);
  }
  const checked = job.check(body);
  if (!checked.ok) return fail(400, "bad_request", checked.message, origin, env);

  const limits = limitsOf(env);
  const withoutAi = job.withoutAi ?? "";
  const usage = await deps.usage().consume(periodKeys(deps.now()), limits);
  if (!usage.ok) return fail(429, usage.exceeded === "month" ? "quota_month" : "quota_day", quotaMessage(usage, limits, withoutAi), origin, env);

  const instead = withoutAi ? `，或先用${withoutAi}` : "";
  const work = deps
    .chat(provider, key, job.messages(checked.value), { maxTokens: job.maxTokens, validate: (reply) => job.parse(reply, checked.value) !== null })
    .then((reply): JobResponse<Reply> | Failure => {
      const parsed = job.parse(reply, checked.value);
      return parsed
        ? { ok: true, reply: parsed, used: usage.used, limits }
        : { ok: false, code: "ai_failed", message: `AI 的回覆格式不對，這次沒有${job.result}。可以再按一次${instead}。` };
    })
    .catch((error: unknown): Failure => ({
      ok: false,
      code: "ai_failed",
      message: `AI 這次沒有回覆可用的結果，可以稍後再按一次${instead}。詳細：${errorText(error)}`,
    }));
  return streamJson(work, origin, env, deps.keepAliveMs ?? KEEP_ALIVE_MS);
};

const JOBS: Readonly<Record<string, JobHandler>> = {
  "/plan": aiJob({
    check: checkPlanRequest,
    messages: planMessages,
    // 影片切成好幾段送時，某一段整段離題是可能的；整支影片只有一段時不准全部剪光（多半是 AI 誤解了）。
    parse: (text, { lines, part }) => parsePlanReply(text, lines.length, part.count > 1),
    maxTokens: MAX_REPLY_TOKENS,
    result: "建議",
    withoutAi: "「本機整理」（不用 AI）",
  }),
  "/translate": aiJob({
    check: checkTranslateRequest,
    messages: translateMessages,
    parse: (text, { lines, to }) => parseTranslateReply(text, to, lines.length),
    maxTokens: MAX_TRANSLATE_TOKENS,
    result: "翻譯",
  }),
  "/orders": aiJob({
    check: checkOrdersRequest,
    messages: ordersMessages,
    parse: (text, { film }) => parseOrdersReply(text, film),
    maxTokens: MAX_ORDER_TOKENS,
    result: "聽懂要怎麼改",
    withoutAi: "簡單一點的說法（例如「剪成 60 秒」）",
  }),
  "/describe": aiJob({
    check: checkPostRequest,
    messages: postMessages,
    parse: parsePostReply,
    maxTokens: MAX_POST_TOKENS,
    result: "標題和簡介",
  }),
  "/narrate": aiJob({
    check: checkScriptRequest,
    messages: scriptMessages,
    parse: (text, { seconds }) => parseScriptReply(text, seconds),
    maxTokens: MAX_SCRIPT_TOKENS,
    result: "旁白稿",
    withoutAi: "自己打的稿子",
  }),
};

async function check(env: Env, deps: Deps, origin: string | null, provider: Provider, key: string): Promise<Response> {
  const limits = limitsOf(env);
  const [used, models] = await Promise.all([
    deps.usage().peek(periodKeys(deps.now())),
    deps.models(provider, key).catch(() => 0),
  ]);
  const body: CheckResponse = { ok: true, v: PROTOCOL_VERSION, provider, models, used, limits };
  return json(200, body, origin, env);
}

export async function handle(request: Request, env: Env, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  // 瀏覽器一定會帶 Origin：帶了卻不在允許清單裡，就是別的網站想借用（沒帶的是 curl 之類，仍要通關密語）。
  if (origin && !allowedOrigins(env).includes(origin)) {
    return fail(403, "origin_not_allowed", `這個網頁（${origin}）不能使用 AI 服務：請從掌鏡的正式網址開啟；要加網址就改 services/ai-proxy/wrangler.toml 的 ALLOWED_ORIGINS。`, null, env);
  }

  if (request.method === "OPTIONS") {
    const headers = baseHeaders(origin, env);
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    headers.set("Access-Control-Max-Age", "86400");
    return new Response(null, { status: 204, headers });
  }

  if (url.pathname === "/health") {
    if (request.method !== "GET") return fail(405, "method_not_allowed", "這個路徑只接受 GET。", origin, env);
    const provider = providerOf(env);
    const ready = passcodeReady(env) && provider !== null && Boolean((env[PROVIDER_KEYS[provider]] ?? "").trim());
    return json(200, { ok: true, v: PROTOCOL_VERSION, ready }, origin, env);
  }

  const job = Object.hasOwn(JOBS, url.pathname) ? JOBS[url.pathname] : undefined;
  if (job || url.pathname === "/check") {
    const expected = job ? "POST" : "GET";
    if (request.method !== expected) return fail(405, "method_not_allowed", `這個路徑只接受 ${expected}。`, origin, env);
    const guarded = await guard(request, env, origin);
    if (guarded instanceof Response) return guarded;
    return job
      ? job(request, env, deps, origin, guarded.provider, guarded.key)
      : check(env, deps, origin, guarded.provider, guarded.key);
  }

  return fail(404, "not_found", `沒有這個路徑（可用：/health、/check、${Object.keys(JOBS).join("、")}）。`, origin, env);
}

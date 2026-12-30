import { charCount, passcodeCharsOk, PROTOCOL_VERSION, type CheckResponse, type DayMonth, type ErrorResponse, type JobResponse } from "@cut/director-protocol";

/**
 * 手機呼叫 AI 服務（services/ai-proxy，使用者自己的 Cloudflare Worker）：挑句子、翻譯、看懂一句話、寫標題簡介、寫旁白稿共用。
 * 只送文字（字幕，或使用者自己打的話）：影片、聲音、檔名、專案內容都不送。
 * 一次只送一段、送完才送下一段：免費層每分鐘有額度，同時送只會一起被限流。
 */

export const AI_URL_KEY = "cut.ai.url";
export const AI_PASSCODE_KEY = "cut.ai.passcode";
export const AI_SETUP_DOC = "https://github.com/xin7355-collab/cut/blob/main/docs/AI_SETUP.md";

/** 一段最多等多久：服務遇到 AI 限流會等幾十秒再試，再加上換模型；超過這個多半是卡住了。 */
const REQUEST_TIMEOUT_MS = 180_000;
/** 連線斷掉或服務暫時出錯時，同一段再試的等待時間（指數退避）。 */
export const RETRY_DELAYS_MS = [2_000, 4_000] as const;

export interface ServiceSettings {
  /** 實際使用的網址：自己填的優先，否則用部署時寫進網頁的；空的＝還沒設定。 */
  url: string;
  /** 自己填的網址（空的＝用部署時寫進網頁的）。 */
  customUrl: string;
  passcode: string;
}

/**
 * 只接受 https 的網站根網址（本機測試可用 http://localhost）。回傳 null＝格式不對；空字串＝沒填。
 * 不收路徑：通關密語會送到這個網址，填錯成別的網站的某一頁時寧可擋下。
 */
export function normalizeServiceUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return "";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) return null;
  return url.origin;
}

export function builtInServiceUrl(): string {
  return normalizeServiceUrl(import.meta.env.VITE_AI_SERVICE_URL ?? "") ?? "";
}

function read(storage: Pick<Storage, "getItem"> | null, key: string): string {
  try {
    return storage?.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function loadServiceSettings(
  storage: Pick<Storage, "getItem"> | null = globalThis.localStorage ?? null,
  builtIn: string = builtInServiceUrl(),
): ServiceSettings {
  const customUrl = normalizeServiceUrl(read(storage, AI_URL_KEY)) ?? "";
  return { url: customUrl || builtIn, customUrl, passcode: read(storage, AI_PASSCODE_KEY).trim() };
}

/** 存在這支手機的網站資料裡（不會上傳）。回傳 false＝存不進去（私密瀏覽、空間滿），只能這次用。 */
export function saveServiceSettings(
  settings: Pick<ServiceSettings, "customUrl" | "passcode">,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = globalThis.localStorage ?? null,
): boolean {
  try {
    if (!storage) return false;
    if (settings.customUrl) storage.setItem(AI_URL_KEY, settings.customUrl);
    else storage.removeItem(AI_URL_KEY);
    if (settings.passcode) storage.setItem(AI_PASSCODE_KEY, settings.passcode);
    else storage.removeItem(AI_PASSCODE_KEY);
    return true;
  } catch {
    return false;
  }
}

/** retryable：連線斷掉、服務暫時出錯，等一下再送同一段可能就好。 */
export class ServiceError extends Error {
  constructor(message: string, readonly code: string, readonly retryable = false) {
    super(message);
    this.name = "ServiceError";
  }
}

export interface CallOptions {
  fetch?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function looksLikeError(data: unknown): data is ErrorResponse {
  return typeof data === "object" && data !== null && (data as { ok?: unknown }).ok === false && typeof (data as { message?: unknown }).message === "string";
}

async function call(settings: ServiceSettings, path: string, init: { method: "GET" | "POST"; body?: string }, options: CallOptions): Promise<unknown> {
  if (!settings.url) throw new ServiceError("還沒設定 AI 服務：照「AI 服務設定」裡的說明部署一次（免費，約 15 分鐘）。", "not_set");
  if (!settings.passcode) throw new ServiceError("還沒輸入通關密語：到「AI 服務設定」輸入（跟 GitHub Secret CUT_AI_PASSCODE 一樣）。", "no_passcode");
  if (!passcodeCharsOk(settings.passcode)) {
    throw new ServiceError(
      "通關密語只能用英文字母、數字和符號：裡面有中文、全形字，或 iPhone 自動換成的彎引號（’）。到「AI 服務設定」重新輸入；GitHub Secret CUT_AI_PASSCODE 也要是一樣的字。",
      "bad_passcode",
    );
  }
  const outer = options.signal;
  if (outer?.aborted) throw new DOMException("已取消", "AbortError");
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? REQUEST_TIMEOUT_MS);
  const stop = () => controller.abort();
  outer?.addEventListener("abort", stop, { once: true });
  let status = 0;
  let text: string;
  try {
    const response = await (options.fetch ?? fetch)(`${settings.url}${path}`, {
      method: init.method,
      // 通關密語放標頭、不放網址（網址會出現在記錄與錯誤訊息裡）。
      headers: { Authorization: `Bearer ${settings.passcode}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
      body: init.body,
      signal: controller.signal,
      cache: "no-store",
      credentials: "omit",
    });
    status = response.status;
    text = await response.text();
  } catch (error) {
    if (outer?.aborted) throw new DOMException("已取消", "AbortError");
    if (timedOut) throw new ServiceError("AI 服務超過 3 分鐘沒有回應：可能正在排隊或卡住了，稍後再按一次。", "timeout");
    if (isAbort(error)) throw error;
    throw new ServiceError("連不到 AI 服務：檢查網路，或到「AI 服務設定」按「測試連線」看網址對不對。", "network", true);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", stop);
  }
  let data: unknown;
  try {
    // 服務等 AI 時會先送空白保持連線，JSON 前面的空白要去掉。
    data = JSON.parse(text.trim());
  } catch {
    throw new ServiceError(
      status >= 500
        ? `AI 服務暫時出錯（HTTP ${status}），稍後再試。`
        : `AI 服務回了看不懂的內容（HTTP ${status}）：網址可能填錯了，到「AI 服務設定」按「測試連線」確認。`,
      "bad_response",
      status >= 500,
    );
  }
  // 網頁會自動更新，AI 服務要重新部署才會：新功能的路徑舊的服務沒有。
  if (looksLikeError(data) && data.code === "not_found") {
    throw new ServiceError("AI 服務是舊版，還沒有這個功能：到 GitHub 的 Actions 重新執行「Deploy AI service」，跑完再試。", "outdated");
  }
  if (looksLikeError(data)) throw new ServiceError(data.message, data.code, status >= 500 && data.code !== "not_configured");
  if (status < 200 || status >= 300 || typeof data !== "object" || data === null || (data as { ok?: unknown }).ok !== true) {
    throw new ServiceError(`AI 服務回了看不懂的內容（HTTP ${status}）：網址可能填錯了，到「AI 服務設定」按「測試連線」確認。`, "bad_response");
  }
  return data;
}

function isDayMonth(value: unknown): value is DayMonth {
  return typeof value === "object" && value !== null
    && Number.isFinite((value as DayMonth).day) && Number.isFinite((value as DayMonth).month);
}

export interface ServiceStatus {
  provider: string;
  models: number;
  used: DayMonth;
  limits: DayMonth;
  /** 服務和網頁的格式版本一樣；不一樣時送出去會被擋，要重新整理網頁或重新部署服務。 */
  versionMatches: boolean;
}

/** 「測試連線」：通關密語對不對、金鑰能不能用（模型數）、今天用了幾次。不會用掉次數。 */
export async function checkService(settings: ServiceSettings, options: CallOptions = {}): Promise<ServiceStatus> {
  const data = (await call(settings, "/check", { method: "GET" }, { timeoutMs: 30_000, ...options })) as Partial<CheckResponse>;
  if (!isDayMonth(data.used) || !isDayMonth(data.limits) || typeof data.provider !== "string") {
    throw new ServiceError("AI 服務回了看不懂的內容：網址可能填錯了。", "bad_response");
  }
  return {
    provider: data.provider,
    models: Number(data.models) || 0,
    used: data.used,
    limits: data.limits,
    versionMatches: data.v === PROTOCOL_VERSION,
  };
}

export function usageText(used: DayMonth, limits: DayMonth): string {
  return `今天 ${used.day}／${limits.day} 次、本月 ${used.month}／${limits.month} 次`;
}

/** 照句數與字數的上限分段；單獨一句就超過字數上限的自己一段。 */
export function groupLines<T>(lines: readonly T[], maxLines: number, maxChars: number, textOf: (line: T) => string): T[][] {
  const groups: T[][] = [];
  let chars = 0;
  for (const line of lines) {
    const length = charCount(textOf(line));
    const current = groups.at(-1);
    if (current && current.length < maxLines && chars + length <= maxChars) {
      current.push(line);
      chars += length;
    } else {
      groups.push([line]);
      chars = length;
    }
  }
  return groups;
}

export interface PartProgress {
  part: number;
  parts: number;
  /** 第幾次重試（0＝第一次送）。 */
  retry: number;
}

/** 沒有結果的那一段：index 從 1 起算；start、end 是那一段在影片裡的時間。 */
export interface PartFailure {
  index: number;
  start: number;
  end: number;
  message: string;
}

export interface AskOptions extends CallOptions {
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (progress: PartProgress) => void;
}

/** 要送的一段：lines 只用來說明「哪一段時間」沒有結果。 */
export interface AskPart {
  request: unknown;
  lines: readonly { start: number; end: number }[];
}

export interface AskTask<Part extends AskPart, Reply> {
  path: string;
  /** AI 給的是什麼（放進「這段沒有○○」）。 */
  result: string;
  /** 服務端檢查過了，手機再檢查一次；不合格回 null。 */
  read(reply: unknown, part: Part, count: number): Reply | null;
  /** 一段做好就先給：後面的失敗、被取消時，前面做好的還在。 */
  onReply(part: Part, reply: Reply): void;
}

export interface AskSummary {
  failures: PartFailure[];
  used: DayMonth | null;
  limits: DayMonth | null;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function sendPart<Part extends AskPart, Reply>(
  settings: ServiceSettings, task: AskTask<Part, Reply>, part: Part, index: number, count: number, options: AskOptions,
): Promise<{ reply: Reply; used: DayMonth | null; limits: DayMonth | null }> {
  for (let retry = 0; ; retry += 1) {
    options.onProgress?.({ part: index + 1, parts: count, retry });
    try {
      const data = (await call(settings, task.path, { method: "POST", body: JSON.stringify(part.request) }, options)) as Partial<JobResponse<unknown>>;
      const reply = task.read(data.reply ?? null, part, count);
      if (!reply) throw new ServiceError(`AI 的回覆格式不對，這段沒有${task.result}。`, "ai_failed");
      return { reply, used: isDayMonth(data.used) ? data.used : null, limits: isDayMonth(data.limits) ? data.limits : null };
    } catch (error) {
      const delay = RETRY_DELAYS_MS[retry];
      if (!(error instanceof ServiceError) || !error.retryable || delay === undefined) throw error;
      await (options.sleep ?? wait)(delay);
      if (options.signal?.aborted) throw new DOMException("已取消", "AbortError");
    }
  }
}

/**
 * 一段一段送。某一段 AI 回不出合格的結果時跳過那段、繼續下一段；
 * 次數用完、通關密語不對、連不上這類「後面每一段都會一樣失敗」的就停下來，前面成功的照樣保留，沒送出的段落記成失敗。
 * 一段都沒成功時丟錯誤，不交出空的結果；部分失敗時 failures 說是哪幾段、為什麼。
 */
export async function askInParts<Part extends AskPart, Reply>(
  settings: ServiceSettings, task: AskTask<Part, Reply>, parts: readonly Part[], options: AskOptions = {},
): Promise<AskSummary> {
  const failures: PartFailure[] = [];
  const failed = (index: number, message: string) => {
    const { lines } = parts[index]!;
    failures.push({ index: index + 1, start: lines[0]?.start ?? 0, end: lines.at(-1)?.end ?? 0, message });
  };
  let used: DayMonth | null = null;
  let limits: DayMonth | null = null;
  let succeeded = 0;
  let lastError: ServiceError | null = null;
  for (const [index, part] of parts.entries()) {
    try {
      const answer = await sendPart(settings, task, part, index, parts.length, options);
      succeeded += 1;
      task.onReply(part, answer.reply);
      used = answer.used ?? used;
      limits = answer.limits ?? limits;
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      lastError = error;
      if (error.code === "ai_failed") {
        failed(index, error.message);
        continue;
      }
      if (!succeeded) throw error;
      for (let rest = index; rest < parts.length; rest += 1) failed(rest, error.message);
      break;
    }
  }
  if (!succeeded && lastError) throw lastError;
  return { failures, used, limits };
}

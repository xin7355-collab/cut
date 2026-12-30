/**
 * 手機（apps/web）和 AI 服務（services/ai-proxy）之間的約定，兩邊共用同一份程式。
 *
 * 為什麼這樣設計：
 * - 只有字幕文字離開手機：不送影片、聲音、檔名、專案名稱（2026-12-06 的決定：影片不上傳）。
 * - AI 的回覆一律檢查格式，不合格就整份不收，不會半套套用；服務檢查一次、手機再檢查一次。
 * - 大小上限照 Groq 免費方案（每分鐘 8K tokens，輸入加回覆都算）訂：太長的由手機切成幾段、一段一段送。
 */

export const PROTOCOL_VERSION = 1;
/** 每句最多送幾個字：辨識偶爾吐出很長的一句，截斷不影響判斷。 */
export const MAX_LINE_CHARS = 120;
/** 一支影片最多切幾段：40 段約 3 小時的講話，超過就請使用者先剪短（每段都算一次額度）。 */
export const MAX_PARTS = 40;
/** 請求本身的位元組上限：比字數上限寬，只擋明顯不對的請求（例如被灌大量資料）。 */
export const MAX_BODY_BYTES = 64 * 1024;

/** 全片切成 count 段，這是第 index 段（1 起算）。 */
export interface PartOf {
  index: number;
  count: number;
}

/** 每天、每月的次數（已用的或上限）；以台灣時間換日。 */
export interface DayMonth {
  day: number;
  month: number;
}

/** POST 成功：AI 的回覆（檢查、整理過的），加上這次之後已用的次數。 */
export interface JobResponse<Reply> {
  ok: true;
  reply: Reply;
  used: DayMonth;
  limits: DayMonth;
}

/** GET /check：通關密語對了才回；models 是供應商目前有幾個模型可用（0＝金鑰多半不對）。 */
export interface CheckResponse {
  ok: true;
  v: number;
  provider: string;
  models: number;
  used: DayMonth;
  limits: DayMonth;
}

/** 所有錯誤都是這個形狀；message 是給使用者看的中文，說明能做什麼。 */
export interface ErrorResponse {
  ok: false;
  code: string;
  message: string;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

export interface ChatMessage {
  role: "system" | "user";
  content: string;
}

/** 以「字」計算長度（emoji 算一個字），手機截斷與服務端檢查用同一個算法，才不會一邊放行一邊擋。 */
export function charCount(text: string): number {
  return Array.from(text).length;
}

export function truncateChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join("");
}

/**
 * 通關密語只能用英文字母、數字、符號與空白（ASCII）。它放在 HTTP 標頭裡：瀏覽器碰到中文、全形字、
 * iPhone 自動換成的彎引號（’）會在送出前直接丟錯，錯誤長得跟「連不到網路」一樣，使用者會一直檢查網路。
 * 手機送出前、服務讀設定時、部署前都用這條規則先擋，並說清楚原因。
 */
export function passcodeCharsOk(passcode: string): boolean {
  return /^[\x20-\x7e]*$/.test(passcode);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 分段編號合不合理；不合理回 null。 */
export function checkPart(part: unknown): PartOf | null {
  if (!isRecord(part)) return null;
  const { index, count } = part;
  if (!Number.isInteger(index) || !Number.isInteger(count)) return null;
  return (index as number) >= 1 && (count as number) >= (index as number) && (count as number) <= MAX_PARTS ? { index: index as number, count: count as number } : null;
}

/** 放進「編號|文字」格式的字：分隔符號、換行換成空白，AI 才不會把一句看成兩句。 */
export function inline(text: string): string {
  return text.replace(/[\r\n|]+/g, " ");
}

/** 從 AI 的回覆取出 JSON：有的模型會包在 ```json 區塊裡，或前後多講一句話。 */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** 只有簡體字才有的常用字：AI 偶爾會寫成簡體，發文、唸稿時很明顯。日文也用的（国、学、点…）不列，Hashtag 可能有日文。 */
const SIMPLIFIED = /[这们时说过还为对发动现样开关问题见东车长门马鱼鸟让给变实觉边爱乐听读语请谢欢绍岛湾热闹讲课]/g;

/** 三個不同的簡體字才算：一兩個可能是引用別人的話。 */
export function looksSimplified(text: string): boolean {
  return new Set(text.match(SIMPLIFIED) ?? []).size >= 3;
}

/**
 * 次數上限（每天、每月各一個）。
 * 為什麼要有：通關密語萬一外流，別人最多用掉這些次數；也避免網頁出錯時無限重送、把免費額度一次燒光。
 * 算的是「送出的請求」不是「成功的請求」：失敗也算，才擋得住出錯時的重送迴圈。
 */

export interface Limits {
  day: number;
  month: number;
}

export interface Usage {
  day: number;
  month: number;
}

export interface PeriodKeys {
  day: string;
  month: string;
}

export type ConsumeResult = { ok: true; used: Usage } | { ok: false; used: Usage; exceeded: "day" | "month" };

export const DEFAULT_LIMITS: Limits = { day: 40, month: 400 };

// 台灣沒有日光節約時間，固定加 8 小時就是台灣時間；不用 Intl，測試才不受執行環境的時區設定影響。
const TAIPEI_OFFSET_MS = 8 * 3600 * 1000;

/** 以台灣時間的日期、月份當計數的鍵：使用者看到「今天的次數」是照自己的日曆換日。 */
export function periodKeys(nowMs: number): PeriodKeys {
  const iso = new Date(nowMs + TAIPEI_OFFSET_MS).toISOString();
  return { day: `d:${iso.slice(0, 10)}`, month: `m:${iso.slice(0, 7)}` };
}

/** 設定值看不懂時用預設（比較緊的那個），不要因為打錯字就變成沒有上限。0＝暫停 AI 功能。 */
export function parseLimit(text: string | undefined, fallback: number): number {
  if (text === undefined || text.trim() === "") return fallback;
  const value = Number(text);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

export interface CounterStore {
  get(period: string): number;
  set(period: string, count: number): void;
  /** 只留這幾個期間的紀錄：舊的日期、月份用不到了，不要越積越多。 */
  keepOnly(periods: string[]): void;
}

/**
 * 先檢查再加一。兩個都超過時回報「本月」：本月的比較晚才恢復，講今天的會讓人明天白等。
 * 呼叫端（Durable Object）保證同一時間只有一個請求在跑這段，所以不會兩個請求同時通過最後一次。
 */
export function consume(store: CounterStore, keys: PeriodKeys, limits: Limits): ConsumeResult {
  const used = { day: store.get(keys.day), month: store.get(keys.month) };
  if (used.month >= limits.month) return { ok: false, used, exceeded: "month" };
  if (used.day >= limits.day) return { ok: false, used, exceeded: "day" };
  store.keepOnly([keys.day, keys.month]);
  const next = { day: used.day + 1, month: used.month + 1 };
  store.set(keys.day, next.day);
  store.set(keys.month, next.month);
  return { ok: true, used: next };
}

export function peek(store: CounterStore, keys: PeriodKeys): Usage {
  return { day: store.get(keys.day), month: store.get(keys.month) };
}

/** Durable Object 的 SQLite 只給一個 exec；包成這個介面，測試才能用 Node 內建的 SQLite 跑同一組 SQL。 */
export type SqlExec = (query: string, ...bindings: Array<string | number>) => Array<Record<string, unknown>>;

export function sqlCounterStore(exec: SqlExec): CounterStore {
  exec("CREATE TABLE IF NOT EXISTS usage (period TEXT PRIMARY KEY, count INTEGER NOT NULL)");
  return {
    get(period) {
      const count = Number(exec("SELECT count FROM usage WHERE period = ?", period)[0]?.count ?? 0);
      return Number.isFinite(count) ? count : 0;
    },
    set(period, count) {
      exec("INSERT INTO usage (period, count) VALUES (?, ?) ON CONFLICT(period) DO UPDATE SET count = excluded.count", period, count);
    },
    keepOnly(periods) {
      if (periods.length === 0) return;
      exec(`DELETE FROM usage WHERE period NOT IN (${periods.map(() => "?").join(", ")})`, ...periods);
    },
  };
}

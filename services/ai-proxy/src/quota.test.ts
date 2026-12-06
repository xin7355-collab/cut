import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { consume, parseLimit, peek, periodKeys, sqlCounterStore, type CounterStore, type SqlExec } from "./quota";

/** 用 Node 內建的 SQLite 跑跟 Durable Object 一樣的 SQL，確認語法（ON CONFLICT、NOT IN）真的能跑。 */
function sqliteStore(): { store: CounterStore; rows: () => Array<Record<string, unknown>> } {
  const db = new DatabaseSync(":memory:");
  const exec: SqlExec = (query, ...bindings) => {
    const statement = db.prepare(query);
    if (/^\s*SELECT/i.test(query)) return statement.all(...bindings) as Array<Record<string, unknown>>;
    statement.run(...bindings);
    return [];
  };
  return { store: sqlCounterStore(exec), rows: () => db.prepare("SELECT period, count FROM usage ORDER BY period").all() as Array<Record<string, unknown>> };
}

describe("periodKeys", () => {
  it("用台灣時間換日、換月（UTC 16:00 就是台灣的隔天 0 點）", () => {
    expect(periodKeys(Date.UTC(2026, 11, 6, 15, 59, 59))).toEqual({ day: "d:2026-12-06", month: "m:2026-12" });
    expect(periodKeys(Date.UTC(2026, 11, 6, 16, 0, 0))).toEqual({ day: "d:2026-12-07", month: "m:2026-12" });
    expect(periodKeys(Date.UTC(2026, 11, 31, 16, 0, 0))).toEqual({ day: "d:2027-01-01", month: "m:2027-01" });
  });
});

describe("parseLimit", () => {
  it("看不懂的設定用預設，不會變成沒有上限；0 是暫停", () => {
    expect(parseLimit("25", 40)).toBe(25);
    expect(parseLimit("0", 40)).toBe(0);
    expect(parseLimit(undefined, 40)).toBe(40);
    expect(parseLimit(" ", 40)).toBe(40);
    expect(parseLimit("四十", 40)).toBe(40);
    expect(parseLimit("-1", 40)).toBe(40);
    expect(parseLimit("2.5", 40)).toBe(40);
  });
});

describe("consume（SQLite）", () => {
  const today = periodKeys(Date.UTC(2026, 11, 6, 3));

  it("每次加一，到上限就擋下並說是哪一個上限", () => {
    const { store } = sqliteStore();
    const limits = { day: 2, month: 10 };
    expect(consume(store, today, limits)).toEqual({ ok: true, used: { day: 1, month: 1 } });
    expect(consume(store, today, limits)).toEqual({ ok: true, used: { day: 2, month: 2 } });
    expect(consume(store, today, limits)).toEqual({ ok: false, used: { day: 2, month: 2 }, exceeded: "day" });
    // 被擋下的那次不算。
    expect(peek(store, today)).toEqual({ day: 2, month: 2 });
  });

  it("兩個都滿時講本月（比較晚恢復）；上限 0 等於暫停", () => {
    const { store } = sqliteStore();
    expect(consume(store, today, { day: 0, month: 0 })).toMatchObject({ ok: false, exceeded: "month" });
    expect(consume(store, today, { day: 0, month: 5 })).toMatchObject({ ok: false, exceeded: "day" });
  });

  it("換日後今天的次數重算，本月的照樣累計；舊日期的紀錄會被清掉", () => {
    const { store, rows } = sqliteStore();
    const limits = { day: 1, month: 10 };
    expect(consume(store, today, limits).ok).toBe(true);
    expect(consume(store, today, limits).ok).toBe(false);
    const tomorrow = periodKeys(Date.UTC(2026, 11, 7, 3));
    expect(consume(store, tomorrow, limits)).toEqual({ ok: true, used: { day: 1, month: 2 } });
    expect(rows()).toEqual([
      { period: "d:2026-12-07", count: 1 },
      { period: "m:2026-12", count: 2 },
    ]);
  });
});

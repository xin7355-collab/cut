import { DurableObject, type DurableObjectState } from "cloudflare:workers";
import { consume, peek, sqlCounterStore, type ConsumeResult, type CounterStore, type Limits, type PeriodKeys, type Usage } from "./quota";

/**
 * 次數計數器：整個服務只用一個（idFromName("global")）。
 * 為什麼用 Durable Object 而不是 KV：KV 是最終一致，兩個請求同時讀到 39 會一起通過第 40 次；
 * Durable Object 一次只處理一個請求，而 SQLite 查詢是同步的，檢查＋加一中間不會被插隊。
 * 免費方案可用 SQLite 版的 Durable Object（wrangler.toml 的 new_sqlite_classes）。
 */
export class UsageCounter extends DurableObject {
  private readonly store: CounterStore;

  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    this.store = sqlCounterStore((query, ...bindings) => ctx.storage.sql.exec(query, ...bindings).toArray());
  }

  consume(keys: PeriodKeys, limits: Limits): ConsumeResult {
    return consume(this.store, keys, limits);
  }

  peek(keys: PeriodKeys): Usage {
    return peek(this.store, keys);
  }
}

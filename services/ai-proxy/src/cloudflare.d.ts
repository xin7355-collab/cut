/**
 * Cloudflare Workers 執行環境的型別（只寫本服務用到的部分）。
 * 為什麼不裝 @cloudflare/workers-types：它跟網頁的 DOM 型別互相衝突，整個 repo 共用一份 tsconfig 會打架；
 * 實際行為由 `wrangler dev` 本機測試與部署後的連線檢查把關（見 docs/AI_SETUP.md）。
 */
declare module "cloudflare:workers" {
  export interface SqlStorageCursor<T> {
    toArray(): T[];
  }

  export interface SqlStorage {
    exec<T = Record<string, unknown>>(query: string, ...bindings: unknown[]): SqlStorageCursor<T>;
  }

  export interface DurableObjectState {
    readonly storage: { readonly sql: SqlStorage };
  }

  export abstract class DurableObject<Env = unknown> {
    protected readonly ctx: DurableObjectState;
    protected readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env);
  }

  export interface DurableObjectId {
    toString(): string;
  }

  /** 呼叫端拿到的 stub：每個公開方法都變成非同步的遠端呼叫（RPC）。 */
  export type DurableObjectStub<T> = {
    [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
  };

  export interface DurableObjectNamespace<T> {
    idFromName(name: string): DurableObjectId;
    get(id: DurableObjectId): DurableObjectStub<T>;
  }
}

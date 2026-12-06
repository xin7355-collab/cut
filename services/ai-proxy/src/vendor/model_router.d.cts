// model_router.cjs 的型別（手寫，只描述本服務用到的部分）。
// model_router.cjs 是 skl 的 xin-toolkit/skills/ai-model-router/assets/model_router.js 原封複製（MIT），
// 不要改它：改規則請改 skl 那份（Python 版要一起改），再整份複製過來。來源 commit 記在 services/ai-proxy/README.md。

export interface RouterOptions {
  keys?: string[];
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
  now?: () => number;
  maxCalls?: number;
  timeoutMs?: number;
  paid?: boolean;
}

export interface RouterMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface RouterChatOptions {
  maxTokens?: number;
  validate?: (text: string) => boolean;
  escalate?: boolean;
}

export declare class ModelRouter {
  constructor(provider: string, options?: RouterOptions);
  chat(tier: "auto" | "fast" | "smart" | "best", messages: RouterMessage[], options?: RouterChatOptions): Promise<string>;
  models(refresh?: boolean): Promise<string[]>;
}

export declare function resetCooldowns(): void;

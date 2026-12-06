import type { DurableObjectNamespace } from "cloudflare:workers";
import { handle, type Env } from "./app";
import { routerDeps } from "./router";
import type { UsageCounter } from "./usage";
import { ModelRouter } from "./vendor/model_router.cjs";

export { UsageCounter } from "./usage";

interface WorkerEnv extends Env {
  USAGE: DurableObjectNamespace<UsageCounter>;
}

// Cloudflare Worker 的進入點：只負責把真的環境（Durable Object、AI router、時鐘）接到 app.ts。
export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handle(request, env, {
      now: () => Date.now(),
      usage: () => env.USAGE.get(env.USAGE.idFromName("global")),
      ...routerDeps(ModelRouter),
    });
  },
};

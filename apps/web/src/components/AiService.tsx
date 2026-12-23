import { useState, type ReactNode } from "react";
import { formatClock } from "@cut/project-adapter";
import {
  AI_SETUP_DOC, builtInServiceUrl, checkService, normalizeServiceUrl, saveServiceSettings, ServiceError, usageText,
  type PartFailure, type PartProgress, type ServiceSettings,
} from "../media/aiService";
import { Button, FoldArrow, Help } from "./ui";

/** 用到 AI 服務的功能共用的介面：設定、進度、失敗的段落、會送出什麼。 */

/** 還不能用時說明要做什麼；可以用回 null。 */
export function aiNotReady(settings: ServiceSettings): string | null {
  if (!settings.url) return "還沒設定 AI 服務：到下面的「AI 服務設定」設定好";
  return settings.passcode ? null : "還沒輸入通關密語：到下面的「AI 服務設定」輸入";
}

/** ServiceError 的說明本來就寫了能做什麼；其他的（程式出錯）補一句。 */
export function aiErrorText(error: unknown, doing: string): string {
  return error instanceof ServiceError ? error.message : `${doing}（${error instanceof Error ? error.message : String(error)}），可以再按一次。`;
}

export function AiError({ message, testId }: { message: string; testId: string }) {
  return <p className="rounded-xl bg-rose-950/60 p-3 text-rose-100" role="alert" data-testid={testId}>{message}</p>;
}

/** doing：正在做的事；要分好幾段問時後面會接「第 1／3 段」。 */
export function AiProgress({ progress, doing, label, testId, onCancel }: { progress: PartProgress | null; doing: string; label: string; testId: string; onCancel: () => void }) {
  const several = (progress?.parts ?? 1) > 1;
  return (
    <div className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid={testId}>
      <p role="status">
        {progress ? `${doing}${several ? `第 ${progress.part}／${progress.parts} 段` : ""}${progress.retry ? `（連線不穩，重試第 ${progress.retry} 次）` : ""}…` : "準備中…"}
      </p>
      <div className="h-2 overflow-hidden rounded-full bg-slate-700" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={progress?.parts ?? 1} aria-valuenow={(progress?.part ?? 1) - 1}>
        <div className="h-full bg-amber-400 transition-[width]" style={{ width: `${progress ? ((progress.part - 1) / progress.parts) * 100 : 0}%` }} />
      </div>
      <p className="text-xs text-slate-400">AI 忙的時候會排隊等一下，{several ? "一段" : ""}最多約 3 分鐘；畫面會保持亮著。</p>
      <Button tone="ghost" className="w-full" onClick={onCancel}>取消</Button>
    </div>
  );
}

/** missing：那幾段少了什麼。 */
export function AiFailures({ failures, missing, testId }: { failures: readonly PartFailure[]; missing: string; testId: string }) {
  if (!failures.length) return null;
  return (
    <ul className="list-disc space-y-1 pl-5 text-amber-200" data-testid={testId}>
      {failures.map((item) => (
        <li key={item.index}>第 {item.index} 段（{formatClock(item.start)}–{formatClock(item.end)}）沒有{missing}：{item.message}</li>
      ))}
    </ul>
  );
}

export function AiPrivacy({ sent, children }: { sent: string; children?: ReactNode }) {
  return (
    <Help summary="AI 會看到什麼？">
      <p>只送{sent}；影片、聲音、檔名都不會離開手機。</p>
      <p>先送到你自己的 AI 服務（Cloudflare），再轉給 AI 供應商（預設 Groq：不拿來訓練；在 Groq 後台開 Zero Data Retention 就完全不保留）。服務不記錄字幕內容。</p>
      {children}
    </Help>
  );
}

type Check = { kind: "idle" } | { kind: "checking" } | { kind: "ok"; text: string; warning: string | null } | { kind: "error"; message: string };

/** 通關密語與服務網址：存在這支手機的網站資料裡（不會上傳），按「儲存並測試連線」才生效。 */
export function AiServiceSettings({ settings, onSaved }: { settings: ServiceSettings; onSaved: (settings: ServiceSettings) => void }) {
  const builtIn = builtInServiceUrl();
  const [passcode, setPasscode] = useState(settings.passcode);
  const [customUrl, setCustomUrl] = useState(settings.customUrl);
  const [check, setCheck] = useState<Check>({ kind: "idle" });

  const saveAndCheck = async () => {
    const normalized = normalizeServiceUrl(customUrl);
    if (normalized === null) {
      setCheck({ kind: "error", message: "服務網址格式不對：要像 https://cut-ai.你的名稱.workers.dev（不要有路徑）。不確定就留空。" });
      return;
    }
    const next: ServiceSettings = { url: normalized || builtIn, customUrl: normalized, passcode: passcode.trim() };
    setCustomUrl(normalized);
    const stored = saveServiceSettings(next);
    onSaved(next);
    setCheck({ kind: "checking" });
    try {
      const status = await checkService(next);
      const warnings = [
        status.models < 1 ? `AI 服務取不到 ${status.provider} 的模型清單：金鑰可能不對，請照設定步驟重新產生金鑰。` : null,
        status.versionMatches ? null : "AI 服務和網頁的版本不同：重新整理網頁；還是不同就到 GitHub 重新執行「Deploy AI service」。",
        stored ? null : "這個瀏覽器不讓網頁存資料（可能是私密瀏覽），關掉網頁後要重新輸入。",
      ].filter(Boolean);
      setCheck({ kind: "ok", text: `連線成功：${status.provider}，可用模型 ${status.models} 個；${usageText(status.used, status.limits)}。`, warning: warnings.join("") || null });
    } catch (error) {
      setCheck({ kind: "error", message: aiErrorText(error, "測試連線時出錯") });
    }
  };

  return (
    <details className="rounded-xl bg-slate-900/60 px-3" data-testid="ai-service-settings">
      <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
        <FoldArrow />
        AI 服務設定{settings.url && settings.passcode ? "（已設定）" : ""}
      </summary>
      <div className="space-y-3 pb-3">
        <p>
          {settings.url ? "AI 服務已部署。" : "還沒部署 AI 服務：照設定步驟做一次（免費，約 15 分鐘，手機就能完成）。"}
          <a href={AI_SETUP_DOC} target="_blank" rel="noopener" className="ml-1 inline-block py-1 text-amber-300 underline underline-offset-2">設定步驟</a>
        </p>
        <label className="block">
          <span className="mb-1 block text-xs text-slate-400">通關密語（跟 GitHub Secret CUT_AI_PASSCODE 一樣）</span>
          <input type="password" value={passcode} onChange={(event) => setPasscode(event.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} className="min-h-11 w-full rounded-xl bg-slate-800 px-3 text-[15px] text-slate-100" aria-label="通關密語" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-slate-400">服務網址（{builtIn ? "留空＝用部署時寫進網頁的" : "部署成功後 Actions 的摘要裡有"}）</span>
          <input type="url" inputMode="url" value={customUrl} onChange={(event) => setCustomUrl(event.target.value)} placeholder={builtIn || "https://cut-ai.你的名稱.workers.dev"} autoComplete="off" autoCapitalize="off" spellCheck={false} className="min-h-11 w-full rounded-xl bg-slate-800 px-3 text-[15px] text-slate-100" aria-label="服務網址" />
        </label>
        <Button tone="neutral" className="w-full" disabled={check.kind === "checking"} onClick={() => void saveAndCheck()}>
          {check.kind === "checking" ? "測試中…" : "儲存並測試連線"}
        </Button>
        {check.kind === "ok" ? (
          <div className="space-y-1 rounded-xl bg-emerald-950/50 p-3 text-emerald-100" role="status" data-testid="ai-service-check">
            <p>{check.text}</p>
            {check.warning ? <p className="text-amber-200">{check.warning}</p> : null}
          </div>
        ) : check.kind === "error" ? (
          <p className="rounded-xl bg-rose-950/60 p-3 text-rose-100" role="alert" data-testid="ai-service-check">{check.message}</p>
        ) : null}
      </div>
    </details>
  );
}

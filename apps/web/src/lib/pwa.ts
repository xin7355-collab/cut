import { registerSW } from "virtual:pwa-register";
import { updateGate } from "./updateGate";

const CHECK_INTERVAL_MS = 30 * 60 * 1000;
let flushBeforeReload: () => Promise<void> = async () => {};

/** 重新載入前先把尚未寫入的修改存好（由工作階段控制器註冊）。 */
export function setFlushBeforeReload(flush: () => Promise<void>): void {
  flushBeforeReload = flush;
}

function isTyping(): boolean {
  const element = document.activeElement;
  if (element instanceof HTMLTextAreaElement) return true;
  return element instanceof HTMLInputElement && !["button", "checkbox", "radio", "range", "color", "file"].includes(element.type);
}

/**
 * 有新版就自動換上（CLAUDE.md：手機上的舊頁面偵測到新版要自動重載）。
 * 什麼時候換由 updateGate 決定：選檔、讀檔、輸出、打字時先等（重載會吃掉選好的影片和還沒按完成的字幕）。
 */
export function startUpdateWatcher(): void {
  if (!("serviceWorker" in navigator)) return;
  const updateServiceWorker = registerSW({
    immediate: true,
    onNeedRefresh() {
      updateGate.request();
    },
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      const check = () => void registration.update().catch(() => undefined);
      setInterval(check, CHECK_INTERVAL_MS);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") check();
      });
    },
  });
  updateGate.attach({
    reload: () => void flushBeforeReload().finally(() => void updateServiceWorker(true)),
    isTyping,
    isHidden: () => document.visibilityState === "hidden",
    afterTyping: (retry) => document.addEventListener("focusout", () => setTimeout(retry, 500), { once: true }),
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") updateGate.hidden();
  });
}

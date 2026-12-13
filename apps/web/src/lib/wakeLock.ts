/**
 * 長時間的工作進行時不讓螢幕自動變暗、鎖定：iPhone 鎖定後網頁會被暫停（存影片副本、輸出、辨識都停住），
 * 記憶體吃緊時還會被系統直接關掉，整段白做。用在：選檔等手機準備與讀檔、存影片副本、輸出影片、自動字幕、
 * AI 剪輯導演、分析空白。
 *
 * 好幾個工作會接著或同時進行（選完檔接著存副本、存副本時又按輸出），所以用計數：
 * 第一個開始時要一次螢幕鎖，最後一個結束才放開；中間接手的不必再要。
 *
 * 為什麼這樣寫（WebKit 原始碼 WakeLock.cpp 查證，2026-12）：
 * - Safari 要「剛點過畫面」才給第一次螢幕鎖（只檢查、不會用掉這次點擊）；同一頁給過一次之後，再要就不用再點。
 *   所以要在按鈕的點擊裡就先要。選檔按鈕要在打開選檔器「之前」要：打開選檔器會用掉這次點擊（Chromium 實測）。
 * - 切到別的 App、鎖定時瀏覽器會自動放開：回到前景時再要一次；萬一還是不給（舊版 Safari 給過也要重點），
 *   等使用者下一次點畫面再要。頁面在背景時要了也不會給，不白要。
 * - 加到主畫面的 App 要 iOS 18.4 起才真的有效（WebKit bug 254545）；不支援的瀏覽器安靜略過，工作照做。
 */

export interface ScreenSentinel {
  release(): Promise<void>;
  addEventListener(type: "release", listener: () => void): void;
}

export interface ScreenHost {
  /** 不支援螢幕鎖時是 null。 */
  request: (() => Promise<ScreenSentinel>) | null;
  isVisible(): boolean;
}

export class ScreenKeeper {
  private holds = 0;
  private sentinel: ScreenSentinel | null = null;
  private requesting = false;

  constructor(private readonly host: ScreenHost) {}

  /** 現在真的拿著螢幕鎖。 */
  get active(): boolean {
    return this.sentinel !== null;
  }

  /** 開始一件要螢幕亮著的工作；回傳結束時呼叫的函式（重複呼叫沒關係）。 */
  hold(): () => void {
    this.holds += 1;
    this.acquire();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds -= 1;
      if (this.holds > 0) return;
      const sentinel = this.sentinel;
      this.sentinel = null;
      if (sentinel) void sentinel.release().catch(() => undefined);
    };
  }

  /** 回到前景、點了畫面時呼叫：還有工作在進行、螢幕鎖卻被放開了，就再要一次。 */
  retry(): void {
    this.acquire();
  }

  private acquire(): void {
    const { request } = this.host;
    if (!request || this.holds === 0 || this.sentinel || this.requesting || !this.host.isVisible()) return;
    this.requesting = true;
    let pending: Promise<ScreenSentinel>;
    try {
      pending = request();
    } catch {
      this.requesting = false;
      return;
    }
    pending.then(
      (sentinel) => {
        this.requesting = false;
        // 等回覆的這段時間工作都結束了：拿到就放開，不然螢幕會一直亮著。
        if (this.holds === 0) {
          void sentinel.release().catch(() => undefined);
          return;
        }
        this.sentinel = sentinel;
        sentinel.addEventListener("release", () => {
          if (this.sentinel === sentinel) this.sentinel = null;
        });
      },
      () => {
        // 不給（沒有剛點過畫面、頁面在背景、省電模式）：工作照做，等 retry 再要。
        this.requesting = false;
      },
    );
  }
}

const keeper = new ScreenKeeper({
  request: typeof navigator !== "undefined" && "wakeLock" in navigator ? () => navigator.wakeLock.request("screen") : null,
  isVisible: () => typeof document === "undefined" || document.visibilityState === "visible",
});

let listening = false;
function listen(): void {
  if (listening || typeof window === "undefined") return;
  listening = true;
  const retry = () => keeper.retry();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") retry();
  });
  // 這兩個事件才算「剛點過畫面」（觸控的 pointerdown 不算）。用捕獲階段：按鈕擋掉冒泡也收得到。
  window.addEventListener("pointerup", retry, { capture: true, passive: true });
  window.addEventListener("keydown", retry, { capture: true, passive: true });
}

/** 開始一件要螢幕亮著的工作，回傳結束時呼叫的函式。第一件工作要在點擊的處理函式裡同步呼叫（見檔頭）。 */
export function holdScreen(): () => void {
  listen();
  return keeper.hold();
}

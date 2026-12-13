/**
 * 什麼時候可以換上新版（重新載入頁面）。
 *
 * 新版一到就重載，會把使用者正在做的事吃掉：2026-12 用 Playwright＋兩個建置重現過——選檔器開著時剛好有新版，
 * 頁面約 1 秒後重載，使用者在相簿按 ✓ 後檔案送不進頁面，按鈕又變回「選擇影片」，沒有任何訊息。所以：
 * - 有事情在做（選檔器開著、讀檔、存影片副本、輸出 MP4、自動字幕）時先不換，記下「被擋過」。
 * - 被擋過的新版，等使用者離開 App（頁面藏到背景）而且沒有事情在做時才換：做完馬上重載會把剛建好的專案關掉、
 *   跳回專案頁，看起來又像壞掉。
 * - 正在打字時一律等打完：重載會吃掉還沒按完成的字幕。
 * 沒被擋過的照舊：一偵測到新版就換（多半是剛打開或剛回到 App，還沒開始做事）。
 */
export interface GateHost {
  /** 存好修改、換上新版並重載。 */
  reload(): void;
  isTyping(): boolean;
  isHidden(): boolean;
  /** 打完字（離開輸入框）後呼叫 retry。 */
  afterTyping(retry: () => void): void;
}

export class UpdateGate {
  private holds = 0;
  private pending = false;
  private deferred = false;
  private waitingForTyping = false;
  private host: GateHost | null = null;

  attach(host: GateHost): void {
    this.host = host;
    this.attempt();
  }

  /** 有新版在等。 */
  request(): void {
    this.pending = true;
    this.attempt();
  }

  /** 頁面藏到背景（使用者離開 App）：被擋過的新版趁這時換。 */
  hidden(): void {
    this.attempt();
  }

  /** 開始做不能被打斷的事。回傳的函式在做完時呼叫；呼叫幾次都只算一次，放在 finally 裡也不怕重複。 */
  hold(): () => void {
    this.holds += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.holds -= 1;
      this.attempt();
    };
  }

  get busy(): boolean {
    return this.holds > 0;
  }

  private attempt(): void {
    const host = this.host;
    if (!host || !this.pending) return;
    if (this.holds > 0) {
      this.deferred = true;
      return;
    }
    if (this.deferred && !host.isHidden()) return;
    if (host.isTyping()) {
      // 只掛一個等待：打字期間又有別的事做完時，不要疊出一堆監聽。
      if (this.waitingForTyping) return;
      this.waitingForTyping = true;
      host.afterTyping(() => {
        this.waitingForTyping = false;
        this.attempt();
      });
      return;
    }
    this.pending = false;
    this.deferred = false;
    host.reload();
  }
}

/** 整個 App 共用一個：pwa.ts 接上 Service Worker，其他地方只管 holdReload。 */
export const updateGate = new UpdateGate();

/** 做不能被打斷的事之前呼叫，做完（成功或失敗）呼叫回傳的函式。 */
export function holdReload(): () => void {
  return updateGate.hold();
}

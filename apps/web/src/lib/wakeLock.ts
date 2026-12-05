/**
 * 長時間的工作（輸出影片、自動字幕）進行時不讓螢幕自動變暗鎖定：
 * iPhone 鎖定後網頁的編碼、辨識會被停掉，整段就白做了。回傳放開的函式；瀏覽器不支援時回傳 null。
 */
export async function keepScreenOn(): Promise<(() => void) | null> {
  try {
    const lock = await navigator.wakeLock?.request("screen");
    return lock ? () => void lock.release().catch(() => undefined) : null;
  } catch {
    return null;
  }
}

/**
 * 選檔被打斷時要讓使用者知道（CLAUDE.md：不要默默失敗）。
 *
 * iPhone 選很大的影片時，可能因為記憶體不夠把網頁關掉再重開；重開後選的檔案已經沒了，畫面又和選之前一模一樣，
 * 使用者只會覺得「按了 ✓ 沒反應」。所以打開選檔器時在 sessionStorage 記一筆（同一個分頁重開後還在、關掉 App 就清掉），
 * 收到檔案並讀完、或取消時清掉；打開 App 時還留著，就代表上次選到一半或讀到一半被重開了。
 */
const KEY = "cut.picking";
/** 太久以前的不算：可能是取消時瀏覽器沒送出取消事件，之後使用者自己重新整理。 */
const STALE_MS = 30 * 60 * 1000;
const MAX_WHAT_LENGTH = 20;

export type PickPhase = "picking" | "reading";

export interface PickMark {
  /** 選的是什麼（「影片」「照片」「專案檔」…），直接放進訊息。 */
  what: string;
  phase: PickPhase;
  at: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** 私密瀏覽、空間滿或被停用時 sessionStorage 會丟錯：少一個提醒就好，不能讓選檔跟著壞掉。 */
export function sessionStore(): StorageLike | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function markPick(storage: StorageLike | null, mark: PickMark): void {
  try {
    storage?.setItem(KEY, JSON.stringify(mark));
  } catch {
    // 見 sessionStore。
  }
}

export function clearPick(storage: StorageLike | null): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    // 見 sessionStore。
  }
}

/** 打開 App 時呼叫一次：上次選檔被打斷就回傳那一筆（並清掉，不重複提醒）。 */
export function takeInterruptedPick(storage: StorageLike | null, now: number): PickMark | null {
  let raw: string | null;
  try {
    raw = storage?.getItem(KEY) ?? null;
    storage?.removeItem(KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const { what, phase, at } = value as Record<string, unknown>;
  if (typeof what !== "string" || !what || what.length > MAX_WHAT_LENGTH) return null;
  if (phase !== "picking" && phase !== "reading") return null;
  if (typeof at !== "number" || !Number.isFinite(at) || now < at || now - at > STALE_MS) return null;
  return { what, phase, at };
}

export function interruptedPickMessage(mark: PickMark): string {
  // 選檔階段分不出「選好了」還是「取消了但瀏覽器沒說」：兩種情況都講得通的說法。
  return mark.phase === "picking"
    ? `剛才打開選${mark.what}的畫面後，網頁被重新載入了：如果你有選，選的${mark.what}沒有收到，請再選一次。常見原因是檔案很大、手機記憶體不夠，先關掉其他 App 或分幾次選。`
    : `剛才讀取選的${mark.what}時，網頁被重新載入了（多半是手機記憶體不夠），請再選一次。檔案很多或很大時，先關掉其他 App 或分幾次選。`;
}

export function emptyPickMessage(what: string): string {
  return `手機沒有把選的${what}交給網頁（可能還在從 iCloud 下載，或這種檔案不能用）。請稍等再選一次；存在 iCloud 的，先在「照片」或「檔案」App 打開讓它下載完。`;
}

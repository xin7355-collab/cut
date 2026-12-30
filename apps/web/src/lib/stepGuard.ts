import { formatBytes } from "./format";
import type { StorageLike } from "./pickGuard";

/**
 * 網頁被 iPhone 關掉時，下次打開要說清楚當時在做什麼、可以怎麼做（CLAUDE.md：不要默默失敗），也留診斷資訊給開發者。
 *
 * iPhone 記憶體不夠時會直接關掉網頁再重新載入（加到主畫面的 App 可能整個重開），網頁收不到任何事件或錯誤。
 * 所以開始做吃記憶體的事（預覽大影片、存副本、輸出、把影片交給分享選單、分析聲音、一格一格看影片）時在 localStorage 記一筆，做完拿掉；
 * 下次打開還在，就代表上次是做這件事的時候被關掉的。
 * - 用 localStorage：App 整個重開時 sessionStorage 也會清空，那正是最需要說明的情況。
 * - 切到背景、離開網頁時先拿掉，回到畫面再記回去：自己重新整理、換新版、系統收掉背景網頁都不算「做到一半跳掉」；
 *   另一個分頁打開時也不會誤報（iPhone 一次只有一個分頁在畫面上）。
 * - 預覽會停在畫面上很久不動：要最近真的在讀、在播（touch）才算。停著很久才被關掉的，多半不是預覽造成的，
 *   也可能是使用者自己從多工畫面把 App 滑掉（那時網頁不一定收得到切到背景的事件）。
 * - 每幾秒更新一次「最後確認時間」：太久以前留下來的不算。
 */
const KEY = "cut.steps";
const HEARTBEAT_MS = 5_000;
const BUSY_WINDOW_MS = 20_000;
const STALE_MS = 6 * 60 * 60 * 1000;
/** 手機時間被調過時，「最後確認」可能比現在晚一點：一分鐘內還算。 */
const CLOCK_SKEW_MS = 60_000;
const MAX_STEPS = 8;
const MAX_DETAIL_LENGTH = 300;
const MAX_WHAT_LENGTH = 4;
const MAX_VERSION_LENGTH = 32;

export type StepKind = "preview" | "copy" | "export" | "share" | "silence" | "vision" | "footage" | "strip";
const KINDS: readonly StepKind[] = ["preview", "copy", "export", "share", "silence", "vision", "footage", "strip"];

export interface StepRecord {
  kind: StepKind;
  /** 用到的檔案多大（位元組）；預覽是那支影片，存副本是那支檔案，輸出、分析聲音是 0。 */
  bytes: number;
  /** 「影片」「聲音」：放進訊息。 */
  what: string;
  /** 給開發者的細節（用哪種網址、讀了幾次），不含檔名與內容。 */
  detail: string;
  at: number;
  seen: number;
  /** 最後一次真的在做事。一直在做的工作（存副本、輸出、分析）每次確認都更新。 */
  busy: number;
  version: string;
}

export interface StepOptions {
  what?: string;
  /** 每次寫入時才算，拿得到最新的數字。 */
  detail?: () => string;
  /** 會停著不動的工作（預覽）：要 touch() 才算在做事。 */
  idles?: boolean;
}

export interface StepHandle {
  /** 正在做事（讀資料、播放、跳轉）：會停著不動的工作才需要。 */
  touch(): void;
  /** 做完、取消或出錯時呼叫（重複呼叫沒關係）。 */
  end(): void;
}

export interface StepHost {
  storage: StorageLike | null;
  now(): number;
  version: string;
}

interface Entry {
  record: StepRecord;
  detail?: () => string;
  idles: boolean;
}

const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

export class StepTracker {
  private readonly active = new Map<number, Entry>();
  private sequence = 0;
  private visible = true;

  constructor(private readonly host: StepHost) {}

  /** 進行中的工作數。 */
  get size(): number {
    return this.active.size;
  }

  /** 正在做的是哪幾種事。 */
  kinds(): StepKind[] {
    return [...this.active.values()].map((entry) => entry.record.kind);
  }

  start(kind: StepKind, bytes: number, options: StepOptions = {}): StepHandle {
    const id = ++this.sequence;
    const now = this.host.now();
    const record: StepRecord = {
      kind,
      bytes: Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : 0,
      what: clip(options.what ?? "影片", MAX_WHAT_LENGTH),
      detail: "",
      at: now,
      seen: now,
      busy: now,
      version: clip(this.host.version, MAX_VERSION_LENGTH),
    };
    this.active.set(id, { record, detail: options.detail, idles: options.idles ?? false });
    this.write();
    let ended = false;
    return {
      touch: () => {
        const entry = this.active.get(id);
        if (entry) entry.record.busy = this.host.now();
      },
      end: () => {
        if (ended) return;
        ended = true;
        this.active.delete(id);
        this.write();
      },
    };
  }

  /** 網頁在不在畫面上。 */
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.write();
  }

  /** 定時呼叫：更新最後確認時間與細節。 */
  heartbeat(): void {
    if (this.visible && this.active.size) this.write();
  }

  private write(): void {
    const storage = this.host.storage;
    if (!storage) return;
    try {
      if (!this.visible || this.active.size === 0) {
        storage.removeItem(KEY);
        return;
      }
      const now = this.host.now();
      const records = [...this.active.values()].slice(-MAX_STEPS).map((entry) => {
        entry.record.seen = now;
        if (!entry.idles) entry.record.busy = now;
        if (entry.detail) {
          try {
            entry.record.detail = clip(entry.detail(), MAX_DETAIL_LENGTH);
          } catch {
            // 算細節出錯：留著上一次的，紀錄本身比較重要。
          }
        }
        return entry.record;
      });
      storage.setItem(KEY, JSON.stringify(records));
    } catch {
      // 私密瀏覽、空間滿、被停用：少一個說明就好，不能讓工作跟著壞掉。
    }
  }
}

function parseRecord(value: unknown): StepRecord | null {
  if (!value || typeof value !== "object") return null;
  const { kind, bytes, what, detail, at, seen, busy, version } = value as Record<string, unknown>;
  const time = (candidate: unknown): candidate is number => typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0;
  if (typeof kind !== "string" || !KINDS.includes(kind as StepKind)) return null;
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
  if (typeof what !== "string" || !what || what.length > MAX_WHAT_LENGTH) return null;
  if (typeof detail !== "string" || detail.length > MAX_DETAIL_LENGTH) return null;
  if (typeof version !== "string" || version.length > MAX_VERSION_LENGTH) return null;
  if (!time(at) || !time(seen) || !time(busy) || at > seen || busy > seen) return null;
  return { kind: kind as StepKind, bytes, what, detail, at, seen, busy, version };
}

/** 打開 App 時呼叫一次：上次網頁被關掉時正在做的事（並清掉，不重複提醒）。沒有就是空陣列。 */
export function takeCrashedSteps(storage: StorageLike | null, now: number): StepRecord[] {
  let raw: string | null;
  try {
    raw = storage?.getItem(KEY) ?? null;
    storage?.removeItem(KEY);
  } catch {
    return [];
  }
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, MAX_STEPS)
    .map(parseRecord)
    .filter((record): record is StepRecord => record !== null)
    .filter((record) => record.seen <= now + CLOCK_SKEW_MS && now - record.seen <= STALE_MS && record.seen - record.busy <= BUSY_WINDOW_MS);
}

/** 哪一件最可能是原因（建議照它講）：分享會把整支讀進記憶體，輸出、分析也很吃；存副本已經一塊一塊讀，最不可能。 */
const ORDER: readonly StepKind[] = ["share", "export", "silence", "vision", "footage", "preview", "strip", "copy"];

function byLikelihood(steps: readonly StepRecord[]): StepRecord[] {
  return [...steps].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

function label(step: StepRecord): string {
  switch (step.kind) {
    case "preview":
      return `預覽 ${formatBytes(step.bytes)} 的${step.what}`;
    case "copy":
      return `存 ${formatBytes(step.bytes)} 的${step.what}副本`;
    case "export":
      return "輸出影片";
    case "share":
      return `把 ${formatBytes(step.bytes)} 的影片交給分享選單`;
    case "silence":
      return "分析聲音";
    case "vision":
      return "看畫面找人";
    case "footage":
      return "看影片的每一格";
    case "strip":
      return "畫時間軸的縮圖";
  }
}

/** 打開 App 時手機上的情況：決定可以建議使用者怎麼做。 */
export interface AfterCrash {
  /** 因為這次被關掉，大影片先不預覽了（mediaServer.holdPreviewAfterCrash）。 */
  previewHeld: boolean;
  /** 做好的影片還在手機裡（exportCache.ts）。 */
  exportKept: boolean;
}

function advise(primary: StepKind | undefined, { previewHeld, exportKept }: AfterCrash): string {
  const kept = exportKept ? "做好的影片還在：打開專案，到「匯出」就能再存一次。" : "";
  switch (primary) {
    case "export":
      return `${kept}先關掉其他 App 再輸出一次；還是不行，畫質改用 720p。`;
    case "share":
      return `${kept}先關掉其他 App；還是不行，改用 720p 重新輸出（檔案比較小）。`;
    case "copy":
      return "重新選同一支影片，會從中斷的地方接著存。";
    case "strip":
      return "這次時間軸先不畫縮圖（剪輯、預覽、輸出照常）；想再試，按時間軸下面的「再試一次」。";
    case "preview":
      if (previewHeld) return "這次先不預覽這麼大的影片（剪輯、加字幕、輸出照常）；想再試，按預覽畫面的「再試一次預覽」。";
  }
  return "先關掉其他 App 再試一次。";
}

/** 打開 App 時給使用者看的話。 */
export function crashMessage(steps: readonly StepRecord[], after: AfterCrash): string {
  const sorted = byLikelihood(steps);
  const labels = [...new Set(sorted.map(label))];
  const primary = sorted[0]?.kind;
  const advice = advise(primary, after);
  // 副本沒存完時一定要講：不然重新打開專案會看到影片沒連結，不知道重選就能接著存。
  const copy = primary !== "copy" && sorted.some((step) => step.kind === "copy") ? "影片副本沒存完：重新選同一支影片，會從中斷的地方接著存。" : "";
  const strip = primary !== "strip" && sorted.some((step) => step.kind === "strip") ? "時間軸也先不畫縮圖；想再試，按時間軸下面的「再試一次」。" : "";
  return `上次${labels.join("、")}的時候，網頁沒有正常結束（多半是 iPhone 記憶體不夠，被系統關掉了）。${advice}${strip}${copy}`;
}

const seconds = (ms: number) => `${Math.max(0, Math.round(ms / 1000))} 秒`;

/** 「複製診斷資訊」的內容：給開發者判斷是哪一步、用什麼方式被關掉的。不含檔名與內容。 */
export function crashReport(steps: readonly StepRecord[], context: { version: string; userAgent: string }): string {
  const sorted = byLikelihood(steps);
  const last = Math.max(0, ...sorted.map((step) => step.seen));
  return [
    `掌鏡 網頁沒有正常結束的紀錄（當時版本 ${sorted[0]?.version ?? "?"}；現在 ${context.version}）`,
    `瀏覽器：${context.userAgent}`,
    ...sorted.map((step) => `・${label(step)}：做了 ${seconds(step.seen - step.at)}，最後動作離最後紀錄 ${seconds(step.seen - step.busy)}${step.detail ? `；${step.detail}` : ""}`),
    `最後紀錄：${new Date(last).toISOString()}`,
  ].join("\n");
}

/** localStorage 不能用（私密瀏覽的舊版、被停用）時是 null。 */
export function localStore(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** 測試（Node）裡沒有建置時填的版本號。 */
export function appVersion(): string {
  return typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";
}

let tracker: StepTracker | null = null;
let heartbeat: ReturnType<typeof setInterval> | undefined;
let previous: readonly StepRecord[] = [];

function shared(): StepTracker | null {
  if (tracker) return tracker;
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  const created = new StepTracker({ storage: localStore(), now: () => Date.now(), version: appVersion() });
  tracker = created;
  const sync = () => created.setVisible(document.visibilityState === "visible");
  document.addEventListener("visibilitychange", sync);
  // 離開或重新整理網頁（自己按的、換新版）不算跳掉；從上一頁回來（瀏覽器留著的頁面）再記回去。
  window.addEventListener("pagehide", () => created.setVisible(false));
  window.addEventListener("pageshow", sync);
  sync();
  return created;
}

/** 開始一件吃記憶體的工作，回傳 touch／end。不在瀏覽器裡（測試）時什麼都不記。 */
export function startStep(kind: StepKind, bytes: number, options?: StepOptions): StepHandle {
  const active = shared();
  if (!active) return { touch: () => undefined, end: () => undefined };
  const handle = active.start(kind, bytes, options);
  heartbeat ??= setInterval(() => active.heartbeat(), HEARTBEAT_MS);
  return {
    touch: handle.touch,
    end: () => {
      handle.end();
      if (active.size === 0 && heartbeat !== undefined) {
        clearInterval(heartbeat);
        heartbeat = undefined;
      }
    },
  };
}

/** 正在做吃記憶體的事（看著預覽、畫縮圖不算）：不急的工作（時間軸的縮圖）先等它做完。 */
export function heavyStepRunning(): boolean {
  return tracker?.kinds().some((kind) => kind !== "preview" && kind !== "strip") ?? false;
}

/** 打開 App 時、開始任何工作之前呼叫一次（main.tsx）。之後 startupCrashReport() 都拿得到（專案頁的紀錄）。 */
export function takeCrashedAtStartup(): readonly StepRecord[] {
  previous = takeCrashedSteps(localStore(), Date.now());
  return previous;
}

/** 這次打開時拿到的紀錄的診斷資訊（「複製診斷資訊」）；沒有紀錄是 null。 */
export function startupCrashReport(): string | null {
  return previous.length ? crashReport(previous, { version: appVersion(), userAgent: typeof navigator === "undefined" ? "?" : navigator.userAgent }) : null;
}

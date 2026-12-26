import {
  buildInventory, editabilityOf, ownOf, parseEditkinText, relayFileName, serializeEditkin, withOwn, type JsonObject, type ParsedEditkin, type ParseFailure,
} from "@cut/project-adapter";
import {
  applyEdit, commandLabel, createHistory, prepareExport, pushHistory, redo as redoHistory, undo as undoHistory,
  type EditCommand, type History,
} from "@cut/editor-core";

/** 整份換掉的兩種：restore 是換回以前的樣子（回到版本、還原），short 是一鍵剪成短影音的結果。 */
export type ReplacementKind = "restore" | "short";

/** 一筆修改紀錄。command 為 null 代表「整份換掉」（text 是新的內容），沒有 text 就是還原到原始檔。存進 IndexedDB，重新開啟時用來重建復原紀錄。 */
export interface LoggedEdit {
  label: string;
  at: number;
  command: EditCommand | null;
  /** 換成哪一份內容。整份記下來：那個版本之後被刪掉，復原紀錄照樣重建得出來。 */
  text?: string;
  kind?: ReplacementKind;
  styleSong?: string;
}

/** file：開電腦存的專案檔；phone：在手機上用影片建立（沒有「原始檔」可以另存，沒改過也能存出）。 */
export type SessionOrigin = "file" | "phone";

export interface Session {
  key: string;
  fileName: string;
  origin: SessionOrigin;
  originalText: string;
  original: ParsedEditkin;
  history: History;
  /** 從原始檔走到目前畫面的每一步（不受復原上限影響）。 */
  log: LoggedEdit[];
  /** 可以重做的步驟，順序與 history.future 相同。 */
  redo: LoggedEdit[];
  /** 重新開啟時若無法重建復原紀錄（例如程式更新改了規則），目前內容仍在，但不能再往回復原。 */
  historyRestored: boolean;
  createdAt: number;
  /** 最近一次存出的內容與檔名：目前內容跟它不同，才提醒「有修改還沒存出」。 */
  exported: { doc: JsonObject; fileName: string } | null;
}

export interface StoredState {
  currentText: string;
  log: LoggedEdit[];
  redo: LoggedEdit[];
  /** 目前內容已經存出過時記下檔名，重新開啟後才不會誤報「還沒存出」。 */
  exportedFileName?: string | null;
}

/** 重新開啟時最多重播幾步：超過就只載入目前內容，避免舊手機開檔卡住。 */
export const MAX_REPLAY = 300;
export const RESET_LABEL = "還原到原始檔";

export function newKey(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * 在手機上做的專案，沒選過「空的地方放什麼」就放模糊的同一個畫面：直的照片放進橫的影片，兩邊整片黑很突兀。
 * 寫進專案裡，不是畫的時候才猜：預覽、封面、輸出、一次輸出好幾種比例、存出的檔案才會都一樣。
 * 0.21.0 之前做的專案、存的版本沒有這個設定，打開、換回去的時候都要補。電腦存的檔案照 Editkin 的樣子（黑色），不動。
 */
function withBackdrop(doc: JsonObject, origin: SessionOrigin): JsonObject {
  return origin === "phone" && ownOf(doc).backdrop === undefined ? withOwn(doc, { backdrop: "blur" }) : doc;
}

export function openSession(fileName: string, text: string, key = newKey(), now = Date.now(), origin: SessionOrigin = "file"): Session | ParseFailure {
  const parsed = parseEditkinText(text);
  if (!parsed.ok) return parsed;
  const original = { ...parsed, doc: withBackdrop(parsed.doc, origin) };
  return {
    key,
    fileName,
    origin,
    originalText: text,
    original,
    history: createHistory(original.doc),
    log: [],
    redo: [],
    historyRestored: true,
    createdAt: now,
    exported: null,
  };
}

/** 開檔後要不要先停在相容性說明：格式不是 0.15、有新版欄位、排版不同或有部分只能檢視時。 */
export function needsReview(session: Session): boolean {
  const { original } = session;
  const editable = editabilityOf(original.doc);
  return original.schemaStatus !== "known" || !original.roundTripExact || original.warnings.length > 0
    || buildInventory(original.doc).unknownTotal > 0 || !editable.timeline || !editable.captions || !editable.captionStyle;
}

export function hasChanges(session: Session): boolean {
  return session.history.present !== session.original.doc;
}

/** 有改過、而且目前內容還沒存出（存出後再改、或復原到別的狀態都算）。 */
export function needsExport(session: Session): boolean {
  return hasChanges(session) && session.exported?.doc !== session.history.present;
}

export function markExported(session: Session, doc: JsonObject, fileName: string): Session {
  return { ...session, exported: { doc, fileName } };
}

/** 套用一個剪輯動作；不合法時丟出 EditError（訊息可直接顯示給使用者）。 */
export function applyToSession(session: Session, command: EditCommand, now = Date.now()): Session {
  const { doc, command: resolved } = applyEdit(session.history.present, command);
  const label = commandLabel(command);
  return {
    ...session,
    history: pushHistory(session.history, doc, label),
    log: [...session.log, { label, at: now, command: resolved }],
    redo: [],
  };
}

export function resetSession(session: Session, now = Date.now()): Session {
  if (!hasChanges(session)) return session;
  return {
    ...session,
    history: pushHistory(session.history, session.original.doc, RESET_LABEL),
    log: [...session.log, { label: RESET_LABEL, at: now, command: null, kind: "restore" }],
    redo: [],
  };
}

export interface Replacement {
  /** 復原按鈕上顯示的名稱。 */
  label: string;
  text: string;
  kind?: ReplacementKind;
  /** 短影音的配樂是照剪輯風格挑的這一首（songs.ts 的代號）：還在放它的話，換了風格音樂才跟著換。 */
  styleSong?: string;
}

/** 整份換掉（回到存過的版本、自動剪輯的結果），算一個可以復原的動作。和現在一模一樣時不動；內容讀不懂（資料壞掉）回傳錯誤。 */
export function replaceDocument(session: Session, change: Replacement, now = Date.now()): Session | ParseFailure {
  const parsed = parseEditkinText(change.text);
  if (!parsed.ok) return parsed;
  const doc = withBackdrop(parsed.doc, session.origin);
  if (serializeEditkin(doc, session.original.formatting) === sessionText(session)) return session;
  return { ...session, history: pushHistory(session.history, doc, change.label), log: [...session.log, { ...change, at: now, command: null }], redo: [] };
}

export interface ShortHistory {
  /** 剪之前的樣子。 */
  before: JsonObject;
  /** 剪過的每一版（剛剪好、還沒自己修的樣子），舊的在前。 */
  takes: JsonObject[];
  /** 最近那一版照剪輯風格挑了哪一首內建的配樂；不是照風格挑的是 null。 */
  styleSong: string | null;
}

/**
 * 一鍵剪成短影音之前的樣子，和剪過哪幾版（連剪好幾次、剪完又自己修過都算）；沒有剪過是 null。
 * 之後整份換回以前的樣子就不算了：現在的內容已經不是從那裡剪出來的。
 */
export function shortHistory({ log, history: { past, present } }: Session): ShortHistory | null {
  // 復原只留最近一百步，修改紀錄是全部：從後面對齊。
  const forgotten = log.length - past.length;
  let before: JsonObject | null = null;
  const takes: JsonObject[] = [];
  let last: LoggedEdit | undefined;
  for (let index = log.length - 1; index >= forgotten && log[index]!.kind !== "restore"; index -= 1) {
    if (log[index]!.kind !== "short") continue;
    last ??= log[index]!;
    before = past[index - forgotten]!.doc;
    takes.unshift(past[index + 1 - forgotten]?.doc ?? present);
  }
  return before && { before, takes, styleSong: last?.styleSong ?? null };
}

/** 目前內容的文字（和存進手機的一樣）：存版本用。 */
export function sessionText(session: Session): string {
  return serializeEditkin(session.history.present, session.original.formatting);
}

export function undoSession(session: Session): Session {
  const last = session.log.at(-1);
  if (!session.history.past.length || !last) return session;
  return { ...session, history: undoHistory(session.history), log: session.log.slice(0, -1), redo: [last, ...session.redo] };
}

export function redoSession(session: Session): Session {
  const next = session.redo[0];
  if (!session.history.future.length || !next) return session;
  return { ...session, history: redoHistory(session.history), log: [...session.log, next], redo: session.redo.slice(1) };
}

export function snapshot(session: Session): StoredState {
  const exportedFileName = session.exported?.doc === session.history.present ? session.exported.fileName : null;
  return { currentText: sessionText(session), log: session.log, redo: session.redo, exportedFileName };
}

function replay({ original, origin }: Session, from: JsonObject, entry: LoggedEdit): JsonObject {
  if (entry.command) return withBackdrop(applyEdit(from, entry.command).doc, origin);
  if (entry.text === undefined) return original.doc;
  const parsed = parseEditkinText(entry.text);
  if (!parsed.ok) throw new Error(parsed.message);
  return withBackdrop(parsed.doc, origin);
}

/** 重播出來的和存下來的一不一樣。0.21.0 之前存的沒有「空的地方放什麼」，補上再比。 */
function sameAsStored(doc: JsonObject, { original: { formatting }, origin }: Session, stored: string): boolean {
  const text = serializeEditkin(doc, formatting);
  if (text === stored || origin !== "phone") return text === stored;
  const parsed = parseEditkinText(stored);
  return parsed.ok && serializeEditkin(withBackdrop(parsed.doc, origin), formatting) === text;
}

/**
 * 從 IndexedDB 還原工作階段。先用修改紀錄從原始檔重播，結果要和存下來的內容一字不差才採用，
 * 否則（程式改版、紀錄太長）退回「只載入目前內容」：修改不會遺失，只是不能再復原到更早。
 */
interface RestoreMeta {
  key: string;
  fileName: string;
  createdAt: number;
  origin?: SessionOrigin;
}

export function restoreSession(meta: RestoreMeta, originalText: string, state: StoredState): Session | ParseFailure {
  const restored = rebuild(meta, originalText, state);
  if (!("history" in restored) || !state.exportedFileName) return restored;
  return markExported(restored, restored.history.present, state.exportedFileName);
}

function rebuild(meta: RestoreMeta, originalText: string, state: StoredState): Session | ParseFailure {
  const opened = openSession(meta.fileName, originalText, meta.key, meta.createdAt, meta.origin ?? "file");
  if (!("history" in opened)) return opened;
  if (state.log.length <= MAX_REPLAY && state.redo.length <= MAX_REPLAY) {
    try {
      let { history } = opened;
      for (const entry of state.log) history = pushHistory(history, replay(opened, history.present, entry), entry.label);
      if (sameAsStored(history.present, opened, state.currentText)) {
        let cursor = history.present;
        const future = state.redo.map((entry) => {
          cursor = replay(opened, cursor, entry);
          return { doc: cursor, label: entry.label };
        });
        return { ...opened, history: { ...history, future }, log: state.log, redo: state.redo };
      }
    } catch {
      /* 落到下面的保守還原 */
    }
  }
  if (state.currentText === originalText) return { ...opened, log: state.log, historyRestored: state.log.length === 0 };
  const current = parseEditkinText(state.currentText);
  if (!current.ok) return current;
  return { ...opened, history: createHistory(withBackdrop(current.doc, opened.origin)), log: state.log, redo: [], historyRestored: false };
}

export interface ExportFile {
  fileName: string;
  text: string;
}

export function exportSession(session: Session, now = new Date()): ExportFile {
  const { text } = prepareExport(session.history.present, session.original.formatting, now);
  const name = typeof session.history.present.name === "string" ? session.history.present.name : session.fileName.replace(/\.(editkin|haoedit)\.json$/i, "");
  return { fileName: relayFileName(name, now), text };
}

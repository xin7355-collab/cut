import {
  buildInventory, editabilityOf, parseEditkinText, relayFileName, serializeEditkin, type JsonObject, type ParsedEditkin, type ParseFailure,
} from "@cut/project-adapter";
import {
  applyEdit, commandLabel, createHistory, prepareExport, pushHistory, redo as redoHistory, undo as undoHistory,
  type EditCommand, type History,
} from "@cut/editor-core";

/** 一筆修改紀錄。command 為 null 代表「整份換掉」：回到存過的版本（text），沒有 text 就是還原到原始檔。存進 IndexedDB，重新開啟時用來重建復原紀錄。 */
export interface LoggedEdit {
  label: string;
  at: number;
  command: EditCommand | null;
  /** 換成哪一份內容。整份記下來：那個版本之後被刪掉，復原紀錄照樣重建得出來。 */
  text?: string;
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

export function openSession(fileName: string, text: string, key = newKey(), now = Date.now(), origin: SessionOrigin = "file"): Session | ParseFailure {
  const parsed = parseEditkinText(text);
  if (!parsed.ok) return parsed;
  return {
    key,
    fileName,
    origin,
    originalText: text,
    original: parsed,
    history: createHistory(parsed.doc),
    log: [],
    redo: [],
    historyRestored: true,
    createdAt: now,
    exported: null,
  };
}

export function currentDoc(session: Session): JsonObject {
  return session.history.present;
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
    log: [...session.log, { label: RESET_LABEL, at: now, command: null }],
    redo: [],
  };
}

/** 回到存過的版本，算一個可以復原的動作。和現在一模一樣時不動；內容讀不懂（資料壞掉）回傳錯誤。 */
export function restoreVersion(session: Session, name: string, text: string, now = Date.now()): Session | ParseFailure {
  if (sessionText(session) === text) return session;
  const parsed = parseEditkinText(text);
  if (!parsed.ok) return parsed;
  const label = `回到版本「${name}」`;
  return { ...session, history: pushHistory(session.history, parsed.doc, label), log: [...session.log, { label, at: now, command: null, text }], redo: [] };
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

function replay(original: ParsedEditkin, from: JsonObject, entry: LoggedEdit): JsonObject {
  if (entry.command) return applyEdit(from, entry.command).doc;
  if (entry.text === undefined) return original.doc;
  const parsed = parseEditkinText(entry.text);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.doc;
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
  const { original } = opened;
  if (state.log.length <= MAX_REPLAY && state.redo.length <= MAX_REPLAY) {
    try {
      let history = createHistory(original.doc);
      for (const entry of state.log) history = pushHistory(history, replay(original, history.present, entry), entry.label);
      if (serializeEditkin(history.present, original.formatting) === state.currentText) {
        let cursor = history.present;
        const future = state.redo.map((entry) => {
          cursor = replay(original, cursor, entry);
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
  return { ...opened, history: createHistory(current.doc), log: state.log, redo: [], historyRestored: false };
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

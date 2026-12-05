import type { JsonObject } from "@cut/project-adapter";

/** 與 Editkin 相同保留 100 步；文件用結構共享，100 步只多存改到的那幾條路徑。 */
export const HISTORY_LIMIT = 100;

export interface HistoryEntry {
  doc: JsonObject;
  label: string;
}

export interface History {
  past: HistoryEntry[];
  present: JsonObject;
  future: HistoryEntry[];
}

export function createHistory(doc: JsonObject): History {
  return { past: [], present: doc, future: [] };
}

export function pushHistory(history: History, doc: JsonObject, label: string): History {
  const past = [...history.past, { doc: history.present, label }];
  return { past: past.slice(Math.max(0, past.length - HISTORY_LIMIT)), present: doc, future: [] };
}

export function undo(history: History): History {
  const last = history.past.at(-1);
  if (!last) return history;
  return { past: history.past.slice(0, -1), present: last.doc, future: [{ doc: history.present, label: last.label }, ...history.future] };
}

export function redo(history: History): History {
  const next = history.future[0];
  if (!next) return history;
  return { past: [...history.past, { doc: history.present, label: next.label }], present: next.doc, future: history.future.slice(1) };
}

export function undoLabel(history: History): string | undefined {
  return history.past.at(-1)?.label;
}

export function redoLabel(history: History): string | undefined {
  return history.future[0]?.label;
}

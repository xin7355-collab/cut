import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildView, jsonShapeReport, type JsonObject, type ProjectView } from "@cut/project-adapter";
import type { ApplyResult, EditCommand } from "@cut/editor-core";
import { describeError, toast } from "../lib/toast";
import { copyText } from "../lib/share";
import { setFlushBeforeReload } from "../lib/pwa";
import {
  applyToSession, markExported as markSessionExported, openSession, redoSession, replaceDocument, resetSession, undoSession,
  type Replacement, type Session, type SessionOrigin,
} from "./session";
import { createProject, deleteProject, findByHash, loadProject, requestPersistence, saveState, sha256 } from "./storage";

export interface SessionController {
  session: Session | null;
  view: ProjectView | null;
  /** 這台手機能不能存資料；false 時提醒使用者盡快匯出。 */
  storageOk: boolean;
  persisted: boolean | null;
  openText: (fileName: string, text: string, origin?: SessionOrigin) => Promise<Session | null>;
  resume: (key: string) => Promise<Session | null>;
  close: () => void;
  edit: (command: EditCommand) => ApplyResult["command"] | null;
  /** 存出成功後呼叫：doc 是按下儲存當下的內容（之後又改過的話仍會提醒）。 */
  markExported: (doc: JsonObject, fileName: string) => void;
  undo: () => void;
  redo: () => void;
  reset: () => void;
  /** 整份換掉（回到存過的版本、自動剪輯的結果），算一筆可以復原的修改。回傳換好的專案；沒換成是 null。 */
  replace: (change: Replacement) => JsonObject | null;
}

/**
 * 改完多久寫進手機（讓畫面先更新）。又改了也不重新計時：一直往後延的話，連續改的那一整串都還沒存，
 * 這時重新整理或關掉就全部不見（瀏覽器關頁面時不會等資料庫寫完，pagehide 只能碰運氣）。
 */
const SAVE_DELAY_MS = 50;
const STORAGE_FAILED = "無法存到這台手機（可能空間不足或使用私密瀏覽）。修改還在畫面上，請盡快到「匯出」存檔。";

export function useSessionController(): SessionController {
  const [session, setSession] = useState<Session | null>(null);
  const [storageOk, setStorageOk] = useState(true);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const latest = useRef<Session | null>(null);
  const pending = useRef<Session | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** 最後一次寫入：資料庫照順序寫，它好了前面的就都好了。 */
  const saving = useRef<Promise<void>>(Promise.resolve());

  /** 還沒寫的馬上寫，並等正在寫的寫完（換新版重新載入前要等它）。 */
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const target = pending.current;
    pending.current = null;
    if (target) {
      saving.current = saveState(target).then(() => setStorageOk(true), () => {
        setStorageOk(false);
        toast(STORAGE_FAILED, "error");
      });
    }
    return saving.current;
  }, []);

  const schedule = useCallback((next: Session) => {
    pending.current = next;
    timer.current ??= setTimeout(() => void flush(), SAVE_DELAY_MS);
  }, [flush]);

  useEffect(() => {
    // iPhone 切到背景後隨時可能被系統關掉：一離開畫面就把還沒寫的修改寫進去。
    const onHide = () => void flush();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") void flush();
    };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    setFlushBeforeReload(flush);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [flush]);

  const activate = useCallback((next: Session | null) => {
    latest.current = next;
    setSession(next);
  }, []);

  const commit = useCallback((next: Session) => {
    if (next === latest.current) return;
    activate(next);
    schedule(next);
  }, [activate, schedule]);

  const startFresh = useCallback(async (opened: Session, hash: string | null) => {
    await flush();
    activate(opened);
    try {
      await createProject(opened, hash);
      setStorageOk(true);
    } catch {
      setStorageOk(false);
      toast(STORAGE_FAILED, "error");
    }
    setPersisted(await requestPersistence());
  }, [activate, flush]);

  const openText = useCallback(async (fileName: string, text: string, origin: SessionOrigin = "file") => {
    const opened = openSession(fileName, text, undefined, undefined, origin);
    if (!("history" in opened)) {
      toast(opened.message, "error", opened.code === "NOT_EDITKIN" ? reportAction(text) : undefined);
      return null;
    }
    const hash = await sha256(text).catch(() => null);
    if (hash) {
      // 同一個原檔一律接回原本那筆：沒改過就直接沿用，避免每開一次就多存一份完整原檔（最大 64 MiB）吃光手機空間。
      const existing = await findByHash(hash).catch(() => undefined);
      if (existing) {
        const restored = await loadProject(existing.key).catch(() => null);
        if (restored && "history" in restored) {
          await flush();
          activate(restored);
          if (existing.editCount > 0) {
            toast(`這個檔案之前改過，已接續上次的 ${existing.editCount} 個修改。`, "info", {
              label: "改成從頭開始",
              run: () => void startFresh(opened, hash),
            });
          }
          return restored;
        }
      }
    }
    await startFresh(opened, hash);
    return opened;
  }, [activate, flush, startFresh]);

  const resume = useCallback(async (key: string) => {
    await flush();
    const loaded = await loadProject(key).catch(() => null);
    if (!loaded) {
      toast("找不到這個專案的資料（可能被瀏覽器清掉了）。請重新開啟原始檔案。", "error");
      await deleteProject(key).catch(() => undefined);
      return null;
    }
    if (!("history" in loaded)) {
      toast(loaded.message, "error");
      return null;
    }
    activate(loaded);
    if (!loaded.historyRestored) toast("App 已更新，之前的復原紀錄無法還原；目前的修改都還在。", "info");
    return loaded;
  }, [activate, flush]);

  const close = useCallback(() => {
    void flush();
    activate(null);
  }, [activate, flush]);

  const key = session?.key;
  /** 讀影片、錄音、辨識要等：等到好了，使用者可能已經打開別的專案，不能把東西加到那一個去。 */
  const stillOpen = useCallback((): Session | null => {
    const current = latest.current;
    if (!current || current.key === key) return current;
    toast("這中間換了專案，剛剛的動作沒有套用：回到原本的專案再做一次。", "error");
    return null;
  }, [key]);

  const edit = useCallback((command: EditCommand) => {
    const current = stillOpen();
    if (!current) return null;
    try {
      const next = applyToSession(current, command);
      commit(next);
      return next.log.at(-1)?.command ?? null;
    } catch (error) {
      toast(describeError(error), "error");
      return null;
    }
  }, [commit, stillOpen]);

  const undo = useCallback(() => {
    if (!latest.current) return;
    const label = latest.current.log.at(-1)?.label;
    const next = undoSession(latest.current);
    if (next !== latest.current) {
      commit(next);
      toast(`已復原：${label}`);
    }
  }, [commit]);

  const redo = useCallback(() => {
    if (!latest.current) return;
    const next = redoSession(latest.current);
    if (next !== latest.current) {
      commit(next);
      toast(`已重做：${next.log.at(-1)?.label}`);
    }
  }, [commit]);

  const reset = useCallback(() => {
    if (latest.current) commit(resetSession(latest.current));
  }, [commit]);

  const replace = useCallback((change: Replacement) => {
    const current = stillOpen();
    if (!current) return null;
    const next = replaceDocument(current, change);
    if (!("history" in next)) {
      toast(`「${change.label}」的內容讀不出來：${next.message}`, "error");
      return null;
    }
    commit(next);
    return next.history.present;
  }, [commit, stillOpen]);

  const markExported = useCallback((doc: JsonObject, fileName: string) => {
    if (latest.current) commit(markSessionExported(latest.current, doc, fileName));
  }, [commit]);

  const present = session?.history.present;
  const view = useMemo(() => (present ? buildView(present) : null), [present]);
  return { session, view, storageOk, persisted, openText, resume, close, edit, markExported, undo, redo, reset, replace };
}

/** 認不出格式時，讓使用者一鍵複製「只有欄位路徑與型別」的報告，方便回報新版 Editkin 的結構。 */
function reportAction(text: string) {
  let report: string;
  try {
    report = jsonShapeReport(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {
    return undefined;
  }
  return {
    label: "複製格式報告",
    run: () => void copyText(report).then((ok) => toast(ok ? "已複製格式報告（不含任何內容）。" : "這個瀏覽器不允許複製，請改用 Safari。", ok ? "success" : "error")),
  };
}

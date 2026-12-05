import Dexie, { type EntityTable } from "dexie";
import type { ParseFailure } from "@cut/project-adapter";
import { restoreSession, snapshot, type Session, type SessionOrigin, type StoredState } from "./session";

/** 最近專案清單只讀這張小表；大字串（原檔、目前內容）分開放，列清單時不會整批載進記憶體。 */
export interface ProjectMeta {
  key: string;
  name: string;
  fileName: string;
  createdAt: number;
  updatedAt: number;
  editCount: number;
  schemaVersion: number | null;
  bytes: number;
  originalHash: string | null;
  /** 舊資料沒有這個欄位，一律當成開檔來的（不需要升級資料庫版本：沒有建索引）。 */
  origin?: SessionOrigin;
}

interface OriginalRecord {
  key: string;
  text: string;
}

interface StateRecord extends StoredState {
  key: string;
}

export const db = new Dexie("cut-relay") as Dexie & {
  projects: EntityTable<ProjectMeta, "key">;
  originals: EntityTable<OriginalRecord, "key">;
  states: EntityTable<StateRecord, "key">;
};
db.version(1).stores({ projects: "key, updatedAt, originalHash", originals: "key", states: "key" });

function metaOf(session: Session, previous?: ProjectMeta): ProjectMeta {
  const name = typeof session.history.present.name === "string" ? session.history.present.name : session.fileName;
  return {
    key: session.key,
    name,
    fileName: session.fileName,
    createdAt: session.createdAt,
    updatedAt: Date.now(),
    editCount: session.log.length,
    schemaVersion: session.original.schemaVersion,
    bytes: session.original.byteLength,
    originalHash: previous?.originalHash ?? null,
    origin: session.origin,
  };
}

export async function createProject(session: Session, originalHash: string | null): Promise<void> {
  await db.transaction("rw", db.projects, db.originals, db.states, async () => {
    await db.projects.put({ ...metaOf(session), originalHash });
    await db.originals.put({ key: session.key, text: session.originalText });
    await db.states.put({ key: session.key, ...snapshot(session) });
  });
}

/** 每次修改後呼叫（有節流）：只寫目前內容與紀錄，原檔只在建立時寫一次。 */
export async function saveState(session: Session): Promise<void> {
  const state = snapshot(session);
  await db.transaction("rw", db.projects, db.states, async () => {
    const previous = await db.projects.get(session.key);
    await db.projects.put(metaOf(session, previous));
    await db.states.put({ key: session.key, ...state });
  });
}

export async function loadProject(key: string): Promise<Session | ParseFailure | null> {
  const [meta, original, state] = await Promise.all([db.projects.get(key), db.originals.get(key), db.states.get(key)]);
  if (!meta || !original || !state) return null;
  return restoreSession(meta, original.text, state);
}

export async function deleteProject(key: string): Promise<void> {
  await db.transaction("rw", db.projects, db.originals, db.states, async () => {
    await db.projects.delete(key);
    await db.originals.delete(key);
    await db.states.delete(key);
  });
}

export async function findByHash(hash: string): Promise<ProjectMeta | undefined> {
  const matches = await db.projects.where("originalHash").equals(hash).toArray();
  return matches.sort((a, b) => b.updatedAt - a.updatedAt)[0];
}

/** 同一個原檔再開一次時，接續上次的修改而不是重開一份。不支援 crypto.subtle（非 https）就略過比對。 */
export async function sha256(text: string): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 要求瀏覽器不要在空間不足時自動清掉資料；回傳 null 代表這個瀏覽器不支援。 */
export async function requestPersistence(): Promise<boolean | null> {
  if (!navigator.storage?.persist) return null;
  try {
    return (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    return null;
  }
}

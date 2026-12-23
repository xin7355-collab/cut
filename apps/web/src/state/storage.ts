import Dexie, { type EntityTable } from "dexie";
import type { ParseFailure } from "@cut/project-adapter";
import type { StyleParts } from "../media/myStyle";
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

/** 使用者自己存的版本：清單只讀這張小表，內容（可能好幾 MB）另外放。 */
export interface VersionMeta {
  id: string;
  projectKey: string;
  name: string;
  createdAt: number;
  duration: number;
  clips: number;
  captions: number;
}

interface VersionText {
  id: string;
  projectKey: string;
  text: string;
}

/** 「我的風格」：所有專案共用，刪專案不會刪。 */
export interface SavedStyle extends StyleParts {
  id: string;
  name: string;
  createdAt: number;
}

export const db = new Dexie("cut-relay") as Dexie & {
  projects: EntityTable<ProjectMeta, "key">;
  originals: EntityTable<OriginalRecord, "key">;
  states: EntityTable<StateRecord, "key">;
  versions: EntityTable<VersionMeta, "id">;
  versionTexts: EntityTable<VersionText, "id">;
  styles: EntityTable<SavedStyle, "id">;
};
db.version(1).stores({ projects: "key, updatedAt, originalHash", originals: "key", states: "key" });
db.version(2).stores({ versions: "id, projectKey", versionTexts: "id, projectKey", styles: "id" });

/** 新的在前。 */
export const savedStyles = () => db.styles.toArray().then((all) => all.sort((a, b) => b.createdAt - a.createdAt));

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
  await db.transaction("rw", [db.projects, db.originals, db.states, db.versions, db.versionTexts], async () => {
    await db.projects.delete(key);
    await db.originals.delete(key);
    await db.states.delete(key);
    await db.versions.where("projectKey").equals(key).delete();
    await db.versionTexts.where("projectKey").equals(key).delete();
  });
}

/** 一個專案最多存幾個版本：每個都是完整的專案內容，無限存會吃光手機給網站的空間。 */
export const MAX_VERSIONS = 20;

/** 存一個版本。內容和上一個版本一模一樣時不重複存，回傳那個版本的名稱。 */
export async function saveVersion(meta: Omit<VersionMeta, "id">, text: string): Promise<{ saved: true } | { saved: false; reason: "same" | "full"; name: string }> {
  return db.transaction("rw", db.versions, db.versionTexts, async () => {
    const existing = (await db.versions.where("projectKey").equals(meta.projectKey).toArray()).sort((a, b) => b.createdAt - a.createdAt);
    const latest = existing[0];
    if (latest && (await db.versionTexts.get(latest.id))?.text === text) return { saved: false as const, reason: "same" as const, name: latest.name };
    if (existing.length >= MAX_VERSIONS) return { saved: false as const, reason: "full" as const, name: existing.at(-1)!.name };
    const id = globalThis.crypto.randomUUID();
    await db.versions.put({ ...meta, id });
    await db.versionTexts.put({ id, projectKey: meta.projectKey, text });
    return { saved: true as const };
  });
}

export async function versionText(id: string): Promise<string | null> {
  return (await db.versionTexts.get(id))?.text ?? null;
}

export async function deleteVersion(id: string): Promise<void> {
  await db.transaction("rw", db.versions, db.versionTexts, async () => {
    await db.versions.delete(id);
    await db.versionTexts.delete(id);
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

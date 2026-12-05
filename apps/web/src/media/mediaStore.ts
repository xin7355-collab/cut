import { formatBytes } from "../lib/format";
import type { LinkedMedia, MediaInfo } from "./library";

/**
 * 手機剪輯選的影片存一份在網站自己的檔案空間（OPFS），重新整理或關掉 App 後不用重選。
 *
 * 為什麼要複製：iPhone 的網頁拿不到相簿檔案的長期存取權（沒有 showOpenFilePicker、記不住檔案），
 * 選檔得到的 File 只在網頁這次開著時有效。代價是影片佔兩份空間：畫面上寫出佔多少，移除專案時一起刪，也可以只刪副本。
 *
 * 這個檔只有規則（哪些要複製、什麼時候算存好、哪些可以刪、失敗怎麼收拾）；資料庫與檔案的存取由 deps 提供，
 * 規則在 Node 裡用假的 deps 測（mediaStore.test.ts），真的瀏覽器部分由 E2E 驗證（mediaCopies.ts）。
 */

export interface StoredFile {
  fileKey: string;
  /** 使用者選的原始檔名（網站空間裡的檔名是 fileKey）。 */
  name: string;
  type: string;
  size: number;
  /** copying：正在寫，或寫到一半網頁被關掉；done：寫完而且大小對過。只有 done 的拿來用。 */
  status: "copying" | "done";
  /** 寫入中每隔幾秒更新：太久沒更新＝寫的那個分頁已經不在了，可以收掉。 */
  updatedAt: number;
}

/** 哪個專案的哪個素材用哪個副本。同一支影片用在好幾個專案只存一份。 */
export interface StoredLink {
  id: string;
  sessionKey: string;
  assetId: string;
  fileKey: string;
  /** 讀影片得到的資訊：讀回副本時不必再讀一次檔頭。 */
  info: MediaInfo;
}

export interface MediaStoreDeps {
  files: {
    get(fileKey: string): Promise<StoredFile | undefined>;
    put(record: StoredFile): Promise<void>;
    delete(fileKey: string): Promise<void>;
    all(): Promise<StoredFile[]>;
  };
  links: {
    get(id: string): Promise<StoredLink | undefined>;
    put(record: StoredLink): Promise<void>;
    delete(ids: string[]): Promise<void>;
    bySession(sessionKey: string): Promise<StoredLink[]>;
    byFile(fileKey: string): Promise<StoredLink[]>;
    all(): Promise<StoredLink[]>;
  };
  disk: {
    /** false：這個瀏覽器不能把檔案存在網站裡（私密瀏覽、版本太舊）。 */
    available(): Promise<boolean>;
    /** 一塊一塊抄進網站空間，回傳實際寫進去的位元組數。 */
    copy(file: File, fileKey: string, onProgress: (bytes: number) => void): Promise<number>;
    /** 找不到（被瀏覽器清掉）回傳 null。 */
    open(fileKey: string): Promise<File | null>;
    remove(fileKey: string): Promise<void>;
    /** 資料夾裡所有檔名；瀏覽器不支援列出時回傳 null。 */
    list(): Promise<string[] | null>;
  };
  estimate(): Promise<{ usage: number; quota: number } | null>;
  projectExists(sessionKey: string): Promise<boolean>;
  now(): number;
}

export interface CopyFailure {
  name: string;
  reason: string;
}

export interface CopyStatus {
  /** 這個瀏覽器存不了副本：重新整理後要重選。 */
  unsupported: boolean;
  /** 正在從網站空間讀回副本。 */
  restoring: boolean;
  /** 正在複製的那一支；remaining：同一個專案後面還有幾支在排隊。 */
  active: { name: string; copied: number; total: number; remaining: number } | null;
  /**
   * 這個專案還沒處理完的支數（含正在寫的）。兩支之間 active 會短暫是 null：
   * 畫面要看這個數字，不然會在第一支存好時就顯示「都存好了」，使用者這時重新整理會少一支。
   */
  pending: number;
  failures: CopyFailure[];
}

export interface CopyUsage {
  /** 每個專案用到的副本大小（共用的影片各自都算）。 */
  bySession: Map<string, number>;
  /** 網站空間裡實際佔用（共用的只算一次）。 */
  total: number;
}

/** 寫入中多久沒更新就當成網頁已經被關掉。 */
export const STALE_MS = 30_000;
/** 寫入中多久更新一次「還在寫」。 */
export const HEARTBEAT_MS = 5_000;
/** 存完副本後至少還要留的空間：輸出影片也要先寫在網站空間裡（render.ts），不能被副本擠掉。 */
export const SPACE_MARGIN = 256 * 1024 * 1024;

const IDLE: CopyStatus = Object.freeze({ unsupported: false, restoring: false, active: null, pending: 0, failures: [] });

/**
 * 同一支影片（檔名＋大小相同）對應同一個副本。不用 lastModified：iPhone 每次從相簿選檔都會重新匯出暫存檔，
 * 時間會不同，同一支影片就會被存好幾份。檔名、大小都一樣卻是不同影片的機率極低。
 */
export function mediaFileKey(name: string, size: number): string {
  let hash = 0x811c9dc5;
  for (const char of name) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `v1-${size}-${hash.toString(16).padStart(8, "0")}`;
}

export const linkId = (sessionKey: string, assetId: string) => `${sessionKey}\n${assetId}`;

export class MediaStoreError extends Error {
  override name = "MediaStoreError";
}

/** 把錯誤換成使用者看得懂、知道能怎麼做的原因。 */
export function describeCopyError(error: unknown): string {
  const name = error instanceof Error || error instanceof DOMException ? error.name : "";
  const message = error instanceof Error || error instanceof DOMException ? error.message : String(error);
  if (error instanceof MediaStoreError) return message;
  if (name === "QuotaExceededError") return "手機空間不夠：清出一些空間後重新選一次影片就會再存";
  if (name === "NotReadableError" || name === "NotFoundError") return "讀不到這支影片（手機可能清掉了暫存）：重新選一次影片";
  return `存檔失敗（${message || name || "原因不明"}）`;
}

interface Job {
  sessionKey: string;
  assetId: string;
  media: LinkedMedia;
  fileKey: string;
  settle: () => void;
}

export function createMediaStore(deps: MediaStoreDeps) {
  const statuses = new Map<string, CopyStatus>();
  const listeners = new Set<() => void>();
  const queue: Job[] = [];
  /** 使用者刪掉副本（或整個專案）後，還在排隊或正在寫的那些不要再登記上去。 */
  const forgotten = new Set<string>();
  let running: Job | null = null;
  let draining = false;
  let supported: boolean | null = null;

  const emit = () => {
    for (const listener of listeners) listener();
  };
  const status = (sessionKey: string): CopyStatus => statuses.get(sessionKey) ?? IDLE;
  const update = (sessionKey: string, patch: Partial<CopyStatus>) => {
    statuses.set(sessionKey, { ...status(sessionKey), ...patch });
    emit();
  };
  const busy = (fileKey: string, except?: Job) =>
    (running !== null && running !== except && running.fileKey === fileKey) || queue.some((job) => job.fileKey === fileKey);

  async function isSupported(): Promise<boolean> {
    supported ??= await deps.disk.available().catch(() => false);
    return supported;
  }

  /** 沒有任何專案用到、也沒有人正在寫的副本才刪。 */
  async function release(fileKey: string, except?: Job): Promise<void> {
    if (busy(fileKey, except)) return;
    if ((await deps.links.byFile(fileKey)).length) return;
    await deps.disk.remove(fileKey).catch(() => undefined);
    await deps.files.delete(fileKey).catch(() => undefined);
  }

  async function copy(job: Job): Promise<void> {
    const { sessionKey, media: { file }, fileKey } = job;
    const base = { fileKey, name: file.name, type: file.type, size: file.size };
    const estimate = await deps.estimate().catch(() => null);
    if (estimate && estimate.quota - estimate.usage < file.size + SPACE_MARGIN) {
      // 寫出保留的量：只寫「還能用 50 MB、這支要 20 MB」，使用者會看不懂為什麼不夠。
      throw new MediaStoreError(
        `手機的網站空間不夠（還能用約 ${formatBytes(estimate.quota - estimate.usage)}；這支要 ${formatBytes(file.size)}，另外要留 ${formatBytes(SPACE_MARGIN)} 給輸出影片）`,
      );
    }
    // 先登記「正在寫」再建檔：網頁中途被關掉，下次打開看得到這筆，知道那個檔沒寫完、可以刪。
    await deps.files.put({ ...base, status: "copying", updatedAt: deps.now() });
    const remaining = () => Math.max(0, status(sessionKey).pending - 1);
    update(sessionKey, { active: { name: file.name, copied: 0, total: file.size, remaining: remaining() } });
    let lastBeat = deps.now();
    let beat: Promise<void> = Promise.resolve();
    try {
      const written = await deps.disk.copy(file, fileKey, (bytes) => {
        update(sessionKey, { active: { name: file.name, copied: bytes, total: file.size, remaining: remaining() } });
        if (deps.now() - lastBeat < HEARTBEAT_MS) return;
        lastBeat = deps.now();
        beat = deps.files.put({ ...base, status: "copying", updatedAt: lastBeat }).catch(() => undefined);
      });
      if (written !== file.size) throw new MediaStoreError(`存到一半就停了（${formatBytes(written)}／${formatBytes(file.size)}）：重新選一次影片就會再存`);
    } catch (error) {
      await beat;
      await deps.disk.remove(fileKey).catch(() => undefined);
      await deps.files.delete(fileKey).catch(() => undefined);
      throw error;
    }
    // 等最後一次「還在寫」寫完才標成完成，不然它可能晚到、把完成蓋回寫入中。
    await beat;
    await deps.files.put({ ...base, status: "done", updatedAt: deps.now() });
  }

  async function run(job: Job): Promise<void> {
    const { sessionKey, assetId, media, fileKey } = job;
    if (forgotten.has(sessionKey)) return;
    const record = await deps.files.get(fileKey);
    // 另一個分頁正在寫同一支：不重寫，登記上去就好（它寫完才讀得回來）。
    const writingElsewhere = record?.status === "copying" && deps.now() - record.updatedAt < STALE_MS;
    if (record?.status !== "done" && !writingElsewhere) await copy(job);
    if (forgotten.has(sessionKey) || !(await deps.projectExists(sessionKey))) {
      await release(fileKey, job);
      return;
    }
    const id = linkId(sessionKey, assetId);
    const previous = await deps.links.get(id);
    await deps.links.put({ id, sessionKey, assetId, fileKey, info: media.info });
    // 同一個素材改選了別支影片：舊的副本沒人用就刪。
    if (previous && previous.fileKey !== fileKey) await release(previous.fileKey, job);
  }

  async function drain(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      // 一次只寫一支：同時寫好幾支只會互搶手機的儲存頻寬，也更容易在空間不夠時一起失敗。
      for (let job = queue.shift(); job; job = queue.shift()) {
        running = job;
        try {
          await run(job);
        } catch (error) {
          if (error instanceof DOMException && error.name === "NotSupportedError") {
            // 背景執行緒寫不了網站空間（太舊的瀏覽器）：之後的都不用試了。
            supported = false;
            for (const other of [job, ...queue.splice(0)]) {
              update(other.sessionKey, { unsupported: true, pending: 0 });
              other.settle();
            }
          } else {
            const failures = status(job.sessionKey).failures.filter((failure) => failure.name !== job.media.file.name);
            update(job.sessionKey, { failures: [...failures, { name: job.media.file.name, reason: describeCopyError(error) }] });
          }
        } finally {
          running = null;
          update(job.sessionKey, { active: null, pending: Math.max(0, status(job.sessionKey).pending - 1) });
          job.settle();
        }
      }
    } finally {
      draining = false;
    }
  }

  return {
    status,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** 背景依序複製；回傳的 Promise 在這批都處理完（成功或失敗）時完成。 */
    async save(sessionKey: string, entries: ReadonlyArray<readonly [string, LinkedMedia]>): Promise<void> {
      forgotten.delete(sessionKey);
      if (!entries.length) return;
      if (!(await isSupported())) {
        update(sessionKey, { unsupported: true });
        return;
      }
      const names = new Set(entries.map(([, media]) => media.file.name));
      const current = status(sessionKey);
      update(sessionKey, { pending: current.pending + entries.length, failures: current.failures.filter((failure) => !names.has(failure.name)) });
      const done: Array<Promise<void>> = [];
      for (const [assetId, media] of entries) {
        done.push(new Promise<void>((settle) => {
          queue.push({ sessionKey, assetId, media, fileKey: mediaFileKey(media.file.name, media.file.size), settle });
        }));
      }
      void drain();
      await Promise.all(done);
    },

    /**
     * 讀回這個專案存好的副本（已經連結的素材略過）。檔案被瀏覽器清掉的，順手把紀錄刪掉。
     * 回傳的 File 改回原始檔名：畫面與錯誤訊息講的是使用者認得的名字。
     */
    async restore(sessionKey: string, linked: ReadonlySet<string>): Promise<Array<[string, LinkedMedia]>> {
      if (!(await isSupported())) {
        update(sessionKey, { unsupported: true });
        return [];
      }
      update(sessionKey, { restoring: true });
      try {
        const restored: Array<[string, LinkedMedia]> = [];
        const dangling: string[] = [];
        for (const link of await deps.links.bySession(sessionKey)) {
          if (linked.has(link.assetId)) continue;
          const record = await deps.files.get(link.fileKey);
          if (!record) {
            dangling.push(link.id);
            continue;
          }
          if (record.status !== "done") continue;
          const file = await deps.disk.open(link.fileKey).catch(() => null);
          if (!file || file.size !== record.size) {
            dangling.push(link.id);
            await deps.disk.remove(link.fileKey).catch(() => undefined);
            await deps.files.delete(link.fileKey).catch(() => undefined);
            continue;
          }
          restored.push([link.assetId, { file: new File([file], record.name, { type: record.type || file.type, lastModified: file.lastModified }), info: link.info }]);
        }
        if (dangling.length) await deps.links.delete(dangling);
        return restored;
      } finally {
        update(sessionKey, { restoring: false });
      }
    },

    /** 刪掉這個專案的副本紀錄；別的專案沒在用的副本檔一起刪。還在排隊的取消。 */
    async forget(sessionKey: string): Promise<void> {
      forgotten.add(sessionKey);
      for (let index = queue.length - 1; index >= 0; index -= 1) {
        const job = queue[index]!;
        if (job.sessionKey !== sessionKey) continue;
        queue.splice(index, 1);
        job.settle();
      }
      const links = await deps.links.bySession(sessionKey);
      await deps.links.delete(links.map((link) => link.id));
      for (const fileKey of new Set(links.map((link) => link.fileKey))) await release(fileKey);
      statuses.delete(sessionKey);
      emit();
    },

    /**
     * 開 App 時收拾：寫到一半被關掉的檔、沒有專案在用的副本、專案已經不在的紀錄、資料庫沒記到的檔。
     * 先列檔案再讀紀錄：別的分頁是「先登記再建檔」，列得到的檔，之後讀的紀錄裡一定有。
     */
    async cleanup(): Promise<{ removed: number }> {
      if (!(await isSupported())) return { removed: 0 };
      const names = await deps.disk.list().catch(() => null);
      const [files, links] = await Promise.all([deps.files.all(), deps.links.all()]);
      const now = deps.now();
      const gone = new Set<string>();
      for (const sessionKey of new Set(links.map((link) => link.sessionKey))) {
        if (!(await deps.projectExists(sessionKey))) gone.add(sessionKey);
      }
      const known = new Set(files.map((file) => file.fileKey));
      const deadLinks = links.filter((link) => gone.has(link.sessionKey) || !known.has(link.fileKey));
      if (deadLinks.length) await deps.links.delete(deadLinks.map((link) => link.id));
      const dead = new Set(deadLinks.map((link) => link.id));
      const referenced = new Set(links.filter((link) => !dead.has(link.id)).map((link) => link.fileKey));
      let removed = 0;
      for (const file of files) {
        if (busy(file.fileKey)) continue;
        // 剛寫完、還沒來得及登記到專案的（別的分頁）也先留著：一樣等過了 STALE_MS 才算沒人要。
        const old = now - file.updatedAt > STALE_MS;
        if (!old || (file.status === "done" && referenced.has(file.fileKey))) continue;
        await deps.disk.remove(file.fileKey).catch(() => undefined);
        await deps.files.delete(file.fileKey).catch(() => undefined);
        removed += 1;
      }
      for (const name of names ?? []) {
        if (known.has(name) || busy(name)) continue;
        await deps.disk.remove(name).catch(() => undefined);
        removed += 1;
      }
      return { removed };
    },

    async usage(): Promise<CopyUsage> {
      const [files, links] = await Promise.all([deps.files.all(), deps.links.all()]);
      const sizes = new Map(files.filter((file) => file.status === "done").map((file) => [file.fileKey, file.size]));
      const perSession = new Map<string, Set<string>>();
      for (const link of links) {
        if (!sizes.has(link.fileKey)) continue;
        const keys = perSession.get(link.sessionKey) ?? new Set<string>();
        keys.add(link.fileKey);
        perSession.set(link.sessionKey, keys);
      }
      const bySession = new Map([...perSession].map(([sessionKey, keys]) => [sessionKey, [...keys].reduce((sum, key) => sum + sizes.get(key)!, 0)]));
      return { bySession, total: [...sizes.values()].reduce((sum, size) => sum + size, 0) };
    },
  };
}

export type MediaStore = ReturnType<typeof createMediaStore>;

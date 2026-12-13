import { formatBytes } from "../lib/format";
import type { LinkedMedia, MediaInfo } from "./library";

/**
 * 手機剪輯選的影片存一份在網站自己的檔案空間（OPFS），重新整理或關掉 App 後不用重選。
 *
 * 為什麼要複製：iPhone 的網頁拿不到相簿檔案的長期存取權（沒有 showOpenFilePicker、記不住檔案），
 * 選檔得到的 File 只在網頁這次開著時有效。代價是影片佔兩份空間：畫面上寫出佔多少，移除專案時一起刪，也可以只刪副本。
 *
 * 存到一半被打斷（網頁被關掉、讀不到原檔、手機空間滿了）時，已經確定寫進去的部分留著（寫的時候每隔一段就 flush）：
 * 下次選同一支影片（檔名＋大小相同）就從中斷的地方接著寫，大影片不必整支重寫。接著寫之前先抽幾段比對內容，
 * 不一樣（同名同大小的別支影片、iPhone 這次給的檔不同）就從頭寫，不會拼出半新半舊的檔。
 *
 * 這個檔只有規則（哪些要複製、從哪裡接著寫、什麼時候算存好、哪些可以刪、失敗怎麼收拾）；資料庫、檔案與寫入鎖由 deps 提供，
 * 規則在 Node 裡用假的 deps 測（mediaStore.test.ts），真的瀏覽器部分由 E2E 驗證（mediaCopies.ts）。
 */

export interface StoredFile {
  fileKey: string;
  /** 使用者選的原始檔名（網站空間裡的檔名是 fileKey）。 */
  name: string;
  type: string;
  size: number;
  /**
   * copying：正在寫，或寫到一半網頁被關掉（沒有分頁拿著寫入鎖就是後者）；partial：寫到一半出錯停了；
   * done：寫完而且大小對過。只有 done 的拿來用；另外兩種選同一支影片時從 copied 接著寫。
   */
  status: "copying" | "partial" | "done";
  /** 確定寫進手機儲存（flush 過）的位元組數，接著寫從這裡開始。0.11.1 以前的紀錄沒有這欄（當成 0）。 */
  copied?: number;
  /** 寫入中每隔幾秒更新；也拿來算寫到一半的副本放了多久。 */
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
    /**
     * 從 start 開始一塊一塊抄進網站空間（start 之前上次已經寫好、比對過；網站空間裡的檔比 start 短就從頭寫），
     * 回傳檔案最後的大小。onProgress(bytes, durable)：bytes＝寫到哪裡（畫面進度），durable＝確定寫進儲存到哪裡。
     * 出錯時，最後一次 onProgress 的 durable 就是確定寫好、下次可以接著寫的部分。
     */
    copy(file: File, fileKey: string, start: number, onProgress: (bytes: number, durable: number) => void): Promise<number>;
    /** 找不到（被瀏覽器清掉）回傳 null。 */
    open(fileKey: string): Promise<File | null>;
    remove(fileKey: string): Promise<void>;
    /** 資料夾裡所有檔名；瀏覽器不支援列出時回傳 null。 */
    list(): Promise<string[] | null>;
  };
  /**
   * 同一支影片同時只讓一個分頁寫：拿到寫入鎖才執行 task、回傳 true；別的分頁正拿著（正在寫）就不執行、回傳 false。
   * 分頁被關掉時鎖自動放開，所以「紀錄是寫入中、卻沒人拿著鎖」＝上次寫到一半被關掉，可以接著寫。
   */
  lock(fileKey: string, task: () => Promise<void>): Promise<boolean>;
  /** 現在有沒有分頁拿著這支的寫入鎖（正在寫）。 */
  locked(fileKey: string): Promise<boolean>;
  estimate(): Promise<{ usage: number; quota: number } | null>;
  projectExists(sessionKey: string): Promise<boolean>;
  now(): number;
}

export interface CopyFailure {
  name: string;
  reason: string;
}

/** 寫到一半停下來、重新選同一支影片會接著寫的副本。 */
export interface CopyPartial {
  name: string;
  copied: number;
  total: number;
  /** 這次為什麼停；打開專案時才發現的（上次網頁被關掉）沒有。 */
  reason?: string;
}

export interface CopyStatus {
  /** 這個瀏覽器存不了副本：重新整理後要重選。 */
  unsupported: boolean;
  /** 正在從網站空間讀回副本。 */
  restoring: boolean;
  /** 正在複製的那一支；remaining：同一個專案後面還有幾支在排隊；resumedFrom：從哪裡接著寫（0＝從頭）。 */
  active: { name: string; copied: number; total: number; remaining: number; resumedFrom: number } | null;
  /**
   * 這個專案還沒處理完的支數（含正在寫的）。兩支之間 active 會短暫是 null：
   * 畫面要看這個數字，不然會在第一支存好時就顯示「都存好了」，使用者這時重新整理會少一支。
   */
  pending: number;
  failures: CopyFailure[];
  partials: CopyPartial[];
}

export interface CopyUsage {
  /** 每個專案用到的副本大小（共用的影片各自都算；寫到一半的算已寫好的部分）。 */
  bySession: Map<string, number>;
  /** 網站空間裡實際佔用（共用的只算一次）。 */
  total: number;
}

/** 寫入中多久沒更新就當成可能沒人在寫了（收拾時才用；判斷有沒有人在寫靠寫入鎖）。 */
export const STALE_MS = 30_000;
/** 寫入中多久更新一次「還在寫」。 */
export const HEARTBEAT_MS = 5_000;
/** 存完副本後至少還要留的空間：輸出影片也要先寫在網站空間裡（render.ts），不能被副本擠掉。 */
export const SPACE_MARGIN = 256 * 1024 * 1024;
/** 寫到一半的副本留多久：期間選同一支會接著寫；太久沒回來接著寫就刪掉，空間還給手機。 */
export const PARTIAL_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** 接著寫之前比對的範圍：開頭與斷點前各 1 MiB（檔頭、最後寫的地方最可能不同），中間平均抽 8 段各 64 KiB。 */
const EDGE_BYTES = 1024 * 1024;
const SAMPLE_BYTES = 64 * 1024;
const MIDDLE_SAMPLES = 8;

const IDLE: CopyStatus = Object.freeze({ unsupported: false, restoring: false, active: null, pending: 0, failures: [], partials: [] });

/**
 * 同一支影片（檔名＋大小相同）對應同一個副本。不用 lastModified：iPhone 每次從相簿選檔都會重新匯出暫存檔，
 * 時間會不同，同一支影片就會被存好幾份。檔名、大小都一樣卻是不同影片的機率極低（接著寫時還會比對內容）。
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

/** 接著寫之前要比對的位元組範圍 [起, 迄)：排好順序、互不重疊，總共最多約 2.5 MiB。 */
export function resumeSamples(copied: number): Array<[number, number]> {
  if (copied <= 0) return [];
  const ranges: Array<[number, number]> = [[0, Math.min(EDGE_BYTES, copied)], [Math.max(0, copied - EDGE_BYTES), copied]];
  for (let index = 1; index <= MIDDLE_SAMPLES; index += 1) {
    const middle = Math.floor((copied * index) / (MIDDLE_SAMPLES + 1));
    const start = Math.max(0, Math.min(copied - SAMPLE_BYTES, middle - SAMPLE_BYTES / 2));
    ranges.push([start, Math.min(copied, start + SAMPLE_BYTES)]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

async function sameBytes(a: Blob, b: Blob): Promise<boolean> {
  const [left, right] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
  if (left.byteLength !== right.byteLength) return false;
  const x = new Uint8Array(left);
  const y = new Uint8Array(right);
  for (let index = 0; index < x.length; index += 1) if (x[index] !== y[index]) return false;
  return true;
}

export class MediaStoreError extends Error {
  override name = "MediaStoreError";
}

/** 寫到一半停下來，已確定寫好的部分留著（重新選同一支影片會接著寫）。 */
class CopyInterrupted extends Error {
  override name = "CopyInterrupted";
  constructor(readonly copied: number, readonly reason: unknown) {
    super("存到一半停了");
  }
}

/** 停下來的原因是「被打斷」（之後可以接著寫）嗎：大小對不上（寫壞了）、瀏覽器不支援的不算。 */
function resumable(error: unknown): boolean {
  if (error instanceof MediaStoreError) return false;
  return !(error instanceof DOMException && error.name === "NotSupportedError");
}

function errorText(error: unknown): { name: string; message: string } {
  if (error instanceof Error || error instanceof DOMException) return { name: error.name, message: error.message };
  return { name: "", message: String(error) };
}

/** 把錯誤換成使用者看得懂、知道能怎麼做的原因。 */
export function describeCopyError(error: unknown): string {
  const { name, message } = errorText(error);
  if (error instanceof MediaStoreError) return message;
  if (name === "QuotaExceededError") return "手機空間不夠：清出一些空間後重新選一次影片就會再存";
  if (name === "NotReadableError" || name === "NotFoundError") return "讀不到這支影片（手機可能清掉了暫存）：重新選一次影片";
  return `存檔失敗（${message || name || "原因不明"}）`;
}

/** 寫到一半停下來的原因。畫面接著會寫「重新選同一支會接著存」，所以這裡只講原因、不重複講怎麼做。 */
export function describeInterruption(error: unknown): string {
  const { name, message } = errorText(error);
  if (error instanceof MediaStoreError) return message;
  if (name === "QuotaExceededError") return "手機空間不夠，先清出一些空間";
  if (name === "NotReadableError" || name === "NotFoundError") return "讀不到這支影片（手機可能清掉了暫存）";
  return `存檔中斷（${message || name || "原因不明"}）`;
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
  /** 這個分頁排著或正在寫，或別的分頁拿著寫入鎖：不能刪、也不算寫到一半。 */
  const writing = async (fileKey: string) => busy(fileKey) || (await deps.locked(fileKey).catch(() => false));

  async function isSupported(): Promise<boolean> {
    supported ??= await deps.disk.available().catch(() => false);
    return supported;
  }

  /** 沒有任何專案用到、也沒有人正在寫的副本才刪。 */
  async function release(fileKey: string, except?: Job): Promise<void> {
    if (busy(fileKey, except)) return;
    if ((await deps.links.byFile(fileKey)).length) return;
    if (await deps.locked(fileKey).catch(() => false)) return;
    await deps.disk.remove(fileKey).catch(() => undefined);
    await deps.files.delete(fileKey).catch(() => undefined);
  }

  async function link(job: Job): Promise<void> {
    const { sessionKey, assetId, media, fileKey } = job;
    const id = linkId(sessionKey, assetId);
    const previous = await deps.links.get(id);
    await deps.links.put({ id, sessionKey, assetId, fileKey, info: media.info });
    // 同一個素材改選了別支影片：舊的副本沒人用就刪。
    if (previous && previous.fileKey !== fileKey) await release(previous.fileKey, job);
  }

  async function unlink(job: Job): Promise<void> {
    const id = linkId(job.sessionKey, job.assetId);
    const current = await deps.links.get(id).catch(() => undefined);
    if (current?.fileKey === job.fileKey) await deps.links.delete([id]).catch(() => undefined);
  }

  /** 從哪裡接著寫：上次確定寫好的部分還在、抽樣比對和這次選的檔一樣，才從那裡接著寫；其他情況都從頭寫。 */
  async function resumePoint(file: File, fileKey: string, record: StoredFile | undefined): Promise<number> {
    const copied = record && record.status !== "done" && record.size === file.size ? Math.min(record.copied ?? 0, file.size) : 0;
    if (copied <= 0) return 0;
    try {
      const stored = await deps.disk.open(fileKey);
      if (!stored || stored.size < copied) return 0;
      for (const [from, to] of resumeSamples(copied)) {
        if (!(await sameBytes(file.slice(from, to), stored.slice(from, to)))) return 0;
      }
      return copied;
    } catch {
      // 讀不到上次寫的檔：從頭寫最保險。
      return 0;
    }
  }

  /** 在寫入鎖裡執行。 */
  async function copy(job: Job): Promise<void> {
    const { sessionKey, media: { file }, fileKey } = job;
    // 拿到鎖之前別的分頁可能剛寫完：重讀一次，寫完的就不再寫。
    const record = await deps.files.get(fileKey);
    if (record?.status === "done") {
      await link(job);
      return;
    }
    const base = { fileKey, name: file.name, type: file.type, size: file.size };
    const start = await resumePoint(file, fileKey, record);
    const needed = file.size - start;
    const estimate = await deps.estimate().catch(() => null);
    if (estimate && estimate.quota - estimate.usage < needed + SPACE_MARGIN) {
      // 寫出保留的量：只寫「還能用 50 MB、這支要 20 MB」，使用者會看不懂為什麼不夠。
      const error = new MediaStoreError(
        `手機的網站空間不夠（還能用約 ${formatBytes(estimate.quota - estimate.usage)}；這支${start ? "還" : ""}要 ${formatBytes(needed)}，另外要留 ${formatBytes(SPACE_MARGIN)} 給輸出影片）`,
      );
      if (!start) throw error;
      // 上次存到一半的還在：留著，清出空間後重選同一支就接著寫。
      await link(job);
      throw new CopyInterrupted(start, error);
    }
    // 先登記「正在寫」、連到專案，再寫檔：網頁中途被關掉，下次打開看得到這筆，知道哪一支存到一半、從哪裡接著寫。
    await deps.files.put({ ...base, status: "copying", copied: start, updatedAt: deps.now() });
    await link(job);
    const remaining = () => Math.max(0, status(sessionKey).pending - 1);
    const show = (copied: number) =>
      update(sessionKey, { active: { name: file.name, copied, total: file.size, remaining: remaining(), resumedFrom: start } });
    show(start);
    let durable = start;
    let recorded = start;
    let lastBeat = deps.now();
    let beats: Promise<void> = Promise.resolve();
    let beatQueued = false;
    // 「還在寫」與「確定寫到哪裡」依序寫進資料庫：一次只送一筆，輪到時才拿最新的值，不會越積越多。
    const beat = () => {
      if (beatQueued) return;
      beatQueued = true;
      beats = beats.then(async () => {
        beatQueued = false;
        lastBeat = deps.now();
        recorded = durable;
        await deps.files.put({ ...base, status: "copying", copied: durable, updatedAt: lastBeat }).catch(() => undefined);
      });
    };
    try {
      const written = await deps.disk.copy(file, fileKey, start, (bytes, flushed) => {
        show(bytes);
        durable = Math.max(durable, Math.min(flushed, file.size));
        if (durable > recorded || deps.now() - lastBeat >= HEARTBEAT_MS) beat();
      });
      if (written !== file.size) throw new MediaStoreError(`存到一半就停了（${formatBytes(written)}／${formatBytes(file.size)}）：重新選一次影片就會再存`);
    } catch (error) {
      // 等排隊的紀錄都寫完再改狀態：不然晚到的「還在寫」會把它蓋掉。
      await beats;
      const keep = resumable(error) && durable > 0;
      if (keep && !forgotten.has(sessionKey)) {
        await deps.files.put({ ...base, status: "partial", copied: durable, updatedAt: deps.now() }).catch(() => undefined);
        throw new CopyInterrupted(durable, error);
      }
      await unlink(job);
      if (keep && (await deps.links.byFile(fileKey).catch(() => [])).length) {
        // 這個專案的副本被刪了，但別的專案也連到這支：寫好的部分留給它接著寫。
        await deps.files.put({ ...base, status: "partial", copied: durable, updatedAt: deps.now() }).catch(() => undefined);
      } else {
        // 寫壞了（大小不對）或什麼都還沒確定寫好：整個刪掉。別的專案的連結之後讀回時會自動清掉。
        await deps.disk.remove(fileKey).catch(() => undefined);
        await deps.files.delete(fileKey).catch(() => undefined);
      }
      throw error;
    }
    // 等最後一次「還在寫」寫完才標成完成，不然它可能晚到、把完成蓋回寫入中。
    await beats;
    await deps.files.put({ ...base, status: "done", copied: file.size, updatedAt: deps.now() });
  }

  async function run(job: Job): Promise<void> {
    const { sessionKey, fileKey } = job;
    if (forgotten.has(sessionKey) || !(await deps.projectExists(sessionKey))) return;
    const record = await deps.files.get(fileKey);
    if (record?.status === "done") {
      await link(job);
      return;
    }
    // 別的分頁正在寫同一支（拿著寫入鎖）：不重寫，登記上去就好（它寫完才讀得回來）。
    const wrote = await deps.lock(fileKey, () => copy(job));
    if (!wrote) await link(job);
    if (forgotten.has(sessionKey) || !(await deps.projectExists(sessionKey))) {
      await unlink(job);
      await release(fileKey, job);
    }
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
          const name = job.media.file.name;
          if (error instanceof DOMException && error.name === "NotSupportedError") {
            // 背景執行緒寫不了網站空間（太舊的瀏覽器）：之後的都不用試了。
            supported = false;
            for (const other of [job, ...queue.splice(0)]) {
              update(other.sessionKey, { unsupported: true, pending: 0 });
              other.settle();
            }
          } else if (forgotten.has(job.sessionKey)) {
            // 使用者已經刪掉這個專案的副本：不必再說這支沒存成。
          } else if (error instanceof CopyInterrupted) {
            const partials = status(job.sessionKey).partials.filter((partial) => partial.name !== name);
            update(job.sessionKey, {
              partials: [...partials, { name, copied: error.copied, total: job.media.file.size, reason: describeInterruption(error.reason) }],
            });
          } else {
            const failures = status(job.sessionKey).failures.filter((failure) => failure.name !== name);
            update(job.sessionKey, { failures: [...failures, { name, reason: describeCopyError(error) }] });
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
      update(sessionKey, {
        pending: current.pending + entries.length,
        failures: current.failures.filter((failure) => !names.has(failure.name)),
        // 重選了：之後的進度會寫「從上次中斷的地方接著存」，不再另外列成存到一半。
        partials: current.partials.filter((partial) => !names.has(partial.name)),
      });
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
     * 讀回這個專案存好的副本（已經連結的素材略過）。檔案被瀏覽器清掉的，順手把紀錄刪掉；寫到一半的列進狀態，
     * 畫面告訴使用者「重選同一支會接著存」。回傳的 File 改回原始檔名：畫面與錯誤訊息講的是使用者認得的名字。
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
        const found: CopyPartial[] = [];
        for (const link of await deps.links.bySession(sessionKey)) {
          if (linked.has(link.assetId)) continue;
          const record = await deps.files.get(link.fileKey);
          if (!record) {
            // 剛連上、還沒開始寫的（別的分頁拿著寫入鎖）不算斷掉的連結。
            if (!(await writing(link.fileKey))) dangling.push(link.id);
            continue;
          }
          if (record.status !== "done") {
            const copied = record.copied ?? 0;
            if (copied > 0 && !(await writing(link.fileKey))) found.push({ name: record.name, copied, total: record.size });
            continue;
          }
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
        if (found.length) {
          // 這次開著時才停下來的已經列著（有原因）：保留原因，進度以資料庫為準。
          const previous = new Map(status(sessionKey).partials.map((partial) => [partial.name, partial]));
          for (const partial of found) {
            const reason = previous.get(partial.name)?.reason;
            previous.set(partial.name, reason ? { ...partial, reason } : partial);
          }
          update(sessionKey, { partials: [...previous.values()] });
        }
        return restored;
      } finally {
        update(sessionKey, { restoring: false });
      }
    },

    /** 刪掉這個專案的副本紀錄；別的專案沒在用的副本檔一起刪（寫到一半的也是）。還在排隊的取消。 */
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
     * 開 App 時收拾：沒人要的寫到一半的檔、放太久的寫到一半的檔、沒有專案在用的副本、專案已經不在的紀錄、資料庫沒記到的檔。
     * 先列檔案再讀紀錄：別的分頁是「先登記再建檔」，列得到的檔，之後讀的紀錄裡一定有。正在寫的（拿著寫入鎖）一律不動。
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
      const live = links.filter((link) => !dead.has(link.id));
      const referenced = new Set(live.map((link) => link.fileKey));
      const removedKeys = new Set<string>();
      for (const file of files) {
        const age = now - file.updatedAt;
        // 剛寫完、還沒來得及登記到專案的（別的分頁）也先留著：一樣等過了 STALE_MS 才算沒人要。
        if (age <= STALE_MS) continue;
        if (referenced.has(file.fileKey)) {
          if (file.status === "done") continue;
          // 寫到一半、專案還在用的：留著等使用者重選同一支接著寫，太久沒回來才刪。
          if ((file.copied ?? 0) > 0 && age < PARTIAL_KEEP_MS) continue;
        }
        // 切到背景、暫停中的分頁也拿著鎖：它還會接著寫，不能刪。
        if (await writing(file.fileKey)) continue;
        await deps.disk.remove(file.fileKey).catch(() => undefined);
        await deps.files.delete(file.fileKey).catch(() => undefined);
        removedKeys.add(file.fileKey);
      }
      // 刪掉的寫到一半的副本，連結一起刪：不然打開專案還會說「存到一半」。
      const orphaned = live.filter((link) => removedKeys.has(link.fileKey)).map((link) => link.id);
      if (orphaned.length) await deps.links.delete(orphaned);
      let removed = removedKeys.size;
      for (const name of names ?? []) {
        if (known.has(name) || (await writing(name))) continue;
        await deps.disk.remove(name).catch(() => undefined);
        removed += 1;
      }
      return { removed };
    },

    async usage(): Promise<CopyUsage> {
      const [files, links] = await Promise.all([deps.files.all(), deps.links.all()]);
      // 寫到一半的也算（已確定寫好的部分）：它也佔著手機空間，使用者要看得到、刪得掉。
      const sizes = new Map(
        files
          .map((file) => [file.fileKey, file.status === "done" ? file.size : Math.min(file.copied ?? 0, file.size)] as const)
          .filter(([, size]) => size > 0),
      );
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

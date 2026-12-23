import { useSyncExternalStore } from "react";
import { formatBytes } from "../lib/format";
import { appVersion, localStore, startStep, type StepHandle, type StepRecord } from "../lib/stepGuard";
import {
  contentTypeOf,
  fallbackAllowed,
  isWebKitAgent,
  MEDIA_PROTOCOL,
  mediaPath,
  newToken,
  partialHeaders,
  planRange,
  previewHoldBytes,
  SERVE_MIN_BYTES,
  shouldServe,
  unsatisfiableHeaders,
  urlExtension,
  type MediaHello,
  type MediaRead,
  type MediaReadReply,
} from "./mediaRange";

/**
 * 頁面這一端：iPhone 上的大影片改用背景程式（src/sw.ts）的網址播放，並回應背景程式轉交來的「讀哪一段」。
 * 規則與理由在 mediaRange.ts。檔案一直留在頁面：背景程式隨時會被 iPhone 關掉，重開後轉交照樣有人回。
 *
 * 新路走不通時（背景程式是舊版、讀不到檔頭、等不到任何讀取）就換回 blob: 網址，而且那個檔案之後都用 blob:：
 * 至少和修好前一樣能播，不會一直重試。只有 iPhone 上的超大檔不退（BLOB_FALLBACK_MAX_BYTES）：那支先不預覽，
 * 畫面上說清楚，剪輯和輸出照常——比整個 App 被系統關掉好。
 *
 * 預覽大檔時記下「正在預覽」（lib/stepGuard.ts）：萬一還是被系統關掉，下次打開說清楚，而且差不多大的先不自動預覽
 * （previewHoldBytes），不會一打開專案又被關掉；使用者按「再試一次預覽」或換了新版才再試。
 */

type PlayKind = "video" | "audio" | "image";

interface Served {
  file: File;
  kind: "video" | "audio";
  token: string;
  url: string;
  /** 回應過幾次讀取：等不到檔頭時，用它分辨「新路根本沒在用」和「只是讀得慢」。 */
  reads: number;
}

export interface MediaServerStats {
  /** 背景程式確認認得影片網址。 */
  ready: boolean;
  /** 有沒有用新網址（iPhone 上的大檔，或測試強制）。 */
  webkit: boolean;
  reads: number;
  bytes: number;
  largestRead: number;
  /** 換回 blob: 的次數與最後一次的原因（給「複製診斷資訊」用，不含檔名）。 */
  fallbacks: number;
  lastFallback: string;
}

declare global {
  /** E2E 專用：設成 "served" 時，不管瀏覽器和檔案大小都用新網址（Chromium 上也測得到這條路）。 */
  var __CUT_E2E_MEDIA_ROUTE__: "served" | undefined;
}

/** 背景程式多久沒回「認得」就當成舊版（改用 blob:）。正常只要幾毫秒。 */
const HELLO_TIMEOUT_MS = 3_000;
/** 換了新網址後，多久沒有任何讀取轉交過來，就當成這條路不通。 */
const FIRST_READ_TIMEOUT_MS = 15_000;
/** 出錯時馬上重讀之後，多久之內又在同一個地方壞掉，就不再馬上重讀。 */
const RETRY_AGAIN_MS = 10_000;
/** 馬上重讀也沒用的，隔多久再試一次（音樂、旁白、子母畫面）。 */
export const REREAD_MS = 2_000;
/** 同時最多讀幾段：播放器有時一次要好幾段，每段最多 8 MiB，限制同時讀的數量，記憶體才有上限。 */
const MAX_PARALLEL_READS = 2;

let started = false;
let ready = false;
const webkit = typeof navigator !== "undefined" && isWebKitAgent(navigator.userAgent ?? "");
const byFile = new WeakMap<File, Served>();
const byToken = new Map<string, Served>();
const blobUrls = new WeakMap<File, string>();
/** blob: 網址 → 檔案：看著播放器時要知道它在播哪個檔案。blob: 網址本來就留著檔案，多這一份不會讓檔案多留。 */
const filesByBlobUrl = new Map<string, File>();
const failed = new WeakSet<File>();
/** 每個播放器正在預覽的大檔（記成 stepGuard 的一件工作）。 */
const previewSteps = new Map<HTMLMediaElement, { file: File; step: StepHandle }>();
const listeners = new Set<() => void>();
let version = 0;
const stats: MediaServerStats = { ready: false, webkit, reads: 0, bytes: 0, largestRead: 0, fallbacks: 0, lastFallback: "" };

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function forced(): boolean {
  return globalThis.__CUT_E2E_MEDIA_ROUTE__ === "served";
}

function scopePath(): string {
  return import.meta.env?.BASE_URL ?? "/";
}

function blobUrl(file: File): string {
  let url = blobUrls.get(file);
  if (!url) {
    url = URL.createObjectURL(file);
    blobUrls.set(file, url);
    filesByBlobUrl.set(url, file);
  }
  return url;
}

const HOLD_KEY = "cut.previewHold";
interface PreviewHold {
  bytes: number;
  version: string;
}
/** undefined：還沒讀過 localStorage。 */
let hold: PreviewHold | null | undefined;

function currentHold(): PreviewHold | null {
  if (hold !== undefined) return hold;
  hold = null;
  try {
    const value: unknown = JSON.parse(localStore()?.getItem(HOLD_KEY) ?? "null");
    if (value && typeof value === "object") {
      const { bytes, version: holdVersion } = value as Record<string, unknown>;
      // 換了新版就再試一次：多半就是為了修這個才換版。
      if (typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0 && holdVersion === appVersion()) hold = { bytes, version: holdVersion };
    }
  } catch {
    // 壞掉的紀錄當成沒有。
  }
  return hold;
}

function held(file: File, kind: PlayKind): boolean {
  const active = currentHold();
  return kind !== "image" && active !== null && file.size >= active.bytes;
}

/**
 * 打開 App 時呼叫（main.tsx）：上次是預覽大檔時被關掉的，差不多大的先不自動預覽。回傳有沒有因此擋下（訊息要講）。
 */
export function holdPreviewAfterCrash(steps: readonly StepRecord[]): boolean {
  const bytes = previewHoldBytes(steps);
  if (bytes === null) return false;
  const previous = currentHold();
  hold = { bytes: previous ? Math.min(previous.bytes, bytes) : bytes, version: appVersion() };
  try {
    localStore()?.setItem(HOLD_KEY, JSON.stringify(hold));
  } catch {
    // 存不了：這次開著的期間照樣擋，只是重新整理後不記得。
  }
  changed();
  return true;
}

/** 使用者按「再試一次預覽」。 */
export function retryPreview(): void {
  hold = null;
  try {
    localStore()?.removeItem(HOLD_KEY);
  } catch {
    // 見 holdPreviewAfterCrash。
  }
  changed();
}

function servedFor(file: File, kind: "video" | "audio"): Served {
  let served = byFile.get(file);
  if (!served) {
    const token = newToken((bytes) => crypto.getRandomValues(bytes));
    served = { file, kind, token, url: mediaPath(scopePath(), token, urlExtension(file.type, file.name, kind)), reads: 0 };
    byFile.set(file, served);
    byToken.set(token, served);
  }
  return served;
}

/**
 * 給 <video>／<audio>／<img> 用的網址。同一個檔案只建一次，換掉或忘記時（releasePlayback）才釋放。
 * 照片一律用 blob:（小檔，而且出問題的是影音播放器）。
 * 回傳 null：iPhone 上的超大檔，但新網址現在不能用（背景程式還沒好或失敗過）——不能給 blob:，先不播（blockedNote 說明）；
 * 或上次預覽差不多大的檔案時網頁被關掉了（holdPreviewAfterCrash）。
 * 剛打開 App、還在和背景程式確認的那幾毫秒也是 null；確認完會通知畫面重新取網址（useMediaServerVersion）。
 */
export function playbackUrl(file: File, kind: PlayKind): string | null {
  if (kind === "image") return blobUrl(file);
  if (held(file, kind)) return null;
  if (shouldServe({ ready, webkit, forced: forced(), failed: failed.has(file), size: file.size })) return servedFor(file, kind).url;
  if (!fallbackAllowed({ webkit, forced: forced(), size: file.size })) return null;
  return blobUrl(file);
}

export interface BlockedNote {
  text: string;
  /** 要不要給「再試一次預覽」按鈕（retryPreview）。 */
  retry: boolean;
}

/** playbackUrl 回傳 null 時，畫面上要說的話（不是 null 時回傳 null）。 */
export function blockedNote(file: File, kind: PlayKind): BlockedNote | null {
  if (playbackUrl(file, kind) !== null) return null;
  const size = formatBytes(file.size);
  const what = kind === "audio" ? "聲音" : "影片";
  if (held(file, kind)) {
    return { text: `上次預覽差不多大的檔案時，網頁被 iPhone 關掉了，所以這支${what}（${size}）先不預覽。剪輯、加字幕、輸出都照常。`, retry: true };
  }
  const why = failed.has(file)
    ? "省記憶體的播放方式在這支 iPhone 上沒成功"
    : "省記憶體的播放方式還沒準備好（重新整理一次通常就好；私密瀏覽不能用）";
  return { text: `這支${what}很大（${size}），${why}；直接預覽會被 iPhone 關掉，所以先不預覽。剪輯、加字幕、輸出都照常。`, retry: false };
}

/** 這個檔案不再播放了：釋放 blob: 網址、作廢影片網址的代號。 */
export function releasePlayback(file: File): void {
  const url = blobUrls.get(file);
  if (url) {
    URL.revokeObjectURL(url);
    blobUrls.delete(file);
    filesByBlobUrl.delete(url);
  }
  const served = byFile.get(file);
  if (served) {
    byToken.delete(served.token);
    byFile.delete(file);
  }
}

function servedByUrl(src: string | null): Served | null {
  if (!src) return null;
  let pathname: string;
  try {
    pathname = new URL(src, location.href).pathname;
  } catch {
    return null;
  }
  const token = /\/([0-9a-f]{32})\.[a-z0-9]{1,5}$/.exec(pathname)?.[1];
  const served = token ? byToken.get(token) : undefined;
  return served && pathname === new URL(served.url, location.href).pathname ? served : null;
}

/** 播放器現在播的是哪個檔案（影片網址或 blob: 網址）；不是這裡發的網址就是 null。 */
function fileOf(src: string | null): File | null {
  if (!src) return null;
  return servedByUrl(src)?.file ?? filesByBlobUrl.get(src) ?? null;
}

/** 診斷資訊（不含檔名）：用哪種網址、讀了幾次、退回過幾次。 */
function previewDetail(served: Served | null): string {
  const route = served ? `影片網址（這支讀 ${served.reads} 次）` : "blob: 網址";
  const fallback = stats.fallbacks ? `；退回 blob: ${stats.fallbacks} 次（${stats.lastFallback}）` : "";
  return `${route}；全部讀 ${stats.reads} 次、共 ${formatBytes(stats.bytes)}、最大一次 ${formatBytes(stats.largestRead)}${fallback}；背景程式${stats.ready ? "已確認" : "未確認"}`;
}

/** 這個檔案改回 blob:（之後都用 blob:），通知畫面重新取網址。 */
function giveUp(served: Served, reason: string): void {
  if (failed.has(served.file)) return;
  failed.add(served.file);
  stats.fallbacks += 1;
  stats.lastFallback = reason;
  changed();
}

const lastRead = new WeakMap<HTMLMediaElement, number>();

/**
 * 播放器換成這個網址，已經是就不動；要用它的時候一直呼叫。回傳有沒有重新讀檔。
 * 出過錯的播放器不會自己好，換到別的地方也一樣，所以隔一下再讀：不然好好的檔案連兩次讀不起來（WebKitGTK 實測 60 次有 1 次），
 * 或音樂中間壞了一小段，後面就一直沒有聲音。
 */
export function setSource(element: HTMLMediaElement, url: string): boolean {
  const now = performance.now();
  const stuck = element.error !== null && now - (lastRead.get(element) ?? 0) > REREAD_MS;
  if (element.getAttribute("src") === url && !stuck) return false;
  lastRead.set(element, now);
  element.setAttribute("src", url);
  element.load();
  return true;
}

/**
 * 看著一個 <video>／<audio>：新網址讀不到檔頭，或換了網址 15 秒都沒有任何讀取轉交過來，就改用 blob: 網址重新載入。
 * 其他時候出錯（blob: 網址、播到一半）就重讀；同一個地方還是不行就留著 element.error，讓畫面說明。
 * 重新載入都會回到原本的時間，原本在播就接著播。也記下「正在預覽大檔」（見檔頭）。回傳解除的函式。
 */
export function guardPlayback(element: HTMLMediaElement): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** 剛重讀過的：哪個網址、讀到第幾秒壞掉（null：一開始就讀不起來）、什麼時候重讀的。 */
  let retried: { src: string; at: number | null; when: number } | null = null;
  /** 讀到檔頭之後，要回到哪個網址的第幾秒。 */
  let back: { src: string; at: number } | null = null;
  /** 正在播：出錯時 Chrome 會先自己暫停，那時候 paused 已經是 true 了，看不出本來在播。 */
  let playing = !element.paused;
  const what = element.tagName === "AUDIO" ? "聲音" : "影片";
  const endStep = () => {
    previewSteps.get(element)?.step.end();
    previewSteps.delete(element);
  };
  const beginStep = () => {
    endStep();
    const src = element.getAttribute("src");
    const file = fileOf(src);
    // 小檔預覽不會吃掉多少記憶體：不記，免得被別的原因關掉時誤導。
    if (!file || file.size < SERVE_MIN_BYTES) return;
    const served = servedByUrl(src);
    previewSteps.set(element, { file, step: startStep("preview", file.size, { what, idles: true, detail: () => previewDetail(served) }) });
  };
  // 這些事件代表播放器正在讀資料、解碼（吃記憶體的時候）；停著不動時一個都不會來。
  const touch = () => previewSteps.get(element)?.step.touch();
  const busyEvents = ["progress", "seeking", "waiting", "playing", "timeupdate", "loadedmetadata"] as const;
  /** 讀到第幾秒了；檔頭還沒讀到是 null。 */
  const position = () => (element.readyState >= HTMLMediaElement.HAVE_METADATA ? element.currentTime : null);
  /** 重新讀檔，從剛才那一秒接著放。重讀又失敗的，還是回到最早那一秒。 */
  const reload = (url: string) => {
    const src = element.getAttribute("src");
    const at = position() ?? (back?.src === src ? back.at : null), resume = playing;
    back = at === null ? null : { src: url, at };
    if (src !== url) element.setAttribute("src", url);
    element.load();
    if (resume) element.play().catch(() => undefined);
  };
  const fallBack = (served: Served, reason: string) => {
    clearTimeout(timer);
    giveUp(served, reason);
    const url = playbackUrl(served.file, served.kind);
    if (!url) {
      // iPhone 上的超大檔：不退回 blob:，停在這裡（畫面會顯示 blockedNote）。
      element.removeAttribute("src");
      element.load();
      return;
    }
    reload(url);
  };
  const check = (served: Served) => {
    if (servedByUrl(element.getAttribute("src")) !== served || served.reads > 0 || element.readyState >= HTMLMediaElement.HAVE_METADATA) return;
    // 在背景時 iPhone 本來就不讀：回來再算。
    if (document.visibilityState === "hidden") {
      timer = setTimeout(() => check(served), FIRST_READ_TIMEOUT_MS);
      return;
    }
    fallBack(served, "影片網址沒有收到任何讀取");
  };
  const onLoadStart = () => {
    clearTimeout(timer);
    beginStep();
    const served = servedByUrl(element.getAttribute("src"));
    if (served) timer = setTimeout(() => check(served), FIRST_READ_TIMEOUT_MS);
  };
  const onError = () => {
    // 出錯後播放器不會再讀；退回 blob:、重讀時會再記一次。
    endStep();
    const src = element.getAttribute("src");
    if (!src) return;
    const served = servedByUrl(src), at = position(), when = performance.now();
    // 連檔頭都讀不到：新網址這條路不通。讀到檔頭、播過一段才出錯的不是：退回 blob: 會整支讀進記憶體，超大檔更是之後都不能預覽。
    if (served && at === null) {
      fallBack(served, `播放器出錯（代碼 ${element.error?.code ?? "?"}）`);
      return;
    }
    // 好好的檔案偶爾也會讀不起來（WebKitGTK 實測：音樂檔一開始十次約一次，影片播到一半四十次有一次）：重讀就好。
    // 剛重讀過、同一個地方又壞掉，就是檔案那裡真的壞了：留著錯誤，讓畫面說明。
    if (retried?.src === src && when - retried.when < RETRY_AGAIN_MS && (at ?? 0) < (retried.at ?? 0) + 1) return;
    retried = { src, at, when };
    reload(src);
  };
  const onHeader = () => {
    if (back?.src === element.getAttribute("src")) element.currentTime = back!.at;
    back = null;
    if (retried?.at === null) retried = null;
  };
  const onPlay = () => {
    playing = true;
  };
  const onPause = () => {
    playing = false;
  };
  const onEmptied = () => {
    endStep();
    playing = false;
  };
  element.addEventListener("loadstart", onLoadStart);
  element.addEventListener("loadedmetadata", onHeader);
  element.addEventListener("error", onError);
  element.addEventListener("play", onPlay);
  element.addEventListener("pause", onPause);
  // 換網址、拿掉網址時會先送 emptied：舊的那支不算在預覽了。
  element.addEventListener("emptied", onEmptied);
  for (const type of busyEvents) element.addEventListener(type, touch);
  // 已經在讀了（先設好網址才開始看著）：一樣要計時。
  if (element.getAttribute("src")) onLoadStart();
  return () => {
    clearTimeout(timer);
    endStep();
    element.removeEventListener("loadstart", onLoadStart);
    element.removeEventListener("loadedmetadata", onHeader);
    element.removeEventListener("error", onError);
    element.removeEventListener("play", onPlay);
    element.removeEventListener("pause", onPause);
    element.removeEventListener("emptied", onEmptied);
    for (const type of busyEvents) element.removeEventListener(type, touch);
  };
}

let running = 0;
const queue: Array<() => void> = [];

async function limited<T>(task: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL_READS) await new Promise<void>((resolve) => queue.push(resolve));
  running += 1;
  try {
    return await task();
  } finally {
    running -= 1;
    queue.shift()?.();
  }
}

function reply(port: MessagePort, message: MediaReadReply, transfer: Transferable[] = []): void {
  try {
    port.postMessage(message, transfer);
  } catch {
    // 背景程式那頭已經放棄（逾時）：沒人等了。
  }
}

async function answer(request: MediaRead, port: MessagePort): Promise<void> {
  const served = byToken.get(request.token);
  if (!served) {
    reply(port, { type: "cut-media-missing", reason: "這個分頁沒有這支影片" });
    return;
  }
  const size = served.file.size;
  const plan = planRange(request.range, size);
  if (plan.status === 416) {
    reply(port, { type: "cut-media-data", status: 416, headers: unsatisfiableHeaders(size), body: null });
    return;
  }
  const type = contentTypeOf(served.file.type, served.file.name, served.kind);
  served.reads += 1;
  // 播放器在要資料：正在預覽這支的都算在做事（stepGuard）。
  for (const entry of previewSteps.values()) if (entry.file === served.file) entry.step.touch();
  if (request.head) {
    reply(port, { type: "cut-media-data", status: 206, headers: partialHeaders(plan, type), body: null });
    return;
  }
  try {
    // 一段一段讀（slice().arrayBuffer()），不用 stream()：WebKit 的 stream() 沒有背壓，會整支讀進記憶體（0.11.3）。
    const body = await limited(() => served.file.slice(plan.start, plan.end + 1).arrayBuffer());
    if (!body.byteLength) {
      reply(port, { type: "cut-media-missing", reason: "檔案讀出來是空的（可能已經被刪掉）" });
      return;
    }
    // 讀到的比預期少（檔案在播放中被改短了）：照實際長度回，Content-Length 和內容才一致。
    const actual = { ...plan, end: plan.start + body.byteLength - 1 };
    stats.reads += 1;
    stats.bytes += body.byteLength;
    stats.largestRead = Math.max(stats.largestRead, body.byteLength);
    reply(port, { type: "cut-media-data", status: 206, headers: partialHeaders(actual, type), body }, [body]);
  } catch (error) {
    reply(port, { type: "cut-media-missing", reason: `讀不到檔案（${error instanceof DOMException ? error.name : "錯誤"}）` });
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function hello(worker: ServiceWorker): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(false);
    }, HELLO_TIMEOUT_MS);
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(isRecord(event.data) && event.data.type === "cut-media-ready" && event.data.version === MEDIA_PROTOCOL);
    };
    try {
      worker.postMessage({ type: "cut-media-hello", version: MEDIA_PROTOCOL } satisfies MediaHello, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(false);
    }
  });
}

async function handshake(): Promise<void> {
  const controller = navigator.serviceWorker.controller;
  const ok = controller ? await hello(controller) : false;
  // 等的時候換了背景程式：以新的那次為準。
  if (controller !== navigator.serviceWorker.controller) return;
  if (ok === ready) return;
  ready = ok;
  stats.ready = ok;
  changed();
}

/** 打開 App 時呼叫一次（main.tsx）。 */
export function startMediaServer(): void {
  if (started || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  started = true;
  const container = navigator.serviceWorker;
  container.addEventListener("message", (event: MessageEvent<unknown>) => {
    const data = event.data;
    const port = event.ports[0];
    if (!isRecord(data) || data.type !== "cut-media-read" || !port) return;
    void answer(data as unknown as MediaRead, port);
  });
  // 用 addEventListener 收訊息時要自己打開信箱，不然要等到頁面載入完才收得到。
  container.startMessages();
  // 第一次打開時背景程式裝好才接管頁面（sw.ts 的 clients.claim）：接管後再確認一次。
  container.addEventListener("controllerchange", () => void handshake());
  void handshake();
}

/** 新網址可不可以用、哪個檔案改回 blob: 了：變了就讓畫面重新取網址。 */
export function useMediaServerVersion(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => version,
  );
}

export function mediaServerStats(): Readonly<MediaServerStats> {
  return { ...stats };
}

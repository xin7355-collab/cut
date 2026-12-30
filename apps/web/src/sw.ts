/**
 * 背景程式（service worker）。兩件事：
 * 1. 網站檔案預先存在手機上，沒網路也打得開；新版先等著，由頁面決定什麼時候換（和之前 vite-plugin-pwa 的
 *    generateSW 產生的一樣：SKIP_WAITING、預先快取、導覽都回 index.html、字幕程式與字型用到才快取）。
 * 2. 影片網址 /cut/__media/<代號>.<副檔名>：播放器要哪一段，就轉交給正在播的頁面去讀（規則在 media/mediaRange.ts）。
 *    背景程式自己不存檔案：iPhone 隨時會把閒置的背景程式關掉，重開後照樣能轉交，不必重新登記。
 *
 * 型別用自己定義的介面（和其他背景執行緒一樣）：專案的 TypeScript 設定是給網頁用的（DOM），
 * 整個專案加上 webworker 型別會和 DOM 衝突。
 * 這支另外打包（vite-plugin-pwa 的 injectManifest），用到的套件授權由 tools/build/workerLicenses.ts 補進授權清單。
 */
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";
import { CacheFirst } from "workbox-strategies";
import { ExpirationPlugin } from "workbox-expiration";
import { CacheableResponsePlugin } from "workbox-cacheable-response";
import { MEDIA_PROTOCOL, tokenOf, type MediaHello, type MediaRead, type MediaReadReply, type MediaReady } from "./media/mediaRange";

interface ExtendableEventLike extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEventLike extends ExtendableEventLike {
  readonly request: Request;
  readonly clientId: string;
  respondWith(response: Promise<Response> | Response): void;
}
interface ClientLike {
  readonly id: string;
  postMessage(message: unknown, transfer: Transferable[]): void;
}
interface MessageEventLike extends ExtendableEventLike {
  readonly data: unknown;
  readonly ports: readonly MessagePort[];
}
interface ServiceWorkerScope {
  readonly registration: { readonly scope: string };
  readonly clients: {
    get(id: string): Promise<ClientLike | undefined>;
    matchAll(options: { type: "window" }): Promise<ClientLike[]>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: "fetch", listener: (event: FetchEventLike) => void): void;
  addEventListener(type: "message", listener: (event: MessageEventLike) => void): void;
  addEventListener(type: "activate", listener: (event: ExtendableEventLike) => void): void;
}

const sw = self as unknown as ServiceWorkerScope;
/**
 * 頁面多久沒回就放棄這次讀取（回 504，播放器出錯，頁面就改用 blob: 網址）。
 * 讀 8 MiB 平常不到零點幾秒；頁面卡住（例如正在輸出）時寧可讓這次失敗，也不要播放器一直等。
 */
const READ_TIMEOUT_MS = 15_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function text(status: number, message: string): Response {
  return new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

/** 請一個頁面讀這段；那個頁面沒有這個代號（或沒回）就回傳 null。 */
function askClient(client: ClientLike, request: MediaRead): Promise<MediaReadReply | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, READ_TIMEOUT_MS);
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      clearTimeout(timer);
      channel.port1.close();
      const reply = event.data;
      resolve(isRecord(reply) && (reply.type === "cut-media-data" || reply.type === "cut-media-missing") ? (reply as unknown as MediaReadReply) : null);
    };
    try {
      client.postMessage(request, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

async function serveMedia(event: FetchEventLike, token: string): Promise<Response> {
  const method = event.request.method;
  if (method !== "GET" && method !== "HEAD") return text(405, "影片網址只能讀取。");
  const request: MediaRead = { type: "cut-media-read", token, range: event.request.headers.get("range"), head: method === "HEAD" };
  // 先問發出這個請求的頁面（幾乎都是它）；它沒有，再一個一個問其他分頁（例如在新分頁打開了影片網址）。
  const own = event.clientId ? await sw.clients.get(event.clientId) : undefined;
  let reply = own ? await askClient(own, request) : null;
  if (reply?.type !== "cut-media-data") {
    for (const client of await sw.clients.matchAll({ type: "window" })) {
      if (client.id === own?.id) continue;
      const other = await askClient(client, request);
      if (other) reply = other;
      if (other?.type === "cut-media-data") break;
    }
  }
  if (!reply) return text(504, "播放中的頁面沒有回應：回到掌鏡重新整理後再播一次。");
  if (reply.type === "cut-media-missing") return text(404, `這個影片網址已經失效（${reply.reason}）：回到掌鏡重新整理後再播一次。`);
  return new Response(reply.body, { status: reply.status, headers: reply.headers });
}

// 影片網址要排在其他規則前面：同一個事件只有第一個 respondWith 算數。
sw.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== new URL(sw.registration.scope).origin) return;
  const token = tokenOf(url.pathname, new URL(sw.registration.scope).pathname);
  if (token) event.respondWith(serveMedia(event, token));
});

sw.addEventListener("message", (event) => {
  const data = event.data;
  if (!isRecord(data)) return;
  // 頁面決定換新版時送來（src/lib/pwa.ts → workbox-window 的 messageSkipWaiting）。
  if (data.type === "SKIP_WAITING") {
    void sw.skipWaiting();
    return;
  }
  if (data.type === "cut-media-hello") {
    const hello = data as unknown as MediaHello;
    const ready: MediaReady = { type: "cut-media-ready", version: MEDIA_PROTOCOL };
    if (hello.version === MEDIA_PROTOCOL) event.ports[0]?.postMessage(ready);
  }
});

// 第一次打開就接管頁面：不然第一次用的人要重新整理一次，影片網址才有人回應（在那之前只能用 blob:）。
// 換新版時頁面本來就會重新載入（workbox-window 的 controlling 事件），接管不會多重載一次。
sw.addEventListener("activate", (event) => event.waitUntil(sw.clients.claim()));

precacheAndRoute((self as unknown as { __WB_MANIFEST: Parameters<typeof precacheAndRoute>[0] }).__WB_MANIFEST);
cleanupOutdatedCaches();
registerRoute(new NavigationRoute(createHandlerBoundToURL("index.html")));
// 自動字幕：背景執行緒、繁中字典、ONNX Runtime 的 wasm（約 27 MB）。檔名帶內容雜湊，下載過就一直用快取；
// 每個版本 3 個檔，留最近兩版，舊的自動刪掉。模型本身由 transformers.js 自己存在另一個快取。
registerRoute(
  /\/assets\/(?:(?:speechWorker|zhConvert)-[^/]+\.js|ort-wasm-[^/]+\.wasm)$/,
  new CacheFirst({
    cacheName: "auto-captions",
    plugins: [new ExpirationPlugin({ maxEntries: 6, purgeOnQuotaError: true }), new CacheableResponsePlugin({ statuses: [200] })],
  }),
  "GET",
);
// 去背、找人、找臉（在手機上跑的 AI）：背景執行緒、引擎（約 11 MB）、三個模型（0.25、4.6、1.1 MB），用到才下載。
// 檔名帶內容雜湊；每個版本 5 個檔，留最近兩版。
registerRoute(
  /\/assets\/(?:visionWorker-[^/]+\.js|litert_wasm_[^/]+\.wasm|[^/]+\.tflite)$/,
  new CacheFirst({
    cacheName: "vision",
    plugins: [new ExpirationPlugin({ maxEntries: 10, purgeOnQuotaError: true }), new CacheableResponsePlugin({ statuses: [200] })],
  }),
  "GET",
);
// 字幕字型切成上百片、全部約 16 MB，不能預先全部快取；用到哪片才下載，下載過就留在手機上，
// 沒網路時同樣的字照樣能預覽、輸出。四組字型（黑體／明體 × 一般／粗體）各 108 片；
// 超過就先刪最久沒用的，空間不夠時整個快取可以被清掉。
registerRoute(
  /\/assets\/noto-(?:sans|serif)-tc-[^/]+\.woff2$/,
  new CacheFirst({
    cacheName: "caption-fonts",
    plugins: [new ExpirationPlugin({ maxEntries: 500, purgeOnQuotaError: true }), new CacheableResponsePlugin({ statuses: [200] })],
  }),
  "GET",
);
// 內建音效（一個幾十 KB）和配樂（一首 1～3 MB）：用到才下載，之後沒網路也能用。檔名沒有內容雜湊：同一個檔名的內容永遠不改（要換聲音就用新的檔名）。
registerRoute(
  /\/(?:sounds|music)\/[^/]+\.mp3$/,
  new CacheFirst({
    cacheName: "bundled-sounds",
    plugins: [new ExpirationPlugin({ maxEntries: 120, purgeOnQuotaError: true }), new CacheableResponsePlugin({ statuses: [200] })],
  }),
  "GET",
);

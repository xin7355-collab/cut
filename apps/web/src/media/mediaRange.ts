/**
 * 預覽影片、背景音樂、輸出結果改用「一般網址」播放時的規則（頁面與背景程式 sw.ts 共用，Node 可測）。
 *
 * 為什麼不用 blob: 網址：iPhone 的 WebKit（Safari 18.2～26.4 的原始碼）對 blob: 影片特別關掉
 * AVFoundation 的「需要哪段才讀哪段」（WebCoreAVFResourceLoader.mm 的 m_isBlob 例外，附註 rdar://132719739），
 * AVFoundation 就會要求「從這裡讀到檔尾」，WebKit 把每次回應整段存在記憶體裡——幾 GB 的影片一預覽，網頁就被系統關掉。
 * 改成同網站的一般網址（/cut/__media/<代號>.<副檔名>）由背景程式回應，就走一般網站播影片的路：
 * 照 Range 一次回一小段。每段的位元組由頁面從使用者選的檔案讀出來（檔案不離開頁面，背景程式只轉交）。
 *
 * 每次回應一定要有上限：WebKit 讀背景程式的回應時沒有背壓（真 WebKit 實測：回整段剩下的檔案，
 * 網頁記憶體衝到 1.8 GB），回一小段、讓播放器自己再要下一段才安全。
 */

/** 網址裡固定的那一段（接在網站根目錄後面）。 */
export const MEDIA_ROUTE = "__media/";
/** 頁面和背景程式的通訊版本：背景程式是舊版（不認得這套）時，頁面改用 blob: 網址。 */
export const MEDIA_PROTOCOL = 1;
/**
 * 一次回應最多幾個位元組。播放器自己要的大多比這小（照要的給）；要「讀到檔尾」時只給這麼多，播放器會再要下一段。
 * 8 MiB 約是 1080p 影片 3～6 秒：再小，播放時要一直來回；再大，每段回應同時在三個地方各占一份記憶體。
 */
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
/**
 * iPhone 上多大的檔案才改用這種網址：小檔用 blob: 本來就沒事，不必多一層轉交（萬一新路在某支 iPhone 上有問題，
 * 小檔也不受影響）。16 MiB 約是 1080p 影片 10 秒。
 */
export const SERVE_MIN_BYTES = 16 * 1024 * 1024;

export type RangePlan =
  /** end 含在內（和 Content-Range 的寫法一樣）。 */
  | { status: 206; start: number; end: number; size: number }
  | { status: 416; size: number };

const RANGE = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*(?:,.*)?$/i;

/**
 * Range 標頭 → 這次要回哪一段。
 * - 沒有 Range、看不懂、或要好幾段：當成「從頭開始」，但同樣只給一段（不能回整個檔案，理由見檔頭）。
 *   照 HTTP 規格，看不懂的 Range 本來就該忽略；只是我們不回 200 整檔，改回 206 的第一段。
 * - 好幾段（bytes=0-1,5-6）只給第一段：播放器不會這樣要，真的遇到也比整個失敗好。
 * - 起點超過檔尾、或「最後 0 個位元組」：416，播放器就知道到底了。
 */
export function planRange(header: string | null | undefined, size: number, cap: number = MAX_RESPONSE_BYTES): RangePlan {
  if (!(size > 0)) return { status: 416, size: Math.max(0, size) };
  const limit = Math.max(1, Math.floor(cap));
  const match = header ? RANGE.exec(header) : null;
  let start = 0;
  let end = size - 1;
  if (match && (match[1] !== "" || match[2] !== "")) {
    const first = match[1] === "" ? null : Number(match[1]);
    const last = match[2] === "" ? null : Number(match[2]);
    if (first === null) {
      // bytes=-N：最後 N 個位元組。
      if (last === null || last === 0) return { status: 416, size };
      start = Math.max(0, size - last);
    } else if (last !== null && last < first) {
      // 結尾比開頭小：規格說這種 Range 無效、要忽略，當成從頭開始。
      start = 0;
    } else {
      if (first >= size) return { status: 416, size };
      start = first;
      if (last !== null) end = Math.min(last, size - 1);
    }
  }
  end = Math.min(end, start + limit - 1);
  return { status: 206, start, end, size };
}

/** 206 回應的標頭。Content-Length 一定要和實際給的長度一樣，播放器才不會等永遠不會來的位元組。 */
export function partialHeaders(plan: Extract<RangePlan, { status: 206 }>, type: string): Record<string, string> {
  return {
    "Content-Type": type,
    "Content-Length": String(plan.end - plan.start + 1),
    "Content-Range": `bytes ${plan.start}-${plan.end}/${plan.size}`,
    "Accept-Ranges": "bytes",
    // 不要存進任何快取：每段都是使用者手機上的檔案，存了只會白占空間。
    "Cache-Control": "no-store",
  };
}

export function unsatisfiableHeaders(size: number): Record<string, string> {
  return { "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
}

const TYPES: Readonly<Record<string, string>> = {
  mov: "video/quicktime",
  qt: "video/quicktime",
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  "3gp": "video/3gpp",
  webm: "video/webm",
  mkv: "video/x-matroska",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  aac: "audio/aac",
  wav: "audio/wav",
  aif: "audio/aiff",
  aiff: "audio/aiff",
  caf: "audio/x-caf",
  flac: "audio/flac",
  ogg: "audio/ogg",
  opus: "audio/ogg",
};

function extensionOf(name: string): string {
  const match = /\.([a-z0-9]{1,5})$/i.exec(name);
  return match ? match[1]!.toLowerCase() : "";
}

/**
 * 回應的 Content-Type。iPhone 的播放器靠它判斷檔案格式（WebKit 把它換成 UTI 交給 AVFoundation）：
 * 檔案自己有類型就用（相簿給的 .MOV 是 video/quicktime）；沒有（網站空間的副本讀回來就沒有）就看副檔名。
 */
export function contentTypeOf(type: string, name: string, kind: "video" | "audio"): string {
  if (/^[\w.+-]+\/[\w.+-]+$/.test(type.trim())) return type.trim();
  return TYPES[extensionOf(name)] ?? (kind === "audio" ? "audio/mp4" : "video/mp4");
}

/** 網址的副檔名：只用來讓網址看得出是什麼，檔名本身不放進網址（網址可能出現在錯誤紀錄裡）。 */
export function urlExtension(type: string, name: string, kind: "video" | "audio"): string {
  const ext = extensionOf(name);
  if (TYPES[ext]) return ext;
  const fromType = Object.entries(TYPES).find(([, mime]) => mime === contentTypeOf(type, name, kind));
  return fromType ? fromType[0] : kind === "audio" ? "m4a" : "mp4";
}

const TOKEN = /^[0-9a-f]{32}$/;

/** 隨機代號（128 位元）：別的網頁猜不到，也看不出是哪個檔案。 */
export function newToken(random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>): string {
  return [...random(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** scopePath 是網站根目錄（/cut/）。 */
export function mediaPath(scopePath: string, token: string, ext: string): string {
  const root = scopePath.endsWith("/") ? scopePath : `${scopePath}/`;
  return `${root}${MEDIA_ROUTE}${token}.${ext}`;
}

/** 網址 → 代號；不是這種網址就回傳 null（交給一般的快取規則處理）。 */
export function tokenOf(pathname: string, scopePath: string): string | null {
  const root = scopePath.endsWith("/") ? scopePath : `${scopePath}/`;
  const prefix = `${root}${MEDIA_ROUTE}`;
  if (!pathname.startsWith(prefix)) return null;
  const match = /^([0-9a-f]{32})\.[a-z0-9]{1,5}$/.exec(pathname.slice(prefix.length));
  return match && TOKEN.test(match[1]!) ? match[1]! : null;
}

/**
 * iPhone 上多大的檔案，新網址失敗時不退回 blob:：退回去等於回到修好前（整段收進記憶體），幾乎一定被系統關掉，
 * 連帶還沒存的操作一起不見。寧可這支不能預覽（畫面上說清楚），剪輯、輸出照常（輸出不經過播放器）。
 * 256 MiB 以下以前就播得動，退回 blob: 至少還看得到畫面。
 */
export const BLOB_FALLBACK_MAX_BYTES = 256 * 1024 * 1024;

/** 新網址失敗時能不能退回 blob:。不是 WebKit（或測試強制）的瀏覽器沒有這個記憶體問題，一律可以。 */
export function fallbackAllowed(choice: { webkit: boolean; forced: boolean; size: number }): boolean {
  return !choice.webkit || choice.forced || choice.size < BLOB_FALLBACK_MAX_BYTES;
}

/**
 * 上次預覽大影片時網頁被關掉了（lib/stepGuard.ts 的紀錄）：這次多大以上的影音先不預覽。不然打開專案就自動載入那支、
 * 又被關掉，一直重來（iPhone 最後只會顯示「重複發生問題」）。取當時那支的一半（差不多大的也可能出事），
 * 最少 SERVE_MIN_BYTES（更小的本來就沒問題，也不會記）。沒有預覽的紀錄是 null。
 */
export function previewHoldBytes(steps: ReadonlyArray<{ kind: string; bytes: number }>): number | null {
  const sizes = steps.filter((step) => step.kind === "preview" && step.bytes > 0).map((step) => step.bytes);
  if (!sizes.length) return null;
  return Math.max(SERVE_MIN_BYTES, Math.floor(Math.min(...sizes) / 2));
}

export interface ServeChoice {
  /** 背景程式確認認得這套通訊。 */
  ready: boolean;
  /** iPhone／iPad／Mac 的 WebKit（只有它的 blob: 影片有這個問題）。 */
  webkit: boolean;
  /** 測試用：不管瀏覽器與大小都走新網址。 */
  forced: boolean;
  /** 這個檔案用新網址播放失敗過（之後改用 blob:）。 */
  failed: boolean;
  size: number;
}

/** 這個檔案要不要用新網址播放。 */
export function shouldServe(choice: ServeChoice): boolean {
  if (!choice.ready || choice.failed) return false;
  if (choice.forced) return true;
  return choice.webkit && choice.size >= SERVE_MIN_BYTES;
}

/**
 * 只看瀏覽器名稱判斷是不是 WebKit：iPhone 上的所有瀏覽器（Chrome、Firefox 也是）都用 WebKit；
 * 電腦和 Android 的 Chrome、Edge 等名稱裡有 Chrome/ 或 Android，它們的 blob: 影片沒有這個問題。
 */
export function isWebKitAgent(userAgent: string): boolean {
  return /AppleWebKit\//.test(userAgent) && !/(?:Chrome|Chromium|Edg|OPR|SamsungBrowser)\//.test(userAgent) && !/Android/.test(userAgent);
}

/** 頁面 → 背景程式：確認版本（附一個 MessagePort 收回覆）。 */
export interface MediaHello {
  type: "cut-media-hello";
  version: number;
}

/** 背景程式 → 頁面：回覆 MediaHello。 */
export interface MediaReady {
  type: "cut-media-ready";
  version: number;
}

/** 背景程式 → 頁面：播放器要某個代號的一段（附一個 MessagePort 收回覆）。 */
export interface MediaRead {
  type: "cut-media-read";
  token: string;
  range: string | null;
  /** HEAD：只要標頭，不讀檔。 */
  head: boolean;
}

/** 頁面 → 背景程式：MediaRead 的回覆。body 以 transfer 交出去，頁面不留一份。 */
export type MediaReadReply =
  | { type: "cut-media-data"; status: 206; headers: Record<string, string>; body: ArrayBuffer | null }
  | { type: "cut-media-data"; status: 416; headers: Record<string, string>; body: null }
  /** 這個頁面沒有這個代號（可能是別的分頁的）或讀檔失敗。 */
  | { type: "cut-media-missing"; reason: string };

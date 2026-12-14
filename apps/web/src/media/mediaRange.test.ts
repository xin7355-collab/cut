import { describe, expect, it } from "vitest";
import {
  BLOB_FALLBACK_MAX_BYTES,
  contentTypeOf,
  fallbackAllowed,
  isWebKitAgent,
  MAX_RESPONSE_BYTES,
  mediaPath,
  newToken,
  partialHeaders,
  planRange,
  previewHoldBytes,
  SERVE_MIN_BYTES,
  shouldServe,
  tokenOf,
  unsatisfiableHeaders,
  urlExtension,
} from "./mediaRange";

const MiB = 1024 * 1024;
/** 假的代號（32 位小寫十六進位）：不叫 token、用 repeat 組出來，免得被機密掃描當成金鑰。 */
const SAMPLE_ID = "0123456789abcdef".repeat(2);
const GB3 = 3_200_000_000;

describe("Range → 這次回哪一段", () => {
  it("播放器先問檔頭（bytes=0-1）：照要的給，總長度寫在 Content-Range", () => {
    const plan = planRange("bytes=0-1", GB3);
    expect(plan).toEqual({ status: 206, start: 0, end: 1, size: GB3 });
    if (plan.status !== 206) throw new Error("應該是 206");
    expect(partialHeaders(plan, "video/quicktime")).toEqual({
      "Content-Type": "video/quicktime",
      "Content-Length": "2",
      "Content-Range": `bytes 0-1/${GB3}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    });
  });

  it("要「讀到檔尾」：3.2 GB 的影片也只給 8 MiB（修好前 iPhone 會整段收進記憶體）", () => {
    expect(planRange("bytes=0-", GB3)).toEqual({ status: 206, start: 0, end: MAX_RESPONSE_BYTES - 1, size: GB3 });
    expect(planRange("bytes=1000000-", GB3)).toEqual({ status: 206, start: 1_000_000, end: 1_000_000 + MAX_RESPONSE_BYTES - 1, size: GB3 });
  });

  it("要的比上限小：一個位元組都不多給；超過檔尾的結尾改成檔尾", () => {
    expect(planRange("bytes=500-1499", GB3)).toEqual({ status: 206, start: 500, end: 1499, size: GB3 });
    expect(planRange("bytes=90-200", 100)).toEqual({ status: 206, start: 90, end: 99, size: 100 });
    expect(planRange("bytes=0-", 100)).toEqual({ status: 206, start: 0, end: 99, size: 100 });
  });

  it("指定的範圍比上限大：一樣只給上限，播放器會再要剩下的", () => {
    expect(planRange(`bytes=0-${100 * MiB}`, GB3)).toEqual({ status: 206, start: 0, end: MAX_RESPONSE_BYTES - 1, size: GB3 });
    expect(planRange("bytes=0-99", 1000, 10)).toEqual({ status: 206, start: 0, end: 9, size: 1000 });
  });

  it("檔尾那一段（moov 在檔尾的 iPhone 影片會先跳到最後讀）", () => {
    expect(planRange(`bytes=${GB3 - 10}-`, GB3)).toEqual({ status: 206, start: GB3 - 10, end: GB3 - 1, size: GB3 });
    expect(planRange("bytes=-500", GB3)).toEqual({ status: 206, start: GB3 - 500, end: GB3 - 1, size: GB3 });
    expect(planRange("bytes=-5000", 100)).toEqual({ status: 206, start: 0, end: 99, size: 100 });
    expect(planRange(`bytes=-${GB3}`, GB3)).toEqual({ status: 206, start: GB3 - GB3, end: MAX_RESPONSE_BYTES - 1, size: GB3 });
  });

  it("起點超過檔尾、要最後 0 個位元組、空檔案：416", () => {
    expect(planRange("bytes=100-", 100)).toEqual({ status: 416, size: 100 });
    expect(planRange("bytes=200-300", 100)).toEqual({ status: 416, size: 100 });
    expect(planRange("bytes=-0", 100)).toEqual({ status: 416, size: 100 });
    expect(planRange("bytes=0-", 0)).toEqual({ status: 416, size: 0 });
    expect(unsatisfiableHeaders(100)).toMatchObject({ "Content-Range": "bytes */100" });
  });

  it("沒有 Range、看不懂、結尾比開頭小：當成從頭開始，但同樣不回整個檔案", () => {
    const fromStart = { status: 206, start: 0, end: MAX_RESPONSE_BYTES - 1, size: GB3 };
    expect(planRange(null, GB3)).toEqual(fromStart);
    expect(planRange(undefined, GB3)).toEqual(fromStart);
    expect(planRange("", GB3)).toEqual(fromStart);
    expect(planRange("items=0-1", GB3)).toEqual(fromStart);
    expect(planRange("bytes=-", GB3)).toEqual(fromStart);
    expect(planRange("bytes=abc-def", GB3)).toEqual(fromStart);
    expect(planRange("bytes=500-100", GB3)).toEqual(fromStart);
  });

  it("寫法寬鬆一點也認得（大小寫、空白）；要好幾段只給第一段", () => {
    expect(planRange("Bytes = 10 - 19", 100)).toEqual({ status: 206, start: 10, end: 19, size: 100 });
    expect(planRange("bytes=0-1,50-60", 100)).toEqual({ status: 206, start: 0, end: 1, size: 100 });
  });

  it("超大的數字（比檔案還大）不會算錯", () => {
    expect(planRange("bytes=99999999999999999999-", GB3)).toEqual({ status: 416, size: GB3 });
    expect(planRange("bytes=0-99999999999999999999", 100)).toEqual({ status: 206, start: 0, end: 99, size: 100 });
  });

  it("上限不合理（0、小數）時至少給 1 個位元組，不會回空的 206", () => {
    expect(planRange("bytes=0-", 100, 0)).toEqual({ status: 206, start: 0, end: 0, size: 100 });
    expect(planRange("bytes=0-", 100, 2.7)).toEqual({ status: 206, start: 0, end: 1, size: 100 });
  });
});

describe("檔案類型與網址", () => {
  it("檔案自己有類型就用；沒有（網站空間的副本）就看副檔名；都沒有照種類猜", () => {
    expect(contentTypeOf("video/quicktime", "IMG_4385.MOV", "video")).toBe("video/quicktime");
    expect(contentTypeOf("", "IMG_4385.MOV", "video")).toBe("video/quicktime");
    expect(contentTypeOf("", "clip.mp4", "video")).toBe("video/mp4");
    expect(contentTypeOf("", "song.mp3", "audio")).toBe("audio/mpeg");
    expect(contentTypeOf("", "voice.m4a", "audio")).toBe("audio/mp4");
    expect(contentTypeOf("", "noext", "video")).toBe("video/mp4");
    expect(contentTypeOf("", "noext", "audio")).toBe("audio/mp4");
    // 亂寫的類型（不是 a/b 格式）不採用。
    expect(contentTypeOf("quicktime", "a.mov", "video")).toBe("video/quicktime");
  });

  it("網址只放代號和副檔名，不放檔名", () => {
    const token = SAMPLE_ID;
    expect(urlExtension("video/quicktime", "我的旅行 IMG_4385.MOV", "video")).toBe("mov");
    expect(urlExtension("audio/mpeg", "noext", "audio")).toBe("mp3");
    expect(urlExtension("application/x-weird", "noext", "video")).toBe("mp4");
    const path = mediaPath("/cut/", token, "mov");
    expect(path).toBe(`/cut/__media/${token}.mov`);
    expect(path).not.toContain("IMG");
    expect(mediaPath("/cut", token, "mp4")).toBe(`/cut/__media/${token}.mp4`);
  });

  it("背景程式只認自己範圍內、格式正確的代號", () => {
    const token = SAMPLE_ID;
    expect(tokenOf(`/cut/__media/${token}.mov`, "/cut/")).toBe(token);
    expect(tokenOf(`/cut/__media/${token}.mov`, "/cut")).toBe(token);
    expect(tokenOf(`/other/__media/${token}.mov`, "/cut/")).toBeNull();
    expect(tokenOf(`/cut/__media/${token.toUpperCase()}.mov`, "/cut/")).toBeNull();
    expect(tokenOf(`/cut/__media/${token}`, "/cut/")).toBeNull();
    expect(tokenOf(`/cut/__media/${token}.mov/extra`, "/cut/")).toBeNull();
    expect(tokenOf("/cut/__media/short.mov", "/cut/")).toBeNull();
    expect(tokenOf("/cut/assets/index.js", "/cut/")).toBeNull();
  });

  it("代號是 32 個十六進位字元，每次不同", () => {
    let seed = 0;
    const random = (bytes: Uint8Array) => bytes.map(() => (seed += 37) % 256);
    const first = newToken(random);
    const second = newToken(random);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).not.toBe(first);
  });
});

describe("什麼時候改用新網址", () => {
  const base = { ready: true, webkit: true, forced: false, failed: false, size: 3 * 1024 * MiB };

  it("iPhone 上的大檔：用新網址", () => {
    expect(shouldServe(base)).toBe(true);
    expect(shouldServe({ ...base, size: SERVE_MIN_BYTES })).toBe(true);
  });

  it("小檔、不是 WebKit、背景程式還沒好、失敗過：維持 blob:", () => {
    expect(shouldServe({ ...base, size: SERVE_MIN_BYTES - 1 })).toBe(false);
    expect(shouldServe({ ...base, webkit: false })).toBe(false);
    expect(shouldServe({ ...base, ready: false })).toBe(false);
    expect(shouldServe({ ...base, failed: true })).toBe(false);
  });

  it("測試強制使用：不管瀏覽器和大小，但背景程式沒好或失敗過還是不用", () => {
    expect(shouldServe({ ...base, webkit: false, size: 10, forced: true })).toBe(true);
    expect(shouldServe({ ...base, forced: true, ready: false })).toBe(false);
    expect(shouldServe({ ...base, forced: true, failed: true })).toBe(false);
  });

  it("新網址失敗時：iPhone 上 256 MiB 以上不退回 blob:（退回去會被系統關掉），其他都可以退", () => {
    expect(fallbackAllowed({ webkit: true, forced: false, size: BLOB_FALLBACK_MAX_BYTES })).toBe(false);
    expect(fallbackAllowed({ webkit: true, forced: false, size: 3 * 1024 * MiB })).toBe(false);
    expect(fallbackAllowed({ webkit: true, forced: false, size: BLOB_FALLBACK_MAX_BYTES - 1 })).toBe(true);
    expect(fallbackAllowed({ webkit: false, forced: false, size: 3 * 1024 * MiB })).toBe(true);
    expect(fallbackAllowed({ webkit: true, forced: true, size: 3 * 1024 * MiB })).toBe(true);
  });

  it("上次預覽時被關掉：這次那支一半以上大的先不預覽，最少 16 MiB；沒有預覽的紀錄不擋", () => {
    expect(previewHoldBytes([{ kind: "preview", bytes: 1000 * MiB }])).toBe(500 * MiB);
    expect(previewHoldBytes([{ kind: "preview", bytes: 1000 * MiB }, { kind: "preview", bytes: 400 * MiB }, { kind: "copy", bytes: 10 * MiB }])).toBe(200 * MiB);
    expect(previewHoldBytes([{ kind: "preview", bytes: 20 * MiB }])).toBe(SERVE_MIN_BYTES);
    expect(previewHoldBytes([{ kind: "preview", bytes: 0 }])).toBeNull();
    expect(previewHoldBytes([{ kind: "copy", bytes: 3 * 1024 * MiB }, { kind: "export", bytes: 0 }])).toBeNull();
    expect(previewHoldBytes([])).toBeNull();
  });

  it("瀏覽器判斷：iPhone 上的 Safari、Chrome、Firefox 都是 WebKit；電腦與 Android 的 Chrome 不是", () => {
    const iphoneSafari = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
    const iphoneChrome = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.7339.122 Mobile/15E148 Safari/604.1";
    const iphoneFirefox = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/144.0 Mobile/15E148 Safari/605.1.15";
    const standalone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
    const macSafari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
    const desktopChrome = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
    const androidChrome = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";
    const edge = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0";
    const firefox = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:144.0) Gecko/20100101 Firefox/144.0";
    for (const agent of [iphoneSafari, iphoneChrome, iphoneFirefox, standalone, macSafari]) expect(isWebKitAgent(agent), agent).toBe(true);
    for (const agent of [desktopChrome, androidChrome, edge, firefox]) expect(isWebKitAgent(agent), agent).toBe(false);
  });
});

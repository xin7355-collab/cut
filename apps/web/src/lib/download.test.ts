import { describe, expect, it } from "vitest";
import { downloadFile, RETRY_MS, type DownloadHost } from "./download";

function host(replies: Array<Response | Error>, online = true): DownloadHost & { waits: number[]; urls: string[] } {
  const waits: number[] = [];
  const urls: string[] = [];
  return {
    waits,
    urls,
    fetch: async (url) => {
      urls.push(url);
      const reply = replies.shift()!;
      if (reply instanceof Error) throw reply;
      return reply;
    },
    sleep: async (ms) => void waits.push(ms),
    online: () => online,
  };
}
const ok = () => new Response("abc", { status: 200 });
const status = (code: number) => new Response("", { status: code });
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const what = "這個聲音";

describe("downloadFile（抓自己網站上的檔案）", () => {
  it("斷線、網站忙：等 1、2、4 秒再試，成功就回傳內容", async () => {
    const fake = host([new TypeError("Load failed"), status(503), status(429), ok()]);
    expect(text(await downloadFile("/sounds/a.mp3", { what, host: fake }))).toBe("abc");
    expect(fake.waits).toEqual([...RETRY_MS]);
    expect(fake.urls).toHaveLength(4);
  });

  it("一直失敗：說試了幾次；找不到檔案：不重試", async () => {
    const busy = host([status(500), status(500), status(500), status(500)]);
    await expect(downloadFile("/a", { what, host: busy })).rejects.toThrow("這個聲音下載不下來（網站回應 500，試了 4 次）");
    const missing = host([status(404)]);
    await expect(downloadFile("/a", { what, host: missing })).rejects.toThrow("網站回應 404）：請重新整理");
    expect(missing.waits).toEqual([]);
  });

  it("沒有網路：馬上說明，不讓使用者多等", async () => {
    const offline = host([new TypeError("Load failed")], false);
    await expect(downloadFile("/a", { what, host: offline })).rejects.toThrow("現在沒有網路，而且這個聲音還沒下載過");
    expect(offline.waits).toEqual([]);
  });

  it("知道應該多大：邊收邊回報；少收、多收都不算數，重抓一次", async () => {
    const parts = (...chunks: string[]) => new Response(new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    }));
    const seen: number[] = [];
    const fake = host([parts("ab"), parts("abc", "def"), parts("ab", "cd")]);
    expect(text(await downloadFile("/engine.wasm", { what, size: 4, onBytes: (loaded) => seen.push(loaded), host: fake }))).toBe("abcd");
    expect(fake.waits).toEqual([1_000, 2_000]);
    expect(seen).toEqual([2, 3, 2, 4]);
  });
});

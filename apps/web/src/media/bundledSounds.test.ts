import { describe, expect, it } from "vitest";
import { downloadSound, SOUND_RETRY_MS, type DownloadHost } from "./bundledSounds";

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

describe("downloadSound（內建音效的下載）", () => {
  it("斷線、網站忙：等 1、2、4 秒再試，成功就回傳內容", async () => {
    const fake = host([new TypeError("Load failed"), status(503), status(429), ok()]);
    expect(await (await downloadSound("/sounds/a.mp3", fake)).text()).toBe("abc");
    expect(fake.waits).toEqual([...SOUND_RETRY_MS]);
    expect(fake.urls).toHaveLength(4);
  });

  it("一直失敗：說試了幾次；找不到檔案：不重試", async () => {
    const busy = host([status(500), status(500), status(500), status(500)]);
    await expect(downloadSound("/a", busy)).rejects.toThrow("網站回應 500，試了 4 次");
    const missing = host([status(404)]);
    await expect(downloadSound("/a", missing)).rejects.toThrow("網站回應 404）：請重新整理");
    expect(missing.waits).toEqual([]);
  });

  it("沒有網路：馬上說明，不讓使用者多等", async () => {
    const offline = host([new TypeError("Load failed")], false);
    await expect(downloadSound("/a", offline)).rejects.toThrow("現在沒有網路");
    expect(offline.waits).toEqual([]);
  });
});

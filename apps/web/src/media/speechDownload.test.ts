import { describe, expect, it } from "vitest";
import { ModelFileMissingError, StorageFullError, downloadModelFiles, type DownloadDeps, type DownloadFile, type DownloadProgress } from "./speechDownload";

/** 假的快取：put 時把整個回應讀完才算存好（和瀏覽器一樣：讀到一半出錯就不會留下東西）。 */
function fakeCache(options: { quotaAfterBytes?: number } = {}) {
  const stored = new Map<string, Uint8Array<ArrayBuffer>>();
  let used = 0;
  const cache: DownloadDeps["cache"] & { stored: Map<string, Uint8Array<ArrayBuffer>>; deleted: string[] } = {
    stored,
    deleted: [],
    async match(request: RequestInfo | URL) {
      const bytes = stored.get(String(request));
      return bytes ? new Response(bytes) : undefined;
    },
    async put(request: RequestInfo | URL, response: Response) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (options.quotaAfterBytes !== undefined && used + bytes.length > options.quotaAfterBytes) {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      used += bytes.length;
      stored.set(String(request), bytes);
    },
    async delete(request: RequestInfo | URL) {
      cache.deleted.push(String(request));
      return stored.delete(String(request));
    },
  };
  return cache;
}

/** 分好幾塊送出的回應；breakAfter：送了幾塊後連線出錯。 */
function body(bytes: number, options: { chunk?: number; breakAfter?: number } = {}): ReadableStream<Uint8Array> {
  const chunk = options.chunk ?? 1000;
  let sent = 0;
  let pieces = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (options.breakAfter !== undefined && pieces >= options.breakAfter) {
        controller.error(new TypeError("network connection was lost"));
        return;
      }
      if (sent >= bytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunk, bytes - sent);
      controller.enqueue(new Uint8Array(size).fill(sent % 251));
      sent += size;
      pieces += 1;
    },
  });
}

const ok = (bytes: number, headers: Record<string, string> = { "content-length": String(bytes) }, options?: Parameters<typeof body>[1]) =>
  new Response(body(bytes, options), { status: 200, headers });

function harness(answer: (url: string, call: number) => Response | Error, cacheOptions?: Parameters<typeof fakeCache>[0]) {
  const calls: string[] = [];
  const waits: number[] = [];
  let active = 0;
  let maxActive = 0;
  const cache = fakeCache(cacheOptions);
  const deps: DownloadDeps = {
    cache,
    fetch: async (url, init) => {
      expect(init.cache).toBe("no-store");
      calls.push(url);
      active += 1;
      maxActive = Math.max(maxActive, active);
      // 讓其他（如果有的話）同時進行的下載有機會插進來：用來確認真的是一個接一個。
      await new Promise((resolve) => setTimeout(resolve, 1));
      active -= 1;
      const result = answer(url, calls.filter((item) => item === url).length);
      if (result instanceof Error) throw result;
      return result;
    },
    sleep: async (ms) => {
      waits.push(ms);
    },
  };
  return { deps, cache, calls, waits, maxActive: () => maxActive };
}

const files = (names: string[]): DownloadFile[] => names.map((name) => ({ url: `https://hub.example/${name}`, name }));

describe("downloadModelFiles", () => {
  it("一個接一個下載存進快取；已經在快取裡的跳過；進度照檔案與位元組回報", async () => {
    const { deps, cache, calls, maxActive } = harness((url) => ok(url.endsWith(".onnx") ? 5000 : 300));
    cache.stored.set("https://hub.example/config.json", new Uint8Array(10));
    const progress: DownloadProgress[] = [];
    const result = await downloadModelFiles(files(["config.json", "tokenizer.json", "encoder.onnx", "decoder.onnx"]), deps, (item) => progress.push(item));
    expect(result).toEqual({ downloadedBytes: 300 + 5000 + 5000, cachedFiles: 1 });
    expect(calls).toEqual(["https://hub.example/tokenizer.json", "https://hub.example/encoder.onnx", "https://hub.example/decoder.onnx"]);
    expect(maxActive()).toBe(1);
    expect(cache.stored.get("https://hub.example/decoder.onnx")?.length).toBe(5000);
    // 進度：第 2、3、4 個檔，位元組一路累加、不倒退。
    expect([...new Set(progress.map((item) => item.file))]).toEqual([2, 3, 4]);
    expect(progress.every((item) => item.files === 4)).toBe(true);
    expect(progress.at(-1)!.loaded).toBe(10_300);
    for (let index = 1; index < progress.length; index += 1) expect(progress[index]!.loaded).toBeGreaterThanOrEqual(progress[index - 1]!.loaded);
  });

  it("全部都在快取裡：不連網路", async () => {
    const { deps, cache, calls } = harness(() => new Error("不該連網路"));
    for (const name of ["a.json", "b.onnx"]) cache.stored.set(`https://hub.example/${name}`, new Uint8Array(1));
    expect(await downloadModelFiles(files(["a.json", "b.onnx"]), deps, () => undefined)).toEqual({ downloadedBytes: 0, cachedFiles: 2 });
    expect(calls).toEqual([]);
  });

  it("404：直接說找不到哪個檔，不重試", async () => {
    const { deps, calls, waits } = harness(() => new Response("not found", { status: 404 }));
    await expect(downloadModelFiles(files(["onnx/encoder_model_fp16.onnx"]), deps, () => undefined)).rejects.toThrow(ModelFileMissingError);
    await expect(downloadModelFiles(files(["onnx/encoder_model_fp16.onnx"]), deps, () => undefined)).rejects.toThrow(/encoder_model_fp16\.onnx.*下架或改名/);
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([]);
  });

  it("伺服器忙（429 照 Retry-After）、5xx、下載到一半斷線：指數退避重試，最後成功", async () => {
    const { deps, cache, waits } = harness((_url, call) =>
      call === 1 ? new Response(null, { status: 429, headers: { "retry-after": "3" } })
        : call === 2 ? new Response(null, { status: 503 })
        : call === 3 ? ok(4000, undefined, { breakAfter: 2 })
        : ok(4000),
    );
    const result = await downloadModelFiles(files(["model.onnx"]), deps, () => undefined);
    expect(result.downloadedBytes).toBe(4000);
    expect(waits).toEqual([3000, 2000, 4000]);
    expect(cache.stored.get("https://hub.example/model.onnx")?.length).toBe(4000);
  });

  it("連線被切斷卻沒報錯（收到的比 content-length 少）：不完整的檔案從快取刪掉再下載一次", async () => {
    const { deps, cache, calls } = harness((_url, call) => (call === 1 ? ok(2500, { "content-length": "4000" }) : ok(4000)));
    await downloadModelFiles(files(["model.onnx"]), deps, () => undefined);
    expect(calls).toHaveLength(2);
    expect(cache.deleted).toEqual(["https://hub.example/model.onnx"]);
    expect(cache.stored.get("https://hub.example/model.onnx")?.length).toBe(4000);
  });

  it("有壓縮（解開後比 content-length 大）或沒給大小：照收到的存，不當成錯誤", async () => {
    const { deps, cache, calls } = harness((url) => (url.endsWith("a.json") ? ok(9000, { "content-length": "2000" }) : ok(700, {})));
    expect((await downloadModelFiles(files(["a.json", "b.json"]), deps, () => undefined)).downloadedBytes).toBe(9700);
    expect(calls).toHaveLength(2);
    expect(cache.stored.get("https://hub.example/a.json")?.length).toBe(9000);
  });

  it("手機空間不夠：說清楚可以怎麼做，不重試；前面存好的檔案留著", async () => {
    const { deps, cache, calls } = harness(() => ok(3000), { quotaAfterBytes: 5000 });
    const error = await downloadModelFiles(files(["a.onnx", "b.onnx"]), deps, () => undefined).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(StorageFullError);
    expect((error as Error).message).toMatch(/空間不夠.*b\.onnx.*tiny/);
    expect(calls).toHaveLength(2);
    expect([...cache.stored.keys()]).toEqual(["https://hub.example/a.onnx"]);
  });

  it("一直連不上：重試 4 次後丟出看得懂、說得出怎麼辦的錯誤", async () => {
    const { deps, calls, waits } = harness(() => new TypeError("Load failed"));
    await expect(downloadModelFiles(files(["model.onnx"]), deps, () => undefined)).rejects.toThrow(/下載模型失敗.*model\.onnx.*重試 4 次仍失敗：Load failed.*Wi-Fi.*不用重新下載/);
    expect(calls).toHaveLength(5);
    expect(waits).toEqual([1000, 2000, 4000, 8000]);
  });
});

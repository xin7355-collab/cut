import { describe, expect, it } from "vitest";
import type { MediaInfo } from "./library";
import {
  HEARTBEAT_MS, SPACE_MARGIN, STALE_MS, createMediaStore, linkId, mediaFileKey, type MediaStoreDeps, type StoredFile, type StoredLink,
} from "./mediaStore";

const info: MediaInfo = {
  kind: "video", duration: 3, startTime: 0, width: 1920, height: 1080, videoCodec: "avc1", videoDecodable: true, audioCodec: "mp4a", audioDecodable: true,
};

const video = (name: string, bytes = 1000) => ({ file: new File([new Uint8Array(bytes).fill(7)], name, { type: "video/mp4" }), info });

interface FakeOptions {
  available?: boolean;
  quota?: number;
  /** 寫這支時出錯（寫了一點點之後）。 */
  fail?: (name: string) => Error | null;
  /** 回報寫進去的大小比實際少一個位元組。 */
  shortWrite?: boolean;
  /** 每寫一塊經過多久（測「還在寫」的更新）。 */
  msPerChunk?: number;
  /** 寫之前先等它（測「寫的時候被刪掉」）。 */
  gate?: Promise<void>;
  /** 「還在寫」的紀錄要過多久才寫進去（測它會不會晚到、蓋掉完成）。 */
  slowBeatMs?: number;
}

const CHUNK = 100;
const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function fake(options: FakeOptions = {}) {
  const files = new Map<string, StoredFile>();
  const links = new Map<string, StoredLink>();
  const disk = new Map<string, Uint8Array>();
  const projects = new Set(["p1", "p2"]);
  const copies: string[] = [];
  let clock = 10_000_000;
  let active = 0;
  let maxActive = 0;
  const deps: MediaStoreDeps = {
    files: {
      get: async (key) => files.get(key),
      put: async (record) => {
        if (record.status === "copying" && options.slowBeatMs && files.get(record.fileKey)?.status === "copying") await pause(options.slowBeatMs);
        files.set(record.fileKey, { ...record });
      },
      delete: async (key) => {
        files.delete(key);
      },
      all: async () => [...files.values()],
    },
    links: {
      get: async (id) => links.get(id),
      put: async (record) => {
        links.set(record.id, { ...record });
      },
      delete: async (ids) => {
        for (const id of ids) links.delete(id);
      },
      bySession: async (sessionKey) => [...links.values()].filter((link) => link.sessionKey === sessionKey),
      byFile: async (fileKey) => [...links.values()].filter((link) => link.fileKey === fileKey),
      all: async () => [...links.values()],
    },
    disk: {
      available: async () => options.available ?? true,
      copy: async (file, fileKey, onProgress) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        copies.push(file.name);
        try {
          await options.gate;
          const bytes = new Uint8Array(await file.arrayBuffer());
          for (let at = 0; at < bytes.length; at += CHUNK) {
            clock += options.msPerChunk ?? 0;
            disk.set(fileKey, bytes.slice(0, at + CHUNK));
            const failure = options.fail?.(file.name);
            if (failure) throw failure;
            onProgress(Math.min(at + CHUNK, bytes.length));
            await pause();
          }
          return options.shortWrite ? bytes.length - 1 : bytes.length;
        } finally {
          active -= 1;
        }
      },
      open: async (key) => {
        const bytes = disk.get(key);
        return bytes ? new File([new Uint8Array(bytes)], key, { lastModified: 5 }) : null;
      },
      remove: async (key) => {
        disk.delete(key);
      },
      list: async () => [...disk.keys()],
    },
    estimate: async () => (options.quota === undefined ? null : { usage: [...disk.values()].reduce((sum, bytes) => sum + bytes.length, 0), quota: options.quota }),
    projectExists: async (sessionKey) => projects.has(sessionKey),
    now: () => clock,
  };
  return { store: createMediaStore(deps), deps, files, links, disk, projects, copies, advance: (ms: number) => (clock += ms), maxActive: () => maxActive };
}

describe("mediaFileKey", () => {
  it("檔名＋大小一樣就是同一個副本；任一個不同就不是；中文、emoji 檔名也可以", () => {
    expect(mediaFileKey("IMG_0001.MOV", 1000)).toBe(mediaFileKey("IMG_0001.MOV", 1000));
    expect(mediaFileKey("IMG_0001.MOV", 1000)).not.toBe(mediaFileKey("IMG_0001.MOV", 1001));
    expect(mediaFileKey("IMG_0001.MOV", 1000)).not.toBe(mediaFileKey("IMG_0002.MOV", 1000));
    expect(mediaFileKey("澎湖🌊.mov", 5)).toMatch(/^v1-5-[0-9a-f]{8}$/);
  });
});

describe("存副本", () => {
  it("寫完、大小對過才標成完成並登記到專案；讀回來是原始檔名、型別與內容，已連結的不重複", async () => {
    const { store, files, links, disk } = fake();
    await store.save("p1", [["a1", video("IMG_1.MOV", 350)]]);
    const key = mediaFileKey("IMG_1.MOV", 350);
    expect(files.get(key)).toMatchObject({ status: "done", size: 350, name: "IMG_1.MOV", type: "video/mp4" });
    expect(links.get(linkId("p1", "a1"))).toMatchObject({ fileKey: key, info });
    expect(disk.get(key)?.length).toBe(350);
    expect(store.status("p1")).toMatchObject({ active: null, pending: 0, failures: [], unsupported: false, restoring: false });

    const restored = await store.restore("p1", new Set());
    expect(restored).toHaveLength(1);
    const [assetId, media] = restored[0]!;
    expect(assetId).toBe("a1");
    expect(media.file).toMatchObject({ name: "IMG_1.MOV", size: 350, type: "video/mp4" });
    expect(new Uint8Array(await media.file.arrayBuffer())[349]).toBe(7);
    expect(media.info).toEqual(info);
    expect(await store.restore("p1", new Set(["a1"]))).toEqual([]);
  });

  it("一批還沒存完之前，一直算「存檔中」：不會在兩支之間閃成都存好了（這時重新整理會少一支）", async () => {
    const { store } = fake();
    const seen: number[] = [];
    const unsubscribe = store.subscribe(() => seen.push(store.status("p1").pending));
    await store.save("p1", [["a1", video("a.MOV", 300)], ["a2", video("b.MOV", 300)]]);
    unsubscribe();
    expect(seen[0]).toBe(2);
    expect(seen.at(-1)).toBe(0);
    expect(seen.slice(0, -1).every((pending) => pending > 0)).toBe(true);
    expect(store.status("p1").pending).toBe(0);
  });

  it("同一支影片用在兩個專案只存一份；一次只寫一支；佔用空間分專案算，總數不重複算", async () => {
    const { store, copies, links, maxActive } = fake();
    await Promise.all([
      store.save("p1", [["a1", video("X.MOV", 500)], ["a2", video("Y.MOV", 300)]]),
      store.save("p2", [["b1", video("X.MOV", 500)]]),
    ]);
    expect(copies).toEqual(["X.MOV", "Y.MOV"]);
    expect(maxActive()).toBe(1);
    expect(links.size).toBe(3);
    const usage = await store.usage();
    expect(usage.bySession.get("p1")).toBe(800);
    expect(usage.bySession.get("p2")).toBe(500);
    expect(usage.total).toBe(800);
  });

  it("刪掉一個專案的副本：別的專案還在用的影片留著，沒人用的刪掉", async () => {
    const { store, disk, files, links } = fake();
    await store.save("p1", [["a1", video("X.MOV", 500)], ["a2", video("Y.MOV", 300)]]);
    await store.save("p2", [["b1", video("X.MOV", 500)]]);
    await store.forget("p1");
    expect([...disk.keys()]).toEqual([mediaFileKey("X.MOV", 500)]);
    expect([...links.values()].map((link) => link.sessionKey)).toEqual(["p2"]);
    await store.forget("p2");
    expect(disk.size).toBe(0);
    expect(files.size).toBe(0);
    expect(links.size).toBe(0);
  });

  it("寫到一半失敗（手機空間滿了）：刪掉沒寫完的檔、說明原因；後面排隊的照樣存", async () => {
    const { store, disk, files } = fake({ fail: (name) => (name === "big.MOV" ? new DOMException("full", "QuotaExceededError") : null) });
    await store.save("p1", [["a1", video("big.MOV", 900)], ["a2", video("ok.MOV", 200)]]);
    expect(disk.has(mediaFileKey("big.MOV", 900))).toBe(false);
    expect(files.has(mediaFileKey("big.MOV", 900))).toBe(false);
    expect(files.get(mediaFileKey("ok.MOV", 200))?.status).toBe("done");
    expect(store.status("p1").failures).toEqual([{ name: "big.MOV", reason: expect.stringMatching(/手機空間不夠.*重新選一次影片/) }]);
    // 重新選同一支（這次成功）：失敗紀錄拿掉。
    const retry = fake();
    await retry.store.save("p1", [["a1", video("big.MOV", 900)]]);
    expect(retry.store.status("p1").failures).toEqual([]);
  });

  it("估算剩下的網站空間不夠（要留空間給輸出影片）：不寫、說清楚差多少", async () => {
    const { store, copies, files } = fake({ quota: SPACE_MARGIN + 1000 });
    await store.save("p1", [["a1", video("small.MOV", 900)], ["a2", video("large.MOV", 5000)]]);
    expect(copies).toEqual(["small.MOV"]);
    expect(files.has(mediaFileKey("large.MOV", 5000))).toBe(false);
    // 要寫出保留給輸出影片的量：只寫「還能用 256 MB、這支要 4.9 KB」會看不懂為什麼不夠。
    expect(store.status("p1").failures).toEqual([
      { name: "large.MOV", reason: "手機的網站空間不夠（還能用約 256 MB；這支要 4.9 KB，另外要留 256 MB 給輸出影片）" },
    ]);
  });

  it("寫進去的大小和原檔不同：當成失敗，不留半個檔", async () => {
    const { store, files, disk } = fake({ shortWrite: true });
    await store.save("p1", [["a1", video("a.MOV", 300)]]);
    expect(files.size).toBe(0);
    expect(disk.size).toBe(0);
    expect(store.status("p1").failures[0]?.reason).toMatch(/存到一半就停了/);
  });

  it("瀏覽器存不了（私密瀏覽）：標成不支援，資料庫和檔案都不碰", async () => {
    const { store, files, copies } = fake({ available: false });
    await store.save("p1", [["a1", video("a.MOV")]]);
    expect(store.status("p1").unsupported).toBe(true);
    expect(copies).toEqual([]);
    expect(files.size).toBe(0);
    expect(await store.restore("p1", new Set())).toEqual([]);
    expect(await store.cleanup()).toEqual({ removed: 0 });
  });

  it("背景執行緒寫不了（太舊的瀏覽器）：之後的都不試，標成不支援", async () => {
    const { store, copies } = fake({ fail: () => new DOMException("no sync handle", "NotSupportedError") });
    await store.save("p1", [["a1", video("a.MOV")], ["a2", video("b.MOV")]]);
    expect(copies).toEqual(["a.MOV"]);
    expect(store.status("p1")).toMatchObject({ unsupported: true, pending: 0, failures: [] });
  });

  it("寫很久時會更新「還在寫」，但晚到的更新不會把完成蓋回寫入中", async () => {
    const { store, files } = fake({ msPerChunk: HEARTBEAT_MS, slowBeatMs: 20 });
    const progress: number[] = [];
    const unsubscribe = store.subscribe(() => {
      const active = store.status("p1").active;
      if (active) progress.push(active.copied);
    });
    await store.save("p1", [["a1", video("long.MOV", 1000)]]);
    unsubscribe();
    // 等晚到的「還在寫」都落地，再看最後的狀態。
    await pause(60);
    expect(files.get(mediaFileKey("long.MOV", 1000))?.status).toBe("done");
    expect(progress.at(-1)).toBe(1000);
  });

  it("刪掉副本時正好在寫：寫完不登記，檔案也刪掉；排在後面的取消", async () => {
    let open!: () => void;
    const { store, links, disk, files, copies } = fake({ gate: new Promise<void>((resolve) => (open = resolve)) });
    const saving = store.save("p1", [["a1", video("a.MOV")], ["a2", video("b.MOV")]]);
    await pause(5);
    await store.forget("p1");
    open();
    await saving;
    expect(copies).toEqual(["a.MOV"]);
    expect(links.size).toBe(0);
    expect(disk.size).toBe(0);
    expect(files.size).toBe(0);
  });

  it("刪掉別的專案時，排隊中要用的同一支影片不刪（不必重寫一次）", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const first = fake();
    await first.store.save("p2", [["b1", video("X.MOV", 500)]]);
    // 同一組假資料、但之後的寫入要等 gate：Y 卡在寫，X 在排隊。
    const { store, copies, disk } = { ...first, store: createMediaStore({ ...first.deps, disk: { ...first.deps.disk, copy: async (file, key, onProgress) => {
      await gate;
      return first.deps.disk.copy(file, key, onProgress);
    } } }) };
    const saving = store.save("p1", [["a1", video("Y.MOV", 300)], ["a2", video("X.MOV", 500)]]);
    await pause(5);
    await store.forget("p2");
    open();
    await saving;
    expect(copies).toEqual(["X.MOV", "Y.MOV"]);
    expect(disk.has(mediaFileKey("X.MOV", 500))).toBe(true);
  });

  it("專案已經不在（建好前就被移除）：寫完不登記，檔案刪掉", async () => {
    const { store, links, disk } = fake();
    await store.save("gone", [["a1", video("a.MOV")]]);
    expect(links.size).toBe(0);
    expect(disk.size).toBe(0);
  });

  it("同一個素材改選了別支影片：舊的副本沒人用就刪", async () => {
    const { store, disk, links } = fake();
    await store.save("p1", [["a1", video("old.MOV", 200)]]);
    await store.save("p1", [["a1", video("new.MOV", 300)]]);
    expect([...disk.keys()]).toEqual([mediaFileKey("new.MOV", 300)]);
    expect(links.get(linkId("p1", "a1"))?.fileKey).toBe(mediaFileKey("new.MOV", 300));
  });

  it("另一個分頁正在寫同一支：不重寫，直接登記；寫完之前讀不回來", async () => {
    const { store, files, copies, deps } = fake();
    const key = mediaFileKey("a.MOV", 1000);
    files.set(key, { fileKey: key, name: "a.MOV", type: "video/mp4", size: 1000, status: "copying", updatedAt: deps.now() });
    await store.save("p1", [["a1", video("a.MOV")]]);
    expect(copies).toEqual([]);
    expect(await store.restore("p1", new Set())).toEqual([]);
  });
});

describe("讀回副本", () => {
  it("檔案被瀏覽器清掉（或大小不對）：略過，紀錄一起刪，下次不再找", async () => {
    const { store, disk, files, links } = fake();
    await store.save("p1", [["a1", video("a.MOV", 300)], ["a2", video("b.MOV", 400)]]);
    disk.delete(mediaFileKey("a.MOV", 300));
    disk.set(mediaFileKey("b.MOV", 400), new Uint8Array(10));
    expect(await store.restore("p1", new Set())).toEqual([]);
    expect(links.size).toBe(0);
    expect(files.size).toBe(0);
    expect(store.status("p1").restoring).toBe(false);
  });
});

describe("開 App 時收拾", () => {
  it("刪掉：寫到一半的舊檔、沒人用的舊副本、專案已刪的紀錄、資料庫沒記到的檔；留下：剛開始寫的、還有專案在用的", async () => {
    const { store, deps, files, links, disk, projects, advance } = fake();
    await store.save("p1", [["a1", video("kept.MOV", 100)]]);
    await store.save("p2", [["b1", video("orphan-project.MOV", 100)]]);
    projects.delete("p2");
    const now = deps.now();
    const record = (fileKey: string, status: StoredFile["status"], updatedAt: number): StoredFile => ({ fileKey, name: fileKey, type: "", size: 10, status, updatedAt });
    files.set("stale", record("stale", "copying", now - STALE_MS - 1));
    files.set("fresh", record("fresh", "copying", now));
    files.set("unused", record("unused", "done", now - STALE_MS - 1));
    for (const key of ["stale", "fresh", "unused", "junk"]) disk.set(key, new Uint8Array(10));
    links.set("dangling", { id: "dangling", sessionKey: "p1", assetId: "zz", fileKey: "missing", info });
    advance(STALE_MS + 1);
    files.get("fresh")!.updatedAt = deps.now();

    const { removed } = await store.cleanup();
    expect(removed).toBe(4);
    expect([...disk.keys()].sort()).toEqual([mediaFileKey("kept.MOV", 100), "fresh"].sort());
    expect([...files.keys()].sort()).toEqual([mediaFileKey("kept.MOV", 100), "fresh"].sort());
    expect([...links.keys()]).toEqual([linkId("p1", "a1")]);
  });
});

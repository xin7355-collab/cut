import { describe, expect, it } from "vitest";
import type { MediaInfo } from "./library";
import {
  HEARTBEAT_MS, PARTIAL_KEEP_MS, SPACE_MARGIN, STALE_MS, createMediaStore, linkId, mediaFileKey, resumeSamples, type MediaStoreDeps, type StoredFile, type StoredLink,
} from "./mediaStore";

const info: MediaInfo = {
  kind: "video", duration: 3, startTime: 0, width: 1920, height: 1080, videoCodec: "avc1", videoDecodable: true, audioCodec: "mp4a", audioDecodable: true,
};

const video = (name: string, bytes = 1000) => ({ file: new File([new Uint8Array(bytes).fill(7)], name, { type: "video/mp4" }), info });
/** 每個位元組都不太一樣的內容：接著寫時接錯位置、拼錯內容都看得出來。 */
const pattern = (bytes: number, seed = 0) => Uint8Array.from({ length: bytes }, (_, index) => (index * 31 + seed) % 251);
const patterned = (name: string, bytes = 1000) => ({ file: new File([pattern(bytes)], name, { type: "video/mp4" }), info });

interface FakeOptions {
  available?: boolean;
  quota?: number;
  /** 寫這支時出錯（寫了一塊、還沒確定寫進去之前）。 */
  fail?: (name: string) => Error | null;
  /** 確定寫到 bytes 之後被打斷（讀不到原檔、空間滿了）。 */
  interrupt?: (name: string, bytes: number) => Error | null;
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
  /** 每次寫入實際從哪裡開始（0＝從頭）。 */
  const starts: number[] = [];
  /** 拿著寫入鎖的 fileKey：測試自己加的代表「別的分頁正在寫」。 */
  const locks = new Set<string>();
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
      copy: async (file, fileKey, start, onProgress) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        copies.push(file.name);
        try {
          await options.gate;
          const bytes = new Uint8Array(await file.arrayBuffer());
          const existing = disk.get(fileKey) ?? new Uint8Array(0);
          // 和真的背景執行緒一樣：檔案比 start 短就從頭寫；接著寫時保留原本的前段（不偷偷換成原檔的內容）。
          let at = start > 0 && start <= existing.length ? start : 0;
          starts.push(at);
          disk.set(fileKey, existing.slice(0, at));
          while (at < bytes.length) {
            clock += options.msPerChunk ?? 0;
            const next = Math.min(at + CHUNK, bytes.length);
            const stored = new Uint8Array(next);
            stored.set(disk.get(fileKey)!.subarray(0, at));
            stored.set(bytes.subarray(at, next), at);
            disk.set(fileKey, stored);
            const failure = options.fail?.(file.name);
            if (failure) throw failure;
            at = next;
            onProgress(at, at);
            const interruption = options.interrupt?.(file.name, at);
            if (interruption) throw interruption;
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
    lock: async (fileKey, task) => {
      if (locks.has(fileKey)) return false;
      locks.add(fileKey);
      try {
        await task();
      } finally {
        locks.delete(fileKey);
      }
      return true;
    },
    locked: async (fileKey) => locks.has(fileKey),
    estimate: async () => (options.quota === undefined ? null : { usage: [...disk.values()].reduce((sum, bytes) => sum + bytes.length, 0), quota: options.quota }),
    projectExists: async (sessionKey) => projects.has(sessionKey),
    now: () => clock,
  };
  return { store: createMediaStore(deps), deps, files, links, disk, projects, copies, starts, locks, advance: (ms: number) => (clock += ms), maxActive: () => maxActive };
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

  it("還沒確定寫好任何一段就失敗（手機空間滿了）：刪掉沒寫完的檔、說明原因；後面排隊的照樣存", async () => {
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
    const { store, copies, disk } = { ...first, store: createMediaStore({ ...first.deps, disk: { ...first.deps.disk, copy: async (file, key, start, onProgress) => {
      await gate;
      return first.deps.disk.copy(file, key, start, onProgress);
    } } }) };
    const saving = store.save("p1", [["a1", video("Y.MOV", 300)], ["a2", video("X.MOV", 500)]]);
    await pause(5);
    await store.forget("p2");
    open();
    await saving;
    expect(copies).toEqual(["X.MOV", "Y.MOV"]);
    expect(disk.has(mediaFileKey("X.MOV", 500))).toBe(true);
  });

  it("專案已經不在（建好前就被移除）：不寫、不登記", async () => {
    const { store, links, disk, copies } = fake();
    await store.save("gone", [["a1", video("a.MOV")]]);
    expect(copies).toEqual([]);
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

  it("另一個分頁正在寫同一支（拿著寫入鎖，就算紀錄很久沒更新）：不重寫，直接登記；寫完之前讀不回來，也不算存到一半", async () => {
    const { store, files, links, copies, deps, locks } = fake();
    const key = mediaFileKey("a.MOV", 1000);
    // 切到背景的分頁暫停中：「還在寫」很久沒更新，但鎖還在它手上。
    files.set(key, { fileKey: key, name: "a.MOV", type: "video/mp4", size: 1000, status: "copying", copied: 300, updatedAt: deps.now() - STALE_MS * 10 });
    locks.add(key);
    await store.save("p1", [["a1", video("a.MOV")]]);
    expect(copies).toEqual([]);
    expect(links.get(linkId("p1", "a1"))?.fileKey).toBe(key);
    expect(await store.restore("p1", new Set())).toEqual([]);
    expect(store.status("p1")).toMatchObject({ partials: [], failures: [] });
    expect(await store.cleanup()).toEqual({ removed: 0 });
    expect(files.has(key)).toBe(true);
  });
});

describe("存到一半被打斷：重選同一支接著存", () => {
  const bytesOf = async (media: { file: File }) => [...new Uint8Array(await media.file.arrayBuffer())];
  const partialRecord = (name: string, size: number, copied: number, status: StoredFile["status"], updatedAt: number): StoredFile =>
    ({ fileKey: mediaFileKey(name, size), name, type: "video/mp4", size, status, copied, updatedAt });
  const linkTo = (fileKey: string, sessionKey = "p1", assetId = "a1"): StoredLink => ({ id: linkId(sessionKey, assetId), sessionKey, assetId, fileKey, info });

  it("讀不到原檔而中斷：確定寫好的部分留著、列成存到一半（不算失敗）；重選同一支從中斷處接著寫，存好的內容和原檔一樣", async () => {
    const source = patterned("trip.MOV", 1000);
    const { store, files, links, disk, starts } = fake({ interrupt: (name, at) => (name === "trip.MOV" && at === 500 ? new DOMException("gone", "NotReadableError") : null) });
    await store.save("p1", [["a1", source]]);
    const key = mediaFileKey("trip.MOV", 1000);
    expect(files.get(key)).toMatchObject({ status: "partial", copied: 500 });
    expect(links.get(linkId("p1", "a1"))?.fileKey).toBe(key);
    expect(store.status("p1").failures).toEqual([]);
    expect(store.status("p1").partials).toEqual([{ name: "trip.MOV", copied: 500, total: 1000, reason: "讀不到這支影片（手機可能清掉了暫存）" }]);
    // 佔用的空間算進已寫好的部分；寫完之前讀不回來。
    expect((await store.usage()).bySession.get("p1")).toBe(500);
    expect(await store.restore("p1", new Set())).toEqual([]);
    expect(store.status("p1").partials[0]?.reason).toBe("讀不到這支影片（手機可能清掉了暫存）");

    const resumedFrom: number[] = [];
    const unsubscribe = store.subscribe(() => {
      const active = store.status("p1").active;
      if (active) resumedFrom.push(active.resumedFrom);
    });
    await store.save("p1", [["a1", source]]);
    unsubscribe();
    expect(starts).toEqual([0, 500]);
    expect(new Set(resumedFrom)).toEqual(new Set([500]));
    expect(store.status("p1")).toMatchObject({ partials: [], failures: [], pending: 0 });
    expect(files.get(key)).toMatchObject({ status: "done", copied: 1000 });
    expect([...disk.get(key)!]).toEqual(await bytesOf(source));
    expect(await store.restore("p1", new Set())).toHaveLength(1);
  });

  it("網頁被關掉（紀錄停在寫入中、沒人拿著寫入鎖）：打開專案就列出存到一半；只從確定寫好的地方接著寫（之後多寫的不算）", async () => {
    const source = patterned("IMG_9.MOV", 1000);
    const bytes = await bytesOf(source);
    const { store, files, links, disk, starts, deps } = fake();
    const record = partialRecord("IMG_9.MOV", 1000, 300, "copying", deps.now());
    files.set(record.fileKey, record);
    disk.set(record.fileKey, Uint8Array.from(bytes.slice(0, 420)));
    links.set(linkId("p1", "a1"), linkTo(record.fileKey));
    expect(await store.restore("p1", new Set())).toEqual([]);
    expect(store.status("p1").partials).toEqual([{ name: "IMG_9.MOV", copied: 300, total: 1000 }]);
    await store.save("p1", [["a1", source]]);
    expect(starts).toEqual([300]);
    expect([...disk.get(record.fileKey)!]).toEqual(bytes);
    expect(files.get(record.fileKey)?.status).toBe("done");
    expect(store.status("p1").partials).toEqual([]);
  });

  it("存到一半的內容和這次選的不一樣（同名同大小的別支影片，只差一個位元組也算）：從頭重寫，不拼成半新半舊", async () => {
    const source = patterned("same.MOV", 1000);
    const bytes = await bytesOf(source);
    for (const stored of [new Uint8Array(600).fill(9), Uint8Array.from(bytes.slice(0, 600).map((value, index) => (index === 300 ? value ^ 1 : value)))]) {
      const { store, files, links, disk, starts, deps } = fake();
      const record = partialRecord("same.MOV", 1000, 600, "partial", deps.now());
      files.set(record.fileKey, record);
      disk.set(record.fileKey, stored);
      links.set(linkId("p1", "a1"), linkTo(record.fileKey));
      await store.save("p1", [["a1", source]]);
      expect(starts).toEqual([0]);
      expect([...disk.get(record.fileKey)!]).toEqual(bytes);
    }
  });

  it("上次寫的檔被瀏覽器清掉，或比紀錄短：從頭寫", async () => {
    const source = patterned("gone.MOV", 1000);
    for (const stored of [null, Uint8Array.from((await bytesOf(source)).slice(0, 200))]) {
      const { store, files, disk, starts, deps } = fake();
      const record = partialRecord("gone.MOV", 1000, 600, "partial", deps.now());
      files.set(record.fileKey, record);
      if (stored) disk.set(record.fileKey, stored);
      await store.save("p1", [["a1", source]]);
      expect(starts).toEqual([0]);
      expect(files.get(record.fileKey)?.status).toBe("done");
    }
  });

  it("手機空間滿了而中斷：寫好的部分留著；網站空間只夠剩下的量時照樣接著寫（從頭寫就不夠）", async () => {
    const source = patterned("big.MOV", 1000);
    const key = mediaFileKey("big.MOV", 1000);
    const first = fake({ interrupt: (_name, at) => (at === 900 ? new DOMException("full", "QuotaExceededError") : null) });
    await first.store.save("p1", [["a1", source]]);
    expect(first.store.status("p1").partials).toEqual([{ name: "big.MOV", copied: 900, total: 1000, reason: "手機空間不夠，先清出一些空間" }]);

    // 清出一點空間後重選：剩下的 100 B＋保留給輸出影片的量剛好夠（從頭寫要 1000 B 就不夠）。
    const second = fake({ quota: SPACE_MARGIN + 1000 });
    second.files.set(key, first.files.get(key)!);
    second.disk.set(key, first.disk.get(key)!);
    second.links.set(linkId("p1", "a1"), first.links.get(linkId("p1", "a1"))!);
    await second.store.save("p1", [["a1", source]]);
    expect(second.starts).toEqual([900]);
    expect(second.files.get(key)?.status).toBe("done");
    expect([...second.disk.get(key)!]).toEqual(await bytesOf(source));
  });

  it("網站空間連剩下的都不夠：不寫，存到一半的留著並說清楚還要多少", async () => {
    const source = patterned("big.MOV", 1000);
    const bytes = await bytesOf(source);
    const { store, files, links, disk, starts, deps } = fake({ quota: SPACE_MARGIN + 950 });
    const record = partialRecord("big.MOV", 1000, 900, "partial", deps.now());
    files.set(record.fileKey, record);
    disk.set(record.fileKey, Uint8Array.from(bytes.slice(0, 900)));
    await store.save("p1", [["a1", source]]);
    expect(starts).toEqual([]);
    expect(files.get(record.fileKey)).toMatchObject({ status: "partial", copied: 900 });
    expect(links.get(linkId("p1", "a1"))?.fileKey).toBe(record.fileKey);
    expect(store.status("p1").failures).toEqual([]);
    expect(store.status("p1").partials).toEqual([
      { name: "big.MOV", copied: 900, total: 1000, reason: "手機的網站空間不夠（還能用約 256 MB；這支還要 100 B，另外要留 256 MB 給輸出影片）" },
    ]);
  });

  it("寫到一半時使用者刪掉這個專案的副本：寫好的部分不留、也不報失敗", async () => {
    let interrupted!: () => void;
    const reached = new Promise<void>((resolve) => (interrupted = resolve));
    let forget!: Promise<void>;
    const { store, files, links, disk } = fake({
      interrupt: (_name, at) => {
        if (at !== 500) return null;
        interrupted();
        return new DOMException("gone", "NotReadableError");
      },
    });
    const saving = store.save("p1", [["a1", patterned("drop.MOV", 1000)]]);
    await reached;
    forget = store.forget("p1");
    await Promise.all([saving, forget]);
    expect(files.size).toBe(0);
    expect(links.size).toBe(0);
    expect(disk.size).toBe(0);
    expect(store.status("p1")).toMatchObject({ partials: [], failures: [] });
  });

  it("比對的範圍：開頭、斷點前、中間平均抽樣；小檔整段比；排好順序不重疊", () => {
    expect(resumeSamples(0)).toEqual([]);
    expect(resumeSamples(600)).toEqual([[0, 600]]);
    const big = 100 * 1024 * 1024;
    const ranges = resumeSamples(big);
    expect(ranges[0]).toEqual([0, 1024 * 1024]);
    expect(ranges.at(-1)).toEqual([big - 1024 * 1024, big]);
    expect(ranges).toHaveLength(10);
    for (let index = 1; index < ranges.length; index += 1) expect(ranges[index]![0]).toBeGreaterThan(ranges[index - 1]![1]);
    expect(ranges.reduce((sum, [from, to]) => sum + to - from, 0)).toBe(2 * 1024 * 1024 + 8 * 64 * 1024);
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

  it("寫到一半的：專案還在用就留著等重選（7 天內）；放太久、沒人用、還沒確定寫好任何一段的刪掉（連結一起刪）；別的分頁拿著寫入鎖的不動", async () => {
    const { store, deps, files, links, disk, locks, advance } = fake();
    const now = deps.now();
    const record = (fileKey: string, status: StoredFile["status"], copied: number, updatedAt: number): StoredFile =>
      ({ fileKey, name: fileKey, type: "", size: 100, status, copied, updatedAt });
    files.set("half", record("half", "partial", 50, now));
    // 網頁被關掉：紀錄停在寫入中，但確定寫好了一半。
    files.set("killed", record("killed", "copying", 50, now));
    files.set("ancient", record("ancient", "partial", 50, now - PARTIAL_KEEP_MS));
    files.set("nobody", record("nobody", "partial", 50, now));
    files.set("nothing", record("nothing", "copying", 0, now));
    // 別的分頁正在寫（切到背景暫停中），還沒連到專案。
    files.set("writing", record("writing", "copying", 50, now));
    for (const key of files.keys()) disk.set(key, new Uint8Array(50));
    for (const key of ["half", "killed", "ancient", "nothing"]) links.set(linkId("p1", key), { id: linkId("p1", key), sessionKey: "p1", assetId: key, fileKey: key, info });
    locks.add("writing");
    advance(STALE_MS + 1);

    const { removed } = await store.cleanup();
    expect(removed).toBe(3);
    expect([...disk.keys()].sort()).toEqual(["half", "killed", "writing"]);
    expect([...links.keys()].sort()).toEqual([linkId("p1", "half"), linkId("p1", "killed")].sort());
    // 留下的寫到一半的也算佔用空間（已寫好的部分）。
    expect((await store.usage()).total).toBe(150);
  });
});

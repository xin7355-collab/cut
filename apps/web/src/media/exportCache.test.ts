import { describe, expect, it } from "vitest";
import type { StorageLike } from "../lib/pickGuard";
import { clearExportCache, hasLastExport, lastExport, rememberExport } from "./exportCache";
import type { FinishedVersion } from "./exportVersions";

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value), removeItem: (key) => void data.delete(key) };
}

const NOW = 1_800_000_000_000;
const size = { width: 1080, height: 1920 };

function made(name: string, bytes: number, changes: Partial<FinishedVersion["result"]> = {}): FinishedVersion {
  return {
    version: { id: name, name: "9:16 直式", format: null, size },
    result: { file: new File([new Uint8Array(bytes)], `${name}.mp4`, { type: "video/mp4" }), size, duration: 12.5, audioCodec: "aac", storage: "disk", notes: ["少了背景音樂。"], ...changes },
  };
}

/** 手機暫存空間裡的檔案：名字 → 大小。 */
const disk = (files: Readonly<Record<string, number>>) => async (name: string) => {
  if (files[name] === undefined) throw new DOMException("沒有這個檔案", "NotFoundError");
  return new File([new Uint8Array(files[name])], name);
};

describe("做好的影片，網頁關掉後拿得回來", () => {
  it("每做好一支記一筆：檔名、尺寸、長度、說明都還在，內容是暫存空間裡的那個檔", async () => {
    const store = memory();
    rememberExport(made("旅行-9x16", 300), 0, NOW, store);
    rememberExport(made("旅行-1x1", 200, { audioCodec: null, notes: [] }), 1, NOW + 5_000, store);
    const last = (await lastExport(store, disk({ "cut-export.mp4": 300, "cut-export-2.mp4": 200 })))!;
    expect(last.at).toBe(NOW + 5_000);
    expect(last.finished.map(({ version, result }) => [version.name, result.file.name, result.file.type, result.file.size, result.size, result.duration, result.audioCodec, result.notes, result.storage])).toEqual([
      ["9:16 直式", "旅行-9x16.mp4", "video/mp4", 300, size, 12.5, "aac", ["少了背景音樂。"], "disk"],
      ["9:16 直式", "旅行-1x1.mp4", "video/mp4", 200, size, 12.5, null, [], "disk"],
    ]);
  });

  it("同一個暫存檔重做一次：只記最新的", async () => {
    const store = memory();
    rememberExport(made("第一次", 300), 0, NOW, store);
    rememberExport(made("第二次", 250), 0, NOW, store);
    expect((await lastExport(store, disk({ "cut-export.mp4": 250 })))!.finished.map(({ result }) => result.file.name)).toEqual(["第二次.mp4"]);
  });

  it("手機清掉了、大小不一樣（寫到一半的新檔）：不能拿給使用者存", async () => {
    const store = memory();
    rememberExport(made("清掉的", 300), 0, NOW, store);
    rememberExport(made("還在的", 200), 1, NOW, store);
    expect((await lastExport(store, disk({ "cut-export-2.mp4": 200 })))!.finished.map(({ result }) => result.file.name)).toEqual(["還在的.mp4"]);
    expect(await lastExport(store, disk({ "cut-export.mp4": 100 }))).toBeNull();
  });

  it("放在記憶體裡的（舊版 iOS）不記：網頁關掉就真的沒了，不能說還在", async () => {
    const store = memory();
    rememberExport(made("記憶體", 300, { storage: "memory" }), 0, NOW, store);
    expect(hasLastExport(store)).toBe(false);
    expect(await lastExport(store, disk({ "cut-export.mp4": 300 }))).toBeNull();
  });

  it("清掉之後就沒有了；紀錄壞掉、不能寫的時候不會跟著壞", async () => {
    const store = memory();
    rememberExport(made("旅行", 300), 0, NOW, store);
    expect(hasLastExport(store)).toBe(true);
    await clearExportCache(store);
    expect(hasLastExport(store)).toBe(false);
    for (const broken of ["不是 JSON", "3", "[]", '{"at":1}']) {
      store.data.set("cut.lastExport", broken);
      expect(await lastExport(store, disk({})), broken).toBeNull();
    }
    const full: StorageLike = { ...memory(), setItem: () => { throw new DOMException("滿了", "QuotaExceededError"); } };
    expect(() => rememberExport(made("旅行", 300), 0, NOW, full)).not.toThrow();
    expect(() => rememberExport(made("旅行", 300), 0, NOW, null)).not.toThrow();
  });
});

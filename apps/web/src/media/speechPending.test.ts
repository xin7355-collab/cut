import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS, PENDING_KEY, loadPending, loadSettings, parsePending, parseSettings, savePending, saveSettings, type PendingRun, type StorageLike,
} from "./speechPending";

function memoryStorage(options: { broken?: boolean } = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  const guard = () => {
    if (options.broken) throw new DOMException("denied", "SecurityError");
  };
  return {
    data,
    getItem: (key) => (guard(), data.get(key) ?? null),
    setItem: (key, value) => (guard(), data.set(key, value), undefined),
    removeItem: (key) => (guard(), data.delete(key), undefined),
  };
}

const run: PendingRun = {
  v: 2, version: "0.4.0+abc", model: "base", choice: "auto", device: "webgpu", stage: "load", hidden: false,
  startedAt: 1000, updatedAt: 2000, file: { index: 7, count: 7 }, left: false, applied: false,
};

describe("中斷紀錄", () => {
  it("存進去讀出來一樣；清掉就沒有", () => {
    const storage = memoryStorage();
    savePending(run, storage);
    expect(loadPending(storage)).toEqual(run);
    savePending(null, storage);
    expect(storage.data.has(PENDING_KEY)).toBe(false);
    expect(loadPending(storage)).toBeNull();
  });

  it("0.3.x 的舊紀錄（一句話）認得出階段與運算方式", () => {
    const legacy = (stage: string) => parsePending(JSON.stringify({ model: "small", device: "auto", stage, at: 5 }));
    expect(legacy("下載模型（WebGPU（顯示晶片））")).toMatchObject({ model: "small", choice: "auto", device: "webgpu", stage: "load", hidden: false, version: "0.3.x" });
    expect(legacy("辨識中（CPU）")).toMatchObject({ device: "wasm", stage: "recognize" });
    expect(legacy("讀取聲音")).toMatchObject({ device: null, stage: "audio" });
    expect(legacy("準備顯示晶片（WebGPU（顯示晶片））")).toMatchObject({ stage: "warmup" });
  });

  it("壞掉或看不懂的紀錄當作沒有，不讓字幕分頁打不開", () => {
    for (const raw of ["{", "null", "42", JSON.stringify({ v: 2, model: "huge" }), JSON.stringify({ ...run, stage: "flying" }), JSON.stringify({ model: "base" })]) {
      expect(parsePending(raw)).toBeNull();
    }
  });

  it("瀏覽器不讓用 localStorage（私密瀏覽等）：讀不到、寫不進去都不丟錯", () => {
    const storage = memoryStorage({ broken: true });
    expect(() => savePending(run, storage)).not.toThrow();
    expect(loadPending(storage)).toBeNull();
    expect(() => saveSettings(DEFAULT_SETTINGS, storage)).not.toThrow();
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
  });
});

describe("上次的設定", () => {
  it("記住模型、語言、運算方式；不認得的值用預設", () => {
    const storage = memoryStorage();
    saveSettings({ model: "tiny", language: "en", device: "wasm" }, storage);
    expect(loadSettings(storage)).toEqual({ model: "tiny", language: "en", device: "wasm" });
    expect(parseSettings(JSON.stringify({ model: "xl", language: "fr", device: "gpu" }))).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("not json")).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
  });
});

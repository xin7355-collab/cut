import { describe, expect, it } from "vitest";
import { clearPick, emptyPickMessage, interruptedPickMessage, markPick, takeInterruptedPick, type StorageLike } from "./pickGuard";

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

const NOW = 1_800_000_000_000;

describe("選檔被打斷的記號", () => {
  it("選到一半重開：打開 App 時拿得到，而且只提醒一次", () => {
    const storage = memory();
    markPick(storage, { what: "影片", phase: "picking", at: NOW - 5_000 });
    expect(takeInterruptedPick(storage, NOW)).toEqual({ what: "影片", phase: "picking", at: NOW - 5_000 });
    expect(takeInterruptedPick(storage, NOW)).toBeNull();
  });

  it("收到檔案讀完或取消後清掉：重新整理不會誤報", () => {
    const storage = memory();
    markPick(storage, { what: "照片", phase: "reading", at: NOW });
    clearPick(storage);
    expect(takeInterruptedPick(storage, NOW + 1)).toBeNull();
  });

  it("超過 30 分鐘、時間在未來、格式不對的都不算（並清掉）", () => {
    const cases: string[] = [
      JSON.stringify({ what: "影片", phase: "picking", at: NOW - 31 * 60 * 1000 }),
      JSON.stringify({ what: "影片", phase: "picking", at: NOW + 60_000 }),
      JSON.stringify({ what: "影片", phase: "done", at: NOW }),
      JSON.stringify({ what: "", phase: "picking", at: NOW }),
      JSON.stringify({ what: "很".repeat(21), phase: "picking", at: NOW }),
      JSON.stringify({ what: "影片", phase: "picking", at: "昨天" }),
      JSON.stringify(null),
      "不是 JSON",
    ];
    for (const raw of cases) {
      const storage = memory();
      storage.setItem("cut.picking", raw);
      expect(takeInterruptedPick(storage, NOW), raw).toBeNull();
      expect(storage.data.size, raw).toBe(0);
    }
  });

  it("瀏覽器存不了（私密瀏覽、被停用）時不丟錯", () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    expect(() => markPick(broken, { what: "影片", phase: "picking", at: NOW })).not.toThrow();
    expect(() => clearPick(broken)).not.toThrow();
    expect(takeInterruptedPick(broken, NOW)).toBeNull();
    expect(takeInterruptedPick(null, NOW)).toBeNull();
  });

  it("訊息說得出發生什麼事、可以怎麼做", () => {
    const picking = interruptedPickMessage({ what: "影片", phase: "picking", at: NOW });
    expect(picking).toContain("網頁被重新載入");
    expect(picking).toContain("請再選一次");
    expect(picking).toContain("如果你有選");
    const reading = interruptedPickMessage({ what: "專案檔", phase: "reading", at: NOW });
    expect(reading).toContain("讀取選的專案檔");
    expect(reading).toContain("請再選一次");
    expect(emptyPickMessage("照片")).toContain("手機沒有把選的照片交給網頁");
  });
});

import { describe, expect, it } from "vitest";
import type { StorageLike } from "./pickGuard";
import { crashMessage, crashReport, StepTracker, takeCrashedSteps, type StepRecord } from "./stepGuard";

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
const GB = 1024 * 1024 * 1024;

function setup() {
  const storage = memory();
  const clock = { now: NOW };
  const tracker = new StepTracker({ storage, now: () => clock.now, version: "9.9.9" });
  return { storage, clock, tracker };
}

function record(overrides: Partial<StepRecord> = {}): StepRecord {
  return { kind: "preview", bytes: 1.5 * GB, what: "影片", detail: "", at: NOW - 30_000, seen: NOW - 2_000, busy: NOW - 3_000, version: "0.11.4", ...overrides };
}

describe("網頁被關掉時在做什麼", () => {
  it("做到一半被關掉：下次打開拿得到那一件，而且只說一次", () => {
    const { storage, clock, tracker } = setup();
    tracker.start("copy", 2 * GB);
    clock.now += 4_000;
    tracker.heartbeat();
    const crashed = takeCrashedSteps(storage, clock.now + 10_000);
    expect(crashed).toEqual([{ kind: "copy", bytes: 2 * GB, what: "影片", detail: "", at: NOW, seen: NOW + 4_000, busy: NOW + 4_000, version: "9.9.9" }]);
    expect(takeCrashedSteps(storage, clock.now + 10_000)).toEqual([]);
  });

  it("做完就拿掉：之後重新整理不會誤報；同時好幾件時只拿掉做完的那件", () => {
    const { storage, tracker } = setup();
    const copy = tracker.start("copy", GB);
    const exporting = tracker.start("export", 0);
    copy.end();
    copy.end();
    expect(takeCrashedSteps(storage, NOW).map((step) => step.kind)).toEqual(["export"]);
    exporting.end();
    expect(storage.data.size).toBe(0);
  });

  it("正在做哪幾種事：時間軸的縮圖靠它決定要不要讓路", () => {
    const { tracker } = setup();
    expect(tracker.kinds()).toEqual([]);
    const preview = tracker.start("preview", GB, { idles: true });
    const exporting = tracker.start("export", 0);
    expect(tracker.kinds()).toEqual(["preview", "export"]);
    exporting.end();
    expect(tracker.kinds()).toEqual(["preview"]);
    preview.end();
    expect(tracker.kinds()).toEqual([]);
  });

  it("切到背景、離開網頁時先拿掉，回到畫面再記回去（自己關 App、換新版、系統收掉背景網頁都不算跳掉）", () => {
    const { storage, tracker } = setup();
    tracker.start("export", 0);
    tracker.setVisible(false);
    expect(storage.data.size).toBe(0);
    tracker.heartbeat();
    expect(storage.data.size).toBe(0);
    tracker.setVisible(true);
    expect(takeCrashedSteps(storage, NOW).map((step) => step.kind)).toEqual(["export"]);
  });

  it("預覽停著很久沒動才被關掉的不算；最近有讀、有播的才算", () => {
    const { storage, clock, tracker } = setup();
    const preview = tracker.start("preview", GB, { idles: true, what: "影片" });
    clock.now += 60_000;
    tracker.heartbeat();
    expect(takeCrashedSteps(storage, clock.now)).toEqual([]);

    tracker.heartbeat();
    clock.now += 1_000;
    preview.touch();
    clock.now += 4_000;
    tracker.heartbeat();
    const crashed = takeCrashedSteps(storage, clock.now + 3_000);
    expect(crashed).toHaveLength(1);
    expect(crashed[0]!.seen - crashed[0]!.busy).toBe(4_000);
  });

  it("細節每次寫入時才算（拿得到最新數字），太長的截掉，算細節出錯時不影響紀錄", () => {
    const { storage, tracker } = setup();
    let reads = 0;
    tracker.start("preview", GB, { idles: true, detail: () => `讀 ${reads} 次` });
    reads = 7;
    tracker.heartbeat();
    expect(takeCrashedSteps(storage, NOW)[0]!.detail).toBe("讀 7 次");

    tracker.start("silence", 0, { detail: () => "很".repeat(500) });
    tracker.start("export", 0, {
      detail: () => {
        throw new Error("壞掉");
      },
    });
    const crashed = takeCrashedSteps(storage, NOW);
    expect(crashed.find((step) => step.kind === "silence")!.detail).toHaveLength(300);
    expect(crashed.find((step) => step.kind === "export")!.detail).toBe("");
  });

  it("最多記 8 件：一直開新的也不會無限變大", () => {
    const { storage, tracker } = setup();
    for (let index = 0; index < 20; index += 1) tracker.start("copy", index + 1);
    const crashed = takeCrashedSteps(storage, NOW);
    expect(crashed).toHaveLength(8);
    expect(crashed.at(-1)!.bytes).toBe(20);
  });

  it("太舊、時間在未來、格式不對的都不算（並清掉）", () => {
    const cases: unknown[] = [
      [record({ seen: NOW - 7 * 60 * 60 * 1000, busy: NOW - 7 * 60 * 60 * 1000, at: NOW - 8 * 60 * 60 * 1000 })],
      [record({ seen: NOW + 5 * 60_000, busy: NOW + 5 * 60_000 })],
      [record({ kind: "upload" as StepRecord["kind"] })],
      [record({ bytes: -1 })],
      [record({ bytes: Number.NaN })],
      [record({ what: "" })],
      [record({ what: "很長很長的名字" })],
      [record({ detail: "很".repeat(301) })],
      [record({ at: NOW, seen: NOW - 1_000 })],
      [record({ busy: NOW, seen: NOW - 1_000 })],
      [record({ version: 3 as unknown as string })],
      { kind: "preview" },
      null,
      "不是 JSON",
    ];
    for (const value of cases) {
      const storage = memory();
      storage.setItem("cut.steps", typeof value === "string" ? value : JSON.stringify(value));
      expect(takeCrashedSteps(storage, NOW), JSON.stringify(value)).toEqual([]);
      expect(storage.data.size).toBe(0);
    }
    const storage = memory();
    storage.setItem("cut.steps", JSON.stringify([record(), { kind: "壞的" }]));
    expect(takeCrashedSteps(storage, NOW)).toEqual([record()]);
  });

  it("瀏覽器存不了（私密瀏覽、空間滿、被停用）時不丟錯，工作照做", () => {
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
    const tracker = new StepTracker({ storage: broken, now: () => NOW, version: "1" });
    const step = tracker.start("export", 0);
    tracker.heartbeat();
    tracker.setVisible(false);
    step.end();
    expect(takeCrashedSteps(broken, NOW)).toEqual([]);
    expect(takeCrashedSteps(null, NOW)).toEqual([]);
    const none = new StepTracker({ storage: null, now: () => NOW, version: "1" });
    none.start("copy", 1).end();
  });
});

describe("被關掉之後給使用者看的話", () => {
  const NOTHING_KEPT = { previewHeld: false, exportKept: false };
  const HELD = { previewHeld: true, exportKept: false };

  it("存影片時被關掉：影片還在就說怎麼拿回來；不在了（舊版 iOS 放在記憶體）不能說還在", () => {
    const share = record({ kind: "share", bytes: 800 * 1024 * 1024 });
    expect(crashMessage([record(), share], { previewHeld: true, exportKept: true })).toBe(
      "上次把 800 MB 的影片交給分享選單、預覽 1.5 GB 的影片的時候，網頁沒有正常結束（多半是 iPhone 記憶體不夠，被系統關掉了）。做好的影片還在：打開專案，到「匯出」就能再存一次。先關掉其他 App；還是不行，改用 720p 重新輸出（檔案比較小）。",
    );
    expect(crashMessage([share], NOTHING_KEPT)).not.toContain("還在");
    // 一次做好幾支，做到第三支才被關掉：前兩支還在。
    expect(crashMessage([record({ kind: "export", bytes: 0 })], { previewHeld: false, exportKept: true })).toContain("做好的影片還在");
  });

  it("照最可能的原因給建議，列出當時在做的每一件（同樣的只列一次）", () => {
    expect(crashMessage([record({ kind: "copy", bytes: 2 * GB }), record({ kind: "export", bytes: 0 })], NOTHING_KEPT)).toBe(
      "上次輸出影片、存 2.0 GB 的影片副本的時候，網頁沒有正常結束（多半是 iPhone 記憶體不夠，被系統關掉了）。先關掉其他 App 再輸出一次；還是不行，畫質改用 720p。影片副本沒存完：重新選同一支影片，會從中斷的地方接著存。",
    );
    expect(crashMessage([record(), record({ kind: "copy" })], HELD)).toBe(
      "上次預覽 1.5 GB 的影片、存 1.5 GB 的影片副本的時候，網頁沒有正常結束（多半是 iPhone 記憶體不夠，被系統關掉了）。這次先不預覽這麼大的影片（剪輯、加字幕、輸出照常）；想再試，按預覽畫面的「再試一次預覽」。影片副本沒存完：重新選同一支影片，會從中斷的地方接著存。",
    );
    expect(crashMessage([record({ kind: "copy", bytes: 300 * 1024 * 1024 })], NOTHING_KEPT)).toContain("存 300 MB 的影片副本的時候");
    expect(crashMessage([record({ kind: "copy" })], NOTHING_KEPT)).toContain("重新選同一支影片，會從中斷的地方接著存。");
    expect(crashMessage([record(), record()], HELD)).toBe(
      "上次預覽 1.5 GB 的影片的時候，網頁沒有正常結束（多半是 iPhone 記憶體不夠，被系統關掉了）。這次先不預覽這麼大的影片（剪輯、加字幕、輸出照常）；想再試，按預覽畫面的「再試一次預覽」。",
    );
    expect(crashMessage([record({ what: "聲音", bytes: 40 * 1024 * 1024 })], NOTHING_KEPT)).toContain("預覽 40 MB 的聲音的時候");
    expect(crashMessage([record({ kind: "silence", bytes: 0 })], NOTHING_KEPT)).toContain("上次分析聲音的時候");
    expect(crashMessage([record({ kind: "silence", bytes: 0 })], NOTHING_KEPT)).toContain("先關掉其他 App 再試一次。");
    expect(crashMessage([record({ kind: "preview" }), record({ kind: "vision", bytes: 0 })], NOTHING_KEPT)).toContain("看畫面找人");
    const strip = crashMessage([record({ kind: "strip" })], NOTHING_KEPT);
    expect(strip).toContain("上次畫時間軸的縮圖的時候");
    expect(strip).toContain("這次時間軸先不畫縮圖");
    expect(strip).toContain("再試一次");
    // 大影片正在預覽，也可能是它：兩樣都先停，兩樣都要講。
    const both = crashMessage([record({ kind: "strip" }), record()], HELD);
    expect(both).toContain("這次先不預覽這麼大的影片");
    expect(both).toContain("時間軸也先不畫縮圖");
  });

  it("診斷資訊有版本、瀏覽器、每一件的時間與細節，不含檔名", () => {
    const report = crashReport(
      [record({ detail: "影片網址；讀 3 次、共 24 MB" }), record({ kind: "export", bytes: 0, detail: "" })],
      { version: "0.11.5", userAgent: "Mozilla/5.0 (iPhone)" },
    );
    expect(report).toBe([
      "掌鏡 網頁沒有正常結束的紀錄（當時版本 0.11.4；現在 0.11.5）",
      "瀏覽器：Mozilla/5.0 (iPhone)",
      "・輸出影片：做了 28 秒，最後動作離最後紀錄 1 秒",
      "・預覽 1.5 GB 的影片：做了 28 秒，最後動作離最後紀錄 1 秒；影片網址；讀 3 次、共 24 MB",
      `最後紀錄：${new Date(NOW - 2_000).toISOString()}`,
    ].join("\n"));
  });
});

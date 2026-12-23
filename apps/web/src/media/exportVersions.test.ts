import { describe, expect, it } from "vitest";
import type { RenderResult } from "./exportFile";
import { exportVersions, OWN_VERSION, renderVersions, type VersionsOptions, type VersionTask } from "./exportVersions";
import type { Sighting } from "./follow";
import type { LinkedMedia } from "./library";
import { edit, measure, movie, viewOf } from "./testing";

const doc = movie([4, 6], { width: 1920, height: 1080 });
const all = exportVersions({ width: 1920, height: 1080 });
const pick = (...ids: string[]) => ids.map((id) => all.find((version) => version.id === id)!);
const media: ReadonlyMap<string, LinkedMedia> = new Map([["asset-1", { info: {} } as LinkedMedia], ["asset-2", { info: {} } as LinkedMedia]]);
const person: Sighting[] = [0, 1, 2].map((time) => ({ time, found: [{ kind: "person", score: 0.9, left: 0.7, right: 0.9, top: 0.2, bottom: 0.9 }] }));

/** 假的輸出：記下每一支要做什麼。fail：做到這個比例時丟出錯誤。 */
function run(more: Partial<VersionsOptions> = {}, { bytes = 1000, storage = "disk", fail = {} }: { bytes?: number; storage?: RenderResult["storage"]; fail?: Record<string, () => Error> } = {}) {
  const tasks: VersionTask[] = [];
  const looked: string[][] = [];
  const order: number[] = [];
  const options: VersionsOptions = {
    doc, view: viewOf(doc), media, measure, placing: "fill", versions: pick(OWN_VERSION, "9:16", "1:1"), signal: new AbortController().signal,
    onVersion: (index) => order.push(index),
    findPeople: async (clips) => {
      looked.push(clips.map(({ id }) => id));
      return new Map(clips.map(({ id }) => [id, person]));
    },
    render: async (task) => {
      tasks.push(task);
      const error = fail[task.version.id]?.();
      if (error) throw error;
      const file = { name: `影片${task.suffix}.mp4`, size: bytes } as File;
      return { file, size: { width: task.plan.width, height: task.plan.height }, duration: task.plan.duration, audioCodec: "aac", storage, notes: ["聲音的說明"] };
    },
    ...more,
  };
  return { tasks, looked, order, outcome: renderVersions(options) };
}

describe("可以輸出哪幾種比例", () => {
  it("第一個是專案現在的，其他種不重複", () => {
    expect(all.map(({ id, name }) => [id, name])).toEqual([
      ["own", "16:9 橫式"], ["9:16", "9:16 直式"], ["1:1", "1:1 正方形"], ["4:5", "4:5 直式貼文"], ["4:3", "4:3 傳統橫式"],
    ]);
    // 電腦版的專案可能是別的尺寸：五種都可以另外做。
    expect(exportVersions({ width: 1440, height: 2560 }).map(({ name }) => name)).toEqual(["1440×2560", "16:9 橫式", "9:16 直式", "1:1 正方形", "4:5 直式貼文", "4:3 傳統橫式"]);
  });
});

describe("一支一支輸出", () => {
  it("照順序做，檔名各自加上比例、暫存檔各用各的；專案原本的比例照原樣", async () => {
    const { tasks, order, looked, outcome } = run();
    const { finished, failed, cancelled } = await outcome;
    expect([order, failed, cancelled, looked]).toEqual([[0, 1, 2], [], false, []]);
    expect(finished.map(({ version, result }) => [version.name, result.file.name, result.size])).toEqual([
      ["16:9 橫式", "影片-16x9.mp4", { width: 1920, height: 1080 }],
      ["9:16 直式", "影片-9x16.mp4", { width: 1080, height: 1920 }],
      ["1:1 正方形", "影片-1x1.mp4", { width: 1080, height: 1080 }],
    ]);
    expect(tasks.map(({ batch }) => batch.slot)).toEqual([0, 1, 2]);
    expect(tasks[0]!.plan.video.map(({ transform }) => transform?.scale ?? 1)).toEqual([1, 1]);
    expect(new Set(tasks.map(({ batch }) => batch.loudness)).size, "響度量一次就好：每一支共用").toBe(1);
  });

  it("只做一支：檔名不加比例；專案是特別的尺寸時用寬高當名字", async () => {
    expect((await run({ versions: pick("9:16") }).outcome).finished[0]!.result.file.name).toBe("影片.mp4");
    const odd = edit(doc, { type: "set_project_resolution", width: 1440, height: 2560 });
    const { outcome } = run({ doc: odd, view: viewOf(odd), versions: exportVersions({ width: 1440, height: 2560 }).slice(0, 2) });
    expect((await outcome).finished.map(({ result }) => result.file.name)).toEqual(["影片-1440x2560.mp4", "影片-16x9.mp4"]);
  });

  it("中間一支失敗：其他的照樣做完，說得出是哪一支", async () => {
    const { outcome, order } = run({}, { fail: { "9:16": () => new Error("空間不夠") } });
    const { finished, failed } = await outcome;
    expect([order, finished.map(({ version }) => version.id), failed.map(({ version, message }) => [version.id, message])]).toEqual([[0, 1, 2], ["own", "1:1"], [["9:16", "空間不夠"]]]);
  });

  it("做到一半取消：做好的留著，後面的不做，也不算失敗；做好的當下就先通知（網頁可能下一刻就被關掉）", async () => {
    const controller = new AbortController();
    const told: string[] = [];
    const { outcome, order } = run({ signal: controller.signal, onFinished: ({ version, result }, slot) => told.push(`${slot} ${version.id} ${result.file.name}`) }, {
      fail: {
        "9:16": () => {
          expect(told).toEqual(["0 own 影片-16x9.mp4"]);
          controller.abort();
          return new DOMException("已取消輸出", "AbortError");
        },
      },
    });
    expect(await outcome).toMatchObject({ cancelled: true, failed: [], finished: [{ version: { id: "own" } }] });
    expect(order).toEqual([0, 1]);
  });

  it("只能放記憶體的手機：告訴下一支前面已經佔了多少", async () => {
    const memory = run({}, { bytes: 700, storage: "memory" });
    await memory.outcome;
    expect(memory.tasks.map(({ batch }) => batch.held)).toEqual([0, 700, 1400]);
    const disk = run({}, { bytes: 700 });
    await disk.outcome;
    expect(disk.tasks.map(({ batch }) => batch.held)).toEqual([0, 0, 0]);
  });
});

describe("對著人", () => {
  it("只找一次，每一種比例共用；專案原本的比例不改", async () => {
    const { tasks, looked, outcome } = run({ placing: "follow" });
    expect((await outcome).finished).toHaveLength(3);
    expect(looked).toEqual([["clip-1", "clip-2"]]);
    expect(tasks.map(({ plan }) => plan.video.filter(({ follow }) => follow).length)).toEqual([0, 2, 2]);
  });

  it("找人的程式載不起來：照樣做出來，畫面對著中間，並且講清楚", async () => {
    const { tasks, outcome } = run({ placing: "follow", findPeople: async () => Promise.reject(new Error("下載不了找人的程式。")) });
    const { finished, failed } = await outcome;
    expect(failed).toEqual([]);
    expect(tasks[1]!.plan.video.every(({ follow }) => !follow)).toBe(true);
    expect(finished.map(({ result }) => result.notes)).toEqual([["聲音的說明"], ["下載不了找人的程式。這一支的畫面先對著中間。", "聲音的說明"], ["下載不了找人的程式。這一支的畫面先對著中間。", "聲音的說明"]]);
  });

  it("找人找到一半取消：算取消，不是失敗", async () => {
    const controller = new AbortController();
    const { outcome } = run({
      placing: "follow", signal: controller.signal, versions: pick("9:16", "1:1"),
      findPeople: async () => {
        controller.abort();
        return Promise.reject(controller.signal.reason);
      },
    });
    expect(await outcome).toEqual({ finished: [], failed: [], cancelled: true });
  });
});

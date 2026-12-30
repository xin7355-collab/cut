import type { EditCommand } from "@cut/editor-core";
import { NARRATION_ROLE, type JsonObject } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { Draft } from "./draft";
import { mainEnd } from "./plan";
import { problemsOf, repair, type Fix, type Inspected, type Problem } from "./preflight";
import type { HeardSound } from "./soundCheck";
import { edit, footage, measure, movie, portrait, soundCommands, titleCommand, viewOf, type Seen } from "./testing";

const caption = (id: string, start: number, duration: number): EditCommand => ({ type: "add_caption", caption: { id, text: "字幕", start, duration } });
const mainClips = (doc: JsonObject) => viewOf(doc).tracks.find(({ id }) => id === "video-main")!.clips;
/** 看過的結果：沒給的片段是平平的、清楚的畫面。 */
const inspected = (doc: JsonObject, seen: Seen = {}, heard: HeardSound | null = null): Inspected => ({
  clips: mainClips(doc),
  findings: { footage: new Map(mainClips(doc).map((clip) => [clip.id, seen[clip.assetId] ?? footage(60, (time) => time % 3 < 1)])), photos: new Map(), portraits: [] },
  heard,
});
const find = (doc: JsonObject, seen: Inspected | null = null) => problemsOf(viewOf(doc), doc, measure, "level", seen);
const fixes = (problems: readonly Problem[]) => problems.flatMap(({ fix, sure }) => (fix && sure && fix.how !== "go" ? [fix] : []));
const repaired = (doc: JsonObject, list: readonly Fix[]) => {
  const draft = new Draft(doc);
  repair(draft, list);
  return draft;
};
const layout = (doc: JsonObject) => mainClips(doc).map(({ id, start, end }) => [id, Number(start.toFixed(2)), Number(end.toFixed(2))]);

describe("輸出前先檢查", () => {
  it("好好的影片什麼都不說；空的專案也不說", () => {
    const doc = edit(movie([4, -3, 6]), caption("a", 1, 2), titleCommand("t", 0, 3, { y: 0.2 }));
    expect(find(doc)).toEqual([]);
    expect(find(doc, inspected(doc))).toEqual([]);
    expect(find(movie([]))).toEqual([]);
  });

  it("整支的排前面，其他照時間排", () => {
    const base = edit(movie([-3, -4, -9]), { type: "delete_clip", clipId: "clip-2" }, titleCommand("t", 0, 2, { y: 0.01 }));
    const doc = edit(base, { type: "set_clip_volume", clipId: "clip-1", volume: 0 });
    expect(find(doc).map(({ id }) => id)).toEqual(["no-sound", "covered", "gap-3.000", "still-clip-3"]);
  });

  it("全黑的剪掉；有人在講話的先問；上面有字卡的是故意的", () => {
    const doc = movie([10, 6]);
    const dark: Seen = { "asset-1": footage(60, (time) => time % 3 < 1, (time) => time >= 6 && time < 9) };
    const [problem, ...others] = find(doc, inspected(doc, dark));
    expect(others).toEqual([]);
    expect(problem).toMatchObject({ title: "0:06.0 起有 3.0 秒幾乎全黑", sure: true, fix: { how: "cut", label: "剪掉" } });
    const spoken = edit(doc, caption("a", 6.5, 2));
    expect(find(spoken, inspected(spoken, dark))).toMatchObject([{ sure: false }]);
    const chapter = edit(doc, titleCommand("chapter", 6.2, 2.6));
    expect(find(chapter, inspected(chapter, dark))).toEqual([]);
  });

  it("幾乎一樣的兩段：說哪兩段，不自動剪", () => {
    const doc = movie([-4, 5, -4]);
    const [first, , last] = mainClips(doc);
    const seen: Inspected = { ...inspected(doc), findings: { footage: new Map(), photos: new Map(), portraits: [portrait(first!, {}), portrait(last!, {})] } };
    expect(find(doc, seen)).toMatchObject([{ title: "第 3 段和第 1 段幾乎一樣", at: 9, sure: false, fix: { how: "cut", label: "剪掉第 3 段" } }]);
  });

  it("固定鏡頭什麼都沒動：聽起來有人在講話就不列", () => {
    const doc = movie([15]);
    const still: Seen = { "asset-1": footage(60) };
    expect(find(doc, inspected(doc, still)).map(({ id }) => id)).toEqual(["quiet-clip-1"]);
    const talk: HeardSound = { front: new Float64Array(150).fill(0.01), music: new Float64Array(150), voice: new Float32Array(150).fill(0.9), unheard: [] };
    expect(find(doc, inspected(doc, still, talk))).toEqual([]);
  });
});

describe("全部修好", () => {
  it("好幾個一起修：先動不改時間的，再補空的、剪掉，最後收片尾", () => {
    const base = edit(movie([10, 4, -9, 8]), { type: "delete_clip", clipId: "clip-2" });
    const doc = edit(base, ...soundCommands(base, "song", 0, 36, { role: "background-music" }), titleCommand("t", 0, 2, { y: 0.01 }), caption("a", 24, 2));
    const dark: Seen = { "asset-1": footage(60, (time) => time % 3 < 1, (time) => time >= 6 && time < 9) };
    const problems = find(doc, inspected(doc, dark));
    expect(problems.map(({ id }) => id)).toEqual(["covered", expect.stringMatching(/^dark-clip-1/), "gap-10.000", "still-clip-3", "tail"]);
    const draft = repaired(doc, fixes(problems));
    expect(mainEnd(draft.view)).toBeCloseTo(10 - 3 + 9 + 8, 1);
    expect(draft.view.duration).toBeCloseTo(mainEnd(draft.view), 2);
    expect(find(draft.doc, inspected(draft.doc))).toEqual([]);
    // 字幕跟著它的畫面走（原本在最後一段的第 1 秒）。
    const last = mainClips(draft.doc).at(-1)!;
    expect(draft.view.captions[0]!.start - last.start).toBeCloseTo(24 - 23, 1);
  });

  it("只補空的：音樂變得比影片長，一起收好；本來就長的留給「收在片尾」那一項", () => {
    const base = edit(movie([4, 3, 5]), { type: "delete_clip", clipId: "clip-2" });
    const even = edit(base, ...soundCommands(base, "song", 0, 12, { role: "background-music" }));
    const draft = repaired(even, [{ how: "close", label: "往前補", at: 4 }]);
    expect(layout(draft.doc)).toEqual([["clip-1", 0, 4], ["clip-3", 4, 9]]);
    expect(draft.view.duration).toBe(9);
    const longer = edit(base, ...soundCommands(base, "song", 0, 20, { role: "background-music" }));
    expect(repaired(longer, [{ how: "close", label: "往前補", at: 4 }]).view.duration).toBeGreaterThan(9);
  });

  it("兩個空的一起補：後面的先補，位置不會算錯", () => {
    const doc = edit(movie([2, 1, 3, 1, 4]), { type: "delete_clip", clipId: "clip-2" }, { type: "delete_clip", clipId: "clip-4" });
    const list = fixes(find(doc));
    expect(list).toHaveLength(2);
    expect(layout(repaired(doc, list).doc)).toEqual([["clip-1", 0, 2], ["clip-3", 2, 5], ["clip-5", 5, 9]]);
    const wide = edit(movie([2, 6, 3, 1, 4]), { type: "delete_clip", clipId: "clip-2" }, { type: "delete_clip", clipId: "clip-4" });
    expect(layout(repaired(wide, fixes(find(wide))).doc)).toEqual([["clip-1", 0, 2], ["clip-3", 2, 5], ["clip-5", 5, 9]]);
  });

  it("旁白講到影片外面，剪短之後還是等它講完", () => {
    const base = movie([10]);
    const doc = edit(base, ...soundCommands(base, "voice", 6, 4, { role: NARRATION_ROLE }));
    const part = { clipId: "clip-1", from: 0, to: 3 };
    const { view } = repaired(doc, [{ how: "cut", label: "剪掉", part }]);
    const voice = view.tracks.flatMap(({ clips }) => clips).find(({ id }) => id === "voice")!;
    expect(voice.duration).toBeCloseTo(4, 2);
    expect(mainEnd(view)).toBeGreaterThanOrEqual(voice.end - 0.02);
    expect(view.duration).toBeCloseTo(mainEnd(view), 2);
  });

  it("全部都是黑的：不能剪到一點都不剩", () => {
    const doc = movie([6]);
    expect(() => repaired(doc, [{ how: "cut", label: "剪掉", part: { clipId: "clip-1", from: 0, to: 6 } }])).toThrow(/至少留一段/);
  });
});

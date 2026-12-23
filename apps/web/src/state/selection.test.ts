import { describe, expect, it } from "vitest";
import { edit, movie, titleCommand, viewOf } from "../media/testing";
import { isSelected, playheadToShow, selectionExists } from "./selection";

describe("選取", () => {
  it("片段和字卡的 id 就算一樣也分得開；刪掉、復原掉之後就不存在", () => {
    const view = viewOf(edit(movie(), titleCommand("clip-1", 0, 2)));
    expect(isSelected({ kind: "clip", id: "clip-1" }, "graphic", "clip-1")).toBe(false);
    expect(isSelected(null, "clip", "clip-1")).toBe(false);
    expect([selectionExists(view, { kind: "clip", id: "clip-1" }), selectionExists(view, { kind: "graphic", id: "clip-1" })]).toEqual([true, true]);
    expect(selectionExists(viewOf(movie()), { kind: "graphic", id: "clip-1" })).toBe(false);
  });

  it("播放頭：看得到就不動，在外面（含剛好在結尾）就移到開頭", () => {
    const span = { start: 2, duration: 3 };
    expect([1, 2, 4.9, 5, 9].map((time) => playheadToShow(span, time))).toEqual([2, 2, 4.9, 2, 2]);
  });
});

import { describe, expect, it } from "vitest";
import type { JsonObject } from "@cut/project-adapter";
import { createHistory, HISTORY_LIMIT, pushHistory, redo, redoLabel, undo, undoLabel } from "./history";

const doc = (n: number): JsonObject => ({ n });

describe("history", () => {
  it("復原／重做：標籤跟著動作走，新動作清掉重做", () => {
    let history = createHistory(doc(0));
    history = pushHistory(history, doc(1), "分割片段");
    history = pushHistory(history, doc(2), "修改字幕");
    expect(undoLabel(history)).toBe("修改字幕");
    history = undo(history);
    expect(history.present).toEqual(doc(1));
    expect(redoLabel(history)).toBe("修改字幕");
    history = redo(history);
    expect(history.present).toEqual(doc(2));
    history = undo(undo(history));
    expect(history.present).toEqual(doc(0));
    expect(undo(history)).toBe(history);
    history = pushHistory(history, doc(9), "刪除片段");
    expect(history.future).toEqual([]);
    expect(redo(history)).toBe(history);
  });

  it(`最多保留 ${HISTORY_LIMIT} 步，最舊的先丟`, () => {
    let history = createHistory(doc(0));
    for (let n = 1; n <= HISTORY_LIMIT + 5; n += 1) history = pushHistory(history, doc(n), `step ${n}`);
    expect(history.past).toHaveLength(HISTORY_LIMIT);
    expect(history.past[0]!.doc).toEqual(doc(5));
  });
});

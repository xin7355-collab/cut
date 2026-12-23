import { describe, expect, it } from "vitest";
import { asObjects, graphicsOf, type JsonObject } from "@cut/project-adapter";
import { graphicShiftCommands } from "./cutShift";
import { edit, movie, titleCommand, viewOf } from "./testing";

/** 兩段 10 秒的影片，一共 20 秒。 */
const base = () => movie([10, 10]);
const spans = (doc: JsonObject) => graphicsOf(doc).map((graphic) => [graphic.id, Number(graphic.start.toFixed(3)), Number(graphic.duration.toFixed(3))]);
/** 剪完主畫面也會變短：測試裡只看字卡，所以直接套字卡的指令。 */
const shifted = (doc: JsonObject, removed: Array<{ start: number; end: number }>) => spans(edit(doc, ...graphicShiftCommands(viewOf(doc), removed)));

describe("graphicShiftCommands：自動剪之後字卡跟著內容往前移", () => {
  it("沒有剪掉東西就沒有指令；剪的地方都在後面、時間沒有對齊格線的字卡也不碰", () => {
    const doc = edit(base(), titleCommand("a", 1.01, 2));
    expect(graphicShiftCommands(viewOf(doc), [])).toEqual([]);
    expect(graphicShiftCommands(viewOf(doc), [{ start: 5, end: 6 }])).toEqual([]);
  });

  it("往前移的秒數 = 它前面被剪掉的總長；重疊的範圍不重複算；開頭被剪掉的從剪接點開始", () => {
    const doc = edit(base(), titleCommand("before", 1, 2), titleCommand("inside", 5.5, 2), titleCommand("after", 12, 3));
    const removed = [{ start: 8, end: 9 }, { start: 5, end: 6.5 }, { start: 6, end: 7 }];
    // 5～7 秒與 8～9 秒，一共 3 秒。
    expect(shifted(doc, removed)).toEqual([["before", 1, 2], ["inside", 5, 2], ["after", 9, 3]]);
  });

  it("會超出影片結尾的往前挪、比整支還長的縮短；原本就超出影片的不幫他縮", () => {
    const doc = edit(base(), titleCommand("thanks", 17, 3), titleCommand("long", 1, 19), titleCommand("over", 18, 5));
    // 剪掉最後 4 秒：剩 16 秒。
    expect(shifted(doc, [{ start: 16, end: 20 }])).toEqual([["thanks", 13, 3], ["long", 0, 16], ["over", 16, 5]]);
  });

  it("「整支都顯示」的不用管（剪輯核心自己會對齊）；電腦版的動畫字卡只改時間、不改長度", () => {
    const doc = edit(base(), titleCommand("mark", 0, 20, { own: { align: "right", whole: true } }), titleCommand("rich", 17, 3));
    const rich: JsonObject = { ...doc, motionGraphics: asObjects(doc.motionGraphics).map((graphic) => (graphic.id === "rich" ? { ...graphic, schema: "hao.motion-composition/v2" } : graphic)) };
    // 剪到只剩 2 秒，比字卡還短。
    expect(graphicShiftCommands(viewOf(rich), [{ start: 0, end: 18 }])).toEqual([{ type: "update_motion_graphic", graphicId: "rich", patch: { timelineStart: 0 } }]);
  });
});

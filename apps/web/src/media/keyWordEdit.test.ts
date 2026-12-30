import { describe, expect, it } from "vitest";
import type { EditCommand } from "@cut/editor-core";
import { clearCommand, markedCaptions, pickCommand } from "./keyWordEdit";
import { edit, movie, viewOf } from "./testing";

const say = (...texts: string[]) => texts.map((text, index): EditCommand => ({ type: "add_caption", caption: { id: `line-${index + 1}`, start: index, duration: 1, text } }));
const mark = (captionId: string, marks: string[] | null): EditCommand => ({ type: "set_caption_own", captionId, patch: { marks } });
const marksIn = (doc: ReturnType<typeof edit>) => viewOf(doc).captions.map(({ marks }) => marks);

describe("自動挑重點字", () => {
  it("一次全部挑好，算一筆；沒有重點的句子不動", () => {
    const doc = edit(movie([10]), ...say("大家好", "一球只要三十五塊", "先吃再說", "真的超級好吃"));
    const picked = pickCommand(viewOf(doc))!;
    expect(picked.captions.map(({ id }) => id)).toEqual(["line-2", "line-4"]);
    expect(picked.command).toMatchObject({ type: "batch", label: "自動挑重點字", commands: { length: 2 } });
    const next = edit(doc, picked.command);
    expect(marksIn(next)).toEqual([[], ["三十五塊"], [], ["超級好吃"]]);
    expect(markedCaptions(viewOf(next)).map(({ id }) => id)).toEqual(["line-2", "line-4"]);
    // 再按一次沒有東西可以挑。
    expect(pickCommand(viewOf(next))).toBeNull();
    expect(pickCommand(viewOf(movie([10])))).toBeNull();
  });

  it("自己點過的那一句不動；字改掉、對不到了的重新挑", () => {
    const doc = edit(movie([10]), ...say("一球只要三十五塊", "全台只有這裡免費"), mark("line-1", ["一球"]), mark("line-2", ["免運費"]));
    expect(markedCaptions(viewOf(doc)).map(({ id }) => id)).toEqual(["line-1"]);
    const next = edit(doc, pickCommand(viewOf(doc))!.command);
    expect(marksIn(next)).toEqual([["一球"], ["免費"]]);
  });

  it("全部拿掉：對不到字的也清乾淨，顏色、大小的設定留著；本來就沒有的不產生修改", () => {
    const plain = edit(movie([10]), ...say("一球只要三十五塊", "先吃再說"));
    const emphasis = { color: "#FF3B30", scale: 1.6 } as const;
    const doc = edit(plain, mark("line-1", ["三十五塊"]), mark("line-2", ["對不到"]), { type: "set_project_own", patch: { emphasis } });
    const command = clearCommand(viewOf(doc))!;
    expect(command).toMatchObject({ type: "batch", label: "拿掉重點字", commands: { length: 2 } });
    const next = edit(doc, command);
    expect([marksIn(next), viewOf(next).emphasis]).toEqual([[[], []], emphasis]);
    expect(clearCommand(viewOf(next))).toBeNull();
  });
});

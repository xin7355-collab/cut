import { describe, expect, it } from "vitest";
import { BACKGROUND_MUSIC_ROLE, NARRATION_ROLE, SOUND_EFFECT_ROLE, type JsonObject } from "@cut/project-adapter";
import type { EditCommand } from "@cut/editor-core";
import { lostCommands, removeParts, type ClipPart, type RemoveOptions } from "./removeParts";
import { edit, movie, soundCommands, titleCommand, viewOf } from "./testing";

const cut = (doc: JsonObject, parts: ClipPart[], options: RemoveOptions = {}) => {
  let next = 0;
  const removal = removeParts(viewOf(doc), parts, { newId: () => `new-${++next}`, ...options });
  return { removal, after: viewOf(edit(doc, ...removal.commands)) };
};
const main = (view: ReturnType<typeof viewOf>) => [...view.tracks[0]!.clips].sort((a, b) => a.start - b.start).map(({ assetId, start, sourceStart, duration }) => [assetId, start, sourceStart, duration]);

describe("剪掉主畫面的幾個地方", () => {
  it("整段、一段的中間、頭尾一次剪：後面往前補，時間不會算錯", () => {
    const { removal, after } = cut(movie([4, 5, 6]), [{ clipId: "clip-3", from: 0, to: 1 }, { clipId: "clip-1", from: 1, to: 2 }, { clipId: "clip-2", from: 0, to: 5 }]);
    expect(main(after)).toEqual([["asset-1", 0, 0, 1], ["asset-1", 1, 2, 2], ["asset-3", 3, 1, 5]]);
    expect(removal.seconds).toBeCloseTo(7, 6);
    expect(removal.nothingLeft).toBe(false);
  });

  it("重疊、接在一起的合成一處；沒有要剪的就沒有指令", () => {
    const { removal, after } = cut(movie([10]), [{ clipId: "clip-1", from: 2, to: 5 }, { clipId: "clip-1", from: 4, to: 6 }]);
    expect(main(after)).toEqual([["asset-1", 0, 0, 2], ["asset-1", 2, 6, 4]]);
    expect(removal.seconds).toBeCloseTo(4, 6);
    expect(cut(movie([10]), []).removal).toMatchObject({ commands: [], seconds: 0 });
  });

  it("全部剪掉就沒有影片了：不給指令，讓介面說明", () => {
    expect(cut(movie([4, 5]), [{ clipId: "clip-1", from: 0, to: 4 }, { clipId: "clip-2", from: 0, to: 5 }]).removal).toMatchObject({ commands: [], nothingLeft: true });
  });

  it("旁白：預設整段留著；說要一起剪才剪掉那幾秒講的", () => {
    const base = movie([4, 4]);
    const doc = edit(base, ...soundCommands(base, "voice", 0, 5, { track: "voices", role: NARRATION_ROLE }));
    const voices = (view: ReturnType<typeof viewOf>) => view.tracks.flatMap(({ clips }) => clips).filter(({ assetId }) => assetId === "asset-voice").reduce((sum, { duration }) => sum + duration, 0);
    const part = { clipId: "clip-1", from: 1, to: 3 };
    expect(voices(cut(doc, [part]).after)).toBeCloseTo(5, 6);
    expect(voices(cut(doc, [part], { cutVoices: true }).after)).toBeCloseTo(3, 6);
  });
});

describe("疊在剪掉的畫面上的東西", () => {
  it("大半在剪掉的地方的才拿掉；開頭的標題、片尾、背景音樂、旁白留著", () => {
    const base = movie([10, 10]);
    const extras: EditCommand[] = [
      ...soundCommands(base, "song", 0, 20, { role: BACKGROUND_MUSIC_ROLE }), ...soundCommands(base, "voice", 4, 3, { track: "voices", role: NARRATION_ROLE }), ...soundCommands(base, "ding", 5, 0.5, { track: "effects", role: SOUND_EFFECT_ROLE }),
      titleCommand("opening", 0, 3), titleCommand("sticker", 4, 2), titleCommand("mostly", 6.5, 3), titleCommand("ending", 17, 3),
    ];
    const doc = edit(base, ...extras);
    const lost = lostCommands(viewOf(doc), [{ start: 0, end: 7 }]);
    expect(lost).toEqual(expect.arrayContaining([{ type: "delete_clip", clipId: "ding" }, { type: "delete_motion_graphic", graphicId: "sticker" }]));
    expect(lost).toHaveLength(2);
  });
});

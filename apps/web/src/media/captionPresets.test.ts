import { applyEdit } from "@cut/editor-core";
import { asObjects, buildView, type JsonObject } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { CAPTION_PRESETS, karaokeCommand, karaokeWith, presetOf } from "./captionPresets";
import { edit, movie } from "./testing";

const captioned = (): JsonObject => edit(movie([4]), { type: "add_caption", caption: { id: "c1", text: "重點", start: 0, duration: 1 } });

describe("單句的現成樣式", () => {
  it("每一種都存得進專案，讀回來認得出是哪一種", () => {
    for (const { id, look } of CAPTION_PRESETS) {
      const next = edit(captioned(), { type: "set_caption_own", captionId: "c1", patch: { style: look } });
      expect(presetOf(buildView(next).captions[0]!.look), id).toBe(id);
    }
    expect(new Set(CAPTION_PRESETS.map((preset) => preset.id)).size).toBe(CAPTION_PRESETS.length);
  });

  it("沒設定是「和整部片一樣」；改過一個值就是「自己調的」，和欄位順序無關", () => {
    expect(presetOf(null)).toBe("same");
    expect(presetOf({ scale: 1.35, color: "#FFE14D" })).toBe("key");
    expect(presetOf({ scale: 1.4, color: "#FFE14D" })).toBe("custom");
    expect(presetOf({ color: "#FFE14D" })).toBe("custom");
  });
});

describe("逐字變色", () => {
  it("換做法時換成適合的預設顏色；自己選過的顏色留著", () => {
    const word = karaokeWith(null, "word")!;
    const box = karaokeWith(word, "box")!;
    expect([word.color, box.color]).toEqual(["#FFE14D", "#7C3AED"]);
    expect(karaokeWith(box, "fill")).toEqual({ mode: "fill", color: "#FFE14D" });
    expect(karaokeWith({ mode: "word", color: "#ff0000" }, "box")).toEqual({ mode: "box", color: "#ff0000" });
    expect(karaokeWith(box, "off")).toBeNull();
  });

  it("存進專案、關掉後和沒用過一模一樣", () => {
    const doc = captioned();
    const on = applyEdit(doc, karaokeCommand(karaokeWith(null, "fill"))).doc;
    expect(buildView(on).karaoke).toEqual({ mode: "fill", color: "#FFE14D" });
    const off = applyEdit(on, karaokeCommand(null)).doc;
    expect(off.cut).toBeUndefined();
    expect(asObjects(off.captions)).toEqual(asObjects(doc.captions));
  });
});

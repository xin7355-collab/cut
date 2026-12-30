import { describe, expect, it } from "vitest";
import { applyEdit, type EditCommand } from "@cut/editor-core";
import { buildView, createPhoneProject, DEFAULT_EMPHASIS, type JsonObject } from "@cut/project-adapter";
import { FILTER_PRESETS, filterOf, filterPatch } from "./color";
import { describeStyle, styleCommands, styleOf, type StylePart } from "./myStyle";

function phone(names: string[]): JsonObject {
  let next = 0;
  return createPhoneProject(names.map((name) => ({ name, duration: 4, width: 1080, height: 1920 })), { name: "測試", newId: () => `n${++next}` }).doc;
}
const main = (doc: JsonObject) => buildView(doc).tracks.find((track) => track.id === "video-main")!.clips;
const run = (doc: JsonObject, commands: EditCommand[]) => commands.reduce((current, command) => applyEdit(current, command).doc, doc);
const ALL: ReadonlySet<StylePart> = new Set(["caption", "color", "transition"]);
const warm = FILTER_PRESETS.find((preset) => preset.id === "warm")!;

/** 三段：兩段暖色、一段原色；一個接點有交叉溶解；字幕改過樣式。 */
function styled(): JsonObject {
  const doc = phone(["a.MOV", "b.MOV", "c.MOV"]);
  const [a, b, c] = main(doc);
  return run(doc, [
    { type: "set_clip_color", clipId: a!.id, patch: filterPatch(warm) },
    { type: "set_clip_color", clipId: c!.id, patch: filterPatch(warm) },
    { type: "set_clip_creative", clipId: a!.id, patch: { transitionOut: { presetId: "cut.dissolve", duration: 0.5 } } },
    { type: "set_clip_creative", clipId: b!.id, patch: { transitionIn: { presetId: "cut.dissolve", duration: 0.5 } } },
    { type: "set_caption_style", patch: { fontSize: 72, color: "#FFE066" } },
  ]);
}

describe("我的風格", () => {
  it("取得現在的樣子：用得最久的濾鏡、用得最多的轉場、字幕樣式", () => {
    const parts = styleOf(buildView(styled()));
    expect(filterOf(parts.color)).toBe("warm");
    expect(parts.transition).toEqual({ presetId: "cut.dissolve", duration: 0.5 });
    expect(parts.caption).toMatchObject({ fontSize: 72, color: "#FFE066" });
    expect(describeStyle(parts)).toBe(`字幕 72 級、濾鏡「${warm.label}」、轉場「交叉溶解」`);
  });

  it("沒有濾鏡、沒有轉場的影片：那兩項是空的，不會存成「原色」去蓋掉別人的濾鏡", () => {
    const parts = styleOf(buildView(phone(["a.MOV", "b.MOV"])));
    expect(parts.color).toBeNull();
    expect(parts.transition).toBeNull();
  });

  it("套到另一支影片：每一段、每個接點都套，一筆可以復原；沒勾的部分不動", () => {
    const parts = styleOf(buildView(styled()));
    const target = phone(["x.MOV", "y.MOV", "z.MOV"]);
    const all = styleCommands(buildView(target), "旅遊", parts, ALL);
    expect(all.skipped).toBe(0);
    expect(all.command).toMatchObject({ type: "batch", label: "套用風格：旅遊" });
    const next = buildView(applyEdit(target, all.command!).doc);
    const clips = next.tracks.find((track) => track.id === "video-main")!.clips;
    expect(clips.map((clip) => filterOf(clip.color))).toEqual(["warm", "warm", "warm"]);
    expect(clips.map((clip) => [clip.transitionIn?.presetId ?? null, clip.transitionOut?.presetId ?? null])).toEqual([[null, "cut.dissolve"], ["cut.dissolve", "cut.dissolve"], ["cut.dissolve", null]]);
    expect(next.captionStyle?.fontSize).toBe(72);

    // 翻譯那一行的大小也一起帶；逐字變色照存的時候：有開就開、沒開就關。
    expect(next.captionStyle).toEqual(buildView(styled()).captionStyle);
    const karaoke = { mode: "box", color: "#7C3AED" } as const;
    const lively = styleOf(buildView(applyEdit(styled(), { type: "set_project_own", patch: { karaoke } }).doc));
    expect(describeStyle(lively)).toContain("字幕 72 級（逐字變色）");
    const coloured = applyEdit(target, styleCommands(buildView(target), "旅遊", lively, ALL).command!).doc;
    expect(buildView(coloured).karaoke).toEqual(karaoke);
    expect(buildView(applyEdit(coloured, all.command!).doc).karaoke).toBeNull();
    // 0.15.0 以前存的風格沒有這一項：不動現在的設定。
    const { karaoke: _none, ...old } = parts;
    expect(buildView(applyEdit(coloured, styleCommands(buildView(coloured), "舊的", old, ALL).command!).doc).karaoke).toEqual(karaoke);

    // 重點字的顏色、大小也一起帶；哪些字是重點不帶。
    const emphasis = { color: "#FF3B30", scale: 1.6 } as const;
    const loud = styleOf(buildView(applyEdit(styled(), { type: "set_project_own", patch: { emphasis } }).doc));
    expect([loud.emphasis, parts.emphasis, describeStyle(loud)]).toEqual([emphasis, null, expect.stringContaining("字幕 72 級（重點字 160%）")]);
    const louder = applyEdit(target, styleCommands(buildView(target), "旅遊", loud, ALL).command!).doc;
    expect(buildView(louder).emphasis).toEqual(emphasis);
    expect(buildView(applyEdit(louder, all.command!).doc).emphasis).toEqual(DEFAULT_EMPHASIS);
    // 0.27.0 以前存的風格沒有這一項：不動現在的設定。
    const { emphasis: _unset, ...older } = parts;
    expect(buildView(applyEdit(louder, styleCommands(buildView(louder), "舊的", older, ALL).command!).doc).emphasis).toEqual(emphasis);

    const onlyColor = styleCommands(buildView(target), "旅遊", parts, new Set<StylePart>(["color"]));
    const colored = buildView(applyEdit(target, onlyColor.command!).doc);
    expect(colored.captionStyle?.fontSize).toBe(buildView(target).captionStyle?.fontSize);
    expect(colored.tracks.flatMap((track) => track.clips).every((clip) => !clip.transitionIn && !clip.transitionOut)).toBe(true);
    expect(styleCommands(buildView(target), "旅遊", parts, new Set()).command).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import type { EditCommand } from "@cut/editor-core";
import { newTimelineClip, type JsonObject } from "@cut/project-adapter";
import type { Sighting } from "./follow";
import { clipsToFollow, formatCommands, formatName, versionIn, type CanvasFormat, type FormatOptions } from "./formats";
import type { LinkedMedia } from "./library";
import { CANVAS_FORMATS } from "./placement";
import { edit, measure, movie, soundCommands, titleCommand, viewOf } from "./testing";

const WIDE = { width: 1920, height: 1080 };
const format = (id: string): CanvasFormat => CANVAS_FORMATS.find((item) => item.id === id)!;
const none: ReadonlyMap<string, LinkedMedia> = new Map();
const wide = (seconds: number[] = [4, 6]) => movie(seconds, WIDE);
const place = (clipId: string, patch: { x?: number; y?: number; scale?: number }): EditCommand => ({ type: "update_clip_transform", clipId, patch });
const version = (doc: JsonObject, id: string, more: Partial<FormatOptions> = {}) => versionIn(format(id), doc, { media: none, measure, placing: "fill", ...more });
const person = (x: number): Sighting[] => [0, 1, 2, 3].map((time) => ({ time, found: [{ kind: "person", score: 0.9, left: x - 0.1, right: x + 0.1, top: 0.2, bottom: 0.9 }] }));

describe("換畫面比例要改什麼", () => {
  it("主畫面、疊加的畫面、字卡、字幕的位置一起換", () => {
    const doc = edit(
      wide(), place("clip-2", { scale: 1.3, x: 100 }), titleCommand("title", 0, 3),
      { type: "add_track", track: { id: "logo-track", name: "疊加", kind: "video", locked: false, muted: false, clips: [] } },
      { type: "add_clip", clip: newTimelineClip({ id: "logo", assetId: "asset-1", trackId: "logo-track", timelineStart: 0, sourceStart: 0, duration: 2, volume: 0 }) as never },
      place("logo", { scale: 0.2, x: 700, y: -400 }),
    );
    const commands = formatCommands(viewOf(doc), none, format("9:16"), measure);
    expect(commands[0]).toEqual({ type: "set_project_resolution", width: 1080, height: 1920 });
    // 第一段完整顯示，換了還是完整顯示：不用改。第二段放大又移過：左右照新的寬度移。
    expect(commands.slice(1).map((command) => ("clipId" in command ? command.clipId : "graphicId" in command ? command.graphicId : command.type))).toEqual(["clip-2", "logo", "title", "set_caption_style"]);
    expect(commands[1]).toMatchObject({ patch: { scale: 1.3, x: 56.25, y: 0 } });
    // 指定填滿：每一段都改，放大過的比別段大。
    const [first, second] = [1, 2].map((index) => (formatCommands(viewOf(doc), none, format("9:16"), measure, "fill")[index] as { patch: { scale: number } }).patch.scale);
    expect(first).toBeCloseTo(3.1605, 4);
    expect(second).toBeCloseTo(3.1605 * 1.3, 3);
  });

  it("並排的照新的比例重新排、大小不變：只有自己移過的位置跟著換算；不找人", () => {
    const beside = (clipId: string, asset: string): EditCommand => ({ type: "set_clip_own", clipId, patch: { side: { at: 0, others: [{ asset, shift: 0 }] } } });
    const doc = edit(wide([-3, -3, -3]), beside("clip-1", "asset-2"), beside("clip-2", "asset-3"), place("clip-2", { scale: 0.8, x: 192, y: 108 }));
    for (const wanted of [undefined, "fill"] as const) {
      const commands = formatCommands(viewOf(doc), none, format("9:16"), measure, wanted).filter((command) => "clipId" in command && command.clipId !== "clip-3");
      expect(commands).toEqual([{ type: "update_clip_transform", clipId: "clip-2", patch: { x: 108, y: 192 } }]);
    }
    expect(clipsToFollow(viewOf(doc), none, [format("9:16")]).map(({ id }) => id)).toEqual(["clip-3"]);
  });

  it("字幕：沒調過的換成新比例的標準位置，調過的照比例；換成直的不會落在 App 的按鈕下面", () => {
    const marginAfter = (from: { width: number; height: number }, to: string, patch: { marginV?: number; alignment?: number } = {}) => {
      const doc = movie([4], from);
      const placed = Object.keys(patch).length ? edit(doc, { type: "set_caption_style", patch }) : doc;
      return viewOf(edit(placed, ...formatCommands(viewOf(placed), none, format(to), measure))).captionStyle!.marginV;
    };
    const tall = format("9:16");
    // 標準位置：直的離下緣兩成，橫的離一點點；Editkin 的預設 72 也算沒調過。
    expect(marginAfter(WIDE, "9:16", { marginV: 72 })).toBe(384);
    expect(marginAfter(tall, "16:9", { marginV: 384 })).toBe(76);
    expect(marginAfter(tall, "4:5", { marginV: 384 })).toBe(270);
    // 調過的：橫的 200／1080 換成直的 356／1920，還是會被蓋住，放到 384；400／1080 是 711，照比例。
    expect(marginAfter(WIDE, "9:16", { marginV: 200 })).toBe(384);
    expect(marginAfter(WIDE, "9:16", { marginV: 400 })).toBe(711);
    expect(marginAfter(tall, "16:9", { marginV: 960 })).toBe(540);
    // 放在上面的只要離開標題列；一樣高的橫式互換不用動。
    expect(marginAfter(WIDE, "9:16", { marginV: 20, alignment: 8 })).toBe(192);
    expect(marginAfter(WIDE, "4:3", { marginV: 72 })).toBe(72);
  });

  it("單句自己放的位置也跟著換；沒有自己放的不動", () => {
    const line = (id: string, start: number): EditCommand => ({ type: "add_caption", caption: { id, text: id, start, duration: 1 } });
    const look = (captionId: string, style: object): EditCommand => ({ type: "set_caption_own", captionId, patch: { style } });
    const doc = edit(movie([4], WIDE), line("上面", 0), line("紅字", 1), line("沒改", 2), look("上面", { alignment: 8, marginV: 60 }), look("紅字", { color: "#FF0000" }));
    const next = viewOf(edit(doc, ...formatCommands(viewOf(doc), none, format("9:16"), measure)));
    expect(next.captions.map((caption) => caption.look)).toEqual([{ alignment: 8, marginV: 192 }, { color: "#FF0000" }, null]);
  });

  it("名稱去掉括號裡的用途", () => {
    expect(CANVAS_FORMATS.map(formatName)).toEqual(["16:9 橫式", "9:16 直式", "1:1 正方形", "4:5 直式貼文", "4:3 傳統橫式"]);
  });
});

describe("做成別的比例", () => {
  it("專案完全不動；規劃是新的大小，聲音、長度、字幕一樣", () => {
    const doc = edit(wide(), ...soundCommands(wide(), "song", 0, 10, { role: "background-music" }), { type: "add_caption", caption: { id: "cap", text: "你好", start: 1, duration: 2 } });
    const before = JSON.stringify(doc);
    const { plan, notes } = version(doc, "9:16");
    expect(JSON.stringify(doc)).toBe(before);
    expect([plan.width, plan.height, plan.duration, plan.captions.length, plan.audio.length]).toEqual([1080, 1920, 10, 1, version(doc, "16:9").plan.audio.length]);
    expect(notes).toEqual([]);
  });

  it("裁掉中間：每一段都填滿，原本完整顯示的也是", () => {
    const { plan } = version(wide(), "9:16");
    expect(plan.video.map((segment) => segment.transform?.scale)).toEqual([3.1605, 3.1605]);
    expect(plan.backdrop).toBeNull();
  });

  it("整個畫面都留著：空的地方放模糊背景；自己選過背景顏色的照樣用自己的", () => {
    const { plan } = version(wide(), "9:16", { placing: "blur" });
    expect(plan.backdrop).toBe("blur");
    expect(plan.video.map((segment) => segment.transform?.scale ?? 1)).toEqual([1, 1]);
    const white = edit(wide(), { type: "set_project_own", patch: { backdrop: "#FFFFFF" } });
    expect(version(white, "9:16", { placing: "blur" }).plan.backdrop).toBe("#FFFFFF");
  });

  it("對著人：找到人的跟著走，沒看到人的對著中間並說幾段", () => {
    const sightings = new Map([["clip-1", person(0.8)], ["clip-2", [{ time: 0, found: [] }]]]);
    const { plan, notes } = version(wide(), "9:16", { placing: "follow", sightings });
    expect(plan.video.map((segment) => segment.follow?.[0]?.[1] ?? null)).toEqual([expect.closeTo(0.8, 2), null]);
    expect(plan.video.map((segment) => segment.transform?.scale)).toEqual([3.1605, 3.1605]);
    expect(notes).toEqual(["1 段沒看到人，畫面對著中間。"]);
    // 同樣看過的結果，拿去做不會裁掉東西的比例：不用跟，也不用講。
    expect(version(wide(), "16:9", { placing: "follow", sightings })).toMatchObject({ notes: [], plan: { width: 1920 } });
  });

  it("鎖住的片段照原樣放，並且說出來", () => {
    const locked = { ...wide(), tracks: (wide().tracks as JsonObject[]).map((track) => ({ ...track, locked: true })) };
    const { plan, notes } = version(locked, "9:16");
    expect(plan.video.map((segment) => segment.transform?.scale ?? 1)).toEqual([1, 1]);
    expect(notes).toEqual(["2 段鎖住了或有動畫，照原本的大小放，旁邊可能會空出來。"]);
  });
});

describe("哪幾段要找人", () => {
  const targets = (doc: JsonObject, ...ids: string[]) => clipsToFollow(viewOf(doc), none, ids.map(format)).map(({ id }) => id);

  it("換了比例真的會裁掉東西的才找；已經設過跟著人的不重找", () => {
    expect(targets(wide(), "9:16")).toEqual(["clip-1", "clip-2"]);
    expect(targets(wide(), "4:3", "1:1")).toEqual(["clip-1", "clip-2"]);
    expect(targets(wide())).toEqual([]);
    expect(targets(movie([4], { width: 1080, height: 1920 }), "9:16")).toEqual([]);
    const chosen = edit(wide(), { type: "set_clip_own", clipId: "clip-1", patch: { follow: { path: [[0, 0.3, 0.5]] } } });
    expect(targets(chosen, "9:16")).toEqual(["clip-2"]);
  });
});

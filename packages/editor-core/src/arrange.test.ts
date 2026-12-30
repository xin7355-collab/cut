import { describe, expect, it } from "vitest";
import {
  asObjects, buildView, createPhoneProject, newGraphic, newMediaAsset, newTimelineClip, validateEditable, type JsonObject,
} from "@cut/project-adapter";
import { applyEdit, EditError, OWN_COMMANDS, type AssetInput, type ClipInput, type EditCommand, type GraphicInput } from "./index";

const FPS = 30;
let ids = 0;
const edit = (doc: JsonObject, command: EditCommand): JsonObject => applyEdit(doc, command, { idFactory: (prefix) => `${prefix}-new-${++ids}` }).doc;

/** 三支影片接在主軌：a 是 0～4 秒、b 是 4～11 秒、c 是 11～13 秒。片段 id 是 clip-n2／n4／n6。 */
function project(): JsonObject {
  let next = 0;
  ids = 0;
  const media = [["a.MOV", 4], ["b.MOV", 7], ["c.MOV", 2]].map(([name, duration]) => ({ name: String(name), duration: Number(duration), width: 1080, height: 1920 }));
  return createPhoneProject(media, { name: "測試", newId: () => `n${++next}` }).doc;
}
const [A, B, C] = ["clip-n2", "clip-n4", "clip-n6"] as const;

const withCaptions = (doc: JsonObject, captions: Array<[string, number, number]>) =>
  captions.reduce((current, [text, start, end]) => edit(current, { type: "add_caption", caption: { id: `cap-${text}`, text, start, duration: end - start } }), doc);

/** 在聲音軌放一段（role 給了就是背景音樂）。 */
function withSound(doc: JsonObject, id: string, start: number, duration: number, role?: string, trackId = "audio-main"): JsonObject {
  const asset = newMediaAsset({ id: `asset-${id}`, name: `${id}.m4a`, kind: "audio", duration, width: null, height: null, ...(role ? { role } : {}) });
  const clip = newTimelineClip({ id, assetId: `asset-${id}`, trackId, timelineStart: start, sourceStart: 0, duration, volume: 1 });
  return edit(doc, { type: "batch", label: "聲音", commands: [{ type: "import_asset", asset: asset as unknown as AssetInput }, { type: "add_clip", clip: clip as ClipInput }] });
}

const transition = (doc: JsonObject, left: string, right: string, presetId: string, duration = 0.5): JsonObject => edit(doc, {
  type: "batch", label: "轉場", commands: [
    { type: "set_clip_creative", clipId: left, patch: { transitionOut: { presetId, duration } } },
    { type: "set_clip_creative", clipId: right, patch: { transitionIn: { presetId, duration } } },
  ],
});

const frames = (seconds: number) => Math.round(seconds * FPS);
const spans = (doc: JsonObject, track = 0) => buildView(doc).tracks[track]!.clips.map((clip) => [clip.id, frames(clip.start), frames(clip.end)]);
const audioTrack = (doc: JsonObject) => buildView(doc).tracks.findIndex((track) => track.id === "audio-main");
const captionFrames = (doc: JsonObject) => buildView(doc).captions.map((caption) => [caption.text, frames(caption.start), frames(caption.end)]);
const joints = (doc: JsonObject) => buildView(doc).tracks[0]!.clips.map((clip) => [clip.id, clip.transitionIn?.presetId ?? null, clip.transitionOut?.presetId ?? null]);
const errors = (doc: JsonObject) => validateEditable(doc).filter((issue) => issue.level === "error").map((issue) => issue.key);

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof EditError) return error.detail ?? error.code;
    throw error;
  }
  return undefined;
}

describe("reorder_clips", () => {
  it("換順序：片段照新順序接起來，字幕、音效跟著自己那一段，背景音樂不動", () => {
    let doc = withCaptions(project(), [["在a", 1, 2], ["在b", 6, 8], ["跨到c一點", 10, 11.2], ["在c", 11.5, 12.5]]);
    doc = withSound(doc, "music", 0, 13, "background-music");
    const next = edit(doc, { type: "reorder_clips", order: [C, A, B] });
    expect(spans(next)).toEqual([[C, 0, 60], [A, 60, 180], [B, 180, 390]]);
    // c 往前 11 秒、a 往後 2 秒、b 往後 2 秒；「跨到c一點」主要在 b，超出 b 的 0.2 秒剪掉（那裡已經沒有 c 了）。
    expect(captionFrames(next)).toEqual([["在c", 15, 45], ["在a", 90, 120], ["在b", 240, 300], ["跨到c一點", 360, 390]]);
    expect(spans(next, audioTrack(next))).toEqual([["music", 0, 390]]);
    expect(errors(next)).toEqual([]);
    // 換回去就回到原位（字幕除了被剪掉的那一點點）。
    const back = edit(next, { type: "reorder_clips", order: [A, B, C] });
    expect(spans(back)).toEqual(spans(doc));
    expect(captionFrames(back)).toEqual([["在a", 30, 60], ["在b", 180, 240], ["跨到c一點", 300, 330], ["在c", 345, 375]]);
  });

  it("音效跟著所在的那一段；搬完會和別的音效撞在一起時整軌留在原位", () => {
    let doc = withSound(project(), "ding", 5, 1);
    expect(spans(edit(doc, { type: "reorder_clips", order: [B, A, C] }), audioTrack(doc))).toEqual([["ding", 30, 60]]);
    // 第二個音效橫跨 b 的結尾和 c（各一半以下），不跟著走；ding 搬過去會壓到它。
    doc = withSound(withSound(project(), "long", 0.5, 12), "x", 12.6, 0.3);
    const next = edit(doc, { type: "reorder_clips", order: [C, B, A] });
    expect(spans(next, audioTrack(next))).toEqual(spans(doc, audioTrack(doc)));
    expect(errors(next)).toEqual([]);
  });

  it("空隙和轉場留在原本的位置：第一個接點還是同一種轉場", () => {
    let doc = transition(transition(project(), A, B, "cut.dissolve"), B, C, "luma_fade");
    let next = edit(doc, { type: "reorder_clips", order: [C, B, A] });
    expect(joints(next)).toEqual([[C, null, "cut.dissolve"], [B, "cut.dissolve", "luma_fade"], [A, "luma_fade", null]]);
    expect(errors(next)).toEqual([]);
    // b 刪掉留空隙：a（0～4）空 7 秒 c（11～13）→ 對調後 c（0～2）空 7 秒 a（9～13）。
    doc = edit(project(), { type: "delete_clip", clipId: B });
    next = edit(doc, { type: "reorder_clips", order: [C, A] });
    expect(spans(next)).toEqual([[C, 0, 60], [A, 270, 390]]);
  });

  it("濾鏡、位置、變速都跟著片段，沒動到的片段是同一個物件", () => {
    let doc = edit(project(), { type: "set_clip_speed", clipId: B, speed: { rate: 2 } });
    doc = edit(doc, { type: "set_clip_color", clipId: B, patch: { saturation: 0 } });
    const next = edit(doc, { type: "reorder_clips", order: [B, A, C] });
    const moved = buildView(next).tracks[0]!.clips[0]!;
    expect(moved).toMatchObject({ id: B, start: 0, timing: { rate: 2, source: 7 } });
    const raw = (value: JsonObject, id: string) => asObjects(asObjects(value.tracks)[0]!.clips).find((clip) => clip.id === id);
    expect(raw(next, C)).toBe(raw(doc, C));
  });

  it("少一段、重複、不存在、沒改變都拒絕；鎖定的主軌不能換", () => {
    const doc = project();
    expect(code(() => edit(doc, { type: "reorder_clips", order: [A, B] }))).toBe("BAD_DATA");
    expect(code(() => edit(doc, { type: "reorder_clips", order: [A, A, C] }))).toBe("BAD_DATA");
    expect(code(() => edit(doc, { type: "reorder_clips", order: [A, B, "x"] }))).toBe("BAD_DATA");
    expect(code(() => edit(doc, { type: "reorder_clips", order: [A, B, C] }))).toBe("NO_CHANGE");
    const locked = { ...doc, tracks: asObjects(doc.tracks).map((track, index) => (index === 0 ? { ...track, locked: true } : track)) };
    expect(code(() => edit(locked, { type: "reorder_clips", order: [B, A, C] }))).toBe("locked-track");
  });
});

describe("insert_gap", () => {
  it("在接縫空出時間：後面全部往後移，跨過的字幕留在多的那一邊、背景音樂不動", () => {
    let doc = withCaptions(project(), [["前", 1, 2], ["多在前", 2.5, 4.5], ["多在後", 3.8, 6], ["後", 8, 9]]);
    doc = withSound(withSound(doc, "music", 0, 10, "background-music"), "ding", 12, 0.5);
    const next = edit(doc, { type: "insert_gap", at: 4, seconds: 3 });
    expect(spans(next)).toEqual([[A, 0, 120], [B, 210, 420], [C, 420, 480]]);
    expect(captionFrames(next)).toEqual([["前", 30, 60], ["多在前", 75, 120], ["多在後", 210, 270], ["後", 330, 360]]);
    expect(spans(next, audioTrack(next))).toEqual([["music", 0, 300], ["ding", 450, 465]]);
  });

  it("可以在最前面、最後面；在片段中間要先分割；太短或負的拒絕", () => {
    const doc = project();
    expect(spans(edit(doc, { type: "insert_gap", at: 0, seconds: 1 }))).toEqual([[A, 30, 150], [B, 150, 360], [C, 360, 420]]);
    expect(spans(edit(doc, { type: "insert_gap", at: 13, seconds: 1 }))).toEqual(spans(doc));
    expect(code(() => edit(doc, { type: "insert_gap", at: 2, seconds: 1 }))).toBe("NOT_ADJACENT");
    expect(code(() => edit(doc, { type: "insert_gap", at: 4, seconds: 0 }))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(doc, { type: "insert_gap", at: -1, seconds: 1 }))).toBe("OUT_OF_RANGE");
  });
});

describe("close_gap", () => {
  /** b 拿掉、留空：a 是 0～4 秒、空 4～11 秒、c 是 11～13 秒。 */
  const holed = () => edit(project(), { type: "delete_clip", clipId: B });
  const title = (doc: JsonObject, id: string, timelineStart: number, duration: number) => edit(doc, {
    type: "add_motion_graphic",
    graphic: newGraphic({
      id, name: "標題", kind: "title", text: id, timelineStart, duration, x: 0.1, y: 0.1, width: 0.5, fontSize: 80, fontFamily: "Noto Sans TC", fontWeight: 700,
      outlineWidth: 6, shadowDepth: 0, cornerRadius: 10, textColor: "#FFFFFF", backgroundColor: "#000000", accentColor: "#000000", animation: "fade", own: {},
    }) as unknown as GraphicInput,
  });
  const titles = (doc: JsonObject) => buildView(doc).graphics.map((graphic) => [graphic.id, frames(graphic.start), frames(graphic.end)]);

  it("後面全部往前補；拖過來的字幕、字卡跟著變短，背景音樂、從前面開始的旁白照樣播", () => {
    let doc = withCaptions(holed(), [["前", 1, 2], ["拖進空的", 3, 6], ["後", 11.5, 12.5]]);
    doc = edit(withSound(doc, "ding", 12, 0.5), { type: "add_track", track: { id: "audio-2", name: "音樂", kind: "audio", locked: false, muted: false, clips: [] } });
    doc = withSound(doc, "music", 0, 13, "background-music", "audio-2");
    doc = title(title(title(doc, "跨過去", 3, 9), "到空的為止", 2, 4), "在後面", 11, 1);
    const next = edit(doc, { type: "close_gap", at: 7 });
    expect(spans(next)).toEqual([[A, 0, 120], [C, 120, 180]]);
    expect(captionFrames(next)).toEqual([["前", 30, 60], ["拖進空的", 90, 120], ["後", 135, 165]]);
    expect(titles(next)).toEqual([["跨過去", 90, 150], ["到空的為止", 60, 120], ["在後面", 120, 150]]);
    expect(spans(next, audioTrack(next))).toEqual([["ding", 150, 165]]);
    expect(spans(next, buildView(next).tracks.findIndex((track) => track.id === "audio-2"))).toEqual([["music", 0, 390]]);
    expect(errors(next)).toEqual([]);
    // 拿掉的就是空出來的：在同一個地方空出一樣長，片段回到原位。
    expect(spans(edit(next, { type: "insert_gap", at: 4, seconds: 7 }))).toEqual(spans(doc));
  });

  it("空的地方的頭、尾、最前面都算；有畫面的地方、後面沒有片段的拒絕", () => {
    for (const at of [4, 5, 11]) expect(spans(edit(holed(), { type: "close_gap", at })), String(at)).toEqual([[A, 0, 120], [C, 120, 180]]);
    const late = edit(project(), { type: "delete_clip", clipId: A });
    expect(spans(edit(late, { type: "close_gap", at: 0 }))).toEqual([[B, 0, 210], [C, 210, 270]]);
    expect(code(() => edit(holed(), { type: "close_gap", at: 2 }))).toBe("NO_CHANGE");
    expect(code(() => edit(project(), { type: "close_gap", at: 4 }))).toBe("NO_CHANGE");
    expect(code(() => edit(holed(), { type: "close_gap", at: 12 }))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(holed(), { type: "close_gap", at: -1 }))).toBe("OUT_OF_RANGE");
  });

  it("空的地方上面放了字、旁白、音效：不動手；背景音樂不算", () => {
    expect(code(() => edit(withCaptions(holed(), [["黑底的字", 5, 7]]), { type: "close_gap", at: 5 }))).toBe("gap-content");
    expect(code(() => edit(title(holed(), "黑底標題", 4, 3), { type: "close_gap", at: 5 }))).toBe("gap-content");
    expect(code(() => edit(withSound(holed(), "voice", 6, 6), { type: "close_gap", at: 5 }))).toBe("gap-content");
    expect(spans(edit(withSound(holed(), "music", 6, 6, "background-music"), { type: "close_gap", at: 5 }))).toEqual([[A, 0, 120], [C, 120, 180]]);
    // 剛好從空的地方的開頭開始、一路講到下一段：不是放在上面的，照樣從那裡開始。
    const voice = edit(withSound(holed(), "voice", 4, 8), { type: "close_gap", at: 5 });
    expect(spans(voice, audioTrack(voice))).toEqual([["voice", 120, 360]]);
  });

  it("往前補會讓聲音疊在一起的拒絕；鎖定的軌道不動", () => {
    const doc = withSound(withSound(holed(), "long", 2, 8), "ding", 12, 0.5);
    expect(code(() => edit(doc, { type: "close_gap", at: 5 }))).toBe("OVERLAP");
    const locked = { ...doc, tracks: asObjects(doc.tracks).map((track) => (track.kind === "audio" ? { ...track, locked: true } : track)) };
    const next = edit(locked, { type: "close_gap", at: 5 });
    expect(spans(next, audioTrack(next))).toEqual(spans(locked, audioTrack(locked)));
  });
});

describe("duplicate_clip", () => {
  it("複製接在後面：濾鏡、變速一樣，後面往後移，轉場留在兩頭", () => {
    let doc = transition(transition(project(), A, B, "cut.dissolve"), B, C, "luma_fade");
    doc = edit(doc, { type: "set_clip_color", clipId: B, patch: { saturation: 0 } });
    doc = edit(doc, { type: "set_clip_speed", clipId: B, speed: { rate: 2, reverse: true } });
    const next = edit(doc, { type: "duplicate_clip", clipId: B, newClipId: "copy" });
    expect(spans(next)).toEqual([[A, 0, 120], [B, 120, 225], ["copy", 225, 330], [C, 330, 390]]);
    expect(joints(next)).toEqual([[A, null, "cut.dissolve"], [B, "cut.dissolve", null], ["copy", null, "luma_fade"], [C, "luma_fade", null]]);
    const [, original, copy] = buildView(next).tracks[0]!.clips;
    expect(copy).toMatchObject({ sourceStart: original!.sourceStart, timing: original!.timing, color: original!.color });
    expect(errors(next)).toEqual([]);
  });

  it("音效複製在後面；沒有空位就拒絕，不推擠別人", () => {
    const doc = withSound(withSound(project(), "ding", 1, 1), "next", 2.5, 1);
    expect(code(() => edit(doc, { type: "duplicate_clip", clipId: "ding" }))).toBe("OVERLAP");
    const next = edit(doc, { type: "duplicate_clip", clipId: "next", newClipId: "copy" });
    expect(spans(next, audioTrack(next))).toEqual([["ding", 30, 60], ["next", 75, 105], ["copy", 105, 135]]);
    expect(spans(next)).toEqual(spans(doc));
    expect(code(() => edit(doc, { type: "duplicate_clip", clipId: A, newClipId: B }))).toBe("EDIT_REFUSED");
  });
});

describe("rename_project", () => {
  it("改名：去掉頭尾空白，不可空白；是 Editkin 也有的指令", () => {
    expect(edit(project(), { type: "rename_project", name: "  旅行 " }).name).toBe("旅行");
    expect(code(() => edit(project(), { type: "rename_project", name: "  " }))).toBe("EMPTY_TEXT");
    expect(OWN_COMMANDS.has("rename_project")).toBe(false);
  });
});

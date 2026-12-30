import { describe, expect, it } from "vitest";
import {
  asObjects, BACKGROUND_MUSIC_ROLE, buildView, createPhoneProject, graphicsOf, motionOf, NARRATION_ROLE, newGraphic, newMediaAsset, newTimelineClip, SOUND_EFFECT_ROLE, validateEditable, zoomAt, type JsonObject,
} from "@cut/project-adapter";
import { applyEdit, EditError, type AssetInput, type ClipInput, type EditCommand, type GraphicInput, type TrackInput } from "./index";

const FPS = 30;
let ids = 0;
const edit = (doc: JsonObject, ...commands: EditCommand[]): JsonObject =>
  applyEdit(doc, commands.length === 1 ? commands[0]! : { type: "batch", label: "測試", commands }, { idFactory: (prefix) => `${prefix}-new-${++ids}` }).doc;

/** 兩支影片接在主軌：a 是 0～4 秒、b 是 4～10 秒。 */
function project(): JsonObject {
  let next = 0;
  ids = 0;
  const media = [["a.MOV", 4], ["b.MOV", 6]].map(([name, duration]) => ({ name: String(name), duration: Number(duration), width: 1080, height: 1920 }));
  return createPhoneProject(media, { name: "測試", newId: () => `n${++next}` }).doc;
}
const [A, B] = ["clip-n2", "clip-n4"] as const;

const graphic = (id: string, start: number, duration: number, own: Parameters<typeof newGraphic>[0]["own"] = {}, more: JsonObject = {}): GraphicInput => ({
  ...newGraphic({
    id, name: "標題", kind: "title", text: "你好", timelineStart: start, duration, x: 0.1, y: 0.1, width: 0.5, fontSize: 80, fontFamily: "Noto Sans TC", fontWeight: 700,
    outlineWidth: 6, shadowDepth: 0, cornerRadius: 10, textColor: "#FFFFFF", backgroundColor: "#000000", accentColor: "#000000", animation: "fade", own,
  }),
  ...more,
}) as GraphicInput;
const track = (id: string, more: JsonObject = {}): TrackInput => ({ id, name: "疊加", kind: "video", locked: false, muted: false, clips: [], ...more }) as TrackInput;

/** 疊一張圖片：新的一軌＋素材＋片段。 */
function overlay(id: string, start: number, duration: number): EditCommand[] {
  const asset = newMediaAsset({ id: `asset-${id}`, name: `${id}.png`, kind: "image", duration: 5, width: 400, height: 200 });
  const clip = newTimelineClip({ id, assetId: `asset-${id}`, trackId: `track-${id}`, timelineStart: start, sourceStart: 0, duration, volume: 1 });
  return [{ type: "add_track", track: track(`track-${id}`) }, { type: "import_asset", asset: asset as unknown as AssetInput }, { type: "add_clip", clip: clip as ClipInput }];
}

const span = (doc: JsonObject, id: string) => {
  const clip = buildView(doc).tracks.flatMap((item) => item.clips).find((item) => item.id === id)!;
  return [Math.round(clip.start * FPS), Math.round(clip.end * FPS)];
};
const clipOf = (doc: JsonObject, id: string) => asObjects(doc.tracks).flatMap((item) => asObjects(item.clips)).find((item) => item.id === id)!;
const graphicSpans = (doc: JsonObject) => graphicsOf(doc).map((item) => [item.id, Math.round(item.start * FPS), Math.round(item.end * FPS)]);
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

describe("字卡指令", () => {
  it("加、改、刪；舊文件不變，後加的在上面", () => {
    const doc = project();
    const added = edit(edit(doc, { type: "add_motion_graphic", graphic: graphic("g1", 0, 3) }), { type: "add_motion_graphic", graphic: graphic("g2", 1, 2, { align: "center" }) });
    expect(graphicSpans(added)).toEqual([["g1", 0, 90], ["g2", 30, 90]]);
    const changed = edit(added, { type: "update_motion_graphic", graphicId: "g1", patch: { text: "再見", textColor: "#FF0000", cut: { align: "right", panel: true } } });
    expect(graphicsOf(changed)[0]).toMatchObject({ text: "再見", textColor: "#FF0000", own: { align: "right", panel: true } });
    expect(graphicsOf(added)[0]!.text).toBe("你好");
    expect(graphicSpans(edit(changed, { type: "delete_motion_graphic", graphicId: "g1" }))).toEqual([["g2", 30, 90]]);
    expect(asObjects(doc.motionGraphics)).toHaveLength(0);
    expect(errors(changed)).toEqual([]);
  });

  it("擋下：重複 id、不合法的值、電腦版才有的欄位、找不到", () => {
    const doc = edit(project(), { type: "add_motion_graphic", graphic: graphic("g1", 0, 3) });
    expect(code(() => edit(doc, { type: "add_motion_graphic", graphic: graphic("g1", 0, 3) }))).toBe("EDIT_REFUSED");
    expect(code(() => edit(doc, { type: "add_motion_graphic", graphic: graphic("g2", 0, 3, {}, { text: " " }) }))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(doc, { type: "add_motion_graphic", graphic: graphic("g2", 0, 3, {}, { trackId: "t1" }) }))).toBe("rich-graphic");
    expect(code(() => edit(doc, { type: "add_motion_graphic", graphic: graphic("g2", 0, 3, {}, { schema: "hao.motion-composition/v2" }) }))).toBe("rich-graphic");
    expect(code(() => edit(doc, { type: "update_motion_graphic", graphicId: "g1", patch: { id: "x" } }))).toBe("BAD_DATA");
    expect(code(() => edit(doc, { type: "update_motion_graphic", graphicId: "g1", patch: { x: 2 } }))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(doc, { type: "update_motion_graphic", graphicId: "沒有", patch: { x: 0 } }))).toBe("NOT_FOUND");
    expect(code(() => edit(doc, { type: "delete_motion_graphic", graphicId: "沒有" }))).toBe("NOT_FOUND");
  });

  it("電腦版的動畫字卡：只准移動時間和刪除", () => {
    const base = project();
    const doc: JsonObject = { ...base, motionGraphics: [graphic("g1", 2, 3, {}, { schema: "hao.motion-composition/v2" })] };
    expect(graphicSpans(edit(doc, { type: "update_motion_graphic", graphicId: "g1", patch: { timelineStart: 1 } }))).toEqual([["g1", 30, 120]]);
    expect(code(() => edit(doc, { type: "update_motion_graphic", graphicId: "g1", patch: { text: "x" } }))).toBe("rich-graphic");
    expect(graphicSpans(edit(doc, { type: "delete_motion_graphic", graphicId: "g1" }))).toEqual([]);
  });

  it("新版的東西指著這張字卡時不刪", () => {
    const doc: JsonObject = { ...project(), motionGraphics: [graphic("g1", 0, 3)], mvLyrics: [{ graphicId: "g1" }] };
    expect(code(() => edit(doc, { type: "delete_motion_graphic", graphicId: "g1" }))).toBe("BLOCKED");
  });
});

describe("疊加軌", () => {
  it("加在最後面（疊在最上層），可以馬上放圖片進去", () => {
    const doc = edit(project(), ...overlay("logo", 1, 3));
    expect(asObjects(doc.tracks).map((item) => item.id)).toEqual(["video-main", "audio-main", "caption-main", "track-logo"]);
    expect(span(doc, "logo")).toEqual([30, 120]);
    expect(errors(doc)).toEqual([]);
  });

  it("擋下：重複 id、沒有 id、已經有片段、鎖住、字幕軌", () => {
    const doc = project();
    expect(code(() => edit(doc, { type: "add_track", track: track("video-main") }))).toBe("EDIT_REFUSED");
    expect(code(() => edit(doc, { type: "add_track", track: track(" ") }))).toBe("BAD_DATA");
    expect(code(() => edit(doc, { type: "add_track", track: track("t", { clips: [{}] }) }))).toBe("track-kind");
    expect(code(() => edit(doc, { type: "add_track", track: track("t", { locked: true }) }))).toBe("track-kind");
    expect(code(() => edit(doc, { type: "add_track", track: track("t", { kind: "caption" }) }))).toBe("track-kind");
  });
});

describe("慢慢推近的片段切開、定格、剪空白", () => {
  const zoomed = () => edit(project(), { type: "set_clip_own", clipId: B, patch: { motion: { from: 1, to: 1.3 } } });
  const at = (doc: JsonObject, id: string, u: number) => zoomAt(motionOf(clipOf(doc, id)), u);

  it("分割：兩半接起來和原本一樣", () => {
    const doc = edit(zoomed(), { type: "split_clip", clipId: B, at: 6, newClipId: "right" });
    const middle = 1.3 ** (2 / 6);
    expect(at(doc, B, 0)).toBe(1);
    expect(at(doc, B, 1)).toBeCloseTo(middle, 5);
    expect(at(doc, "right", 0)).toBeCloseTo(middle, 5);
    expect(at(doc, "right", 1)).toBeCloseTo(1.3, 5);
  });

  it("定格：停住的那段維持那一刻的大小；停在最前面時就是原大小（不用存）", () => {
    const doc = edit(zoomed(), { type: "freeze_frame", clipId: B, at: 7, seconds: 2, freezeId: "still", rightId: "right" });
    const middle = Math.sqrt(1.3);
    expect(motionOf(clipOf(doc, "still"))!.from).toBeCloseTo(middle, 5);
    expect(motionOf(clipOf(doc, "still"))!.to).toBeCloseTo(middle, 5);
    expect(at(doc, "right", 0)).toBeCloseTo(middle, 5);
    const first = edit(zoomed(), { type: "freeze_frame", clipId: B, at: 4, seconds: 2, freezeId: "still", rightId: "right" });
    expect(motionOf(clipOf(first, "still"))).toBeNull();
    expect(motionOf(clipOf(first, B))).toEqual({ from: 1, to: 1.3 });
  });

  it("變速：倍數不變，還是整段慢慢推近；剪空白每一小段各取自己那一截", () => {
    const fast = edit(zoomed(), { type: "set_clip_speed", clipId: B, speed: { rate: 2 } });
    expect(motionOf(clipOf(fast, B))).toEqual({ from: 1, to: 1.3 });
    const cut = edit(zoomed(), { type: "smart_cut_clip", clipId: B, keepRanges: [{ start: 0, end: 3 }, { start: 4.5, end: 6 }], segmentIds: [B, "tail"] });
    expect(at(cut, B, 1)).toBeCloseTo(1.3 ** 0.5, 5);
    expect(at(cut, "tail", 0)).toBeCloseTo(1.3 ** 0.75, 5);
    expect(errors(cut)).toEqual([]);
  });

  it("沒有推近的片段切開後不會多出 cut 欄位", () => {
    const doc = edit(project(), { type: "split_clip", clipId: B, at: 6, newClipId: "right" });
    expect("cut" in clipOf(doc, B) || "cut" in clipOf(doc, "right")).toBe(false);
  });
});

describe("畫面設定", () => {
  it("片段：形狀只給疊加的畫面、整支都顯示只給圖片、聲音不能推近", () => {
    const doc = edit(project(), ...overlay("logo", 1, 3));
    expect(buildView(edit(doc, { type: "set_clip_own", clipId: "logo", patch: { shape: "circle" } })).tracks[3]!.clips[0]!.shape).toBe("circle");
    expect(code(() => edit(doc, { type: "set_clip_own", clipId: A, patch: { shape: "circle" } }))).toBe("main-track");
    expect(code(() => edit(doc, { type: "set_clip_own", clipId: A, patch: { whole: true } }))).toBe("main-track");
    expect(code(() => edit(doc, { type: "set_clip_own", clipId: "logo", patch: { motion: { from: 0.5, to: 1 } } }))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(doc, { type: "set_clip_own", clipId: "logo", patch: { sparkle: true } as never }))).toBe("BAD_DATA");
    const reset = edit(edit(doc, { type: "set_clip_own", clipId: "logo", patch: { shape: "circle" } }), { type: "set_clip_own", clipId: "logo", patch: { shape: null } });
    expect("cut" in clipOf(reset, "logo")).toBe(false);
  });

  it("變聲：影片、旁白、電腦版放的聲音可以；照片、音樂、音效不行；切開、複製都還在，選回原本的就不留", () => {
    const sound = (id: string, role?: string): EditCommand[] => [
      { type: "import_asset", asset: newMediaAsset({ id: `asset-${id}`, name: `${id}.m4a`, kind: "audio", duration: 2, ...(role ? { role } : {}) }) as unknown as AssetInput },
      { type: "add_track", track: track(`track-${id}`, { kind: "audio" }) },
      { type: "add_clip", clip: newTimelineClip({ id, assetId: `asset-${id}`, trackId: `track-${id}`, timelineStart: 0, sourceStart: 0, duration: 2, volume: 1 }) as ClipInput },
    ];
    const doc = edit(project(), ...overlay("logo", 1, 3), ...sound("talk", NARRATION_ROLE), ...sound("plain"), ...sound("song", BACKGROUND_MUSIC_ROLE), ...sound("ding", SOUND_EFFECT_ROLE));
    const voice = (clipId: string, kind: "deep" | "robot" | null = "deep"): EditCommand => ({ type: "set_clip_own", clipId, patch: { voice: kind } });
    const voices = (next: JsonObject) => buildView(next).tracks.flatMap(({ clips }) => clips).filter((clip) => clip.voice).map((clip) => [clip.id, clip.voice]);
    const changed = edit(doc, voice(A), voice("talk", "robot"), voice("plain"));
    expect(voices(changed)).toEqual([[A, "deep"], ["talk", "robot"], ["plain", "deep"]]);
    for (const id of ["logo", "song", "ding"]) expect(code(() => edit(doc, voice(id))), id).toBe("not-voice");
    // 選「原本的聲音」不用擋：什麼都不會變。
    expect(edit(doc, voice("logo", null))).toEqual(doc);
    expect(code(() => edit(doc, voice(A, "alien" as never)))).toBe("OUT_OF_RANGE");
    const pieces = edit(changed, { type: "split_clip", clipId: A, at: 2, newClipId: "right" }, { type: "duplicate_clip", clipId: "right", newClipId: "copy" });
    expect(voices(pieces).filter(([, kind]) => kind === "deep").map(([id]) => id).sort()).toEqual([A, "copy", "plain", "right"].sort());
    expect("cut" in clipOf(edit(changed, voice(A, null)), A)).toBe(false);
    expect(errors(pieces)).toEqual([]);
  });

  it("專案：背景改成模糊、顏色，再改回黑色", () => {
    const doc = edit(project(), { type: "set_project_own", patch: { backdrop: "blur" } });
    expect(buildView(doc).backdrop).toBe("blur");
    expect("cut" in edit(doc, { type: "set_project_own", patch: { backdrop: null } })).toBe(false);
    expect(code(() => edit(doc, { type: "set_project_own", patch: { backdrop: "#12" as never } }))).toBe("OUT_OF_RANGE");
  });
});

describe("整支都顯示（浮水印）", () => {
  const branded = () => edit(
    project(), ...overlay("logo", 0, 2), { type: "set_clip_own", clipId: "logo", patch: { whole: true } }, { type: "add_motion_graphic", graphic: graphic("name", 3, 1, { whole: true }) },
  );

  it("加進來就從頭到尾，圖片素材的長度跟著加長（不然 Editkin 打不開）", () => {
    const doc = branded();
    expect(span(doc, "logo")).toEqual([0, 300]);
    expect(graphicSpans(doc)).toEqual([["name", 0, 300]]);
    expect(asObjects(doc.assets).find((asset) => asset.id === "asset-logo")!.duration).toBe(10);
    expect(errors(doc)).toEqual([]);
  });

  it("剪短、加長、剪空白之後自動對齊；專案不會變得比主畫面長", () => {
    const shorter = edit(branded(), { type: "ripple_delete_clip", clipId: A });
    expect([span(shorter, "logo"), graphicSpans(shorter), buildView(shorter).duration]).toEqual([[0, 180], [["name", 0, 180]], 6]);
    const longer = edit(branded(), { type: "duplicate_clip", clipId: B });
    expect([span(longer, "logo"), buildView(longer).duration]).toEqual([[0, 480], 16]);
    // 整支都顯示的圖片不擋自動剪空白。
    const cut = edit(branded(), { type: "smart_cut_clip", clipId: B, keepRanges: [{ start: 1, end: 4 }] });
    expect([span(cut, "logo"), graphicSpans(cut), errors(cut)]).toEqual([[0, 210], [["name", 0, 210]], []]);
  });

  it("主畫面的片段全刪掉時留在原本的長度，不會變成 0 秒而壞掉", () => {
    const empty = edit(edit(branded(), { type: "delete_clip", clipId: A }), { type: "delete_clip", clipId: B });
    expect([span(empty, "logo"), errors(empty)]).toEqual([[0, 300], []]);
  });

  it("自己改了時間就不再整支都顯示", () => {
    const trimmed = edit(branded(), { type: "trim_clip_end", clipId: "logo", seconds: 6 });
    expect(span(trimmed, "logo")).toEqual([0, 120]);
    expect(span(edit(trimmed, { type: "duplicate_clip", clipId: B }), "logo")).toEqual([0, 120]);
    const split = edit(branded(), { type: "split_clip", clipId: "logo", at: 5, newClipId: "logo-2" });
    expect([span(split, "logo"), span(split, "logo-2")]).toEqual([[0, 150], [150, 300]]);
    const moved = edit(branded(), { type: "update_motion_graphic", graphicId: "name", patch: { timelineStart: 2, duration: 3 } });
    expect(graphicSpans(moved)).toEqual([["name", 60, 150]]);
    // 只改文字、顏色的還是整支。
    expect(graphicSpans(edit(branded(), { type: "update_motion_graphic", graphicId: "name", patch: { text: "頻道" } }))).toEqual([["name", 0, 300]]);
  });

  it("整支都顯示的圖片不能複製（沒有地方放）", () => {
    expect(code(() => edit(branded(), { type: "duplicate_clip", clipId: "logo" }))).toBe("whole");
  });
});

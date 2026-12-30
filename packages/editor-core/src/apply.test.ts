import { describe, expect, it } from "vitest";
import {
  alignTime, asObjects, BACKGROUND_MUSIC_ROLE, createPhoneProject, isObject, newMediaAsset, newTimelineClip, parseEditkinText, serializeEditkin, toFrame, validateEditable,
  type CaptionLook, type JsonObject,
} from "@cut/project-adapter";
import { fixtureText } from "@cut/project-adapter/testing";
import { applyEdit, EditError, type AssetInput, type CaptionOwnPatch, type ClipInput, type CreativePatch, type EditCommand } from "./index";

function load(name: string): JsonObject {
  const parsed = parseEditkinText(fixtureText(`${name}.editkin.json`));
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.doc;
}

function sequentialIds() {
  let count = 0;
  return (prefix: "clip" | "caption") => `${prefix}-test-${++count}`;
}

function edit(doc: JsonObject, command: EditCommand): JsonObject {
  return applyEdit(doc, command, { idFactory: sequentialIds() }).doc;
}

function track(doc: JsonObject, id: string): JsonObject {
  const found = asObjects(doc.tracks).find((item) => item.id === id);
  if (!found) throw new Error(`no track ${id}`);
  return found;
}

function clip(doc: JsonObject, id: string): JsonObject {
  for (const item of asObjects(doc.tracks)) {
    const found = asObjects(item.clips).find((candidate) => candidate.id === id);
    if (found) return found;
  }
  throw new Error(`no clip ${id}`);
}

function clipIds(doc: JsonObject, trackId: string): string[] {
  return asObjects(track(doc, trackId).clips).map((item) => String(item.id));
}

function creative(doc: JsonObject, id: string): JsonObject | undefined {
  const value = clip(doc, id).creative;
  return isObject(value) ? value : undefined;
}

function errorCode(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof EditError) return error.code;
    throw error;
  }
  throw new Error("expected EditError");
}

function errorsOf(doc: JsonObject): string[] {
  return validateEditable(doc).filter((issue) => issue.level === "error").map((issue) => issue.key);
}

/** 手機建立的專案：兩支影片接在主軌，clip-n2 是 0～4 秒、clip-n4 是 4～11 秒（30 fps），聲音軌是空的。 */
function phone(): JsonObject {
  let next = 0;
  return createPhoneProject([
    { name: "a.MOV", duration: 4, width: 1080, height: 1920 },
    { name: "b.MOV", duration: 7, width: 1080, height: 1920 },
  ], { name: "測試", newId: () => `n${++next}` }).doc;
}

function creativeCommand(clipId: string, patch: CreativePatch): EditCommand {
  return { type: "set_clip_creative", clipId, patch };
}

function withoutCreative(item: JsonObject): JsonObject {
  const { creative: _creative, ...rest } = item;
  return rest;
}

/** 模擬電腦版已經設好濾鏡、特效樣式的片段（手機的指令不會產生這些欄位）。 */
function withCreative(doc: JsonObject, clipId: string, value: JsonObject): JsonObject {
  const tracks = asObjects(doc.tracks).map((item) => ({ ...item, clips: asObjects(item.clips).map((candidate) => (candidate.id === clipId ? { ...candidate, creative: value } : candidate)) }));
  return { ...doc, tracks };
}

describe("split_clip", () => {
  it("切開片段：轉場跟著正確的一半走、時間對齊影格、原文件不變", () => {
    const doc = load("penghu-trip");
    const before = serializeEditkin(doc);
    const result = applyEdit(doc, { type: "split_clip", clipId: "clip-boat", at: 7.01 }, { idFactory: sequentialIds() });
    const next = result.doc;
    expect(result.command).toEqual({ type: "split_clip", clipId: "clip-boat", at: 7.01, newClipId: "clip-test-1" });
    expect(clipIds(next, "video-main")).toEqual(["clip-beach", "clip-boat", "clip-test-1", "clip-sunset"]);
    expect(clip(next, "clip-boat")).toMatchObject({ timelineStart: 5, sourceStart: 0, duration: 2 });
    expect(clip(next, "clip-test-1")).toMatchObject({ timelineStart: 7, sourceStart: 2, duration: 4, trackId: "video-main", assetId: "asset-boat" });
    expect(creative(next, "clip-boat")).toEqual({ effectPresetIds: [] });
    expect(creative(next, "clip-test-1")).toEqual({ effectPresetIds: [], transitionOut: { presetId: "cross_dissolve", duration: 0.5 } });
    expect(creative(next, "clip-sunset")?.transitionIn).toEqual({ presetId: "cross_dissolve", duration: 0.5 });
    // 右半段的欄位順序與原片段相同（Editkin 也是 {...clip} 展開）。
    expect(Object.keys(clip(next, "clip-test-1"))).toEqual(Object.keys(clip(doc, "clip-boat")));
    expect(serializeEditkin(doc)).toBe(before);
    expect(errorsOf(next)).toEqual([]);
  });

  it("沒改到的軌道、字幕、素材與原文件共用同一個物件（100 步復原不會吃光記憶體）", () => {
    const doc = load("penghu-trip");
    const next = edit(doc, { type: "split_clip", clipId: "clip-boat", at: 7 });
    expect(track(next, "audio-main")).toBe(track(doc, "audio-main"));
    expect(next.captions).toBe(doc.captions);
    expect(next.assets).toBe(doc.assets);
    expect(clip(next, "clip-beach")).toBe(clip(doc, "clip-beach"));
  });

  it("23.976 fps：切點、左右長度、素材起點都落在整數影格", () => {
    const doc = load("vertical-23976");
    const fps = doc.fps as number;
    const at = (241 + 100) * 1001 / 24000;
    const next = edit(doc, { type: "split_clip", clipId: "clip-b", at: at + 0.01 });
    const left = clip(next, "clip-b");
    const right = clip(next, "clip-test-1");
    for (const value of [left.duration, right.timelineStart, right.sourceStart, right.duration] as number[]) {
      expect(alignTime(value, fps)).toBe(value);
    }
    expect(toFrame(left.duration as number, fps)).toBe(100);
    expect(toFrame(right.timelineStart as number, fps)).toBe(341);
    expect(toFrame(right.sourceStart as number, fps)).toBe(100);
    expect(toFrame(right.duration as number, fps)).toBe(260);
    expect(errorsOf(next)).toEqual([]);
  });

  it("切點在邊界、片段有動畫／鎖定／新版欄位／被參照時拒絕", () => {
    const penghu = load("penghu-trip");
    expect(errorCode(() => edit(penghu, { type: "split_clip", clipId: "clip-boat", at: 5 }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(penghu, { type: "split_clip", clipId: "clip-boat", at: 11 }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(penghu, { type: "split_clip", clipId: "clip-boat", at: 5.01 }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(penghu, { type: "split_clip", clipId: "clip-nope", at: 6 }))).toBe("NOT_FOUND");
    expect(() => edit(penghu, { type: "split_clip", clipId: "clip-boat", at: 7, newClipId: "clip-sunset" })).toThrow("已存在");
    const advanced = load("advanced");
    expect(errorCode(() => edit(advanced, { type: "split_clip", clipId: "clip-animated", at: 6 }))).toBe("BLOCKED");
    expect(errorCode(() => edit(advanced, { type: "split_clip", clipId: "clip-locked", at: 1 }))).toBe("BLOCKED");
    const newer = load("newer-schema");
    expect(errorCode(() => edit(newer, { type: "split_clip", clipId: "clip-speed", at: 4 }))).toBe("BLOCKED");
    expect(errorCode(() => edit(newer, { type: "split_clip", clipId: "clip-cutout", at: 7 }))).toBe("BLOCKED");
    // 新版文件裡的普通片段照樣能切。
    expect(clipIds(edit(newer, { type: "split_clip", clipId: "clip-normal", at: 1 }), "video-main")).toEqual(["clip-normal", "clip-test-1", "clip-speed", "clip-cutout"]);
  });
});

describe("delete_clip", () => {
  it("刪除後鄰居失去不再相鄰的轉場，其餘欄位與順序不變", () => {
    const doc = load("penghu-trip");
    const next = edit(doc, { type: "delete_clip", clipId: "clip-boat" });
    expect(clipIds(next, "video-main")).toEqual(["clip-beach", "clip-sunset"]);
    expect(creative(next, "clip-sunset")).toEqual({ lookPresetId: "warm_film", effectPresetIds: [] });
    expect(clip(next, "clip-sunset").timelineStart).toBe(11);
    expect(next.captions).toBe(doc.captions);
  });

  it("刪除父圖層時清掉子圖層的 parentClipId（否則 Editkin 拒開）", () => {
    const doc = load("advanced");
    const next = edit(doc, { type: "delete_clip", clipId: "clip-plain" });
    expect(clip(next, "clip-logo").layer).toEqual({ enabled: true, blendMode: "normal", role: "content" });
    expect(errorsOf(next)).toEqual([]);
  });

  it("被未知位置參照的片段不能刪；有新版欄位的片段可以刪，新版資料原封保留", () => {
    const doc = load("newer-schema");
    expect(errorCode(() => edit(doc, { type: "delete_clip", clipId: "clip-cutout" }))).toBe("BLOCKED");
    const next = edit(doc, { type: "delete_clip", clipId: "clip-speed" });
    expect(clipIds(next, "video-main")).toEqual(["clip-normal", "clip-cutout"]);
    expect(next.cutouts).toBe(doc.cutouts);
    expect(next.captionTracks).toBe(doc.captionTracks);
    expect(next.schemaVersion).toBe(9);
  });

  it("鎖定軌道上的片段不能刪", () => {
    expect(errorCode(() => edit(load("advanced"), { type: "delete_clip", clipId: "clip-locked" }))).toBe("BLOCKED");
  });
});

describe("ripple_delete_clip", () => {
  function withExtras(doc: JsonObject): JsonObject {
    return {
      ...doc,
      motionGraphics: [{ id: "mg-1", timelineStart: 15, duration: 2 }],
      director: { ...(doc.director as JsonObject), markers: [{ id: "m-1", time: 12 }, { id: "m-0", time: 3 }] },
    };
  }

  it("主視訊軌：後面的片段、字幕、圖卡、導演註記一起往前補；鎖定軌與更早的元素不動", () => {
    const doc = withExtras(load("penghu-trip"));
    const next = edit(doc, { type: "ripple_delete_clip", clipId: "clip-boat" });
    expect(clipIds(next, "video-main")).toEqual(["clip-beach", "clip-sunset"]);
    expect(clip(next, "clip-sunset").timelineStart).toBe(5);
    // 與 Editkin 相同：只看相鄰，所以 sunset 的入場轉場保留（beach 剛好接在前面）。
    expect(creative(next, "clip-sunset")?.transitionIn).toEqual({ presetId: "cross_dissolve", duration: 0.5 });
    expect(clip(next, "clip-music").timelineStart).toBe(0);
    expect(asObjects(next.captions).map((caption) => [caption.id, caption.start])).toEqual([
      ["caption-1", 0.5], ["caption-2", 5.5], ["caption-3", 5.5], ["caption-4", 12],
    ]);
    expect(asObjects(next.motionGraphics)[0]!.timelineStart).toBe(9);
    expect(asObjects((next.director as JsonObject).markers).map((marker) => marker.time)).toEqual([6, 3]);
  });

  it("非主軌只移動自己那一軌", () => {
    const doc = load("penghu-trip");
    const extra = { ...clip(doc, "clip-music"), id: "clip-music-2", timelineStart: 30, duration: 5 };
    const audio = track(doc, "audio-main");
    const tracks = asObjects(doc.tracks).map((item) => (item === audio ? { ...audio, clips: [...asObjects(audio.clips), extra] } : item));
    const next = edit({ ...doc, tracks }, { type: "ripple_delete_clip", clipId: "clip-music" });
    expect(clip(next, "clip-music-2").timelineStart).toBe(9);
    expect(clip(next, "clip-sunset").timelineStart).toBe(11);
    expect(next.captions).toBe(doc.captions);
  });

  it("位移後在其他軌造成重疊時拒絕，而不是交出 Editkin 打不開的檔案", () => {
    const doc = load("penghu-trip");
    const base = clip(doc, "clip-beach");
    const overlay = {
      id: "video-overlay", name: "疊加", kind: "video", locked: false, muted: false,
      clips: [
        { ...base, id: "ov-1", trackId: "video-overlay", timelineStart: 2, duration: 2 },
        { ...base, id: "ov-2", trackId: "video-overlay", timelineStart: 6, duration: 2 },
      ],
    };
    const withOverlay = { ...doc, tracks: [...asObjects(doc.tracks), overlay] };
    expect(errorsOf(withOverlay)).toEqual([]);
    expect(errorCode(() => edit(withOverlay, { type: "ripple_delete_clip", clipId: "clip-beach" }))).toBe("WOULD_BREAK_EDITKIN");
  });

  it("新版專案有不認識的時間容器時，主軌波紋刪除改為拒絕", () => {
    expect(errorCode(() => edit(load("newer-schema"), { type: "ripple_delete_clip", clipId: "clip-normal" }))).toBe("UNKNOWN_TIMED_CONTENT");
  });
});

describe("move_clip", () => {
  it("拉開距離後兩側轉場都移除（Editkin 快速路徑規則）", () => {
    const doc = load("penghu-trip");
    const next = edit(doc, { type: "move_clip", clipId: "clip-sunset", timelineStart: 12.01 });
    expect(clip(next, "clip-sunset").timelineStart).toBe(12);
    expect(creative(next, "clip-sunset")).toEqual({ lookPresetId: "warm_film", effectPresetIds: [] });
    expect(creative(next, "clip-boat")).toEqual({ effectPresetIds: [] });
  });

  it("移到 0 秒前或撞到別的片段時拒絕", () => {
    const doc = load("penghu-trip");
    expect(errorCode(() => edit(doc, { type: "move_clip", clipId: "clip-beach", timelineStart: -1 }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(doc, { type: "move_clip", clipId: "clip-sunset", timelineStart: 10 }))).toBe("WOULD_BREAK_EDITKIN");
    expect(errorCode(() => edit(doc, { type: "move_clip", clipId: "clip-sunset", timelineStart: Number.NaN }))).toBe("OUT_OF_RANGE");
  });

  it("有動畫或新版欄位的片段可以移動，欄位原封保留；鎖定軌不行", () => {
    const advanced = load("advanced");
    const moved = edit(advanced, { type: "move_clip", clipId: "clip-animated", timelineStart: 5 });
    expect(clip(moved, "clip-animated").keyframes).toBe(clip(advanced, "clip-animated").keyframes);
    expect(errorCode(() => edit(advanced, { type: "move_clip", clipId: "clip-locked", timelineStart: 5 }))).toBe("BLOCKED");
    const newer = load("newer-schema");
    const movedSpeed = edit(newer, { type: "move_clip", clipId: "clip-cutout", timelineStart: 9 });
    expect(clip(movedSpeed, "clip-cutout").timelineStart).toBe(9);
    expect(clip(movedSpeed, "clip-speed").speed).toBe(2);
  });
});

describe("trim", () => {
  it("修剪開頭：素材起點往後、位置不變，入場轉場保留", () => {
    const next = edit(load("penghu-trip"), { type: "trim_clip_start", clipId: "clip-sunset", seconds: 2 });
    expect(clip(next, "clip-sunset")).toMatchObject({ timelineStart: 11, sourceStart: 7, duration: 8 });
    expect(creative(next, "clip-sunset")?.transitionIn).toEqual({ presetId: "cross_dissolve", duration: 0.5 });
  });

  it("修剪結尾留下空隙時，兩側轉場移除", () => {
    const next = edit(load("penghu-trip"), { type: "trim_clip_end", clipId: "clip-boat", seconds: 1 });
    expect(clip(next, "clip-boat")).toMatchObject({ timelineStart: 5, sourceStart: 0, duration: 5 });
    expect(creative(next, "clip-boat")).toEqual({ effectPresetIds: [] });
    expect(creative(next, "clip-sunset")?.transitionIn).toBeUndefined();
  });

  it("片段變得比轉場短時，轉場長度跟著縮", () => {
    const next = edit(load("penghu-trip"), { type: "trim_clip_end", clipId: "clip-sunset", seconds: 9.6 });
    expect(clip(next, "clip-sunset").duration).toBeCloseTo(0.4, 12);
    expect(creative(next, "clip-sunset")?.transitionIn).toEqual({ presetId: "cross_dissolve", duration: clip(next, "clip-sunset").duration });
  });

  it("長度不合理或不足一格時拒絕", () => {
    const doc = load("penghu-trip");
    for (const seconds of [0, -1, 6, 7, 0.01]) {
      expect(errorCode(() => edit(doc, { type: "trim_clip_start", clipId: "clip-boat", seconds }))).toBe("OUT_OF_RANGE");
    }
  });
});

describe("batch", () => {
  it("修剪開頭＋往後移（保留畫面位置）：只在最後整理轉場，右側轉場不會被誤刪", () => {
    const doc = load("penghu-trip");
    const next = edit(doc, {
      type: "batch",
      label: "剪掉開頭",
      commands: [
        { type: "trim_clip_start", clipId: "clip-boat", seconds: 1 },
        { type: "move_clip", clipId: "clip-boat", timelineStart: 6 },
      ],
    });
    expect(clip(next, "clip-boat")).toMatchObject({ timelineStart: 6, sourceStart: 1, duration: 5 });
    expect(creative(next, "clip-boat")?.transitionOut).toEqual({ presetId: "cross_dissolve", duration: 0.5 });
    expect(creative(next, "clip-sunset")?.transitionIn).toEqual({ presetId: "cross_dissolve", duration: 0.5 });
  });

  it("任何一步失敗就整批不生效；空批次與巢狀批次拒絕", () => {
    const doc = load("penghu-trip");
    expect(errorCode(() => edit(doc, {
      type: "batch", label: "x", commands: [
        { type: "delete_clip", clipId: "clip-beach" },
        { type: "move_clip", clipId: "clip-beach", timelineStart: 1 },
      ],
    }))).toBe("NOT_FOUND");
    expect(() => edit(doc, { type: "batch", label: "x", commands: [] })).toThrow(EditError);
    expect(() => edit(doc, { type: "batch", label: "x", commands: [{ type: "batch", label: "y", commands: [] }] })).toThrow("巢狀");
  });
});

describe("set_clip_volume", () => {
  it("改音量；超出 0–200% 拒絕", () => {
    const doc = load("penghu-trip");
    expect(clip(edit(doc, { type: "set_clip_volume", clipId: "clip-music", volume: 0.3 }), "clip-music").volume).toBe(0.3);
    for (const volume of [-0.1, 2.5, Number.NaN]) {
      expect(errorCode(() => edit(doc, { type: "set_clip_volume", clipId: "clip-music", volume }))).toBe("OUT_OF_RANGE");
    }
  });
});

describe("smart_cut_clip（自動剪掉空白）", () => {
  /** 三支影片接在主軌：a 0～4 秒、b 4～11 秒、c 11～14 秒（30 fps）。 */
  function phone(): JsonObject {
    let next = 0;
    const doc = createPhoneProject([
      { name: "a.MOV", duration: 4, width: 1920, height: 1080 },
      { name: "b.MOV", duration: 7, width: 1920, height: 1080 },
      { name: "c.MOV", duration: 3, width: 1920, height: 1080 },
    ], { name: "測試", newId: () => `n${++next}` }).doc;
    const captions = [
      { id: "before", text: "前一支", start: 1, duration: 2 },
      { id: "across", text: "跨過剪掉的地方", start: 5, duration: 3 },
      { id: "gone", text: "整句被剪掉", start: 6.2, duration: 0.5 },
      { id: "after", text: "後一支", start: 12, duration: 1 },
    ];
    return { ...doc, captions };
  }
  const B = "clip-n4";

  it("只留要的範圍、依序接在原位置；後面的片段與字幕往前補，被剪掉的字幕縮短或刪掉；原文件不變", () => {
    const doc = phone();
    const before = JSON.stringify(doc);
    // 片段內 0.5～2 秒、3～6 秒：剪掉開頭 0.5、中間 1、結尾 1，共 2.5 秒。
    const { doc: next, command } = applyEdit(doc, { type: "smart_cut_clip", clipId: B, keepRanges: [{ start: 0.5, end: 2 }, { start: 3, end: 6 }] }, { idFactory: sequentialIds() });
    expect(JSON.stringify(doc)).toBe(before);
    expect(command).toMatchObject({ segmentIds: [B, "clip-test-1"] });
    const segments = [clip(next, B), clip(next, "clip-test-1")];
    expect(segments.map((item) => [item.timelineStart, item.sourceStart, item.duration])).toEqual([[4, 0.5, 1.5], [5.5, 3, 3]]);
    expect(clip(next, "clip-n6").timelineStart).toBe(8.5);
    expect(clipIds(next, "video-main")).toEqual(["clip-n2", B, "clip-test-1", "clip-n6"]);
    const captions = asObjects(next.captions).map((item) => [item.id, item.start, item.duration]);
    // across 原本 5～8 秒＝片段內 1～4 秒：保留 1～2、3～4，新時間 4.5～6.5。
    expect(captions).toEqual([["before", 1, 2], ["across", 4.5, 2], ["after", 9.5, 1]]);
    expect(errorsOf(next)).toEqual([]);
  });

  it("同一段時間有背景音樂、片段有轉場、範圍不合法、id 對不上時拒絕", () => {
    const doc = phone();
    const withMusic: JsonObject = {
      ...doc,
      assets: [...asObjects(doc.assets), { id: "music", name: "m.mp3", kind: "audio", uri: "m.mp3", duration: 30 }],
      tracks: asObjects(doc.tracks).map((item) => (item.id === "audio-main"
        ? { ...item, clips: [{ ...clip(doc, B), id: "music-clip", assetId: "music", trackId: "audio-main", timelineStart: 0, sourceStart: 0, duration: 14 }] }
        : item)),
    };
    expect(errorCode(() => edit(withMusic, { type: "smart_cut_clip", clipId: B, keepRanges: [{ start: 0, end: 1 }] }))).toBe("OVERLAPPING_CLIPS");
    const withTransition: JsonObject = {
      ...doc,
      tracks: asObjects(doc.tracks).map((item) => (item.id === "video-main"
        ? { ...item, clips: asObjects(item.clips).map((candidate) => (candidate.id === B ? { ...candidate, creative: { effectPresetIds: [], transitionIn: { presetId: "luma_fade", duration: 0.5 } } } : candidate)) }
        : item)),
    };
    expect(errorCode(() => edit(withTransition, { type: "smart_cut_clip", clipId: B, keepRanges: [{ start: 0, end: 1 }] }))).toBe("BLOCKED");
    expect(errorCode(() => edit(doc, { type: "smart_cut_clip", clipId: B, keepRanges: [{ start: 2, end: 1 }] }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(doc, { type: "smart_cut_clip", clipId: B, keepRanges: [{ start: 0, end: 8 }] }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(doc, { type: "smart_cut_clip", clipId: B, keepRanges: [{ start: 0, end: 2 }, { start: 1, end: 3 }] }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(doc, { type: "smart_cut_clip", clipId: B, keepRanges: [] }))).toBe("EDIT_REFUSED");
    expect(errorCode(() => edit(doc, { type: "smart_cut_clip", clipId: B, keepRanges: [{ start: 0, end: 1 }], segmentIds: ["other"] }))).toBe("EDIT_REFUSED");
    expect(errorCode(() => edit(doc, { type: "smart_cut_clip", clipId: B, keepRanges: [{ start: 0, end: 1 }, { start: 2, end: 3 }], segmentIds: [B, "clip-n2"] }))).toBe("EDIT_REFUSED");
  });

  it("新版專案有不認識的時間容器時拒絕（會跟著錯位）", () => {
    const doc = { ...phone(), captionTracks: [{ id: "second", captions: [] }] };
    expect(errorCode(() => edit(doc, { type: "smart_cut_clip", clipId: B, keepRanges: [{ start: 0, end: 1 }] }))).toBe("UNKNOWN_TIMED_CONTENT");
  });
});

describe("import_asset＋add_clip（建好後再加影片、照片、背景音樂）", () => {
  const asset = (id: string, kind: AssetInput["kind"], duration: number, name = `${id}.file`) =>
    newMediaAsset({ id, name, kind, duration, width: kind === "audio" ? null : 1080, height: kind === "audio" ? null : 1920 }) as unknown as AssetInput;
  const clipOn = (id: string, assetId: string, trackId: string, timelineStart: number, duration: number, extra: JsonObject = {}) =>
    ({ ...newTimelineClip({ id, assetId, trackId, timelineStart, sourceStart: 0, duration, volume: 1 }), ...extra }) as ClipInput;
  const addBatch = (assetInput: AssetInput, clipInput: ClipInput): EditCommand => ({
    type: "batch", label: "加影片", commands: [{ type: "import_asset", asset: assetInput }, { type: "add_clip", clip: clipInput }],
  });

  it("加一支影片接在最後：素材與片段欄位和建立專案時一樣齊全；原文件不變、沒動到的軌道與字幕共用同一個物件", () => {
    const doc = phone();
    const before = JSON.stringify(doc);
    const next = edit(doc, addBatch(asset("asset-c", "video", 2.5, "c.MOV"), clipOn("clip-c", "asset-c", "video-main", 11, 2.5)));
    expect(JSON.stringify(doc)).toBe(before);
    expect(asObjects(next.assets).at(-1)).toEqual({ id: "asset-c", name: "c.MOV", kind: "video", uri: "c.MOV", duration: 2.5, width: 1080, height: 1920 });
    expect(clipIds(next, "video-main")).toEqual(["clip-n2", "clip-n4", "clip-c"]);
    // 和 createPhoneProject 產生的片段同一組欄位、同樣的順序（存檔時排版才一致）。
    expect(Object.keys(clip(next, "clip-c"))).toEqual(Object.keys(clip(doc, "clip-n2")));
    expect(track(next, "audio-main")).toBe(track(doc, "audio-main"));
    expect(next.captions).toBe(doc.captions);
    expect(errorsOf(next)).toEqual([]);
  });

  it("照片放在主軌中間的空檔、背景音樂從 1 秒開始放在聲音軌，依時間排序", () => {
    let doc = phone();
    doc = edit(doc, { type: "move_clip", clipId: "clip-n4", timelineStart: 7 });
    doc = edit(doc, addBatch(asset("asset-photo", "image", 5), clipOn("clip-photo", "asset-photo", "video-main", 4, 3)));
    const song = newMediaAsset({ id: "asset-song", name: "song.m4a", kind: "audio", duration: 30, role: BACKGROUND_MUSIC_ROLE }) as unknown as AssetInput;
    doc = edit(doc, addBatch(song, clipOn("clip-song", "asset-song", "audio-main", 1, 13, { volume: 0.3 })));
    expect(clipIds(doc, "video-main")).toEqual(["clip-n2", "clip-photo", "clip-n4"]);
    expect(clip(doc, "clip-song")).toMatchObject({ timelineStart: 1, duration: 13, volume: 0.3 });
    // 背景音樂標記照 Editkin 的欄位存（role 在 duration 後面，和電腦版加音樂時一樣）。
    expect(asObjects(doc.assets).at(-1)).toEqual({ id: "asset-song", name: "song.m4a", kind: "audio", uri: "song.m4a", duration: 30, role: "background-music" });
    expect(errorsOf(doc)).toEqual([]);
    expect(parseEditkinText(serializeEditkin(doc)).ok).toBe(true);
  });

  it("不合理的素材或片段一律拒絕，整批不生效", () => {
    const doc = phone();
    const photo = asset("asset-photo", "image", 5);
    const withPhoto = edit(doc, { type: "import_asset", asset: photo });
    expect(errorCode(() => edit(withPhoto, { type: "import_asset", asset: photo }))).toBe("EDIT_REFUSED");
    expect(errorCode(() => edit(doc, { type: "import_asset", asset: { ...photo, kind: "text" as AssetInput["kind"] } }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(doc, { type: "import_asset", asset: { ...photo, duration: 0 } }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(doc, { type: "import_asset", asset: { ...photo, name: " " } }))).toBe("BAD_DATA");
    expect(errorCode(() => edit(doc, { type: "import_asset", asset: { ...photo, role: 5 as unknown as string } }))).toBe("BAD_DATA");

    const add = (clipInput: ClipInput, base = withPhoto) => errorCode(() => edit(base, { type: "add_clip", clip: clipInput }));
    expect(add(clipOn("x", "asset-photo", "video-main", 11, 5.5))).toBe("OUT_OF_RANGE"); // 照片素材只有 5 秒
    expect(add(clipOn("x", "asset-photo", "video-main", 10, 2))).toBe("OVERLAP");
    expect(add(clipOn("x", "asset-photo", "audio-main", 0, 2))).toBe("TRACK_KIND");
    expect(add(clipOn("x", "asset-missing", "video-main", 11, 2))).toBe("NOT_FOUND");
    expect(add(clipOn("x", "asset-photo", "video-nope", 11, 2))).toBe("NOT_FOUND");
    expect(add(clipOn("x", "asset-photo", "caption-main", 11, 2))).toBe("BLOCKED");
    expect(add(clipOn("clip-n2", "asset-photo", "video-main", 11, 2))).toBe("EDIT_REFUSED");
    expect(add(clipOn("x", "asset-photo", "video-main", 11, 2, { creative: { effectPresetIds: [] } }))).toBe("BLOCKED");
    expect(add(clipOn("x", "asset-photo", "video-main", 11, 2, { transform: { x: 0, y: 0, scale: 0, rotation: 0, opacity: 1 } }))).toBe("OUT_OF_RANGE");
    expect(add(clipOn("x", "asset-photo", "video-main", 11, 2, { color: { ...(clipOn("y", "", "", 0, 1).color as JsonObject), contrast: 0 } }))).toBe("OUT_OF_RANGE");
    expect(add(clipOn("x", "asset-photo", "video-main", -1, 2))).toBe("OUT_OF_RANGE");

    const audio = asset("asset-song", "audio", 30);
    expect(errorCode(() => edit(doc, addBatch(audio, clipOn("song", "asset-song", "video-main", 11, 3))))).toBe("TRACK_KIND");
    expect(asObjects(doc.assets).some((item) => item.id === "asset-song")).toBe(false);

    const advanced = load("advanced");
    const logo = { ...clipOn("x", "asset-main", "video-locked", 30, 1) };
    expect(errorCode(() => edit(advanced, { type: "add_clip", clip: logo }))).toBe("BLOCKED");
  });
});

describe("set_clip_creative（轉場）", () => {
  const fade = { presetId: "luma_fade", duration: 0.35 };
  const between = (preset = fade): EditCommand => ({
    type: "batch",
    label: "轉場",
    commands: [
      { type: "set_clip_creative", clipId: "clip-n2", patch: { transitionOut: preset } },
      { type: "set_clip_creative", clipId: "clip-n4", patch: { transitionIn: preset } },
    ],
  });

  it("相鄰兩段之間加轉場：前一段的離場＋後一段的入場一起加；原文件不變、沒有 creative 的片段照 Editkin 補上 effectPresetIds", () => {
    const doc = phone();
    const before = JSON.stringify(doc);
    const next = edit(doc, between());
    expect(JSON.stringify(doc)).toBe(before);
    expect(creative(next, "clip-n2")).toEqual({ effectPresetIds: [], transitionOut: fade });
    expect(creative(next, "clip-n4")).toEqual({ effectPresetIds: [], transitionIn: fade });
    // 只動 creative：時間、素材、其他欄位都不變，沒動到的軌道共用同一個物件。
    expect(withoutCreative(clip(next, "clip-n2"))).toEqual(withoutCreative(clip(doc, "clip-n2")));
    expect(track(next, "audio-main")).toBe(track(doc, "audio-main"));
    expect(errorsOf(next)).toEqual([]);
    expect(parseEditkinText(serializeEditkin(next)).ok).toBe(true);
  });

  it("null 移除、沒寫的不動；電腦版設的濾鏡與特效樣式原封保留", () => {
    const doc = withCreative(phone(), "clip-n4", { lookPresetId: "film_warm", effectPresetIds: ["glow"] });
    const added = edit(doc, between({ presetId: "chromatic_whip_cut", duration: 0.5 }));
    const untouched = edit(added, { type: "set_clip_creative", clipId: "clip-n4", patch: {} });
    expect(creative(untouched, "clip-n4")).toEqual({ lookPresetId: "film_warm", effectPresetIds: ["glow"], transitionIn: { presetId: "chromatic_whip_cut", duration: 0.5 } });
    const removed = edit(added, { type: "set_clip_creative", clipId: "clip-n4", patch: { transitionIn: null } });
    expect(creative(removed, "clip-n4")).toEqual({ lookPresetId: "film_warm", effectPresetIds: ["glow"] });
    // 前一段的離場轉場不受影響：介面要成對移除（同一個批次）。
    expect(creative(removed, "clip-n2")?.transitionOut).toEqual({ presetId: "chromatic_whip_cut", duration: 0.5 });
    const both = edit(added, { type: "batch", label: "移除轉場", commands: [
      { type: "set_clip_creative", clipId: "clip-n2", patch: { transitionOut: null } },
      { type: "set_clip_creative", clipId: "clip-n4", patch: { transitionIn: null } },
    ] });
    expect(creative(both, "clip-n2")).toEqual({ effectPresetIds: [] });
    expect(errorsOf(both)).toEqual([]);
  });

  it("長度剛好 1 格與 2 秒都可以；比片段長時夾到片段長度（和 Editkin 一樣）", () => {
    const doc = phone();
    expect(creative(edit(doc, between({ presetId: "luma_fade", duration: 1 / 30 })), "clip-n4")?.transitionIn).toEqual({ presetId: "luma_fade", duration: 1 / 30 });
    expect(creative(edit(doc, between({ presetId: "luma_fade", duration: 2 })), "clip-n4")?.transitionIn).toEqual({ presetId: "luma_fade", duration: 2 });
    // 第一段切成 0～1 秒＋1～4 秒，1 秒那段加 1.5 秒的入場轉場：存成 1 秒。
    const split = edit(doc, { type: "split_clip", clipId: "clip-n2", at: 1, newClipId: "clip-short" });
    const short = edit(split, { type: "split_clip", clipId: "clip-short", at: 2, newClipId: "clip-rest" });
    const next = edit(short, { type: "set_clip_creative", clipId: "clip-short", patch: { transitionIn: { presetId: "luma_fade", duration: 1.5 } } });
    expect(creative(next, "clip-short")?.transitionIn).toEqual({ presetId: "luma_fade", duration: 1 });
    expect(errorsOf(next)).toEqual([]);
  });

  it("沒有緊接著的片段、長度不合理、沒選樣式、軌道鎖定：拒絕，整批不生效", () => {
    const doc = phone();
    const set = (clipId: string, patch: Parameters<typeof creativeCommand>[1], base = doc) => errorCode(() => edit(base, creativeCommand(clipId, patch)));
    expect(set("clip-n2", { transitionIn: fade })).toBe("NOT_ADJACENT"); // 第一段沒有前一段
    expect(set("clip-n4", { transitionOut: fade })).toBe("NOT_ADJACENT"); // 最後一段沒有下一段
    const gap = edit(doc, { type: "move_clip", clipId: "clip-n4", timelineStart: 5 });
    expect(set("clip-n2", { transitionOut: fade }, gap)).toBe("NOT_ADJACENT");
    expect(set("clip-n4", { transitionIn: fade }, gap)).toBe("NOT_ADJACENT");
    expect(set("clip-n4", { transitionIn: { presetId: "luma_fade", duration: 2.5 } })).toBe("OUT_OF_RANGE");
    expect(set("clip-n4", { transitionIn: { presetId: "luma_fade", duration: 0.01 } })).toBe("OUT_OF_RANGE");
    expect(set("clip-n4", { transitionIn: { presetId: "luma_fade", duration: Number.NaN } })).toBe("BAD_DATA");
    expect(set("clip-n4", { transitionIn: { presetId: " ", duration: 0.35 } })).toBe("BAD_DATA");
    expect(set("clip-missing", { transitionIn: fade })).toBe("NOT_FOUND");
    expect(errorCode(() => edit(load("advanced"), creativeCommand("clip-locked", { transitionIn: null })))).toBe("BLOCKED");

    const half: EditCommand = { type: "batch", label: "轉場", commands: [creativeCommand("clip-n2", { transitionOut: fade }), creativeCommand("clip-n4", { transitionOut: fade })] };
    expect(errorCode(() => edit(doc, half))).toBe("NOT_ADJACENT");
    expect(creative(doc, "clip-n2")).toBeUndefined();
  });

  it("刪掉或移開後面那段：前一段的離場轉場跟著拿掉，Editkin 才打得開", () => {
    const withFade = edit(phone(), between());
    const deleted = edit(withFade, { type: "delete_clip", clipId: "clip-n4" });
    expect(creative(deleted, "clip-n2")).toEqual({ effectPresetIds: [] });
    const moved = edit(withFade, { type: "move_clip", clipId: "clip-n4", timelineStart: 6 });
    expect(creative(moved, "clip-n2")).toEqual({ effectPresetIds: [] });
    expect(creative(moved, "clip-n4")).toEqual({ effectPresetIds: [] });
    expect(errorsOf(moved)).toEqual([]);
  });
});

describe("set_clip_color（濾鏡／調色）", () => {
  const color = (doc: JsonObject, id: string) => clip(doc, id).color as JsonObject;

  it("只改寫到的值、其他不動；原文件不變、其他片段與軌道共用同一個物件", () => {
    const doc = phone();
    const before = JSON.stringify(doc);
    const original = color(doc, "clip-n2");
    const next = edit(doc, { type: "set_clip_color", clipId: "clip-n2", patch: { saturation: 1.35, contrast: 1.08 } });
    expect(JSON.stringify(doc)).toBe(before);
    expect(color(next, "clip-n2")).toEqual({ ...original, saturation: 1.35, contrast: 1.08 });
    // 欄位順序照原本的（合併，不是整組換掉），存出來的檔差異最小。
    expect(Object.keys(color(next, "clip-n2"))).toEqual(Object.keys(original));
    expect(clip(next, "clip-n4")).toBe(clip(doc, "clip-n4"));
    expect(track(next, "audio-main")).toBe(track(doc, "audio-main"));
    const back = edit(next, { type: "set_clip_color", clipId: "clip-n2", patch: { saturation: 1, contrast: 1 } });
    expect(color(back, "clip-n2")).toEqual(original);
    expect(errorsOf(next)).toEqual([]);
    expect(parseEditkinText(serializeEditkin(next)).ok).toBe(true);
  });

  it("範圍邊界照 Editkin：剛好在邊界可以、超出拒絕；沒有調色資料的舊片段補上預設值再合併", () => {
    const doc = phone();
    const set = (patch: Record<string, unknown>, base = doc) => edit(base, { type: "set_clip_color", clipId: "clip-n2", patch: patch as never });
    expect(color(set({ contrast: 0.1, saturation: 3, hue: -180, exposure: 5, pivot: 0.9, whiteBalanceBlue: -4 }), "clip-n2")).toMatchObject({ contrast: 0.1, saturation: 3, hue: -180, exposure: 5, pivot: 0.9, whiteBalanceBlue: -4 });
    for (const patch of [{ contrast: 0.09 }, { contrast: 3.01 }, { saturation: -0.01 }, { hue: 181 }, { exposure: -5.5 }, { pivot: 0.95 }, { temperature: 1.2 }, { whiteBalanceRed: 4.5 }]) {
      expect(errorCode(() => set(patch))).toBe("OUT_OF_RANGE");
    }
    expect(errorCode(() => set({ brightness: Number.NaN }))).toBe("BAD_DATA");
    expect(errorCode(() => set({ brightness: Number.POSITIVE_INFINITY }))).toBe("BAD_DATA");
    expect(errorCode(() => set({ brightness: "0.1" }))).toBe("BAD_DATA");
    expect(errorCode(() => set({ glow: 1 }))).toBe("BAD_DATA");
    const legacy = (() => {
      const { color: _color, ...rest } = clip(doc, "clip-n2");
      const tracks = asObjects(doc.tracks).map((item) => ({ ...item, clips: asObjects(item.clips).map((candidate) => (candidate.id === "clip-n2" ? rest : candidate)) }));
      return { ...doc, tracks };
    })();
    expect(color(set({ tint: 0.2 }, legacy), "clip-n2")).toEqual({
      brightness: 0, contrast: 1, saturation: 1, hue: 0, exposure: 0, temperature: 0, tint: 0.2,
      whiteBalanceRed: 0, whiteBalanceGreen: 0, whiteBalanceBlue: 0, pivot: 0.5, shadows: 0, highlights: 0, blacks: 0, whites: 0,
    });
  });

  it("鎖定的軌道、有關鍵影格動畫的片段、找不到片段：拒絕；批次裡有一個不行就整批不生效", () => {
    const advanced = load("advanced");
    expect(errorCode(() => edit(advanced, { type: "set_clip_color", clipId: "clip-locked", patch: { saturation: 0 } }))).toBe("BLOCKED");
    expect(errorCode(() => edit(advanced, { type: "set_clip_color", clipId: "clip-animated", patch: { saturation: 0 } }))).toBe("BLOCKED");
    expect(errorCode(() => edit(advanced, { type: "set_clip_color", clipId: "clip-missing", patch: { saturation: 0 } }))).toBe("NOT_FOUND");
    const doc = phone();
    const all: EditCommand = { type: "batch", label: "套用到全部片段", commands: [
      { type: "set_clip_color", clipId: "clip-n2", patch: { saturation: 0 } },
      { type: "set_clip_color", clipId: "clip-n4", patch: { saturation: -1 } },
    ] };
    expect(errorCode(() => edit(doc, all))).toBe("OUT_OF_RANGE");
    expect(color(doc, "clip-n2").saturation).toBe(1);
  });

  it("新版 Editkin 多出來的調色欄位原封保留，不擋修改", () => {
    const doc = phone();
    const tracks = asObjects(doc.tracks).map((item) => ({ ...item, clips: asObjects(item.clips).map((candidate) => (candidate.id === "clip-n2" ? { ...candidate, color: { ...(candidate.color as JsonObject), filmGrain: 0.3 } } : candidate)) }));
    const next = edit({ ...doc, tracks }, { type: "set_clip_color", clipId: "clip-n2", patch: { temperature: 0.4 } });
    expect(color(next, "clip-n2")).toMatchObject({ filmGrain: 0.3, temperature: 0.4 });
  });
});

/** 把某個片段換成 change 的結果（測試用：做出舊檔、新版欄位等起始狀態）。 */
function withClip(doc: JsonObject, id: string, change: (clip: JsonObject) => JsonObject): JsonObject {
  const tracks = asObjects(doc.tracks).map((item) => ({ ...item, clips: asObjects(item.clips).map((candidate) => (candidate.id === id ? change(candidate) : candidate)) }));
  return { ...doc, tracks };
}

describe("update_clip_transform（位置、縮放、旋轉、不透明度）", () => {
  const transform = (doc: JsonObject, id: string) => clip(doc, id).transform as JsonObject;
  const move = (doc: JsonObject, patch: Record<string, unknown>, clipId = "clip-n2") => edit(doc, { type: "update_clip_transform", clipId, patch: patch as never });

  it("只改寫到的值、欄位順序不變；原文件不變、其他片段與軌道共用同一個物件", () => {
    const doc = phone();
    const before = JSON.stringify(doc);
    const original = transform(doc, "clip-n2");
    const next = move(doc, { scale: 1.78, x: -120.5, rotation: 90 });
    expect(JSON.stringify(doc)).toBe(before);
    expect(transform(next, "clip-n2")).toEqual({ ...original, scale: 1.78, x: -120.5, rotation: 90 });
    expect(Object.keys(transform(next, "clip-n2"))).toEqual(Object.keys(original));
    expect(clip(next, "clip-n4")).toBe(clip(doc, "clip-n4"));
    expect(track(next, "audio-main")).toBe(track(doc, "audio-main"));
    expect(transform(move(next, { scale: 1, x: 0, rotation: 0 }), "clip-n2")).toEqual(original);
    expect(errorsOf(next)).toEqual([]);
    expect(parseEditkinText(serializeEditkin(next)).ok).toBe(true);
  });

  it("範圍照 Editkin：縮放要大於 0、不透明度 0～1、旋轉與位置不限大小但要是數字", () => {
    const doc = phone();
    expect(transform(move(doc, { scale: 0.001, opacity: 0, rotation: -720, x: 5000, y: -5000 }), "clip-n2")).toMatchObject({ scale: 0.001, opacity: 0, rotation: -720, x: 5000, y: -5000 });
    expect(transform(move(doc, { opacity: 1 }), "clip-n2").opacity).toBe(1);
    for (const patch of [{ scale: 0 }, { scale: -1 }, { opacity: -0.01 }, { opacity: 1.01 }]) expect(errorCode(() => move(doc, patch))).toBe("OUT_OF_RANGE");
    for (const patch of [{ x: Number.NaN }, { rotation: Number.POSITIVE_INFINITY }, { scale: "2" }, { skew: 3 }]) expect(errorCode(() => move(doc, patch))).toBe("BAD_DATA");
  });

  it("沒有位置資料或缺欄位的舊片段：補上 Editkin 的預設值再合併；新版欄位原封保留", () => {
    const doc = phone();
    const legacy = withClip(doc, "clip-n2", ({ transform: _transform, ...rest }) => rest);
    expect(transform(move(legacy, { y: 40 }), "clip-n2")).toEqual({ y: 40, x: 0, scale: 1, rotation: 0, opacity: 1 });
    const partial = withClip(doc, "clip-n2", (item) => ({ ...item, transform: { x: 10, y: 0, scale: 2, anchorX: 0.25 } }));
    expect(transform(move(partial, { rotation: 15 }), "clip-n2")).toEqual({ x: 10, y: 0, scale: 2, anchorX: 0.25, rotation: 15, opacity: 1 });
  });

  it("鎖定的軌道、有動畫的片段、找不到片段：拒絕；批次（套用到全部）有一個不行就整批不生效", () => {
    const advanced = load("advanced");
    expect(errorCode(() => move(advanced, { scale: 2 }, "clip-locked"))).toBe("BLOCKED");
    expect(errorCode(() => move(advanced, { scale: 2 }, "clip-animated"))).toBe("BLOCKED");
    expect(errorCode(() => move(advanced, { scale: 2 }, "clip-missing"))).toBe("NOT_FOUND");
    const doc = phone();
    const all: EditCommand = { type: "batch", label: "套用到全部片段", commands: [
      { type: "update_clip_transform", clipId: "clip-n2", patch: { scale: 1.5 } },
      { type: "update_clip_transform", clipId: "clip-n4", patch: { scale: 0 } },
    ] };
    expect(errorCode(() => edit(doc, all))).toBe("OUT_OF_RANGE");
    expect(transform(doc, "clip-n2").scale).toBe(1);
  });
});

describe("set_project_resolution（畫面比例）", () => {
  const resize = (doc: JsonObject, width: number, height: number) => edit(doc, { type: "set_project_resolution", width, height });
  const graphic = (overrides: JsonObject = {}): JsonObject => ({
    schema: "hao.motion-composition/v1", id: "mg-1", name: "標題", kind: "title", text: "澎湖", timelineStart: 1, duration: 2,
    x: 0.5, y: 0.2, width: 0.6, fontSize: 72, textColor: "#FFFFFF", backgroundColor: "#00000000", accentColor: "#FFCC00",
    animation: "fade", offsetX: 0, offsetY: 0, ...overrides,
  });

  it("只換畫布寬高：片段、字幕、字幕樣式都不動（素材照樣等比例放進新畫布）", () => {
    const doc = phone();
    const next = resize(doc, 1080, 1080);
    expect([next.width, next.height]).toEqual([1080, 1080]);
    expect(next.tracks).toBe(doc.tracks);
    expect(next.captionStyle).toBe(doc.captionStyle);
    expect(Object.keys(next)).toEqual(Object.keys(doc));
    expect(errorsOf(next)).toEqual([]);
    expect(parseEditkinText(serializeEditkin(next)).ok).toBe(true);
  });

  it("高度改變時，動態圖卡的字級、字距、外框、陰影、圓角、縮字下限、行距照「新高 ÷ 舊高」縮放（小數 6 位、有下限）", () => {
    const doc = { ...load("penghu-trip"), motionGraphics: [
      graphic({ letterSpacing: -3, outlineWidth: 2, shadowDepth: 0.5, cornerRadius: 12 }),
      graphic({ id: "mg-2", schema: "hao.motion-composition/v2", fontSize: 10, layoutV2: { minFontSize: 9, lineGap: 4, maxLines: 2, align: "center", safeArea: { top: 0, right: 0, bottom: 0, left: 0 } } }),
    ] };
    const portrait = resize(doc, 1080, 1920);
    const [title, card] = asObjects(portrait.motionGraphics);
    expect(title).toMatchObject({ fontSize: 128, letterSpacing: -5.333333, outlineWidth: 3.555556, shadowDepth: 0.888889, cornerRadius: 21.333333, x: 0.5, width: 0.6 });
    expect(card).toMatchObject({ fontSize: 17.777778, layoutV2: { minFontSize: 16, lineGap: 7.111111, maxLines: 2 } });
    // 縮小：縮字下限最小 8，結果比字級大，Editkin 存不了檔，手機先擋。
    expect(errorCode(() => resize(doc, 1280, 720))).toBe("OUT_OF_RANGE");
    const plain = { ...doc, motionGraphics: [graphic({ fontSize: 0.4, outlineWidth: 1 })] };
    expect(asObjects(resize(plain, 640, 360).motionGraphics)[0]).toMatchObject({ fontSize: 1, outlineWidth: 0.333333 });
    // 寬度改、高度不變：不縮放（Editkin 只看高度）。
    expect(resize(doc, 1440, 1080).motionGraphics).toBe(doc.motionGraphics);
  });

  it("放大後外框、陰影超出 Editkin 上限：拒絕；寬高不是正整數：拒絕", () => {
    const doc = { ...load("penghu-trip"), motionGraphics: [graphic({ outlineWidth: 20 })] };
    expect(errorCode(() => resize(doc, 1080, 1920))).toBe("OUT_OF_RANGE");
    expect(resize({ ...doc, motionGraphics: [graphic({ outlineWidth: 16 })] }, 1080, 1920).height).toBe(1920);
    for (const [width, height] of [[0, 1080], [1080, -1], [1080.5, 1920], [Number.NaN, 1080]] as const) {
      expect(errorCode(() => resize(phone(), width, height))).toBe("OUT_OF_RANGE");
    }
  });

  it("有浮動畫框的片段：版面跟畫布比例綁在一起，請在電腦上改", () => {
    const doc = withClip(phone(), "clip-n4", (item) => ({ ...item, floatingFrame: { aspect: "portrait" } }));
    expect(errorCode(() => resize(doc, 1920, 1080))).toBe("BLOCKED");
  });
});

describe("字幕", () => {
  it("新增：時間對齊影格、依開始時間排序、自動產生 id", () => {
    const doc = load("penghu-trip");
    const result = applyEdit(doc, { type: "add_caption", caption: { text: "新字幕", start: 3.01, duration: 1.99 } }, { idFactory: sequentialIds() });
    expect(result.command).toEqual({ type: "add_caption", caption: { id: "caption-test-1", text: "新字幕", start: 3.01, duration: 1.99 } });
    expect(asObjects(result.doc.captions)[1]).toEqual({ id: "caption-test-1", text: "新字幕", start: 3, duration: 2 });
    expect(result.doc.tracks).toBe(doc.tracks);
  });

  it("新增時空白、重複 id、時間不合法都拒絕", () => {
    const doc = load("penghu-trip");
    expect(errorCode(() => edit(doc, { type: "add_caption", caption: { text: "  ", start: 1, duration: 1 } }))).toBe("EMPTY_TEXT");
    expect(() => edit(doc, { type: "add_caption", caption: { id: "caption-1", text: "a", start: 1, duration: 1 } })).toThrow("已存在");
    expect(errorCode(() => edit(doc, { type: "add_caption", caption: { text: "a", start: -1, duration: 1 } }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(doc, { type: "add_caption", caption: { text: "a", start: 1, duration: 0.01 } }))).toBe("OUT_OF_RANGE");
  });

  it("修改文字、加上再移除翻譯、改時間後重新排序", () => {
    const doc = load("penghu-trip");
    const withTranslation = edit(doc, { type: "update_caption", captionId: "caption-2", patch: { text: "坐船出海", translation: { text: "Boat trip", language: "en" } } });
    const caption = asObjects(withTranslation.captions)[1]!;
    expect(Object.keys(caption)).toEqual(["id", "text", "start", "duration", "translation"]);
    expect(caption).toMatchObject({ text: "坐船出海", translation: { text: "Boat trip", language: "en" } });
    const removed = edit(withTranslation, { type: "update_caption", captionId: "caption-2", patch: { translation: null } });
    expect(Object.keys(asObjects(removed.captions)[1]!)).toEqual(["id", "text", "start", "duration"]);
    const moved = edit(removed, { type: "update_caption", captionId: "caption-4", patch: { start: 0.1 } });
    expect(asObjects(moved.captions).map((item) => item.id)).toEqual(["caption-4", "caption-1", "caption-2", "caption-3"]);
    expect(errorCode(() => edit(doc, { type: "update_caption", captionId: "caption-2", patch: { text: "" } }))).toBe("EMPTY_TEXT");
    expect(errorCode(() => edit(doc, { type: "update_caption", captionId: "nope", patch: { text: "a" } }))).toBe("NOT_FOUND");
  });

  it("刪除字幕", () => {
    const next = edit(load("penghu-trip"), { type: "delete_caption", captionId: "caption-3" });
    expect(asObjects(next.captions).map((item) => item.id)).toEqual(["caption-1", "caption-2", "caption-4"]);
  });

  it("字幕樣式：合併修改、欄位順序不變、不合法的值拒絕", () => {
    const doc = load("penghu-trip");
    const next = edit(doc, { type: "set_caption_style", patch: { fontSize: 60, color: "#FFEE00", bold: false } });
    expect(Object.keys(next.captionStyle as JsonObject)).toEqual(Object.keys(doc.captionStyle as JsonObject));
    expect(next.captionStyle).toMatchObject({ fontSize: 60, color: "#FFEE00", bold: false, outlineWidth: 4 });
    // 第二行翻譯的大小、顏色也是同一個指令。
    expect(edit(doc, { type: "set_caption_style", patch: { translationFontSize: 48, translationColor: "#00FF00" } }).captionStyle)
      .toEqual({ ...(doc.captionStyle as JsonObject), translationFontSize: 48, translationColor: "#00FF00" });
    expect(errorCode(() => edit(doc, { type: "set_caption_style", patch: { translationFontSize: 0 } }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(doc, { type: "set_caption_style", patch: { color: "red" } }))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(doc, { type: "set_caption_style", patch: { alignment: 10 } }))).toBe("OUT_OF_RANGE");
    expect(() => edit(doc, { type: "set_caption_style", patch: {} })).toThrow(EditError);
  });

  it("單句樣式：整組換掉，拿掉後和原本一模一樣；不合法的、不認得的拒絕", () => {
    const doc = load("penghu-trip");
    const own = (style: CaptionLook | null, captionId = "caption-2"): EditCommand => ({ type: "set_caption_own", captionId, patch: { style } });
    const looks = (value: JsonObject) => asObjects(value.captions).map((item) => item.cut);
    const red = edit(doc, own({ color: "#FF0000", scale: 1.5 }));
    expect(looks(red)).toEqual([undefined, { style: { color: "#FF0000", scale: 1.5 } }, undefined, undefined]);
    // 換一組：上一組的大小不會留著。
    expect(looks(edit(red, own({ bold: false })))[1]).toEqual({ style: { bold: false } });
    expect(edit(red, own(null))).toEqual(doc);
    expect(edit(red, own({}))).toEqual(doc);
    expect(errorCode(() => edit(doc, own({ scale: 50 })))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(doc, own({ sparkle: 1 } as never)))).toBe("OUT_OF_RANGE");
    expect(errorCode(() => edit(doc, own({ bold: true }, "nope")))).toBe("NOT_FOUND");
    expect(errorCode(() => edit(doc, { type: "set_caption_own", captionId: "caption-2", patch: { color: "#FF0000" } as never }))).toBe("BAD_DATA");
  });

  it("重點字和單句樣式分開改：改一個不會弄丟另一個；都拿掉和原本一模一樣", () => {
    const doc = load("penghu-trip");
    const own = (patch: CaptionOwnPatch): EditCommand => ({ type: "set_caption_own", captionId: "caption-2", patch });
    const ownOf = (value: JsonObject) => asObjects(value.captions)[1]!.cut;
    const marked = edit(doc, own({ marks: ["海邊"] }));
    expect(ownOf(marked)).toEqual({ marks: ["海邊"] });
    const both = edit(marked, own({ style: { scale: 1.5 } }));
    expect(ownOf(both)).toEqual({ marks: ["海邊"], style: { scale: 1.5 } });
    expect(ownOf(edit(both, own({ marks: ["夕陽", "海邊"] })))).toEqual({ marks: ["夕陽", "海邊"], style: { scale: 1.5 } });
    expect(ownOf(edit(both, own({ style: null })))).toEqual({ marks: ["海邊"] });
    for (const nothing of [null, []]) expect(ownOf(edit(both, own({ marks: nothing })))).toEqual({ style: { scale: 1.5 } });
    expect(edit(both, own({ marks: null, style: null }))).toEqual(doc);
    expect(errorCode(() => edit(doc, own({ marks: ["長".repeat(61)] })))).toBe("OUT_OF_RANGE");
    // 沒說要改哪一個：兩個都不動。
    expect(edit(both, own({}))).toEqual(both);
  });

  it("單句樣式、重點字跟著那一句走：改字、剪空白、變速、插入空位、複製片段都留著", () => {
    const phone = createPhoneProject([{ name: "a.MOV", duration: 8, width: 1080, height: 1920 }], { name: "測試", newId: () => "a" }).doc;
    const doc: JsonObject = { ...phone, captions: [{ id: "c1", text: "重點", start: 5, duration: 1, cut: { style: { alignment: 5 }, marks: ["重點"] } }] };
    const commands: EditCommand[] = [
      { type: "update_caption", captionId: "c1", patch: { text: "改過", start: 1 } },
      { type: "smart_cut_clip", clipId: "clip-a", keepRanges: [{ start: 2, end: 8 }], segmentIds: ["clip-a"] },
      { type: "set_clip_speed", clipId: "clip-a", speed: { rate: 2 } },
      { type: "insert_gap", at: 0, seconds: 2 },
      { type: "duplicate_clip", clipId: "clip-a", newClipId: "clip-b" },
    ];
    for (const command of commands) {
      const captions = asObjects(edit(doc, command).captions);
      expect(captions.length, command.type).toBeGreaterThan(0);
      for (const caption of captions) expect(caption.cut, command.type).toEqual({ style: { alignment: 5 }, marks: ["重點"] });
    }
  });

  it("逐字變色存在專案上，和背景互不影響；拿掉就乾淨", () => {
    const doc = load("penghu-trip");
    const both = edit(edit(doc, { type: "set_project_own", patch: { backdrop: "blur" } }), { type: "set_project_own", patch: { karaoke: { mode: "word", color: "#FFE14D" } } });
    expect(both.cut).toEqual({ backdrop: "blur", karaoke: { mode: "word", color: "#FFE14D" } });
    expect(edit(both, { type: "set_project_own", patch: { karaoke: null } }).cut).toEqual({ backdrop: "blur" });
    expect(errorCode(() => edit(doc, { type: "set_project_own", patch: { karaoke: { mode: "word", color: "yellow" } as never } }))).toBe("OUT_OF_RANGE");
  });

  it("重點字的顏色、大小存在專案上，和逐字變色互不影響；拿掉就回到預設", () => {
    const doc = load("penghu-trip");
    const word = edit(doc, { type: "set_project_own", patch: { karaoke: { mode: "word", color: "#FFE14D" } } });
    const both = edit(word, { type: "set_project_own", patch: { emphasis: { color: null, scale: 1.6 } } });
    expect(both.cut).toEqual({ karaoke: { mode: "word", color: "#FFE14D" }, emphasis: { color: null, scale: 1.6 } });
    expect(edit(both, { type: "set_project_own", patch: { emphasis: null } })).toEqual(word);
    for (const emphasis of [{ color: "red", scale: 1.5 }, { color: null, scale: 3 }]) expect(errorCode(() => edit(doc, { type: "set_project_own", patch: { emphasis: emphasis as never } }))).toBe("OUT_OF_RANGE");
  });
});

describe("旁白稿", () => {
  it("存在專案上，和其他設定互不影響；清空就拿掉，太長的不收", () => {
    const doc = load("penghu-trip");
    const blurred = edit(doc, { type: "set_project_own", patch: { backdrop: "blur" } });
    const written = edit(blurred, { type: "set_project_own", patch: { script: "今天去澎湖。\n海水很清。" } });
    expect(written.cut).toEqual({ backdrop: "blur", script: "今天去澎湖。\n海水很清。" });
    expect(edit(written, { type: "set_project_own", patch: { script: null } })).toEqual(blurred);
    expect(errorCode(() => edit(doc, { type: "set_project_own", patch: { script: "字".repeat(3001) } }))).toBe("OUT_OF_RANGE");
  });
});

describe("相容性保護", () => {
  it("新版專案改一句字幕：輸出只差那一行，新版欄位一個位元組都不動", () => {
    const text = fixtureText("newer-schema.editkin.json");
    const parsed = parseEditkinText(text);
    if (!parsed.ok) throw new Error(parsed.message);
    const next = edit(parsed.doc, { type: "update_caption", captionId: "caption-1", patch: { text: "改過的字幕" } });
    const out = serializeEditkin(next, parsed.formatting).split("\n");
    const original = text.split("\n");
    expect(out.length).toBe(original.length);
    const changed = out.flatMap((line, index) => (line === original[index] ? [] : [index]));
    expect(changed).toHaveLength(1);
    expect(out[changed[0]!]).toContain("改過的字幕");
  });

  it("看不出版本的文件只能檢視", () => {
    const doc = load("penghu-trip");
    const { schemaVersion: _drop, ...unknown } = doc;
    expect(errorCode(() => edit(unknown, { type: "move_clip", clipId: "clip-beach", timelineStart: 1 }))).toBe("READ_ONLY");
    expect(errorCode(() => edit(unknown, { type: "update_caption", captionId: "caption-1", patch: { text: "a" } }))).toBe("READ_ONLY");
  });

  it("原檔本來就有的問題不擋其他修改，但不能製造新問題", () => {
    const doc = load("penghu-trip");
    const assets = asObjects(doc.assets).map((asset) => (asset.id === "asset-boat" ? { ...asset, duration: 3 } : asset));
    const broken = { ...doc, assets };
    expect(errorsOf(broken)).toEqual(["clip-bounds|clip-boat"]);
    expect(() => edit(broken, { type: "update_caption", captionId: "caption-1", patch: { text: "照樣能改" } })).not.toThrow();
    expect(errorCode(() => edit(doc, { type: "move_clip", clipId: "clip-boat", timelineStart: 3 }))).toBe("WOULD_BREAK_EDITKIN");
  });
});

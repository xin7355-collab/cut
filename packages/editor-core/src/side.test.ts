import { describe, expect, it } from "vitest";
import {
  asObjects, chromaKeyJson, createPhoneProject, DEFAULT_KEYS, followOf, newMediaAsset, sideJson, sideOf, steadyJson, steadyOf, timingOf, type JsonObject, type SideBySide,
} from "@cut/project-adapter";
import { applyEdit, EditError, type AssetInput, type ClipOwnPatch, type EditCommand } from "./index";

let ids = 0;
const edit = (doc: JsonObject, ...commands: EditCommand[]): JsonObject =>
  applyEdit(doc, commands.length === 1 ? commands[0]! : { type: "batch", label: "測試", commands }, { idFactory: (prefix) => `${prefix}-new-${++ids}` }).doc;

/** 主軌：a 是 0～4 秒、b 是 4～10 秒；另外匯入兩張照片、一首歌（沒有放上去）。 */
function project(): JsonObject {
  let next = 0;
  ids = 0;
  const made = createPhoneProject([
    { name: "a.MOV", duration: 4, width: 1080, height: 1920 }, { name: "b.MOV", duration: 6, width: 1080, height: 1920 },
  ], { name: "測試", newId: () => `n${++next}` }).doc;
  return edit(made, asset("p1", "image"), asset("p2", "image"), asset("song", "audio"));
}
const asset = (id: string, kind: AssetInput["kind"], duration = 5): EditCommand =>
  ({ type: "import_asset", asset: newMediaAsset({ id, name: id, kind, duration, ...(kind === "audio" ? {} : { width: 400, height: 600 }) }) as unknown as AssetInput });
const [A, B, ASSET_A, ASSET_B] = ["clip-n2", "clip-n4", "asset-n1", "asset-n3"] as const;
const clipOf = (doc: JsonObject, id: string) => asObjects(doc.tracks).flatMap((track) => asObjects(track.clips)).find((clip) => clip.id === id)!;
const own = (clipId: string, patch: ClipOwnPatch): EditCommand => ({ type: "set_clip_own", clipId, patch });
const beside = (patch: Partial<SideBySide> = {}): SideBySide => ({ layout: null, at: 0, crop: null, others: [{ asset: ASSET_B, shift: 1.5, crop: null }], line: null, labels: null, ...patch });
const side = (clipId: string, patch: Partial<SideBySide> = {}): EditCommand => own(clipId, { side: sideJson(beside(patch)) });

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof EditError) return error.detail ?? error.code;
    throw error;
  }
  return undefined;
}

describe("並排", () => {
  it("設定、整組換掉、拿掉；不影響變速等其他設定", () => {
    const fast = edit(project(), { type: "set_clip_speed", clipId: A, speed: { rate: 2 } });
    const set = edit(fast, side(A));
    expect([sideOf(clipOf(set, A)), timingOf(clipOf(set, A))]).toEqual([beside(), timingOf(clipOf(fast, A))]);
    const rows = edit(set, side(A, { layout: "rows", others: [{ asset: "p1", shift: 0, crop: null }] }));
    expect(sideOf(clipOf(rows, A))).toEqual(beside({ layout: "rows", others: [{ asset: "p1", shift: 0, crop: null }] }));
    expect(edit(rows, own(A, { side: null }))).toEqual(fast);
  });

  it("切開、修剪、拉長短、變速、複製、換順序之後，每一段都還是並排，差幾秒不變", () => {
    const doc = edit(project(), side(A));
    const same = (after: JsonObject, ...clips: string[]) => expect(clips.map((id) => sideOf(clipOf(after, id)))).toEqual(clips.map(() => beside()));
    same(edit(doc, { type: "split_clip", clipId: A, at: 2, newClipId: "right" }), A, "right");
    same(edit(doc, { type: "smart_cut_clip", clipId: A, keepRanges: [{ start: 0, end: 1 }, { start: 3, end: 4 }], segmentIds: [A, "tail"] }), A, "tail");
    same(edit(doc, { type: "resize_clip", clipId: A, edge: "start", seconds: 1 }), A);
    same(edit(doc, { type: "set_clip_speed", clipId: A, speed: { rate: 2, reverse: true } }), A);
    same(edit(doc, { type: "freeze_frame", clipId: A, at: 1, seconds: 1, freezeId: "hold", rightId: "right" }), A, "hold", "right");
    same(edit(doc, { type: "duplicate_clip", clipId: A, newClipId: "copy" }), A, "copy");
    same(edit(doc, { type: "reorder_clips", order: [B, A] }), A);
  });

  it("只有主畫面可以；素材要在專案裡、而且是畫面；壞掉的值說得出原因", () => {
    const doc = project();
    expect(code(() => edit(doc, side(A, { others: [{ asset: "gone", shift: 0, crop: null }] })))).toBe("NOT_FOUND");
    expect(code(() => edit(doc, side(A, { others: [{ asset: "song", shift: 0, crop: null }] })))).toBe("NOT_FOUND");
    expect(code(() => edit(doc, side(A, { at: 2 })))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(doc, side("nope")))).toBe("NOT_FOUND");
    const layer: EditCommand = { type: "add_track", track: { id: "over", name: "疊加", kind: "video", locked: false, muted: false, clips: [] } };
    const above: EditCommand = { type: "add_clip", clip: { ...clipOf(doc, A), id: "top", assetId: ASSET_A, trackId: "over" } };
    expect(code(() => edit(doc, layer, above, side("top")))).toBe("not-main");
  });

  it("去背、跟著人的片段要先拿掉那個設定才能並排，並排了也不能再開；同一次改可以", () => {
    const path = [[0, 0.5, 0.5]] as const;
    const green = chromaKeyJson(DEFAULT_KEYS.green);
    const settings: EditCommand[] = [own(A, { cutout: "person" }), own(A, { follow: { path } }), { type: "set_clip_chroma_key", clipId: A, settings: green }];
    for (const setting of settings) {
      expect(code(() => edit(project(), setting, side(A)))).toBe("side");
      expect(code(() => edit(project(), side(A), setting))).toBe("side");
    }
    const cut = edit(project(), own(A, { cutout: "person", behind: "blur" }));
    expect(sideOf(clipOf(edit(cut, own(A, { cutout: null, behind: null, side: sideJson(beside()) })), A))).toEqual(beside());
    // 拿掉綠幕、改別的設定照常。
    expect(code(() => edit(project(), side(A), { type: "set_clip_chroma_key", clipId: A }, own(A, { motion: { from: 1, to: 1.1 } })))).toBeUndefined();
  });
});

describe("換掉畫面（replace_clip_source）", () => {
  const swap = (patch: Partial<Extract<EditCommand, { type: "replace_clip_source" }>> = {}): EditCommand =>
    ({ type: "replace_clip_source", clipId: A, expectedAssetId: ASSET_A, assetId: ASSET_B, sourceStart: 2, ...patch });

  it("只換檔案和起點：位置、長度、濾鏡、轉場、速度都不變，後面的也不動", () => {
    const doc = edit(project(), { type: "set_clip_color", clipId: A, patch: { exposure: 0.5 } }, { type: "set_clip_creative", clipId: A, patch: { transitionOut: { presetId: "luma_fade", duration: 0.5 } } });
    const swapped = edit(doc, swap());
    expect(clipOf(swapped, A)).toEqual({ ...clipOf(doc, A), assetId: ASSET_B, sourceStart: 2 });
    expect(clipOf(swapped, B)).toEqual(clipOf(doc, B));
  });

  it("防手震、跟著人記的是原本那支影片，換了就拿掉；其他自己的設定留著", () => {
    const steady = steadyJson({ zoom: 1.1, times: Float64Array.of(0, 1), x: Float32Array.of(0, 0.01), y: new Float32Array(2), angle: new Float32Array(2) });
    const doc = edit(project(), own(A, { motion: { from: 1, to: 1.2 }, follow: { path: [[0, 0.5, 0.5]] }, steady }));
    expect(steadyOf(clipOf(doc, A))).not.toBeNull();
    const clip = clipOf(edit(doc, swap()), A);
    expect([steadyOf(clip), followOf(clip), clip.cut]).toEqual([null, null, { motion: { from: 1, to: 1.2 } }]);
  });

  it("新的影片剛好夠長可以，少一格就拒絕，不會偷偷縮短；變速的看實際用到幾秒", () => {
    const doc = project();
    expect(code(() => edit(doc, swap({ sourceStart: 2 })))).toBeUndefined();
    expect(code(() => edit(doc, swap({ sourceStart: 2 + 1 / 30 })))).toBe("source");
    const fast = edit(doc, asset("long", "video", 12), { type: "set_clip_speed", clipId: B, speed: { rate: 3 } });
    const from = (sourceStart: number) => swap({ clipId: B, expectedAssetId: ASSET_B, assetId: "long", sourceStart });
    expect([code(() => edit(fast, from(6))), code(() => edit(fast, from(6.01)))]).toEqual([undefined, "source"]);
    // 變速的起點本來就不在整數格上。
    expect(clipOf(edit(fast, from(1.2345)), B).sourceStart).toBe(1.2345);
  });

  it("照片換照片：原本停很久的照樣停那麼久", () => {
    const photo: EditCommand = { type: "add_clip", clip: { ...clipOf(project(), A), id: "still", assetId: "p1", trackId: "video-main", timelineStart: 10, duration: 5 } };
    const doc = edit(project(), photo, { type: "set_still_duration", clipId: "still", seconds: 9 });
    const swapped = edit(doc, swap({ clipId: "still", expectedAssetId: "p1", assetId: "p2", sourceStart: 0 }));
    expect([clipOf(swapped, "still").assetId, clipOf(swapped, "still").duration]).toEqual(["p2", 9]);
    expect(asObjects(swapped.assets).find(({ id }) => id === "p2")!.duration).toBe(9);
  });

  it("畫面上看到的已經不是這一段、同一個素材、找不到、種類不同、起點不對都拒絕", () => {
    const doc = project();
    expect(code(() => edit(doc, swap({ expectedAssetId: ASSET_B })))).toBe("STALE");
    expect(code(() => edit(doc, swap({ assetId: ASSET_A })))).toBe("NO_CHANGE");
    expect(code(() => edit(doc, swap({ assetId: "gone" })))).toBe("NOT_FOUND");
    expect(code(() => edit(doc, swap({ assetId: "p1" })))).toBe("kind");
    expect(code(() => edit(doc, swap({ clipId: "nope" })))).toBe("NOT_FOUND");
    for (const sourceStart of [-1, 0.01, Number.NaN]) expect(code(() => edit(doc, swap({ sourceStart })))).toBe("OUT_OF_RANGE");
  });
});

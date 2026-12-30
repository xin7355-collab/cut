import { describe, expect, it } from "vitest";
import { asObjects, buildView, createPhoneProject, mosaicAt, mosaicPathJson, newMediaAsset, type JsonObject, type MosaicData } from "@cut/project-adapter";
import { applyEdit, commandLabel, EditError, type AssetInput, type EditCommand } from "./index";

let ids = 0;
const edit = (doc: JsonObject, ...commands: EditCommand[]): JsonObject =>
  applyEdit(doc, commands.length === 1 ? commands[0]! : { type: "batch", label: "測試", commands }, { idFactory: (prefix) => `${prefix}-new-${++ids}` }).doc;

/** 一支 60 秒的影片。 */
function project(): JsonObject {
  let next = 0;
  ids = 0;
  return createPhoneProject([{ name: "a.MOV", duration: 60, width: 1920, height: 1080 }], { name: "測試", newId: () => `n${++next}` }).doc;
}
const CLIP = "clip-n2";
const assetOf = (doc: JsonObject) => String(asObjects(doc.assets)[0]!.id);
const flat = (value: number) => Float32Array.of(value, value);
const mosaic: MosaicData = {
  seen: [[0, 60]],
  tracks: [{ id: "face-1", kind: "face", best: 12, ...mosaicPathJson({ times: Float64Array.of(10, 20), x: Float32Array.of(0.2, 0.8), y: flat(0.5), width: flat(0.1), height: flat(0.2), angle: flat(0) }) }],
};
const set = (doc: JsonObject, value: MosaicData | null = mosaic): EditCommand => ({ type: "set_asset_own", assetId: assetOf(doc), patch: { mosaic: value } });
const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof EditError) return error.detail ?? error.code;
    throw error;
  }
  return undefined;
};

describe("馬賽克", () => {
  it("記在素材上：片段再怎麼切、複製、變速，找到的臉都還在；拿掉後檔案和沒用過一樣", () => {
    const doc = project();
    const hidden = edit(doc, set(doc));
    expect(commandLabel(set(doc))).toBe("馬賽克");
    const cut = edit(hidden, { type: "split_clip", clipId: CLIP, at: 15, newClipId: "right" }, { type: "duplicate_clip", clipId: "right" }, { type: "set_clip_speed", clipId: "right", speed: { rate: 2 } });
    const view = buildView(cut);
    expect(view.tracks.flatMap(({ clips }) => clips).length).toBe(3);
    expect(view.assets[0]!.mosaic?.tracks.map(({ path }) => mosaicAt(path, 15)?.x)).toEqual([expect.closeTo(0.5, 3)]);
    // 每一段都是同一支素材：切開的地方不會多存一份。
    expect(cut.assets).toBe(hidden.assets);
    expect(edit(hidden, set(doc, null))).toEqual(doc);
  });

  it("樣子是整個專案一組", () => {
    const plain = project();
    const doc = edit(plain, { type: "set_project_own", patch: { mosaic: { face: "blur", spot: "blocks", grow: 1.5 } } });
    expect(buildView(doc).mosaicStyle).toEqual({ face: "blur", spot: "blocks", grow: 1.5 });
    expect(edit(doc, { type: "set_project_own", patch: { mosaic: null } })).toEqual(plain);
  });

  it("鎖住的軌道也能遮：遮的是影片本身，不是那一段", () => {
    const doc = project();
    const locked: JsonObject = { ...doc, tracks: asObjects(doc.tracks).map((track) => ({ ...track, locked: true })) };
    expect(buildView(edit(locked, set(doc))).assets[0]!.mosaic?.tracks.length).toBe(1);
  });

  it("聲音、不存在的素材、壞掉的資料都拒絕", () => {
    const doc = project();
    const song = newMediaAsset({ id: "song", name: "song.m4a", kind: "audio", duration: 10 }) as unknown as AssetInput;
    const withSong = edit(doc, { type: "import_asset", asset: song });
    expect(code(() => edit(withSong, { type: "set_asset_own", assetId: "song", patch: { mosaic } }))).toBe("no-picture");
    expect(code(() => edit(doc, { type: "set_asset_own", assetId: "nope", patch: { mosaic } }))).toBe("NOT_FOUND");
    expect(code(() => edit(doc, set(doc, { seen: [], tracks: [{ ...mosaic.tracks[0]!, path: "!" }] })))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(doc, { type: "set_asset_own", assetId: assetOf(doc), patch: { other: 1 } as never }))).toBe("BAD_DATA");
    expect(code(() => edit(doc, { type: "set_project_own", patch: { mosaic: { face: "blur", spot: "solid", grow: 99 } } }))).toBe("OUT_OF_RANGE");
  });
});

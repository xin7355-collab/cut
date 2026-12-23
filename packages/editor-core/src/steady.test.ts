import { describe, expect, it } from "vitest";
import { asObjects, createPhoneProject, newMediaAsset, steadyAt, steadyJson, steadyOf, type JsonObject, type SteadyPath } from "@cut/project-adapter";
import { applyEdit, EditError, type AssetInput, type ClipOwnPatch, type EditCommand } from "./index";

let ids = 0;
const edit = (doc: JsonObject, ...commands: EditCommand[]): JsonObject =>
  applyEdit(doc, commands.length === 1 ? commands[0]! : { type: "batch", label: "測試", commands }, { idFactory: (prefix) => `${prefix}-new-${++ids}` }).doc;

/** 一支 60 秒的影片。 */
function project(): JsonObject {
  let next = 0;
  ids = 0;
  return createPhoneProject([{ name: "a.MOV", duration: 60, width: 1920, height: 1080 }], { name: "測試", newId: () => `n${++next}` }).doc;
}
const A = "clip-n2";
const clipOf = (doc: JsonObject, id: string) => asObjects(doc.tracks).flatMap((track) => asObjects(track.clips)).find((clip) => clip.id === id)!;
const own = (clipId: string, patch: ClipOwnPatch): EditCommand => ({ type: "set_clip_own", clipId, patch });

const COUNT = 1800;
const path: SteadyPath = {
  zoom: 1.1,
  times: Float64Array.from({ length: COUNT }, (_, index) => index / 30),
  x: Float32Array.from({ length: COUNT }, (_, index) => Math.round(Math.sin(index / 7) * 4000) / 100_000),
  y: Float32Array.from({ length: COUNT }, (_, index) => Math.round(Math.cos(index / 5) * 2000) / 100_000),
  angle: new Float32Array(COUNT),
};
const steady = steadyJson(path);

describe("防手震", () => {
  it("開、關：關掉後檔案和沒用過一樣，變速等其他設定不受影響", () => {
    const fast = edit(project(), { type: "set_clip_speed", clipId: A, speed: { rate: 2 } });
    const set = edit(fast, own(A, { steady }));
    expect(steadyOf(clipOf(set, A))?.times.length).toBe(COUNT);
    expect(edit(set, own(A, { steady: null }))).toEqual(fast);
  });

  it("切開、自動剪、定格、變速、倒轉後，每一段用到的每一格都還是原來的數值，而且只帶自己那一段", () => {
    const doc = edit(project(), own(A, { steady }));
    const records = (after: JsonObject, id: string, from: number, to: number) => {
      const kept = steadyOf(clipOf(after, id))!;
      for (let time = from; time <= to; time += 0.017) expect(steadyAt(kept, time)).toEqual(steadyAt(path, time));
      return kept.times.length;
    };
    const split = edit(doc, { type: "split_clip", clipId: A, at: 10, newClipId: "right" });
    expect([records(split, A, 0, 10), records(split, "right", 10, 60)]).toEqual([331, 1530]);
    const cut = edit(doc, { type: "smart_cut_clip", clipId: A, keepRanges: [{ start: 0, end: 2 }, { start: 30, end: 33 }, { start: 58, end: 60 }], segmentIds: [A, "b", "c"] });
    expect([records(cut, A, 0, 2), records(cut, "b", 30, 33), records(cut, "c", 58, 60)]).toEqual([91, 151, 90]);
    const fast = edit(doc, { type: "set_clip_speed", clipId: A, speed: { rate: 4, reverse: true } }, { type: "split_clip", clipId: A, at: 5, newClipId: "right" });
    expect([records(fast, A, 40, 60), records(fast, "right", 0, 40)]).toEqual([630, 1231]);
    const frozen = edit(doc, { type: "freeze_frame", clipId: A, at: 20, seconds: 2, freezeId: "hold", rightId: "right" });
    // 停住的那一格也要照樣移，不然定格的瞬間畫面會跳一下。
    expect([records(frozen, A, 0, 20), records(frozen, "hold", 20, 20), records(frozen, "right", 20, 60)]).toEqual([631, 61, 1230]);
    // 修剪不丟。
    expect(steadyOf(clipOf(edit(doc, { type: "trim_clip_end", clipId: A, seconds: 55 }), A))?.times.length).toBe(COUNT);
  });

  it("切成一百多段：檔案不會膨脹", () => {
    const doc = edit(project(), own(A, { steady }));
    const pieces = 120;
    const cut = edit(doc, {
      type: "smart_cut_clip", clipId: A,
      keepRanges: Array.from({ length: pieces }, (_, index) => ({ start: index * 0.5, end: index * 0.5 + 0.4 })),
      segmentIds: Array.from({ length: pieces }, (_, index) => (index ? `p${index}` : A)),
    });
    const size = (value: JsonObject) => JSON.stringify(value).length;
    // 每一段多帶前後各 1 秒；整條都帶的話會是 120 × 19 KB。
    expect(size(cut)).toBeLessThan(250_000);
    expect(size(cut)).toBeGreaterThan(size(doc));
  });

  it("只有影片可以用；壞掉的資料拒絕", () => {
    const code = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        if (error instanceof EditError) return error.detail ?? error.code;
        throw error;
      }
      return undefined;
    };
    const doc = project();
    expect(code(() => edit(doc, own(A, { steady: { ...steady, zoom: 9 } })))).toBe("OUT_OF_RANGE");
    const photo = edit(doc, { type: "import_asset", asset: newMediaAsset({ id: "beach", name: "beach.jpg", kind: "image", duration: 5, width: 400, height: 300 }) as unknown as AssetInput },
      { type: "add_clip", clip: { ...clipOf(doc, A), id: "still", assetId: "beach", trackId: "video-main", timelineStart: 60, duration: 3 } });
    expect(code(() => edit(photo, own("still", { steady })))).toBe("still");
  });
});

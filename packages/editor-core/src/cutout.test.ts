import { describe, expect, it } from "vitest";
import {
  asObjects, behindOf, chromaKeyJson, chromaKeyOf, createPhoneProject, DEFAULT_KEYS, followAt, followOf, isPersonOnly, newMediaAsset, type Behind, type FollowPath, type JsonObject,
} from "@cut/project-adapter";
import { applyEdit, EditError, type AssetInput, type ClipOwnPatch, type EditCommand } from "./index";

let ids = 0;
const edit = (doc: JsonObject, ...commands: EditCommand[]): JsonObject =>
  applyEdit(doc, commands.length === 1 ? commands[0]! : { type: "batch", label: "測試", commands }, { idFactory: (prefix) => `${prefix}-new-${++ids}` }).doc;

/** 兩支影片接在主軌：a 是 0～4 秒（可以改長一點）、b 接著 6 秒。 */
function project(first = 4): JsonObject {
  let next = 0;
  ids = 0;
  const media = [["a.MOV", first], ["b.MOV", 6]].map(([name, duration]) => ({ name: String(name), duration: Number(duration), width: 1920, height: 1080 }));
  return createPhoneProject(media, { name: "測試", newId: () => `n${++next}` }).doc;
}
const [A, B] = ["clip-n2", "clip-n4"] as const;
const clipOf = (doc: JsonObject, id: string) => asObjects(doc.tracks).flatMap((track) => asObjects(track.clips)).find((clip) => clip.id === id)!;
const key = (clipId: string, settings?: JsonObject): EditCommand => ({ type: "set_clip_chroma_key", clipId, ...(settings ? { settings } : {}) });
const own = (clipId: string, patch: ClipOwnPatch): EditCommand => ({ type: "set_clip_own", clipId, patch });
const photo = (id: string): EditCommand => ({ type: "import_asset", asset: newMediaAsset({ id, name: `${id}.jpg`, kind: "image", duration: 5, width: 400, height: 300 }) as unknown as AssetInput });

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof EditError) return error.detail ?? error.code;
    throw error;
  }
  return undefined;
}

describe("綠幕去背", () => {
  const green = chromaKeyJson(DEFAULT_KEYS.green);

  it("設定、改、拿掉；拿掉後檔案和沒用過一樣，轉場不受影響", () => {
    const doc = edit(project(), { type: "set_clip_creative", clipId: B, patch: { transitionIn: { presetId: "luma_fade", duration: 0.5 } } });
    const keyed = edit(doc, key(B, green));
    expect(chromaKeyOf(clipOf(keyed, B))).toEqual(DEFAULT_KEYS.green);
    expect(clipOf(keyed, B).creative).toEqual(clipOf(doc, B).creative);
    expect(clipOf(edit(keyed, key(B, chromaKeyJson(DEFAULT_KEYS.blue))), B).chromaKey).toMatchObject({ screen: "blue" });
    expect(edit(keyed, key(B))).toEqual(doc);
  });

  it("切開、複製後兩段都還是去背的", () => {
    const keyed = edit(project(), key(A, green));
    const split = edit(keyed, { type: "split_clip", clipId: A, at: 2, newClipId: "right" });
    expect([A, "right"].map((id) => chromaKeyOf(clipOf(split, id))?.screen)).toEqual(["green", "green"]);
    const copied = edit(keyed, { type: "duplicate_clip", clipId: A, newClipId: "copy" });
    expect(chromaKeyOf(clipOf(copied, "copy"))).toEqual(DEFAULT_KEYS.green);
  });

  it("不合法、聲音軌、和 ACES 或 2.5D 一起用都拒絕", () => {
    const doc = project();
    expect(code(() => edit(doc, key(A, { ...green, softness: 0 })))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(doc, key("nope", green)))).toBe("NOT_FOUND");
    expect(code(() => edit({ ...doc, colorManagement: { mode: "aces2" } }, key(A, green)))).toBe("chroma-key");
    expect(code(() => edit({ ...doc, scene25d: { enabled: true } }, key(A, green)))).toBe("chroma-key");
    const audio = asObjects(doc.tracks).find((track) => track.kind === "audio")!;
    const withMusic = edit(doc, { type: "import_asset", asset: newMediaAsset({ id: "song", name: "song.m4a", kind: "audio", duration: 9 }) as unknown as AssetInput },
      { type: "add_clip", clip: { ...clipOf(doc, A), id: "music", assetId: "song", trackId: audio.id as string } });
    expect(code(() => edit(withMusic, key("music", green)))).toBe("track-kind");
  });
});

describe("只留人、後面放什麼、畫面跟著人", () => {
  const path: FollowPath = [[0, 0.3, 0.5], [4, 0.8, 0.5]];

  it("一次設定好、一次拿掉，不影響變速等其他設定", () => {
    const fast = edit(project(), { type: "set_clip_speed", clipId: A, speed: { rate: 2 } });
    const set = edit(fast, own(A, { cutout: "person", behind: "blur", follow: { path } }));
    const clip = clipOf(set, A);
    expect([isPersonOnly(clip), behindOf(clip), followOf(clip)]).toEqual([true, "blur", path]);
    expect(edit(set, own(A, { cutout: null, behind: null, follow: null }))).toEqual(fast);
  });

  it("換背景的照片要在專案裡、而且是照片", () => {
    const doc = project();
    const behind = (asset: string): Behind => ({ asset });
    expect(code(() => edit(doc, own(A, { behind: behind("beach") })))).toBe("NOT_FOUND");
    expect(code(() => edit(doc, own(A, { behind: behind(String(clipOf(doc, B).assetId)) })))).toBe("NOT_FOUND");
    expect(behindOf(clipOf(edit(doc, photo("beach"), own(A, { cutout: "person", behind: behind("beach") })), A))).toEqual({ asset: "beach" });
  });

  it("切開後兩段走同一條路徑（時間記的是素材的時間，不用重算）", () => {
    const split = edit(project(), own(A, { follow: { path } }), { type: "split_clip", clipId: A, at: 1.5, newClipId: "right" });
    expect([followOf(clipOf(split, A)), followOf(clipOf(split, "right"))]).toEqual([path, path]);
  });

  it("很長的路徑：切開、自動剪、定格後，每一段只帶自己前後用得到的，位置不變；修剪不丟", () => {
    const long: FollowPath = Array.from({ length: 121 }, (_, index) => [index / 2, index % 2 ? 0.4 : 0.6, 0.5]);
    const doc = edit(project(60), own(A, { follow: { path: long } }));
    const same = (id: string, from: number, to: number, after: JsonObject) => {
      const kept = followOf(clipOf(after, id))!;
      for (let time = from; time <= to; time += 0.13) expect(followAt(kept, time).x).toBeCloseTo(followAt(long, time).x, 9);
      return kept.length;
    };
    const split = edit(doc, { type: "split_clip", clipId: A, at: 10, newClipId: "right" });
    expect([same(A, 0, 10, split), same("right", 10, 60, split)]).toEqual([31, 111]);
    const cut = edit(doc, { type: "smart_cut_clip", clipId: A, keepRanges: [{ start: 0, end: 2 }, { start: 30, end: 33 }, { start: 58, end: 60 }], segmentIds: [A, "b", "c"] });
    expect([same(A, 0, 2, cut), same("b", 30, 33, cut), same("c", 58, 60, cut)]).toEqual([15, 27, 15]);
    // 變速、倒轉過的：用的是素材的時間。
    const fast = edit(doc, { type: "set_clip_speed", clipId: A, speed: { rate: 4, reverse: true } }, { type: "split_clip", clipId: A, at: 5, newClipId: "right" });
    expect([same(A, 40, 60, fast), same("right", 0, 40, fast)]).toEqual([51, 91]);
    const frozen = edit(doc, { type: "freeze_frame", clipId: A, at: 20, seconds: 2, freezeId: "hold", rightId: "right" });
    expect([same(A, 0, 20, frozen), same("right", 20, 60, frozen)]).toEqual([51, 91]);
    expect(followOf(clipOf(edit(doc, { type: "trim_clip_end", clipId: A, seconds: 55 }), A))).toEqual(long);
  });

  it("壞掉的值、有電腦版動畫的片段都拒絕", () => {
    const doc = project();
    expect(code(() => edit(doc, own(A, { cutout: "cat" as "person" })))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(doc, own(A, { follow: { path: [] } })))).toBe("OUT_OF_RANGE");
    const animated = { ...doc, tracks: asObjects(doc.tracks).map((track) => ({
      ...track, clips: asObjects(track.clips).map((clip) => (clip.id === A ? { ...clip, keyframes: [{ id: "k1", time: 0, transform: clip.transform!, color: clip.color!, easing: "linear" }] } : clip)),
    })) };
    expect(code(() => edit(animated, own(A, { follow: { path } })))).toBe("keyframes");
    // 去背不跟著關鍵影格走，可以設。
    expect(isPersonOnly(clipOf(edit(animated, own(A, { cutout: "person" })), A))).toBe(true);
  });
});

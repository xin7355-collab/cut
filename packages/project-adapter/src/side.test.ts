import { describe, expect, it } from "vitest";
import {
  buildView, clipOwnProblem, createPhoneProject, DEFAULT_CROP, sideJson, sideOf, sideProblem, validateEditable, type JsonObject, type JsonValue, type SideBySide,
} from "./index";

const other = (patch: JsonObject = {}): JsonObject => ({ asset: "b", shift: 0, ...patch });
const two = (patch: JsonObject = {}): JsonObject => ({ at: 0, others: [other()], ...patch });
const own = (side: JsonValue): JsonObject => ({ cut: { side } });

describe("並排（掌鏡自己的 cut.side）", () => {
  it("存出來讀回來一樣；和預設一樣的不寫進檔案", () => {
    const full: SideBySide = {
      layout: "rows", at: 1, crop: { x: 0.2, y: 0.9, zoom: 1.5 }, line: "#FFFFFF", labels: ["之前", "之後", ""],
      others: [{ asset: "b", shift: -1.5, crop: null }, { asset: "c", shift: 0, crop: { x: 0, y: 1, zoom: 4 } }],
    };
    expect(sideOf(own(sideJson(full)))).toEqual(full);
    const plain: SideBySide = { layout: null, at: 0, crop: null, others: [{ asset: "b", shift: 0, crop: null }], line: null, labels: null };
    expect(sideJson(plain)).toEqual({ at: 0, others: [{ asset: "b", shift: 0 }] });
    expect(sideOf(own(sideJson(plain)))).toEqual(plain);
    expect(sideJson({ ...plain, crop: { ...DEFAULT_CROP }, labels: ["", " "] })).toEqual(sideJson(plain));
    // 只動一項也要存：上下、左右、放大各自和預設不同。
    for (const patch of [{ x: 0.4 }, { y: 0.5 }, { zoom: 1.2 }]) expect(sideJson({ ...plain, crop: { ...DEFAULT_CROP, ...patch } }).crop).toEqual({ ...DEFAULT_CROP, ...patch });
  });

  it("沒有並排是 null，不算錯", () => {
    expect([sideOf({}), sideOf({ cut: {} }), clipOwnProblem({ cut: {} })]).toEqual([null, null, null]);
  });

  it("兩個到三個畫面；這一段自己的位置要在裡面", () => {
    expect(sideProblem(two())).toBeNull();
    expect(sideProblem(two({ at: 1 }))).toBeNull();
    expect(sideProblem({ at: 2, others: [other(), other({ asset: "c" })] })).toBeNull();
    expect(sideProblem({ at: 0, others: [other(), other(), other()] })).toMatch(/最多並排 3 個/);
    for (const wrong of [two({ at: 2 }), two({ at: -1 }), two({ at: 0.5 }), { others: [other()] }, { at: 0, others: [] }, { at: 0 }, "side", null, []]) {
      expect([sideProblem(wrong) !== null, sideOf(own(wrong as JsonValue))]).toEqual([true, null]);
    }
  });

  it("壞掉的值說得出哪裡不對，讀的時候整組不算（照一般的片段畫）", () => {
    const wrong: [JsonObject, RegExp][] = [
      [two({ layout: "grid" }), /排法/],
      [two({ crop: { x: 1.1, y: 0, zoom: 1 } }), /裁切/],
      [two({ crop: { x: 0, y: 0, zoom: 0.9 } }), /裁切/],
      [two({ crop: { x: 0, y: 0 } }), /裁切/],
      [{ at: 0, others: [other({ crop: { x: 0, y: -0.1, zoom: 1 } })] }, /裁切/],
      [{ at: 0, others: [other({ asset: "" })] }, /資料/],
      [{ at: 0, others: [other({ shift: "1" })] }, /資料/],
      [two({ line: "white" }), /線/],
      [two({ labels: ["之前"] }), /每一格一個/],
      [two({ labels: ["之前", 2] }), /每一格一個/],
      [two({ labels: ["之前", "長".repeat(21)] }), /最多 20 個字/],
    ];
    for (const [side, reason] of wrong) {
      expect(clipOwnProblem(own(side))).toMatch(reason);
      expect(sideOf(own(side))).toBeNull();
    }
    expect(clipOwnProblem(own(two({ labels: ["之前", "長".repeat(20)], line: "#12abEF", layout: "feature", crop: { x: 0, y: 1, zoom: 4 } })))).toBeNull();
  });

  it("整份專案的檢查：並排的素材不見了、不是畫面都算錯誤；看得到片段的設定", () => {
    const made = createPhoneProject([{ name: "a.MOV", duration: 4, width: 1080, height: 1920 }, { name: "b.MOV", duration: 4, width: 1080, height: 1920 }], { name: "測試" }).doc;
    const assets = made.assets as JsonObject[];
    const partner = String(assets[1]!.id);
    const project = (side: JsonValue, extra: JsonObject[] = []): JsonObject => {
      const [track, ...rest] = made.tracks as JsonObject[];
      const [first, ...clips] = track!.clips as JsonObject[];
      return { ...made, assets: [...assets, ...extra], tracks: [{ ...track, clips: [{ ...first, cut: { side } }, ...clips] }, ...rest] };
    };
    const errors = (doc: JsonObject) => validateEditable(doc).filter((issue) => issue.level === "error").map((issue) => issue.key.split("|")[0]);
    const song = { ...assets[1], id: "song", kind: "audio" };
    const composition = { ...assets[1], id: "comp", compositionId: "c1" };
    expect(errors(project({ at: 0, others: [{ asset: partner, shift: 1 }] }))).toEqual([]);
    expect(errors(project({ at: 0, others: [{ asset: "gone", shift: 0 }] }))).toEqual(["clip-side"]);
    expect(errors(project({ at: 0, others: [{ asset: partner, shift: 0 }, { asset: "song", shift: 0 }] }, [song]))).toEqual(["clip-side"]);
    expect(errors(project({ at: 0, others: [{ asset: "comp", shift: 0 }] }, [composition]))).toEqual(["clip-side"]);
    const clip = buildView(project({ at: 1, others: [{ asset: partner, shift: 1 }] })).tracks[0]!.clips[0]!;
    expect(clip.side).toMatchObject({ at: 1, others: [{ asset: partner, shift: 1 }] });
    expect(buildView(made).tracks[0]!.clips[0]!.side).toBeNull();
  });
});

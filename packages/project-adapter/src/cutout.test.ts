import { describe, expect, it } from "vitest";
import {
  behindOf, buildView, chromaKeyConflict, chromaKeyJson, chromaKeyOf, chromaKeyProblem, clipOwnProblem, createPhoneProject, DEFAULT_KEYS, followAt, followOf, isPersonOnly,
  isScreenColor, validateEditable, type JsonObject, type JsonValue,
} from "./index";

const green = chromaKeyJson(DEFAULT_KEYS.green);

describe("綠幕、藍幕（Editkin 的 chromaKey）", () => {
  it("預設值存出來讀回來一樣；關掉、沒設定、格式不對都當作沒有去背", () => {
    for (const screen of ["green", "blue"] as const) {
      const json = chromaKeyJson(DEFAULT_KEYS[screen]);
      expect([chromaKeyProblem(json), chromaKeyOf({ chromaKey: json })]).toEqual([null, DEFAULT_KEYS[screen]]);
    }
    expect([chromaKeyOf({}), chromaKeyOf({ chromaKey: { ...green, enabled: false } }), chromaKeyOf({ chromaKey: { ...green, softness: 0 } })]).toEqual([null, null, null]);
    // 關掉的設定還是合法的：電腦上暫時關掉的檔案要打得開。
    expect(chromaKeyProblem({ ...green, enabled: false })).toBeNull();
  });

  it("範圍照 Editkin：剛好在邊界可以，超出一點、缺一個、不認得的版本都說得出原因", () => {
    const at = (patch: JsonObject) => chromaKeyProblem({ ...green, ...patch });
    const fine: JsonObject[] = [{ similarity: 0 }, { similarity: 0.5 }, { softness: 0.005 }, { edgeBias: -0.1 }, { despill: 1 }];
    const outside: JsonObject[] = [{ similarity: 0.51 }, { similarity: -0.01 }, { softness: 0.004 }, { edgeBias: 0.11 }, { despill: 1.01 }, { despill: "1" }];
    expect(fine.map(at)).toEqual(fine.map(() => null));
    for (const patch of outside) expect(at(patch)).toMatch(/超出範圍/);
    expect(at({ engine: "other/v2" })).toMatch(/版本/);
    expect(at({ screen: "red" })).toMatch(/綠幕或藍幕/);
    expect(at({ screenColor: "green" })).toMatch(/格式/);
    expect([chromaKeyProblem(undefined), chromaKeyProblem("green")].every(Boolean)).toBe(true);
  });

  it("布幕顏色要夠綠（藍）：比另外兩色多 16 才算", () => {
    expect([isScreenColor("green", [100, 116, 90]), isScreenColor("green", [100, 115, 90]), isScreenColor("green", [90, 200, 190])]).toEqual([true, false, false]);
    expect([isScreenColor("blue", [0, 71, 187]), isScreenColor("blue", [0, 180, 187])]).toEqual([true, false]);
    expect(chromaKeyProblem({ ...green, screenColor: "#808080" })).toMatch(/不夠綠/);
    expect(chromaKeyProblem({ ...green, screen: "blue" })).toMatch(/不夠藍/);
  });

  it("Editkin 不能同時用的情況先擋下", () => {
    expect(chromaKeyConflict({}, {})).toBeNull();
    expect(chromaKeyConflict({ colorManagement: { mode: "aces2" } }, {})).toMatch(/ACES/);
    expect(chromaKeyConflict({ scene25d: { enabled: true } }, {})).toMatch(/2\.5D/);
    expect(chromaKeyConflict({}, { layer: { role: "adjustment" } })).toMatch(/圖層/);
    expect(chromaKeyConflict({}, { floatingFrame: {} })).toMatch(/畫框/);
    expect(chromaKeyConflict({}, { layer: { role: "content" } })).toBeNull();
  });
});

describe("只留人、後面放什麼、畫面跟著人（掌鏡自己的欄位）", () => {
  const own = (cut: JsonValue): JsonObject => ({ cut });

  it("讀得出來；壞掉的值當作沒有設定，檢查時說得出哪裡錯", () => {
    expect([isPersonOnly(own({ cutout: "person" })), isPersonOnly({}), isPersonOnly(own({ cutout: "cat" }))]).toEqual([true, false, false]);
    expect(clipOwnProblem(own({ cutout: "cat" }))).toMatch(/去背/);
    expect([behindOf(own({ behind: "blur" })), behindOf(own({ behind: "#12aBcd" })), behindOf(own({ behind: { asset: "a1" } }))]).toEqual(["blur", "#12aBcd", { asset: "a1" }]);
    const wrong: JsonValue[] = ["red", {}, { asset: "" }, 1];
    for (const behind of wrong) {
      expect([behindOf(own({ behind })), Boolean(clipOwnProblem(own({ behind })))]).toEqual([null, true]);
    }
  });

  it("跟著人走：時間一定要越來越晚、位置在畫面裡，不然整條不算", () => {
    const path = [[0, 0.5, 0.5], [2, 0.7, 0.4]];
    expect(followOf(own({ follow: { path } }))).toEqual(path);
    for (const bad of [[], [[0, 0.5]], [[0, 1.2, 0.5]], [[1, 0.5, 0.5], [1, 0.6, 0.5]], [[0, 0.5, null]], "path"]) {
      expect([followOf(own({ follow: { path: bad as JsonValue } })), clipOwnProblem(own({ follow: { path: bad as JsonValue } }))]).toEqual([null, "「畫面跟著人」的資料不對"]);
    }
  });

  it("兩點之間直線走，頭尾之外停住", () => {
    const path = [[1, 0.2, 0.5], [2, 0.6, 0.5], [4, 0.6, 0.1]] as const;
    const at = (time: number) => {
      const { x, y } = followAt(path, time);
      return [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];
    };
    expect([at(0), at(1), at(1.5), at(2), at(3), at(4), at(9)]).toEqual([[0.2, 0.5], [0.2, 0.5], [0.4, 0.5], [0.6, 0.5], [0.6, 0.3], [0.6, 0.1], [0.6, 0.1]]);
    expect(followAt([[3, 0.4, 0.6]], 100)).toEqual({ x: 0.4, y: 0.6 });
  });
});

describe("整份專案的檢查", () => {
  const project = (clip: JsonObject, doc: JsonObject = {}): JsonObject => {
    const made = createPhoneProject([{ name: "a.MOV", duration: 4, width: 1080, height: 1920 }], { name: "測試" }).doc;
    const [track, ...tracks] = made.tracks as JsonObject[];
    return { ...made, ...doc, tracks: [{ ...track, clips: [{ ...(track!.clips as JsonObject[])[0], ...clip }] }, ...tracks] };
  };
  const keys = (doc: JsonObject) => validateEditable(doc).filter((issue) => issue.level === "error").map((issue) => issue.key.split("|")[0]);

  it("綠幕設定不合法、和 ACES 一起用、換背景的照片不見了，都算錯誤；看得到片段的去背設定", () => {
    expect(keys(project({ chromaKey: green }))).toEqual([]);
    expect(keys(project({ chromaKey: { ...green, despill: 2 } }))).toEqual(["clip-chroma"]);
    expect(keys(project({ chromaKey: green }, { colorManagement: { mode: "aces2" } }))).toEqual(["clip-chroma"]);
    expect(keys(project({ chromaKey: { ...green, enabled: false } }, { colorManagement: { mode: "aces2" } }))).toEqual([]);
    expect(keys(project({ cut: { cutout: "person", behind: { asset: "gone" } } }))).toEqual(["clip-behind"]);
    const doc = project({ chromaKey: green, cut: { cutout: "person", behind: "blur", follow: { path: [[0, 0.5, 0.5]] } } });
    const clip = buildView(doc).tracks[0]!.clips[0]!;
    expect([clip.chroma?.screen, clip.person, clip.behind, clip.follow?.length, clip.analysis.blockers]).toEqual(["green", true, "blur", 1, []]);
  });
});

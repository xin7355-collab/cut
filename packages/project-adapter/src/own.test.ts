import { describe, expect, it } from "vitest";
import {
  backdropOf, BLACK_BACKDROP, buildView, captionLookOf, captionMarksOf, captionOwnProblem, clipOwnProblem, createPhoneProject, DEFAULT_EMPHASIS, emphasisOf, graphicProblem, graphicsOf, GRAPHIC_SCHEMA, karaokeOf, loopOf, MAX_SCRIPT_CHARS, maxZoom,
  motionOf, newGraphic, projectOwnProblem, scriptOf, shapeOf, sliceMotion, timingOf, validateEditable, voiceOf, withOwn, zoomAt, type JsonObject, type JsonValue, type NewGraphicFields,
} from "./index";

describe("慢慢推近、拉遠", () => {
  it("頭尾剛好是設定的倍數，中間等比變化，超出片段的時間停在頭尾", () => {
    const motion = { from: 1, to: 1.44 };
    expect(zoomAt(motion, 0)).toBe(1);
    expect(zoomAt(motion, 1)).toBeCloseTo(1.44, 12);
    // 等比：前半放大的比例和後半一樣（1 → 1.2 → 1.44）。
    expect(zoomAt(motion, 0.5)).toBeCloseTo(1.2, 12);
    expect([zoomAt(motion, -1), zoomAt(motion, 2)]).toEqual([1, 1.44]);
    expect([zoomAt(null, 0.5), maxZoom(null), maxZoom({ from: 1.3, to: 1 })]).toEqual([1, 1, 1.3]);
  });

  it("切成幾段後每一刻的倍數和沒切一樣，刀口不會跳", () => {
    const motion = { from: 1.3, to: 1 };
    const left = sliceMotion(motion, 0, 0.3)!;
    const right = sliceMotion(motion, 0.3, 1)!;
    expect(left.to).toBe(right.from);
    for (const u of [0, 0.1, 0.25]) expect(zoomAt(left, u / 0.3)).toBeCloseTo(zoomAt(motion, u), 5);
    for (const u of [0.3, 0.6, 1]) expect(zoomAt(right, (u - 0.3) / 0.7)).toBeCloseTo(zoomAt(motion, u), 5);
  });

  it("切出來整段都是原大小就不存；沒有設定切了還是沒有", () => {
    expect(sliceMotion({ from: 1, to: 1.2 }, 0, 0)).toBeNull();
    expect(sliceMotion(null, 0, 1)).toBeNull();
  });
});

describe("掌鏡自己的欄位（cut）", () => {
  it("讀得出來；壞掉的值當作沒有設定，檢查時說得出哪裡錯", () => {
    const clip: JsonObject = { cut: { motion: { from: 1, to: 1.3 }, shape: "circle", whole: true } };
    expect([motionOf(clip), shapeOf(clip), clipOwnProblem(clip)]).toEqual([{ from: 1, to: 1.3 }, "circle", null]);
    // 小於 1 倍會露出黑邊。
    expect(motionOf({ cut: { motion: { from: 0.5, to: 1 } } })).toBeNull();
    expect(clipOwnProblem({ cut: { motion: { from: 0.5, to: 1 } } })).toMatch(/倍數/);
    expect(clipOwnProblem({ cut: { shape: "star" } })).toMatch(/形狀/);
    expect(clipOwnProblem({ cut: { whole: "yes" } })).toMatch(/整支/);
    expect([shapeOf({ cut: { shape: "star" } }), motionOf({}), clipOwnProblem({})]).toEqual([null, null, null]);
  });

  it("背景：模糊或顏色；不認得的當成黑色", () => {
    expect(backdropOf({ cut: { backdrop: "blur" } })).toBe("blur");
    expect(backdropOf({ cut: { backdrop: "#12aBcd" } })).toBe("#12aBcd");
    expect(backdropOf({ cut: { backdrop: "red" } })).toBeNull();
    expect(projectOwnProblem({ cut: { backdrop: "red" } })).not.toBeNull();
    expect([backdropOf({}), projectOwnProblem({})]).toEqual([null, null]);
    // 自己選的黑色存得起來（和沒選過分得開），畫出來和沒設定一樣。
    expect([backdropOf({ cut: { backdrop: BLACK_BACKDROP } }), projectOwnProblem({ cut: { backdrop: BLACK_BACKDROP } })]).toEqual([null, null]);
  });

  it("逐字變色：一種模式加一個顏色；缺一個、不認得的都當作沒開，不影響背景", () => {
    const doc: JsonObject = { cut: { backdrop: "blur", karaoke: { mode: "fill", color: "#FFE14D" } } };
    expect([karaokeOf(doc), projectOwnProblem(doc)]).toEqual([{ mode: "fill", color: "#FFE14D" }, null]);
    const wrong: JsonValue[] = [{ mode: "sparkle", color: "#FFE14D" }, { mode: "word", color: "yellow" }, { mode: "word" }, "word", null];
    for (const karaoke of wrong) {
      const broken: JsonObject = { cut: { backdrop: "blur", karaoke } };
      expect([karaokeOf(broken), backdropOf(broken)]).toEqual([null, "blur"]);
      expect(projectOwnProblem(broken)).toMatch(/變色/);
    }
    expect(karaokeOf({})).toBeNull();
  });

  it("重點字：記的是哪幾個詞，和單句樣式各管各的；太多、太長、不是字的整組不用", () => {
    const caption: JsonObject = { cut: { marks: ["三十五塊", "免費"], style: { scale: 1.5 } } };
    expect([captionMarksOf(caption), captionLookOf(caption), captionOwnProblem(caption)]).toEqual([["三十五塊", "免費"], { scale: 1.5 }, null]);
    expect([captionMarksOf({}), captionOwnProblem({ cut: { marks: [] } })]).toEqual([[], null]);
    const wrong: JsonValue[] = ["免費", [""], [1], Array.from({ length: 21 }, (_, index) => `${index}`), ["長".repeat(61)], null, { 0: "免費" }];
    for (const marks of wrong) {
      const broken: JsonObject = { cut: { marks, style: { scale: 1.5 } } };
      expect([captionMarksOf(broken), captionLookOf(broken)], JSON.stringify(marks)).toEqual([[], { scale: 1.5 }]);
      expect(captionOwnProblem(broken), JSON.stringify(marks)).toMatch(/重點字/);
    }
  });

  it("重點字的樣子：顏色可以是自動（null）；壞掉的當作預設，不影響背景", () => {
    const red = { color: "#FF3B30", scale: 1.6 };
    expect([emphasisOf({ cut: { emphasis: red } }), projectOwnProblem({ cut: { emphasis: red } })]).toEqual([red, null]);
    const automatic = { color: null, scale: 1.2 };
    expect([emphasisOf({ cut: { emphasis: automatic } }), projectOwnProblem({ cut: { emphasis: automatic } })]).toEqual([automatic, null]);
    expect(emphasisOf({})).toEqual(DEFAULT_EMPHASIS);
    const wrong: JsonValue[] = [{ color: "red", scale: 1.5 }, { color: "#FF3B30" }, { scale: 1.5 }, { color: null, scale: 0.5 }, { color: null, scale: 2.1 }, "red", null];
    for (const emphasis of wrong) {
      const broken: JsonObject = { cut: { backdrop: "blur", emphasis } };
      expect([emphasisOf(broken), backdropOf(broken)], JSON.stringify(emphasis)).toEqual([DEFAULT_EMPHASIS, "blur"]);
      expect(projectOwnProblem(broken), JSON.stringify(emphasis)).toMatch(/重點字/);
    }
  });

  it("旁白稿：換行照存；太長、不是字的當作沒有，不影響其他設定", () => {
    const script = "今天去澎湖。\n海水很清。";
    expect([scriptOf({ cut: { script } }), projectOwnProblem({ cut: { script } })]).toEqual([script, null]);
    expect([scriptOf({}), scriptOf({ cut: { script: "字".repeat(MAX_SCRIPT_CHARS) } }).length]).toEqual(["", MAX_SCRIPT_CHARS]);
    for (const wrong of ["字".repeat(MAX_SCRIPT_CHARS + 1), 3, ["今天"], null] as JsonValue[]) {
      const broken: JsonObject = { cut: { backdrop: "blur", script: wrong } };
      expect([scriptOf(broken), backdropOf(broken)]).toEqual(["", "blur"]);
      expect(projectOwnProblem(broken)).toBe("旁白稿最多 3,000 個字");
    }
  });

  it("單句樣式：只存不一樣的欄位；有一個不合法就整組不用，檢查時說得出是哪一個", () => {
    const caption: JsonObject = { cut: { style: { color: "#FF0000", scale: 1.5, alignment: 5 } } };
    expect([captionLookOf(caption), captionOwnProblem(caption)]).toEqual([{ color: "#FF0000", scale: 1.5, alignment: 5 }, null]);
    expect(captionLookOf({ cut: { style: { color: "#FF0000", scale: 0 } } })).toBeNull();
    expect(captionOwnProblem({ cut: { style: { scale: 9 } } })).toMatch(/scale/);
    // 字級只有整部片才有：單句存的是倍數。
    expect(captionOwnProblem({ cut: { style: { fontSize: 90 } } })).toMatch(/fontSize/);
    expect(captionOwnProblem({ cut: { style: { sparkle: true } } })).toMatch(/sparkle/);
    // 物件本來就有的名字（例如 toString）不能當成認得的欄位。
    expect(captionOwnProblem({ cut: { style: { toString: "x" } } })).toMatch(/toString/);
    expect(captionOwnProblem({ cut: { style: "red" } })).toMatch(/格式/);
    expect([captionLookOf({}), captionLookOf({ cut: { style: {} } }), captionOwnProblem({ cut: { style: {} } })]).toEqual([null, null, null]);
  });

  it("畫面資料讀得到，壞掉的值會列在檢查結果裡", () => {
    const base = createPhoneProject([{ name: "a.MOV", duration: 5, width: 1080, height: 1920 }], { name: "測試", newId: () => "x" }).doc;
    const doc: JsonObject = {
      ...base, cut: { karaoke: { mode: "box", color: "#112233" } },
      captions: [{ id: "c1", text: "一", start: 0, duration: 1, cut: { style: { bold: false } } }, { id: "c2", text: "二", start: 1, duration: 1 }],
    };
    const view = buildView(doc);
    expect(view.karaoke).toEqual({ mode: "box", color: "#112233" });
    expect(view.captions.map((caption) => caption.look)).toEqual([{ bold: false }, null]);
    expect(validateEditable(doc).filter((issue) => issue.level === "error")).toEqual([]);
    const broken = { ...doc, captions: [{ id: "c1", text: "一", start: 0, duration: 1, cut: { style: { bold: "yes" } } }] };
    expect(validateEditable(broken).map((issue) => issue.key)).toContain("caption-own|c1");
  });

  it("音樂自動接到片尾：讀得到是哪一首的第幾段；壞掉的值當作沒開，檢查時列出來", () => {
    expect([loopOf({ cut: { loop: { song: "k", part: 2 } } }), clipOwnProblem({ cut: { loop: { song: "k", part: 2 } } })]).toEqual([{ song: "k", part: 2 }, null]);
    const broken: JsonValue[] = ["k", {}, { song: "", part: 1 }, { song: "k" }, { song: "k", part: 0 }, { song: "k", part: 1.5 }, { song: "k".repeat(65), part: 1 }];
    for (const loop of broken) {
      expect(loopOf({ cut: { loop } })).toBeNull();
      expect(clipOwnProblem({ cut: { loop } })).toMatch(/片尾/);
    }
    expect([loopOf({}), clipOwnProblem({})]).toEqual([null, null]);
  });

  it("變聲：只認得四種；不認得的當作原本的聲音，檢查時說得出來", () => {
    for (const voice of ["deep", "cute", "phone", "robot"]) expect([voiceOf({ cut: { voice } }), clipOwnProblem({ cut: { voice } })]).toEqual([voice, null]);
    for (const voice of ["alien", 1, null, ["deep"]] as JsonValue[]) expect([voiceOf({ cut: { voice } }), clipOwnProblem({ cut: { voice } })]).toEqual([null, "變聲的設定不對"]);
    expect([voiceOf({}), clipOwnProblem({})]).toEqual([null, null]);
  });

  it("改一個欄位不動到別的（變速和推近存在一起）；全部拿掉連 cut 都不留", () => {
    const clip: JsonObject = { id: "a", cut: { time: { source: 4, rate: 2 } } };
    const zoomed = withOwn(clip, { motion: { from: 1, to: 1.2 } });
    expect(timingOf(zoomed)?.rate).toBe(2);
    expect(withOwn(zoomed, { time: null, motion: null })).toEqual({ id: "a" });
    expect(clip.cut).toEqual({ time: { source: 4, rate: 2 } });
  });
});

const fields: NewGraphicFields = {
  id: "g1", name: "大標題", kind: "title", text: "澎湖三天兩夜", timelineStart: 0, duration: 3, x: 0.1, y: 0.4, width: 0.8, fontSize: 120, fontFamily: "Noto Sans TC",
  fontWeight: 700, outlineWidth: 8, shadowDepth: 0, cornerRadius: 10, textColor: "#FFFFFF", backgroundColor: "#000000", accentColor: "#000000", animation: "pop", own: { align: "center" },
};

describe("字卡", () => {
  it("建立的字卡欄位齊全、合法，讀回來一樣；預設值不寫進檔案", () => {
    const graphic = newGraphic(fields);
    expect(graphic.schema).toBe(GRAPHIC_SCHEMA);
    expect(graphic.cut).toEqual({ align: "center" });
    expect(graphicProblem(graphic)).toBeNull();
    const [view] = graphicsOf({ motionGraphics: [graphic] });
    expect(view).toMatchObject({ id: "g1", text: "澎湖三天兩夜", start: 0, end: 3, fontSize: 120, animation: "pop", whole: false, supported: true, own: { align: "center", panel: false, rotation: 0, still: false } });
    expect(newGraphic({ ...fields, own: { panel: true, rotation: -8, still: true, whole: true } }).cut).toEqual({ align: "left", panel: true, rotation: -8, still: true, whole: true });
  });

  it("躲在人後面：存成 under: \"person\"，沒開就不寫；不認得的值當作沒開，檢查時說得出來", () => {
    const hidden = newGraphic({ ...fields, own: { align: "center", under: true } });
    expect(hidden.cut).toEqual({ align: "center", under: "person" });
    const views = graphicsOf({ motionGraphics: [hidden, { ...newGraphic(fields), id: "g2" }, { ...hidden, id: "g3", cut: { align: "center", under: "cat" } }] });
    expect(views.map((view) => view.own!.under)).toEqual([true, false, false]);
    expect([graphicProblem(hidden), graphicProblem({ ...hidden, cut: { under: "cat" } })]).toEqual([null, expect.stringContaining("躲在人後面")]);
  });

  it("電腦版建立的（沒有 cut、選填欄位沒填）用 Editkin 的預設值", () => {
    const { cut: _own, fontFamily: _f, fontWeight: _w, outlineWidth: _o, shadowDepth: _s, ...plain } = newGraphic({ ...fields, kind: "title" });
    const [title, card] = graphicsOf({ motionGraphics: [plain, { ...plain, id: "g2", kind: "card" }] });
    expect(title).toMatchObject({ fontFamily: "Noto Sans TC", fontWeight: 700, outlineWidth: 7, shadowDepth: 2, own: null, supported: true });
    expect(card!.outlineWidth).toBe(14);
  });

  it("第二版、跟著主體跑的字卡手機畫不出來", () => {
    const graphic = newGraphic(fields);
    const views = graphicsOf({ motionGraphics: [{ ...graphic, schema: "hao.motion-composition/v2" }, { ...graphic, id: "g2", trackId: "t1" }] });
    expect(views.map((view) => view.supported)).toEqual([false, false]);
  });

  it.each([
    ["文字空白", { text: "  " }], ["位置超出", { x: 1.2 }], ["寬度是 0", { width: 0 }], ["長度是 0", { duration: 0 }], ["顏色格式", { textColor: "white" }],
    ["描邊太粗", { outlineWidth: 31 }], ["陰影太深", { shadowDepth: 41 }], ["字重", { fontWeight: 50 }], ["動畫", { animation: "spin" }], ["種類", { kind: "sticker" }],
    ["掌鏡的對齊", { cut: { align: "top" } }], ["掌鏡的角度", { cut: { rotation: 999 } }], ["掌鏡的底色", { cut: { panel: 1 } }],
  ] as const)("不合法：%s", (_name, patch) => {
    expect(graphicProblem({ ...newGraphic(fields), ...(patch as JsonObject) })).not.toBeNull();
  });
});

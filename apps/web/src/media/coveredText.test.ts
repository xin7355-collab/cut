import type { EditCommand } from "@cut/editor-core";
import type { JsonObject } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { coveredProblem, uncover } from "./coveredText";
import { Draft } from "./draft";
import { overlaps, safeArea, titleBox } from "./overlayPlace";
import { edit, measure, movie, titleCommand, viewOf } from "./testing";

const caption = (id: string, start = 1, duration = 2): EditCommand => ({ type: "add_caption", caption: { id, text: "今天天氣很好", start, duration } });
const margin = (marginV: number, alignment = 2): EditCommand => ({ type: "set_caption_style", patch: { marginV, alignment } });
const find = (doc: JsonObject) => coveredProblem(viewOf(doc), measure);
const fixed = (doc: JsonObject) => {
  const draft = new Draft(doc);
  uncover(draft, measure);
  return draft;
};
const place = (doc: JsonObject) => {
  const { marginV, alignment } = viewOf(doc).captionStyle!;
  return [marginV, alignment];
};

describe("字幕會不會被 App 的按鈕蓋住", () => {
  const TALL = movie([6]);

  it("手機做的直影片，預設就放在看得到的地方；電腦做的（離下緣 72）會被蓋住", () => {
    expect(find(edit(TALL, caption("a")))).toBeNull();
    const computer = edit(TALL, caption("a"), margin(72));
    expect(find(computer)).toMatchObject({ title: "字幕會被 App 的按鈕擋住", at: 1, sure: true, fix: { label: "移到看得到的地方" } });
    expect(place(fixed(computer).doc)).toEqual([384, 2]);
    expect(find(fixed(computer).doc)).toBeNull();
  });

  it("橫的、方的影片不管；沒有字幕、放中間的也不管", () => {
    expect(find(edit(movie([6], { width: 1920, height: 1080 }), caption("a"), margin(20)))).toBeNull();
    expect(find(edit(movie([6], { width: 1080, height: 1080 }), caption("a"), margin(20)))).toBeNull();
    expect(find(edit(TALL, margin(72)))).toBeNull();
    expect(find(edit(TALL, caption("a"), margin(0, 5)))).toBeNull();
  });

  it("放在上面的，也要離開 App 的標題", () => {
    const top = edit(TALL, caption("a"), margin(60, 8));
    expect(find(top)?.title).toBe("字幕會被 App 的按鈕擋住");
    expect(place(fixed(top).doc)).toEqual([192, 8]);
  });

  it("差一點點的不列：各家 App 的位置本來就不一樣", () => {
    const edge = safeArea(TALL as never).bottom * 1920;
    expect(find(edit(TALL, caption("a"), margin(Math.round(edge - 30))))).toBeNull();
    expect(find(edit(TALL, caption("a"), margin(Math.round(edge - 45))))).not.toBeNull();
  });

  it("重點字放大兩倍：多出來的高度往畫面裡面長，不會說成被擋住", () => {
    const edge = Math.round(safeArea(TALL as never).bottom * 1920);
    const big: EditCommand[] = [{ type: "set_caption_own", captionId: "a", patch: { marks: ["天氣"] } }, { type: "set_project_own", patch: { emphasis: { color: null, scale: 2 } } }];
    expect(find(edit(TALL, caption("a"), margin(edge), ...big))).toBeNull();
    const top = place(fixed(edit(TALL, caption("a"), margin(60, 8))).doc);
    expect(find(edit(TALL, caption("a"), margin(top[0]!, 8), ...big))).toBeNull();
  });

  it("只有一句是自己放的：只動那一句；整支的設定有問題才改整支的", () => {
    const one: EditCommand = { type: "set_caption_own", captionId: "b", patch: { style: { marginV: 40, color: "#FFD400" } } };
    const doc = edit(TALL, caption("a"), caption("b", 3), one);
    expect(find(doc)).toMatchObject({ at: 3 });
    const { view } = fixed(doc);
    expect(view.captionStyle!.marginV).toBe(384);
    expect(view.captions.map(({ look }) => look)).toEqual([null, { marginV: 384, color: "#FFD400" }]);
    // 整支的也有問題：一起改；自己換到上面的那句照它自己的那一邊。
    const both = fixed(edit(doc, margin(72), { type: "set_caption_own", captionId: "b", patch: { style: { alignment: 8 } } })).view;
    expect(both.captionStyle!.marginV).toBe(384);
    expect(both.captions[1]!.look).toEqual({ alignment: 8 });
  });
});

describe("字卡會不會被 App 的按鈕蓋住", () => {
  const TALL = movie([6]);
  const boxes = (draft: Draft) => draft.view.graphics.map((title) => titleBox(title, draft.view, measure));

  it("太靠上、太靠下的移進來；說得出是哪一張", () => {
    const doc = edit(TALL, titleCommand("high", 0, 3, { y: 0.01, text: "夏天的海邊" }));
    expect(find(doc)?.title).toBe("「夏天的海邊」會被 App 的按鈕擋住");
    const [box] = boxes(fixed(doc));
    expect(box!.cy - box!.height / 2).toBeCloseTo(192, 0);
    const both = edit(doc, titleCommand("low", 3, 2, { y: 0.93 }));
    expect(find(both)?.title).toBe("2 張字卡會被 App 的按鈕擋住");
    const [, low] = boxes(fixed(both));
    expect(low!.cy + low!.height / 2).toBeCloseTo(1920 * 0.82, 0);
    expect(find(fixed(both).doc)).toBeNull();
  });

  it("在安全範圍裡的、比安全範圍還高的大字、躲在人後面的、電腦版的看不懂樣式都不動", () => {
    expect(find(edit(TALL, titleCommand("fine", 0, 3, { y: 0.3 })))).toBeNull();
    expect(find(edit(TALL, titleCommand("huge", 0, 3, { y: 0, text: Array.from({ length: 16 }, () => "字").join("\n"), fontSize: 110 })))).toBeNull();
    expect(find(edit(TALL, titleCommand("behind", 0, 3, { y: 0.01, own: { align: "center", under: true } })))).toBeNull();
  });

  it("字幕往上移之後壓到字卡：字卡讓到字幕上面，不會疊在一起", () => {
    // 字卡在 1300～1390，字幕原本在最下面，移上來就會碰到。
    const doc = edit(TALL, caption("a", 0, 3), margin(72), titleCommand("name", 0, 3, { x: 0.3, y: 1430 / 1920, width: 0.4 }));
    const draft = fixed(doc);
    const title = titleBox(draft.view.graphics[0]!, draft.view, measure);
    expect(title.cy).toBeLessThan(1430);
    expect(find(draft.doc)).toBeNull();
    // 字幕離下緣 384、兩行以內：字卡要整個在字幕上面。
    expect(overlaps(title, { cx: 540, cy: 1920 - 384 - 40, width: 400, height: 60, rotation: 0 })).toBe(false);
  });

  it("字幕裡有放大的重點字：字卡讓到更上面，不會壓到放大的字", () => {
    const bottomOf = (...more: EditCommand[]) => {
      const { view } = fixed(edit(TALL, caption("a", 0, 3), margin(72), titleCommand("name", 0, 3, { x: 0.3, y: 1430 / 1920, width: 0.4 }), ...more));
      const box = titleBox(view.graphics[0]!, view, measure);
      return box.cy + box.height / 2;
    };
    const { fontSize } = viewOf(TALL).captionStyle!;
    // 放大 1.5 倍：多出半個字高，字卡也要多讓半個字高。
    const marked = bottomOf({ type: "set_caption_own", captionId: "a", patch: { marks: ["天氣"] } }, { type: "set_project_own", patch: { emphasis: { color: null, scale: 1.5 } } });
    expect(bottomOf() - marked).toBeCloseTo(fontSize / 2, 0);
  });

  it("本來就疊在一起的（故意的）、不同時間出現的不動", () => {
    const together = edit(TALL, caption("a", 0, 3), margin(384), titleCommand("on", 0, 3, { x: 0.3, y: 1450 / 1920, width: 0.4 }));
    expect(find(together)).toBeNull();
    // 字幕要移，可是字卡本來就壓在字幕上：照原本的樣子疊著，不要自作主張拆開。
    const layered = edit(TALL, caption("a", 0, 3), margin(300), titleCommand("on", 0, 3, { x: 0.3, y: 1500 / 1920, width: 0.4 }));
    expect(find(layered)?.title).toBe("字幕會被 App 的按鈕擋住");
    expect(fixed(layered).view.graphics[0]!.y).toBe(viewOf(layered).graphics[0]!.y);
    const apart = edit(TALL, caption("a", 0, 2), margin(72), titleCommand("later", 3, 2, { x: 0.3, y: 1430 / 1920, width: 0.4 }));
    expect(fixed(apart).view.graphics[0]!.y).toBe(viewOf(apart).graphics[0]!.y);
  });
});

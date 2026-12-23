import { describe, expect, it } from "vitest";
import { graphicsOf, validateEditable, type GraphicView, type JsonObject } from "@cut/project-adapter";
import type { EditCommand } from "@cut/editor-core";
import { anchorOf, ANCHORS, overlaps, titleBox } from "./overlayPlace";
import { edit, measure, movie, titleCommand, viewOf } from "./testing";
import {
  addSticker, addTitle, anchorTitlePatch, duplicateTitle, headline, lookOf, moveTitlePatch, reframeTitles, spanWithin, STICKERS, TITLE_LOOKS, titleNoun, titlePatch, TITLE_TEMPLATES, wholeTitlePatch,
  type TitleChange,
} from "./titleStyles";

const portrait = { width: 1080, height: 1920 };
const wide = { width: 1920, height: 1080 };
const square = { width: 1080, height: 1080 };
let ids = 0;
const options = (playhead = 0) => ({ playhead, measure, newId: () => `t${++ids}` });
const last = (doc: JsonObject): GraphicView => graphicsOf(doc).at(-1)!;
const problems = (doc: JsonObject) => validateEditable(doc).filter((issue) => issue.level === "error");
const update = (title: GraphicView, patch: Record<string, unknown>): EditCommand => ({ type: "update_motion_graphic", graphicId: title.id, patch }) as EditCommand;
const template = (id: string) => TITLE_TEMPLATES.find((item) => item.id === id)!;
const change = (doc: JsonObject, next: TitleChange): JsonObject => edit(doc, update(last(doc), titlePatch(last(doc), next, viewOf(doc), measure)));

describe("範本與貼圖", () => {
  it("每種範本在直式、方形、橫式都是合法的字卡，而且在畫面裡、在該在的位置", () => {
    for (const size of [portrait, square, wide]) {
      const doc = movie([4, 6], size);
      for (const item of TITLE_TEMPLATES) {
        const added = addTitle(viewOf(doc), item, "", options(1));
        const next = edit(doc, added.command);
        expect(problems(next), item.id).toEqual([]);
        const title = last(next);
        expect(title).toMatchObject({ id: added.id, text: item.text, supported: true, start: added.span.start });
        const box = titleBox(title, size, measure);
        expect(anchorOf(box, size), `${item.id} ${size.width}×${size.height}`).toBe(item.anchor);
        expect(box.cx - box.width / 2).toBeGreaterThanOrEqual(0);
        expect(box.cx + box.width / 2).toBeLessThanOrEqual(size.width);
      }
    }
  });

  it("放在播放頭、放在片尾、整支都顯示；快到結尾時往前挪，影片比字卡短時縮短", () => {
    const doc = movie([4, 6]);
    const add = (id: string, playhead: number, target = doc) => addTitle(viewOf(target), template(id), "字", options(playhead));
    expect(add("headline", 2).span).toEqual({ start: 2, duration: 3 });
    expect(add("headline", 9).span).toEqual({ start: 7, duration: 3 });
    expect(add("thanks", 0).span).toEqual({ start: 7, duration: 3 });
    expect(add("headline", 0, movie([2])).span).toEqual({ start: 0, duration: 2 });
    const mark = edit(doc, add("mark", 5).command);
    expect(last(mark)).toMatchObject({ start: 0, duration: 10, whole: true, own: { still: true, align: "right" } });
    // 整支都顯示：影片變短時跟著變。
    expect(last(edit(mark, { type: "ripple_delete_clip", clipId: "clip-2" }))).toMatchObject({ start: 0, duration: 4 });
  });

  it("使用者打的字照用（含換行），只有空白就用範例的字；復原的名稱看得出加了什麼", () => {
    const view = viewOf(movie());
    const typed = addTitle(view, template("contact"), "電話：0912\n地址：馬公", options());
    expect(typed.command).toMatchObject({ type: "batch", label: "加字卡：聯絡資訊", commands: [{ graphic: { text: "電話：0912\n地址：馬公" } }] });
    expect(addTitle(view, template("price"), "  \n ", options()).command).toMatchObject({ commands: [{ graphic: { text: "只要 $199" } }] });
  });

  it("同一段時間已經有字卡：上面的往下讓、下面的往上讓、浮水印換沒有字的角落；時間錯開就不用讓", () => {
    let doc = movie();
    const add = (id: string, playhead = 0) => {
      doc = edit(doc, addTitle(viewOf(doc), template(id), "同樣的字", options(playhead)).command);
      return titleBox(last(doc), portrait, measure);
    };
    const boxes = [add("headline"), add("headline"), add("price"), add("price"), add("text"), add("text")];
    boxes.forEach((box, index) => boxes.slice(index + 1).forEach((other) => expect(overlaps(box, other)).toBe(false)));
    expect(boxes[1]!.cy).toBeGreaterThan(boxes[0]!.cy);
    expect(boxes[3]!.cy).toBeLessThan(boxes[2]!.cy);
    // 前面的都結束之後：回到預設的位置。
    expect(anchorOf(add("headline", 5), portrait)).toBe("top-center");

    // 大標題和浮水印：先加哪一個都不會疊到，浮水印一定在角落。
    doc = movie();
    const wide = "很長很長的大標題";
    doc = edit(doc, addTitle(viewOf(doc), template("headline"), wide, options()).command);
    expect(anchorOf(add("mark"), portrait)).toBe("bottom-right");
    doc = movie();
    const mark = add("mark");
    doc = edit(doc, addTitle(viewOf(doc), template("headline"), wide, options()).command);
    expect(anchorOf(mark, portrait)).toBe("top-right");
    expect(overlaps(mark, titleBox(last(doc), portrait, measure))).toBe(false);

    // 放到沒有位置了：照預設的位置，不會跑出畫面。
    doc = movie();
    for (let index = 0; index < 14; index += 1) {
      const box = add("price");
      expect(box.cy - box.height / 2).toBeGreaterThanOrEqual(0);
    }
    expect(anchorOf(add("price"), portrait)).toBe("bottom-center");
  });

  it("開頭的大標題：已經有一個就換掉它的字，不會疊兩個；同樣的字不重複加；別的字卡不動", () => {
    const doc = edit(movie([4, 6]), titleCommand("mine", 0, 3, { text: "第一天" }));
    const added = headline(viewOf(doc), "澎湖三天兩夜", null, options())!;
    const first = edit(doc, added.command);
    expect([added.was, viewOf(first).graphics.map(({ text, start, duration }) => [text, start, duration])]).toEqual([null, [["第一天", 0, 3], ["澎湖三天兩夜", 0, 3]]]);
    expect(headline(viewOf(first), "澎湖三天兩夜", null, options())).toBeNull();
    // 使用者拖過位置、改過顏色：換字時照舊。
    const moved = edit(first, update(last(first), { ...moveTitlePatch(last(first), 0, 700, portrait, measure), textColor: "#FF0000" }));
    const changed = headline(viewOf(moved), "看海去", null, options())!;
    const second = edit(moved, changed.command);
    expect(changed.was).toBe("澎湖三天兩夜");
    expect(viewOf(second).graphics.map(({ text }) => text)).toEqual(["第一天", "看海去"]);
    expect(last(second)).toMatchObject({ textColor: "#FF0000", id: last(first).id });
    expect(titleBox(last(second), portrait, measure).cy).toBeCloseTo(titleBox(last(moved), portrait, measure).cy, 0);
    expect(problems(second)).toEqual([]);
    // 套了風格就連樣式一起換；不在開頭的標題不算。
    expect(lookOf(last(edit(first, headline(viewOf(first), "看海去", TITLE_LOOKS[2]!, options())!.command)))).toBe(TITLE_LOOKS[2]!.id);
    const later = edit(movie([4, 6]), addTitle(viewOf(movie([4, 6])), template("headline"), "後面的", options(5)).command);
    expect(headline(viewOf(later), "開頭", null, options())!.was).toBeNull();
  });

  it("字很多的大標題自動縮小，最多三行，不會蓋掉半個直式畫面；自己換的行照留、小字不動", () => {
    const tall = (words: string, id = "headline", size = portrait) => {
      const doc = edit(movie([8], size), addTitle(viewOf(movie([8], size)), template(id), words, options()).command);
      expect(problems(doc), words).toEqual([]);
      const title = last(doc);
      return { size: title.fontSize, share: titleBox(title, size, measure).height / size.height };
    };
    const short = tall("澎湖三天");
    const long = tall("帶兩個小孩去澎湖玩三天兩夜的行程分享、花費和必吃海鮮");
    expect(long.size).toBeLessThan(short.size);
    expect(long.share).toBeLessThan(0.26);
    // 再長也不會縮到看不清楚。
    expect(tall("字".repeat(80)).size).toBe(Math.round(0.07 * 1080));
    expect(tall("一\n二\n三\n四\n五").size).toBe(short.size);
    expect(tall("喜歡這支影片的話記得按讚訂閱開啟小鈴鐺", "thanks").share).toBeLessThan(0.28);
    expect(tall("字".repeat(80), "text").size).toBe(tall("字", "text").size);
    // 換標題：上一個因為太長縮小過，換成短的就變回大字；自己調過大小的照舊。
    const doc = edit(movie([8]), headline(viewOf(movie([8])), "帶兩個小孩去澎湖玩三天兩夜的行程分享、花費和必吃海鮮", null, options())!.command);
    expect(last(edit(doc, headline(viewOf(doc), "澎湖三天", null, options())!.command)).fontSize).toBe(short.size);
    const mine = change(doc, { fontSize: 80 });
    expect(last(edit(mine, headline(viewOf(mine), "澎湖三天", null, options())!.command)).fontSize).toBe(80);
  });

  it("貼圖是沒有描邊的表情符號，畫面上叫「貼圖」", () => {
    const doc = movie();
    const next = edit(doc, addSticker(viewOf(doc), STICKERS[1]!.value, options(1)).command);
    expect(problems(next)).toEqual([]);
    expect(last(next)).toMatchObject({ text: "❤️", kind: "tag", outlineWidth: 0, start: 1, duration: 2 });
    expect(titleNoun(last(next))).toBe("貼圖");
  });

  it("spanWithin 對齊到影格", () => {
    expect(spanWithin(viewOf(movie()), 1.234, 1.01)).toEqual({ timelineStart: 37 / 30, duration: 1 });
  });
});

describe("改樣式、文字、大小", () => {
  const start = (id = "headline") => {
    const doc = movie();
    return edit(doc, addTitle(viewOf(doc), template(id), "標題", options()).command);
  };

  it("每種樣式套上去都認得回來；自己調過顏色就不算任何一種", () => {
    for (const item of TITLE_LOOKS) {
      const next = change(start(), { look: item });
      expect(problems(next)).toEqual([]);
      expect(lookOf(last(next)), item.label).toBe(item.id);
      expect(last(next).own!.panel).toBe(item.panel);
    }
    expect(lookOf(last(change(start(), { textColor: "#123456" })))).toBeNull();
  });

  it("改大小時描邊、陰影跟著放大（不超過 Editkin 的上限），位置還在九宮格的同一格", () => {
    const doc = start("price");
    const before = last(doc);
    const bigger = last(change(doc, { fontSize: before.fontSize * 1.5 }));
    expect(bigger.outlineWidth).toBeCloseTo(Math.min(30, before.outlineWidth * 1.5), 1);
    expect(anchorOf(titleBox(bigger, portrait, measure), portrait)).toBe("bottom-center");
    const huge = change(start(), { fontSize: 400 });
    expect(last(huge).outlineWidth).toBe(30);
    expect(problems(huge)).toEqual([]);
  });

  it("什麼都沒改就沒有東西要存；只改字不會動到樣式", () => {
    const title = last(start());
    expect(titlePatch(title, { text: title.text }, portrait, measure)).toEqual({});
    const patch = titlePatch(title, { text: "新的標題" }, portrait, measure);
    expect(Object.keys(patch).sort()).toEqual(["text", "width", "x"]);
  });

  it("動畫、旋轉存在 cut；電腦版加的字卡改字、改大小時不會多出 cut（電腦版才會照原本的方式排）", () => {
    const still = change(start(), { animation: "none" });
    expect(last(still).own!.still).toBe(true);
    expect(last(change(still, { animation: "slide_up" }))).toMatchObject({ animation: "slide_up", own: { still: false } });
    const desktop = edit(movie(), titleCommand("pc", 0, 3, { own: null }));
    const patch = titlePatch(last(desktop), { text: "改過", fontSize: 90 }, portrait, measure);
    expect(patch).not.toHaveProperty("cut");
    expect(last(change(desktop, { rotation: 15 })).own).toEqual({ align: "left", panel: false, rotation: 15, still: false });
  });
});

describe("位置、複製、整支都顯示", () => {
  it("放到九宮格的每一格都對；多行字的對齊跟著左、中、右", () => {
    const doc = edit(movie(), titleCommand("a", 0, 3, { text: "第一行很長\n二" }));
    for (const { id } of ANCHORS) {
      const next = last(edit(doc, update(last(doc), anchorTitlePatch(last(doc), id, portrait, measure))));
      expect(anchorOf(titleBox(next, portrait, measure), portrait), id).toBe(id);
      expect(next.own!.align).toBe(id.endsWith("left") ? "left" : id.endsWith("right") ? "right" : "center");
    }
  });

  it("拖著移動：照像素移，拖出畫面就停在邊緣", () => {
    const title = last(edit(movie(), titleCommand("a", 0, 3, { x: 0.3, y: 0.5, width: 160 / 1080 })));
    const before = titleBox(title, portrait, measure);
    const moved = titleBox({ ...title, ...moveTitlePatch(title, 54, -96, portrait, measure) }, portrait, measure);
    expect([moved.cx - before.cx, moved.cy - before.cy].map((value) => Number(value.toFixed(2)))).toEqual([54, -96]);
    expect(moveTitlePatch(title, 9999, 9999, portrait, measure)).toMatchObject({ x: 1 - 160 / 1080 > 0 ? expect.closeTo(1 - 160 / 1080, 5) : 0, y: expect.closeTo(1 - 100 / 1920, 5) });
  });

  it("複製一張放在下面（放不下就放上面），時間、樣式一樣", () => {
    const doc = edit(movie(), titleCommand("a", 1, 3, { y: 0.1 }));
    const copy = duplicateTitle(doc, viewOf(doc), last(doc), measure, () => "copy")!;
    const next = edit(doc, copy.command);
    expect(last(next)).toMatchObject({ id: "graphic-copy", start: 1, duration: 3, text: "你好" });
    expect(last(next).y).toBeGreaterThan(last(doc).y);
    const low = edit(movie(), titleCommand("a", 1, 3, { y: 0.93 }));
    expect(last(edit(low, duplicateTitle(low, viewOf(low), last(low), measure)!.command)).y).toBeLessThan(0.93);
  });

  it("整支都顯示可以開、可以關：關掉時從播放頭起 3 秒，樣式留著", () => {
    const doc = edit(movie(), titleCommand("a", 1, 2, { own: { align: "right", panel: true } }));
    const on = edit(doc, update(last(doc), wholeTitlePatch(viewOf(doc), last(doc), true, 0)));
    expect(last(on)).toMatchObject({ start: 0, duration: 10, whole: true, own: { align: "right", panel: true } });
    const off = edit(on, update(last(on), wholeTitlePatch(viewOf(on), last(on), false, 5)));
    expect(last(off)).toMatchObject({ start: 5, duration: 3, whole: false, own: { align: "right", panel: true } });
  });
});

describe("reframeTitles：換畫面比例", () => {
  it("字級照短邊縮放、九宮格維持同一格、自己拖過的維持相對位置；電腦版加的不動", () => {
    const base = movie();
    const doc = edit(base,
      ...["mark", "price", "thanks"].map((id) => addTitle(viewOf(base), template(id), "字", options()).command),
      titleCommand("free", 0, 3, { x: 0.33, y: 0.4, width: 160 / 1080 }),
      titleCommand("pc", 0, 3, { own: null }));
    const view = viewOf(doc);
    const next = edit(doc, { type: "set_project_resolution", width: 1920, height: 1080 }, ...reframeTitles(view, wide, measure));
    expect(problems(next)).toEqual([]);
    const [mark, price, thanks, free, pc] = graphicsOf(next);
    const before = graphicsOf(doc);
    // 短邊都是 1080：大小不變。照高度縮放的話會只剩 56%。
    expect([mark, price, thanks, free].map((title) => title!.fontSize)).toEqual(before.slice(0, 4).map((title) => title.fontSize));
    expect([mark, price, thanks].map((title) => anchorOf(titleBox(title!, wide, measure), wide))).toEqual(["top-right", "bottom-center", "middle-center"]);
    const old = titleBox(before[3]!, portrait, measure);
    const now = titleBox(free!, wide, measure);
    expect(now.cx / 1920).toBeCloseTo(old.cx / 1080, 3);
    expect(now.cy / 1080).toBeCloseTo(old.cy / 1920, 3);
    expect(pc!.fontSize).toBeCloseTo((80 * 1080) / 1920, 6);
  });
});

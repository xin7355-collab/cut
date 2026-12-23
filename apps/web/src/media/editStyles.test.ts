import { describe, expect, it } from "vitest";
import { applyEdit } from "@cut/editor-core";
import { CAPTION_STYLE_RULES } from "@cut/project-adapter";
import { filterOf } from "./color";
import { EDIT_STYLES, partsOfStyle, titleLookOf } from "./editStyles";
import { describeStyle, styleCommands } from "./myStyle";
import { CANVAS_FORMATS } from "./placement";
import { movie, viewOf } from "./testing";
import { transitionKind } from "./transitions";

const ALL = new Set(["caption", "color", "transition"] as const);

describe("現成的剪輯風格", () => {
  it("十種，名字不重複；用到的濾鏡、轉場、標題樣式都真的有", () => {
    expect(EDIT_STYLES).toHaveLength(10);
    expect(new Set(EDIT_STYLES.map(({ id }) => id)).size).toBe(10);
    expect(new Set(EDIT_STYLES.map(({ label }) => label)).size).toBe(10);
    for (const style of EDIT_STYLES) {
      const parts = partsOfStyle(style, { width: 1080, height: 1920 });
      expect(filterOf(parts.color), style.label).toBe(style.filter ?? "");
      if (style.transition) expect(transitionKind(style.transition.presetId), style.label).not.toBeNull();
      expect(titleLookOf(style), style.label).toBeDefined();
      expect(style.shot, style.label).toBeGreaterThan(style.transition ? style.transition.duration * 2 : 0);
    }
  });

  it("每種比例的字幕樣式都合規則；直式放高一點，不會被 App 的按鈕擋住", () => {
    for (const style of EDIT_STYLES) {
      for (const size of CANVAS_FORMATS) {
        const caption = partsOfStyle(style, size).caption!;
        for (const [key, value] of Object.entries(caption)) expect(CAPTION_STYLE_RULES[key as keyof typeof CAPTION_STYLE_RULES](value), `${style.label} ${size.id} ${key}`).toBe(true);
      }
    }
    const marginOf = (width: number, height: number) => partsOfStyle(EDIT_STYLES[0]!, { width, height }).caption!.marginV!;
    expect(marginOf(1080, 1920) / 1920).toBeCloseTo(0.2, 2);
    expect(marginOf(1920, 1080) / 1080).toBeCloseTo(0.07, 2);
  });

  it("當成風格套用：轉場隔幾個接點才放一次，原本放在別的接點的會拿掉", () => {
    const doc = movie([3, 3, 3, 3, 3]);
    const every = (count: number) => ({ caption: null, color: null, transition: { presetId: "cut.dissolve", duration: 0.5, every: count } });
    const joints = (parts: ReturnType<typeof every>, from = doc) => {
      const next = applyEdit(from, styleCommands(viewOf(from), "測試", parts, ALL).command!).doc;
      return { next, out: viewOf(next).tracks[0]!.clips.map(({ transitionOut }) => transitionOut?.presetId ?? null) };
    };
    const all = joints(every(1));
    expect(all.out).toEqual(["cut.dissolve", "cut.dissolve", "cut.dissolve", "cut.dissolve", null]);
    expect(joints(every(2), all.next).out).toEqual([null, "cut.dissolve", null, "cut.dissolve", null]);
    // 本來就沒有轉場的接點不用多一個「拿掉」的動作。
    expect(styleCommands(viewOf(doc), "測試", every(3), ALL).command).toMatchObject({ commands: [{ clipId: "clip-3" }, { clipId: "clip-4" }] });
  });

  it("不用濾鏡、不用轉場的風格：原本有的會拿掉", () => {
    const lively = applyEdit(movie([3, 3, 3]), styleCommands(viewOf(movie([3, 3, 3])), "Vlog", partsOfStyle(EDIT_STYLES.find(({ id }) => id === "cinema")!, { width: 1920, height: 1080 }), ALL).command!).doc;
    expect(viewOf(lively).tracks[0]!.clips.filter(({ transitionOut }) => transitionOut)).toHaveLength(1);
    const plain = applyEdit(lively, styleCommands(viewOf(lively), "新聞紀錄", partsOfStyle(EDIT_STYLES.find(({ id }) => id === "news")!, { width: 1920, height: 1080 }), ALL).command!).doc;
    expect(viewOf(plain).tracks[0]!.clips.map((clip) => [filterOf(clip.color), clip.transitionIn, clip.transitionOut])).toEqual([["", null, null], ["", null, null], ["", null, null]]);
  });

  it("說明看得懂", () => {
    expect(describeStyle(partsOfStyle(EDIT_STYLES.find(({ id }) => id === "viral")!, { width: 1080, height: 1920 }))).toBe("字幕 84 級（逐字變色）、濾鏡「鮮豔」、轉場「推近」每 3 個接點一次");
    expect(describeStyle(partsOfStyle(EDIT_STYLES.find(({ id }) => id === "news")!, { width: 1920, height: 1080 }))).toBe("字幕 59 級、不用濾鏡、不用轉場");
  });
});

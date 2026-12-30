import { describe, expect, it } from "vitest";
import type { GraphicAnimation } from "@cut/project-adapter";
import { edit, measure, movie, titleCommand, viewOf } from "./testing";
import { isUnder, layoutTitle, titleFrameAt, titleOrigin, underAt, type TitleText } from "./titles";

const portrait = { width: 1080, height: 1920 };
const title = (patch: Partial<TitleText> = {}): TitleText => ({
  text: "一二三四", x: 0.1, y: 0.2, width: 0.5, fontSize: 100, fontFamily: "Noto Sans TC", fontWeight: 700, letterSpacing: 0, outlineWidth: 7, shadowDepth: 2, cornerRadius: 10,
  textColor: "#FFF", backgroundColor: "#000", accentColor: "#000", own: { align: "center", panel: false, rotation: 0 }, ...patch,
});

describe("layoutTitle（換行與大小）", () => {
  it("手機的字卡最寬是畫面的 92%；一行高 1.25 倍字級；置中的每一行對齊中間", () => {
    const block = layoutTitle(title({ text: "一二三四五六七八九十" }), portrait, measure);
    expect(block.lines.map((line) => line.text)).toEqual(["一二三四五六七八九", "十"]);
    expect(block).toMatchObject({ width: 900, height: 250, align: "center" });
    expect(block.lines.map((line) => [line.x, line.y])).toEqual([[450, 62.5], [450, 187.5]]);
  });

  it("有底色的四周留白、可以寫的寬度也跟著變少；靠右的對齊右邊的留白", () => {
    const block = layoutTitle(title({ text: "一二三四五六七八九十", own: { align: "right", panel: true, rotation: 0 } }), portrait, measure);
    // 993.6 − 2×40 = 913.6：還是放得下 9 個字。
    expect(block.lines.map((line) => line.text)).toEqual(["一二三四五六七八九", "十"]);
    expect(block.width).toBe(980);
    expect(block.height).toBeCloseTo(250 + 32, 6);
    expect(block.lines[0]!.x).toBe(940);
  });

  it("電腦版的字卡照 Editkin 0.15：靠左、寬度是畫面減 80 像素；字距算進寬度", () => {
    const block = layoutTitle(title({ text: "一二三四五六七八九十一", own: null, letterSpacing: 10 }), portrait, measure);
    expect(block.lines.map((line) => [line.text, line.x])).toEqual([["一二三四五六七八九十", 0], ["一", 0]]);
    expect(block.width).toBe(1000 + 9 * 10);
  });
});

describe("titleOrigin（左上角在哪裡）", () => {
  it("量出來的寬度和存檔時不同：靠左的對左邊、置中的對中間、靠右的對右邊", () => {
    // 存檔的那一塊是 108～648 像素，這次量出來只有 400 寬。
    expect(titleOrigin(title({ own: null }), 400, portrait)).toEqual({ x: 108, y: 384 });
    expect(titleOrigin(title(), 400, portrait).x).toBe(178);
    expect(titleOrigin(title({ own: { align: "right", panel: false, rotation: 0 } }), 400, portrait).x).toBe(248);
  });
});

describe("titleFrameAt（進場、退場動畫，照 Editkin 0.15 輸出的時間）", () => {
  const at = (animation: GraphicAnimation, time: number, still = false) => titleFrameAt({ start: 1, end: 4, animation, own: { still } }, time);

  it("開頭算、結尾不算；頭尾淡入淡出", () => {
    expect([at("fade", 0.99), at("fade", 4)]).toEqual([null, null]);
    expect(at("fade", 1)!.alpha).toBe(0);
    expect(at("fade", 1.09)!.alpha).toBeCloseTo(0.5, 6);
    expect(at("fade", 2)).toEqual({ alpha: 1, dy: 0, scale: 1 });
    expect(at("fade", 3.93)!.alpha).toBeCloseTo(0.5, 6);
  });

  it("滑入：從下面 36 像素、0.36 秒到定位；彈出：0.26 秒從 70% 到原大小；彈跳：先超過 8% 再回來", () => {
    expect(at("slide_up", 1)!.dy).toBe(36);
    expect(at("slide_up", 1.18)!.dy).toBeCloseTo(18, 6);
    expect(at("slide_up", 1.36)!.dy).toBeCloseTo(0, 6);
    expect(at("pop", 1)!.scale).toBeCloseTo(0.7, 6);
    expect(at("pop", 1.26)!.scale).toBeCloseTo(1, 6);
    expect(at("spring_soft", 1.21)!.scale).toBeCloseTo(1.08, 6);
    expect(at("spring_soft", 1.39)!.scale).toBeCloseTo(1, 6);
  });

  it("不要動畫：一出現就是完成的樣子", () => {
    expect(at("spring_soft", 1, true)).toEqual({ alpha: 1, dy: 0, scale: 1 });
  });
});

describe("躲在人後面的字卡", () => {
  it("只算那一刻看得到的；電腦版加的、沒打開的不算", () => {
    const doc = edit(movie([4, 6]), titleCommand("a", 1, 2, { own: { under: true } }), titleCommand("b", 1, 2), titleCommand("c", 1, 2, { own: null }), titleCommand("d", 5, 2, { own: { under: true }, animation: "fade" }));
    const titles = viewOf(doc).graphics;
    expect(titles.map(isUnder)).toEqual([true, false, false, true]);
    expect([0.5, 2, 4, 6, 9].map((time) => underAt(titles, time).map(({ id }) => id))).toEqual([[], ["a"], [], ["d"], []]);
  });
});

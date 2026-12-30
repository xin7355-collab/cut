import type { SideCrop, SideLayout } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import type { LinkedMedia } from "./library";
import type { SideCell, SideView, VisualSegment } from "./plan";
import type { Size } from "./placement";
import { labelFonts, panelOf, sidePicture, sideStill } from "./sidePicture";
import type { FrameSource } from "./stage";
import type { Rect } from "./transitions";

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };
const PORTRAIT = { width: 300, height: 400 };
const CENTER: SideCrop = { x: 0.5, y: 0.5, zoom: 1 };

const segment = (assetId: string, more: Partial<VisualSegment> = {}): VisualSegment => ({ clipId: "clip", assetId, kind: "image", start: 2, end: 6, sourceStart: 0, ...more });
const cell = (assetId: string, recorded: Size | null, crop = CENTER, more: Partial<VisualSegment> = {}): SideCell => ({ segment: segment(assetId, more), crop, recorded });
const sideOf = (cells: SideCell[], more: Partial<SideView> = {}): SideView => ({ layout: null, cells, own: 0, line: null, labels: null, ...more });
const linked = (sizes: Record<string, Size>): ReadonlyMap<string, LinkedMedia> => new Map(Object.entries(sizes).map(([id, size]) => [id, { info: size } as unknown as LinkedMedia]));

/** 假的畫布：記下畫了什麼、那時候只准畫在哪裡。字的寬度 = 字級 × 字數。 */
function paper() {
  const drawn: { what: string; rect: Rect; clip: Rect | null }[] = [];
  let clip: Rect | null = null;
  let path: Rect | null = null;
  const kept: (Rect | null)[] = [];
  let size = 0;
  const note = (what: string, x: number, y: number, width: number, height: number) => drawn.push({ what, rect: { x, y, width, height }, clip });
  const ctx = {
    fillStyle: "",
    set font(value: string) { size = Number(/([\d.]+)px/.exec(value)![1]); },
    save: () => kept.push(clip),
    restore: () => { clip = kept.pop()!; },
    beginPath: () => { path = null; },
    rect: (x: number, y: number, width: number, height: number) => { path = { x, y, width, height }; },
    roundRect: (x: number, y: number, width: number, height: number) => note("back", x, y, width, height),
    clip: () => { clip = path; },
    fill: () => undefined,
    fillRect(x: number, y: number, width: number, height: number) { note(String(this.fillStyle), x, y, width, height); },
    fillText: (text: string, x: number, y: number) => note(text, x, y, [...text].length * size, size),
    measureText: (text: string) => ({ width: [...text].length * size }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawn, picture: (name: string, { width, height }: Size): FrameSource => ({ width, height, draw: (_, { x, y, width: w, height: h }) => note(name, x, y, w, h) }) };
}

const round = ({ x, y, width, height }: Rect) => [x, y, width, height].map((value) => Math.round(value * 100) / 100);
const FULL: Rect = { x: 0, y: 0, ...WIDE };

describe("panelOf：每一格多大、畫面要放大幾倍", () => {
  it("沒選排法就照連結的檔案挑；還沒連結用專案裡記的大小", () => {
    const side = sideOf([cell("a", { width: 400, height: 300 }), cell("b", { width: 400, height: 300 })]);
    // 專案裡記的是橫的（直影片裡上下疊），連結的檔案其實是很瘦的直的 → 左右。
    expect(panelOf(segment("a"), side, new Map(), TALL).rects).toEqual([{ x: 0, y: 0, width: 1, height: 0.5 }, { x: 0, y: 0.5, width: 1, height: 0.5 }]);
    const thin = { width: 300, height: 1000 };
    expect(panelOf(segment("a"), side, linked({ a: thin, b: thin }), TALL).rects).toEqual([{ x: 0, y: 0, width: 0.5, height: 1 }, { x: 0.5, y: 0, width: 0.5, height: 1 }]);
    expect(panelOf(segment("a"), { ...side, layout: "feature" as SideLayout }, new Map(), TALL).rects[0]).toMatchObject({ width: 1, height: 0.6 });
  });

  it("這一格的倍數＝蓋滿格子 ×自己放大的 × 整段放大的：照片才會先縮成夠大的，不會糊", () => {
    const side = sideOf([cell("a", PORTRAIT, { ...CENTER, zoom: 2 }), cell("b", PORTRAIT)], { layout: "columns" });
    const { cells } = panelOf(segment("a", { transform: { x: 50, y: 0, scale: 1.5, rotation: 10, opacity: 1 } }), side, new Map(), WIDE);
    // 300×400 放進 1920×1080 是 2.7 倍；蓋滿 960×1080 的格子是 3.2 倍。
    const cover = 3.2 / 2.7;
    expect(cells.map((item) => item.segment.transform!.scale)).toEqual([expect.closeTo(cover * 2 * 1.5, 6), expect.closeTo(cover * 1.5, 6)]);
    // 位移、旋轉是整張的，不能每一格再做一次。
    expect(cells[0]!.segment.transform).toMatchObject({ x: 0, y: 0, rotation: 0 });
  });
});

describe("sidePicture：把好幾個畫面畫成一張", () => {
  const side = sideOf([cell("a", PORTRAIT), cell("b", PORTRAIT)], { layout: "columns" });
  const panel = panelOf(segment("a"), side, new Map(), WIDE);

  it("每一格只畫在自己的範圍裡，畫面蓋滿格子、比例不變", () => {
    const { ctx, drawn, picture } = paper();
    const source = sidePicture(side, panel, [picture("甲", PORTRAIT), picture("乙", PORTRAIT)], WIDE, 3);
    expect([source.width, source.height]).toEqual([1920, 1080]);
    source.draw(ctx, FULL);
    expect(drawn.map(({ what }) => what)).toEqual(["甲", "乙"]);
    // 左邊那格往右多畫 2：右邊那格會蓋上來，中間不會有縫。
    expect(drawn.map(({ clip }) => round(clip!))).toEqual([[0, 0, 962, 1080], [960, 0, 960, 1080]]);
    for (const { rect, clip } of drawn) {
      expect(rect.width / rect.height).toBeCloseTo(0.75, 6);
      expect(rect.x).toBeLessThanOrEqual(clip!.x + 1e-6);
      expect(rect.x + rect.width).toBeGreaterThanOrEqual(clip!.x + clip!.width - 1e-6);
      expect(rect.y).toBeLessThanOrEqual(clip!.y + 1e-6);
      expect(rect.y + rect.height).toBeGreaterThanOrEqual(clip!.y + clip!.height - 1e-6);
    }
  });

  it("有一格打了馬賽克：另外給 AI 一張沒遮的，其他格照舊；都沒打就沒有這一張", () => {
    const { ctx, drawn, picture } = paper();
    const covered: FrameSource = { ...picture("遮好的甲", PORTRAIT), unmasked: picture("甲", PORTRAIT).draw };
    const source = sidePicture(side, panel, [covered, picture("乙", PORTRAIT)], WIDE, 3);
    source.draw(ctx, FULL);
    source.unmasked!(ctx, FULL);
    expect(drawn.map(({ what }) => what)).toEqual(["遮好的甲", "乙", "甲", "乙"]);
    expect(drawn.slice(2).map(({ rect }) => rect)).toEqual(drawn.slice(0, 2).map(({ rect }) => rect));
    expect(sidePicture(side, panel, [picture("甲", PORTRAIT), null], WIDE, 3).unmasked).toBeUndefined();
  });

  it("整張被壓扁時（給 AI 看的一律壓成正方形）格子裡的畫面跟著壓扁，不是重新裁一次：人的位置才對得上", () => {
    const { ctx, drawn, picture } = paper();
    const zoomed = sideOf([cell("a", PORTRAIT, { x: 0.2, y: 0.8, zoom: 1.4 }), cell("b", { width: 500, height: 200 })], { layout: "columns" });
    const source = sidePicture(zoomed, panelOf(segment("a"), zoomed, new Map(), WIDE), [picture("甲", PORTRAIT), picture("乙", { width: 500, height: 200 })], WIDE, 3);
    source.draw(ctx, FULL);
    source.draw(ctx, { x: 10, y: 20, width: 1920, height: 540 });
    // 只有高變一半：每一格、每張畫面都要剛好這樣。
    const shrunk = ({ x, y, width, height }: Rect) => round({ x: 10 + x, y: 20 + y / 2, width, height: height / 2 });
    expect(drawn.slice(2).map(({ rect }) => round(rect))).toEqual(drawn.slice(0, 2).map(({ rect }) => shrunk(rect)));
    expect(source.cells).toEqual([{ x: 0, y: 0, width: 0.5, height: 1 }, { x: 0.5, y: 0, width: 0.5, height: 1 }]);
  });

  it("還沒讀好、沒連結的那一格是深灰的，不是整張黑掉", () => {
    const { ctx, drawn, picture } = paper();
    sidePicture(side, panel, [null, picture("乙", PORTRAIT)], WIDE, 3).draw(ctx, FULL);
    expect(drawn.map(({ what }) => what)).toEqual(["#1e293b", "乙"]);
    expect(round(drawn[0]!.rect)).toEqual([0, 0, 962, 1080]);
  });

  it("慢慢推近是每一格自己推：格子不動，裡面的畫面越來越大", () => {
    const moving = sideOf([cell("a", PORTRAIT, CENTER, { motion: { from: 1, to: 1.5 } }), cell("b", PORTRAIT)], { layout: "columns" });
    const { ctx, drawn, picture } = paper();
    const pictures = [picture("甲", PORTRAIT), picture("乙", PORTRAIT)];
    const plan = panelOf(segment("a"), moving, new Map(), WIDE);
    for (const time of [2, 6]) sidePicture(moving, plan, pictures, WIDE, time).draw(ctx, FULL);
    expect(drawn[2]!.rect.width / drawn[0]!.rect.width).toBeCloseTo(1.5, 6);
    expect(drawn[3]!.rect).toEqual(drawn[1]!.rect);
    expect(drawn[2]!.clip).toEqual(drawn[0]!.clip);
  });

  it("線和字是濾鏡之後才蓋上去的（over）；都沒有就不給", () => {
    const { ctx, drawn, picture } = paper();
    const pictures = [picture("甲", PORTRAIT), picture("乙", PORTRAIT)];
    expect(sidePicture(side, panel, pictures, WIDE, 3).over).toBeUndefined();
    const marked = { ...side, line: "#FFFFFF", labels: ["之前", " "] };
    const source = sidePicture(marked, panel, pictures, WIDE, 3);
    source.draw(ctx, FULL);
    expect(drawn.map(({ what }) => what)).toEqual(["甲", "乙"]);
    source.over!(ctx, FULL);
    // 一條線在正中間；只有空白的那一格不標。
    expect(drawn.slice(2).map(({ what }) => what)).toEqual(["#FFFFFF", "back", "之前"]);
    expect(drawn[2]!.rect.x + drawn[2]!.rect.width / 2).toBeCloseTo(960, 6);
    // 字框靠左上角，字在框裡面左右留一樣多。
    const [back, text] = [drawn[3]!.rect, drawn[4]!.rect];
    expect(back.x).toBeCloseTo(43.2, 9);
    expect(text.x - back.x).toBeCloseTo(back.x + back.width - (text.x + text.width), 6);
  });

  it("字太多就縮小到放得進自己那一格", () => {
    const { ctx, drawn, picture } = paper();
    const pictures = [picture("甲", PORTRAIT), picture("乙", PORTRAIT)];
    sidePicture({ ...side, labels: ["一二三四五六七八九十一二三四五六七八九十", ""] }, panel, pictures, WIDE, 3).over!(ctx, FULL);
    const back = drawn.find(({ what }) => what === "back")!.rect;
    expect(back.x).toBeGreaterThan(0);
    expect(back.x + back.width).toBeLessThan(960);
    expect(drawn.at(-1)!.rect.height).toBeLessThan(1080 * 0.055);
  });

  it("每一格都停住才是「整段都一樣」的一張（模糊背景做一次就好）", () => {
    const { picture } = paper();
    const pictures = [picture("甲", PORTRAIT), picture("乙", PORTRAIT)];
    expect(sidePicture(side, panel, pictures, WIDE, 3).still).toBeUndefined();
    expect(sidePicture(side, panel, pictures, WIDE, 3, "甲|乙").still).toBe("甲|乙");
  });
});

describe("sideStill：停住的一張", () => {
  it("一格一格解，不同時開；解不出來的那格留空", async () => {
    const side = sideOf([cell("a", PORTRAIT), cell("b", PORTRAIT), cell("c", PORTRAIT)], { layout: "columns" });
    let busy = 0;
    let most = 0;
    const { ctx, drawn, picture } = paper();
    const source = await sideStill(segment("a"), side, new Map(), WIDE, 3, async ({ assetId }) => {
      busy += 1;
      most = Math.max(most, busy);
      await Promise.resolve();
      busy -= 1;
      return assetId === "b" ? null : picture(assetId, PORTRAIT);
    });
    source.draw(ctx, FULL);
    expect(most).toBe(1);
    expect(drawn.map(({ what }) => what)).toEqual(["a", "#1e293b", "c"]);
  });
});

describe("labelFonts：標的字要先下載字型", () => {
  it("沒標字就不用", () => {
    const side = sideOf([cell("a", null), cell("b", null)]);
    expect(labelFonts([segment("a"), segment("a", { side })])).toEqual([]);
    expect(labelFonts([segment("a", { side: { ...side, labels: ["之前", "之後"] } }), segment("a", { side: { ...side, labels: ["", "右"] } })])).toEqual([{ text: "之前之後右", fontFamily: "Noto Sans TC", fontWeight: 700 }]);
  });
});

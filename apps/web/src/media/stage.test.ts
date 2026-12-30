import { DEFAULT_KEYS, DEFAULT_MOSAIC, type Backdrop, type MosaicTrack, type SteadyPath, type TransformView } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { looksForPeople } from "./cutoutFrames";
import type { LinkedMedia } from "./library";
import { needsPerson, type VisualSegment } from "./plan";
import { fillScale, placementOf, type Size } from "./placement";
import { framingAt, needsStage, segmentEffectAt, settledAt, prepared, stillZoom, visibleBounds, type FrameSource } from "./stage";
import { edit, movie, titleCommand, viewOf } from "./testing";
import { containRect, NO_EFFECT, type TransitionKind } from "./transitions";

const segment = (into: TransitionKind | null, out: TransitionKind | null = null): VisualSegment => ({
  clipId: "a", assetId: "x", kind: "video", start: 0, end: 2, sourceStart: 0,
  transitions: into || out ? { in: into && { kind: into, duration: 0.5 }, out: out && { kind: out, duration: 0.5 } } : undefined,
});

const CANVAS = { width: 1920, height: 1080 };
/** 兩格的並排；motion 是每一格自己慢慢推近。 */
const beside = (more: Partial<VisualSegment> = {}): VisualSegment => ({
  ...segment(null),
  side: { layout: null, own: 0, line: null, labels: null, cells: [0, 1].map(() => ({ segment: { ...segment(null), ...more }, crop: { x: 0.5, y: 0.5, zoom: 1 }, recorded: null })) },
});
/** 畫面放在 1920×1080 裡；影片本身多大不說的話就是一樣大（剛好蓋滿）。 */
const staged = (segments: VisualSegment[], backdrop: Backdrop | null = null, size: Size | null = CANVAS) => needsStage(segments, { ...CANVAS, backdrop }, () => size, []);

describe("needsStage：什麼時候預覽要整個用畫布畫", () => {
  it("只有前後兩段同時出現、模糊、故障感才要；沒有轉場、淡入淡出、旋轉照樣用 <video>", () => {
    expect(staged([segment(null), segment("fade", "flash"), segment("spin", "whip")])).toBe(false);
    expect(staged([segment(null), segment("dissolve")])).toBe(true);
    expect(staged([segment(null, "blur")])).toBe(true);
    expect(staged([segment("glitch")])).toBe(true);
    // 前後同時出現的轉場只看入場那一邊：離場那邊自己什麼都不用變。
    expect(staged([segment(null, "push-left")])).toBe(false);
  });

  it("並排的一個 <video> 放不下", () => {
    expect(staged([segment(null), beside()])).toBe(true);
  });

  it("有東西要打馬賽克：每一格的位置都不一樣，用 CSS 會和影片對不上", () => {
    expect(staged([segment(null), { ...segment(null), mosaic: { tracks: [], style: DEFAULT_MOSAIC, key: "" } }])).toBe(true);
  });
});

describe("settledAt：影片停在同一格時，畫出來的會不會變（不會變就不用重畫）", () => {
  const at = (one: VisualSegment, ...times: number[]) => times.map((time) => settledAt(one, time, 1 / 30));

  it("轉場進行中每一刻都不一樣，過了就停著；和前一段合在一起的轉場也是", () => {
    expect(at(segment(null), 0, 1, 1.99)).toEqual([true, true, true]);
    expect(at(segment("fade", "whip"), 0, 0.4, 1, 1.6)).toEqual([false, false, true, false]);
    expect(at(segment("dissolve"), 0, 0.4, 0.5, 1)).toEqual([false, false, true, true]);
  });

  it("慢慢推近、跟著人走、去背（人在哪要等它算好）一直要重畫；調過位置、防手震的不用", () => {
    const always: Partial<VisualSegment>[] = [{ motion: { from: 1, to: 1.3 } }, { follow: [[0, 0.3, 0.5]] }, { person: true }, { chroma: DEFAULT_KEYS.green }];
    for (const more of always) expect(at({ ...segment(null), ...more }, 1), JSON.stringify(more)).toEqual([false]);
    expect(at({ ...segment(null), transform: { x: 9, y: 0, scale: 2, rotation: 5, opacity: 0.5 } }, 1)).toEqual([true]);
  });

  it("並排的：每一格都停住就停住，有一格在慢慢推近就要一直畫", () => {
    expect(at(beside(), 1)).toEqual([true]);
    expect(at(beside({ motion: { from: 1, to: 1.3 } }), 1)).toEqual([false]);
  });
});

describe("換背景、慢慢推近", () => {
  const placed = (scale: number, more: Partial<TransformView> = {}): VisualSegment => ({ ...segment(null), transform: { x: 0, y: 0, scale, rotation: 0, opacity: 1, ...more } });
  const TALL = { width: 1080, height: 1920 };

  it("模糊背景：有露出來的地方才用畫布畫，都蓋滿的照樣用 <video>（省電）", () => {
    expect(staged([segment(null)], "blur")).toBe(false);
    expect(staged([segment(null)], "blur", TALL)).toBe(true);
    // 只要有一段露出來就要。
    const sizes = new Map([["a", CANVAS], ["b", { width: 1440, height: 1080 }]]);
    const clips = ["a", "b"].map((clipId) => ({ ...segment(null), clipId }));
    expect(needsStage(clips, { ...CANVAS, backdrop: "blur" }, ({ clipId }) => sizes.get(clipId)!, [])).toBe(true);
    // 直的放大到填滿、橫的移開、縮小、轉歪；調淡的還是蓋滿（模糊的背景跟著一起變淡，不會透出來）。
    expect(staged([placed(fillScale(TALL, CANVAS)!)], "blur", TALL)).toBe(false);
    for (const clip of [placed(1, { x: 200 }), placed(0.9), placed(1, { rotation: 5 })]) expect(staged([clip], "blur")).toBe(true);
    expect(staged([placed(1, { opacity: 0.5 })], "blur")).toBe(false);
    // 還不知道影片多大：當作會露出來。沒有選背景（黑色）就不用。
    expect([staged([segment(null)], "blur", null), staged([segment(null)], null, TALL)]).toEqual([true, false]);
  });

  it("自己選的顏色一直要用畫布畫（透明的圖片後面也要是那個顏色）；慢慢推近用 CSS 就好", () => {
    expect(staged([segment(null)], "#FFFFFF")).toBe(true);
    expect(staged([{ ...segment(null), motion: { from: 1, to: 1.3 } }])).toBe(false);
  });

  it("推近的倍數乘在轉場的縮放上，沒有轉場也會動；照片要先放大到最大的那個倍數", () => {
    const moving: VisualSegment = { ...segment(null), motion: { from: 1, to: 1.44 } };
    expect([0, 1, 2].map((time) => Number(segmentEffectAt(moving, time).scale.toFixed(4)))).toEqual([1, 1.2, 1.44]);
    expect(segmentEffectAt(segment(null), 1).scale).toBe(1);
    expect(stillZoom({ ...moving, transform: { x: 0, y: 0, scale: 2, rotation: 0, opacity: 1 } })).toBeCloseTo(2.88, 6);
    expect(stillZoom(segment(null))).toBe(1);
  });
});

describe("字躲在人後面", () => {
  const titles = viewOf(edit(movie([4, 6]), titleCommand("plain", 0, 3), titleCommand("hidden", 2, 2, { own: { under: true } }))).graphics;

  it("有這種字卡就整支用畫布畫：<video> 上面疊不出「字在中間」", () => {
    const shown = (graphics: typeof titles) => needsStage([segment(null)], { ...CANVAS, backdrop: null }, () => CANVAS, graphics);
    expect([shown([]), shown(titles.slice(0, 1)), shown(titles)]).toEqual([false, false, true]);
  });

  it("找人的 AI：去背的、有字要躲的才用；綠幕已經知道哪裡是人，不用再找", () => {
    const green = { chroma: DEFAULT_KEYS.green };
    expect([needsPerson({}, false), needsPerson({}, true), needsPerson({ person: true }, false), needsPerson(green, true)]).toEqual([false, true, true, false]);
    const plan = (video: Partial<VisualSegment>[], graphics = titles, overlays: Partial<VisualSegment>[] = []) =>
      looksForPeople({ video: video.map((more) => ({ ...segment(null), ...more })), overlays: [overlays.map((more) => ({ ...segment(null), ...more }))], graphics });
    // 字在第 2～4 秒：0～2 秒的片段碰不到，2～4 秒的碰得到。
    expect(plan([{ start: 0, end: 2 }])).toBe(false);
    expect(plan([{ start: 0, end: 2 }, { start: 2, end: 4 }])).toBe(true);
    expect(plan([{ start: 2, end: 4 }], titles.slice(0, 1))).toBe(false);
    expect(plan([{ start: 2, end: 4, ...green }])).toBe(false);
    // 去背的片段、疊加的去背人像本來就要。
    expect([plan([{ person: true }], []), plan([], [], [{ person: true }]), plan([], titles, [{ start: 2, end: 4 }])]).toEqual([true, true, false]);
  });
});

describe("防手震", () => {
  const PROJECT = { width: 1080, height: 1920, fps: 30 };
  const WIDE = { width: 1920, height: 1080 };
  const steady: SteadyPath = { zoom: 1.2, times: Float64Array.of(0, 0.5), x: Float32Array.of(0, 0.03), y: Float32Array.of(0, -0.01), angle: Float32Array.of(0, 0.02) };

  it("每一格移的都不一樣：整個用畫布畫；定格的畫面照放大後的大小解", () => {
    expect(staged([segment(null), { ...segment(null), steady }])).toBe(true);
    expect(stillZoom({ ...segment(null), steady })).toBeCloseTo(1.2, 9);
  });

  it("畫的時候從中心放大、照這一格移動，超出原本範圍的裁掉", () => {
    const calls: Array<[string, ...number[]]> = [];
    const ctx = new Proxy({}, { get: (_, name: string) => (...values: number[]) => calls.push([name, ...values]) }) as CanvasRenderingContext2D;
    const media = new Map([["x", { info: { startTime: 10 } } as LinkedMedia]]);
    const source: FrameSource = { width: 1920, height: 1080, moment: 10.6, draw: (_, rect) => calls.push(["draw", rect.x, rect.y, rect.width, rect.height]) };
    prepared({ ...segment(null), steady }, source, media).draw(ctx, { x: 100, y: 50, width: 400, height: 200 });
    expect(calls.map(([name, ...values]) => [name, ...values.map((value) => Math.round(value * 1000) / 1000)])).toEqual([
      ["save"], ["beginPath"], ["rect", 100, 50, 400, 200], ["clip"], ["translate", 300, 150], ["scale", 1.2, 1.2], ["translate", 12, -4], ["rotate", 0.02], ["draw", -200, -100, 400, 200], ["restore"],
    ]);
    // 打了馬賽克的，給 AI 看的那一份（沒遮的）也要照樣移動：不然人的位置會對不上。
    const path = { times: Float64Array.of(0, 2), x: Float32Array.of(0.5, 0.5), y: Float32Array.of(0.5, 0.5), width: Float32Array.of(0.1, 0.1), height: Float32Array.of(0.1, 0.1), angle: Float32Array.of(0, 0) };
    const mosaic = { tracks: [{ id: "face-1", kind: "face", best: 0, off: false, unsure: [], path } as unknown as MosaicTrack], style: DEFAULT_MOSAIC, key: "" };
    const plain = calls.splice(0);
    prepared({ ...segment(null), steady, mosaic }, source, media).unmasked!(ctx, { x: 100, y: 50, width: 400, height: 200 });
    expect(calls).toEqual(plain);
    // 沒開防手震、不知道是哪一格的（照片）：原封不動。
    expect(prepared(segment(null), source, media)).toBe(source);
    const photo = { ...source, moment: undefined };
    expect(prepared({ ...segment(null), steady }, photo, media)).toBe(photo);
  });

  it("同時跟著人走：對準放大之後的位置，每一格的小移動不影響鏡頭", () => {
    const transform = { x: 0, y: 0, scale: fillScale(WIDE, PROJECT)!, rotation: 0, opacity: 1 };
    const walking: VisualSegment = { ...segment(null), transform, follow: [[0, 0.4, 0.5]] };
    const x = (one: VisualSegment, time: number) => framingAt(one, WIDE, PROJECT, time, 1)!.x;
    expect(x({ ...walking, steady }, 0)).toBeCloseTo(1.2 * x(walking, 0), 6);
    expect(x({ ...walking, steady }, 1)).toBe(x({ ...walking, steady }, 0));
  });
});

describe("去背、畫面跟著人", () => {
  const PROJECT = { width: 1080, height: 1920, fps: 30 };
  const WIDE = { width: 1920, height: 1080 };

  it("去背要用畫布畫；只是跟著人走，用 CSS 就好", () => {
    expect(staged([segment(null), { ...segment(null), person: true }])).toBe(true);
    expect(staged([{ ...segment(null), chroma: DEFAULT_KEYS.green }])).toBe(true);
    expect(staged([{ ...segment(null), follow: [[0, 0.3, 0.5]] }])).toBe(false);
  });

  it("路徑記的是素材的時間：變速、倒轉、裁掉前面都對得到同一個畫面", () => {
    const transform = { x: 0, y: 0, scale: fillScale(WIDE, PROJECT)!, rotation: 0, opacity: 1 };
    const walking: VisualSegment = { ...segment(null), transform, follow: [[10, 0.3, 0.5], [14, 0.7, 0.5]], sourceStart: 10 };
    const x = (one: VisualSegment, time: number) => Math.round(framingAt(one, WIDE, PROJECT, time, 1)!.x);
    // 人在 0.4 的地方：畫面往右移 0.1 個畫面寬。
    const wide = 1080 * transform.scale;
    expect([x(walking, 0), x(walking, 1), x(walking, 2)]).toEqual([0.2, 0.1, 0].map((share) => Math.round(share * wide)));
    const fast: VisualSegment = { ...walking, timing: { source: 4, rate: 2, curve: null, reverse: false, sound: "keep" } };
    expect([x(fast, 0), x(fast, 1), x(fast, 2)]).toEqual([0.2, 0, -0.2].map((share) => Math.round(share * wide)));
    expect(x({ ...fast, timing: { ...fast.timing!, reverse: true } }, 0)).toBeLessThan(-0.19 * wide);
  });

  it("沒開跟著人、還不知道畫面多大：照使用者擺的", () => {
    const transform = { x: 12, y: 0, scale: 2, rotation: 0, opacity: 1 };
    expect(framingAt({ ...segment(null), transform }, WIDE, PROJECT, 1, 1)).toBe(transform);
    expect(framingAt({ ...segment(null), transform, follow: [[0, 0.3, 0.5]] }, null, PROJECT, 1, 1)).toBe(transform);
  });
});

describe("visibleBounds：套濾鏡只算看得到的範圍", () => {
  const box = { width: 720, height: 1280 };
  const wide = containRect(1920, 1080, box);

  it("原樣放進畫面：就是畫面內容的範圍，大小取 64 的倍數、不超過畫布", () => {
    const bounds = visibleBounds(wide, null, box)!;
    expect(bounds.x).toBe(0);
    expect(bounds.width).toBe(720);
    expect(bounds.y).toBe(Math.floor(wide.y));
    expect(bounds.height).toBe(448);
    expect(bounds.y + bounds.height).toBeGreaterThanOrEqual(wide.y + wide.height);
  });

  it("橫的影片填滿直的畫面：整個畫布都要算，不會算到畫布外面", () => {
    const placement = placementOf(NO_EFFECT, { x: 0, y: 0, scale: 3.1605, rotation: 0, opacity: 1 }, box, box);
    expect(visibleBounds(wide, placement, box)).toEqual({ x: 0, y: 0, width: 720, height: 1280 });
  });

  it("移到畫面外就不用畫", () => {
    const placement = placementOf(NO_EFFECT, { x: 2000, y: 0, scale: 1, rotation: 0, opacity: 1 }, box, box);
    expect(visibleBounds(wide, placement, box)).toBeNull();
  });

  it("轉 90 度：範圍跟著轉（橫的變直的）", () => {
    const placement = placementOf(NO_EFFECT, { x: 0, y: 0, scale: 1, rotation: 90, opacity: 1 }, box, box);
    const bounds = visibleBounds(wide, placement, box)!;
    expect(bounds.width).toBe(448);
    expect(bounds.height).toBe(768);
    expect(bounds.x).toBe(Math.floor((720 - 405) / 2));
  });
});

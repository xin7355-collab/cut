import { DEFAULT_MOSAIC, type MosaicStyle, type MosaicTrack } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { blocksOf, FACE_SPREAD, marksAt, masked, SPOT_SPREAD } from "./mosaicDraw";
import { pathOf } from "./mosaicEdit";
import type { SegmentMosaic } from "./plan";
import type { FrameSource } from "./stage";

const SIZE = { width: 1000, height: 500 };
const track = (kind: "face" | "spot", times: number[], angle = 0): MosaicTrack => ({
  id: kind, kind, best: times[0]!, off: false, unsure: [], data: {} as MosaicTrack["data"],
  path: pathOf(times.map((time) => ({ time, x: 0.2 + time * 0.1, y: 0.5, width: 0.1, height: 0.2, angle }))),
});
const mosaic = (tracks: MosaicTrack[], style: Partial<MosaicStyle> = {}): SegmentMosaic => ({ tracks, style: { ...DEFAULT_MOSAIC, ...style }, key: "x" });

describe("這一刻要遮哪幾塊", () => {
  it("位置換成畫面自己的像素；臉畫大一圈的橢圓，框的四個角都在裡面；自己框的是長方形、多留一點邊", () => {
    const [face, spot] = marksAt(mosaic([track("face", [0, 4]), track("spot", [0, 4], 0.3)]), 2, SIZE);
    expect(face).toMatchObject({ y: 250, angle: 0, round: true, look: "blocks" });
    expect(face!.x).toBeCloseTo(400, 1);
    expect([face!.width, face!.height].map(Math.round)).toEqual([100 * FACE_SPREAD.width, 100 * FACE_SPREAD.height]);
    // 橢圓方程式：角落的點代進去小於 1 就是在裡面。
    expect((1 / FACE_SPREAD.width) ** 2 + (1 / FACE_SPREAD.height) ** 2).toBeLessThan(1);
    expect(spot).toMatchObject({ round: false, look: "solid" });
    expect(spot!.angle).toBeCloseTo(0.3, 3);
    expect([spot!.width, spot!.height].map(Math.round)).toEqual([100 * SPOT_SPREAD, 100 * SPOT_SPREAD]);
  });

  it("還沒出現、已經離開的不遮；照片沒有時間，每一塊都遮", () => {
    const tracks = [track("face", [1, 3]), track("spot", [2, 5])];
    const kinds = (time: number | null) => marksAt(mosaic(tracks), time, SIZE).map(({ round }) => (round ? "臉" : "牌"));
    expect([0.9, 1, 2.5, 3.1, 5.1].map(kinds)).toEqual([[], ["臉"], ["臉", "牌"], ["牌"], []]);
    expect(kinds(null)).toEqual(["臉", "牌"]);
  });

  it("遮多大、遮成什麼樣子照整個專案的設定", () => {
    const [face, spot] = marksAt(mosaic([track("face", [0, 4]), track("spot", [0, 4])], { grow: 2, face: "solid", spot: "blur" }), 0, SIZE);
    expect([Math.round(face!.width), face!.look, Math.round(spot!.width), spot!.look]).toEqual([200 * FACE_SPREAD.width, "solid", 200 * SPOT_SPREAD, "blur"]);
  });
});

describe("切成幾格", () => {
  it("照長邊切 7 格：車牌很扁，照高度切的話橫的有三十格，字又看得出來了；塗滿是一格", () => {
    const cells = (width: number, height: number, look: "blocks" | "blur" | "solid" = "blocks") => Object.values(blocksOf({ width, height, look }));
    expect([cells(100, 100), cells(300, 80), cells(80, 300), cells(1000, 10)]).toEqual([[7, 7], [7, 2], [2, 7], [7, 2]]);
    expect([cells(100, 140), cells(100, 100, "blur"), cells(300, 80, "solid")]).toEqual([[5, 7], [7, 7], [1, 1]]);
  });
});

describe("遮好的畫面", () => {
  const source: FrameSource = { ...SIZE, moment: 7, draw: () => undefined };

  it("這一刻沒有東西要遮：原封不動，不用多畫一次", () => {
    expect(masked(source, undefined, 1, true)).toBe(source);
    expect(masked(source, mosaic([track("face", [3, 4])]), 1, true)).toBe(source);
  });

  it("有遮的：留著沒遮的那一份給找人的 AI，其他資料照舊", () => {
    const covered = masked(source, mosaic([track("face", [0, 4])]), 1, true);
    expect(covered.unmasked).toBe(source.draw);
    expect(covered.draw).not.toBe(source.draw);
    expect(covered.moment).toBe(7);
  });
});

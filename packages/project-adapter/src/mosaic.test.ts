import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue } from "./json";
import { DEFAULT_MOSAIC, mosaicAt, mosaicFrom, mosaicPathJson, type MosaicPath, type MosaicTrackData } from "./mosaic";
import { assetOwnProblem, mosaicOf, mosaicStyleOf, projectOwnProblem } from "./own";
import { validateEditable } from "./validate";

/** 一點一點的位置：[第幾秒, x, y, 寬, 高, 角度]。 */
type Point = readonly [time: number, x: number, y: number, width: number, height: number, angle?: number];
function pathOf(points: readonly Point[]): MosaicPath {
  const pick = (at: number) => Float32Array.from(points, (point) => point[at] ?? 0);
  return { times: Float64Array.from(points, ([time]) => time), x: pick(1), y: pick(2), width: pick(3), height: pick(4), angle: pick(5) };
}
const trackOf = (id: string, points: readonly Point[], more: Partial<MosaicTrackData> = {}): MosaicTrackData => ({ id, kind: "face", best: points[0]![0], ...mosaicPathJson(pathOf(points)), ...more });
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as JsonValue;

const WALK: Point[] = [[1.5, 0.2, 0.3, 0.1, 0.2], [2.5, 0.6, 0.3, 0.12, 0.24, 0.1], [4, 0.6, 0.5, 0.12, 0.24, 0.1]];

describe("馬賽克的資料", () => {
  it("存起來再讀回來：時間差不到 0.1 毫秒，位置在 4K 上差不到半個像素；再存一次一模一樣", () => {
    const count = 3000;
    const wave = (index: number, speed: number) => Math.sin(index * speed);
    const path = pathOf(Array.from({ length: count }, (_, index): Point => [
      0.0123 + index / 29.97, 0.5 + 0.6 * wave(index, 0.01), 0.5 + 0.7 * wave(index, 0.013), 0.11 + 0.1 * wave(index, 0.02), 0.2 + 0.1 * wave(index, 0.03), wave(index, 0.05),
    ]));
    const back = mosaicFrom(json({ seen: [[0, 100.5]], tracks: [{ id: "a", kind: "face", best: 3, ...mosaicPathJson(path) }] }))!;
    expect(back.seen).toEqual([[0, 100.5]]);
    const kept = back.tracks[0]!.path;
    expect(kept.times.length).toBe(count);
    for (let index = 0; index < count; index += 7) {
      expect(Math.abs(kept.times[index]! - path.times[index]!)).toBeLessThan(1e-4);
      for (const key of ["x", "y", "width", "height"] as const) expect(Math.abs(kept[key][index]! - path[key][index]!) * 3840).toBeLessThan(0.5);
      expect(Math.abs(kept.angle[index]! - path.angle[index]!)).toBeLessThan(1e-4);
    }
    expect(mosaicPathJson(kept)).toEqual({ from: back.tracks[0]!.data.from, path: back.tracks[0]!.data.path });
  });

  it("查某一秒：點和點之間直線走；還沒出現、已經離開是沒有", () => {
    const { path } = mosaicFrom(json({ seen: [], tracks: [trackOf("a", WALK)] }))!.tracks[0]!;
    expect([mosaicAt(path, 1.49), mosaicAt(path, 4.01)]).toEqual([null, null]);
    expect(mosaicAt(path, 1.5)).toMatchObject({ x: expect.closeTo(0.2, 4) as number, width: expect.closeTo(0.1, 4) as number, angle: 0 });
    // 影片檔的時間和存下來的差一點點捨入誤差，頭尾那兩格還是有遮。
    expect(mosaicAt(path, 1.4997)?.x).toBeCloseTo(0.2, 4);
    expect(mosaicAt(path, 4.0003)?.y).toBeCloseTo(0.5, 4);
    expect(mosaicAt(path, 2)).toEqual({
      x: expect.closeTo(0.4, 4) as number, y: expect.closeTo(0.3, 4) as number, width: expect.closeTo(0.11, 4) as number, height: expect.closeTo(0.22, 4) as number, angle: expect.closeTo(0.05, 4) as number,
    });
    expect(mosaicAt(path, 3.25)).toMatchObject({ x: expect.closeTo(0.6, 4) as number, y: expect.closeTo(0.4, 4) as number });
  });

  it("停著不動很久（一點到下一點超過存得下的間隔）：中間照直線補，時間、位置都對得上", () => {
    const { path } = mosaicFrom(json({ seen: [], tracks: [trackOf("a", [[2, 0.1, 0.5, 0.1, 0.1], [62, 0.7, 0.2, 0.2, 0.1]])] }))!.tracks[0]!;
    expect(path.times.length).toBeGreaterThan(2);
    for (const time of [2, 12, 32, 47, 61.9]) {
      const share = (time - 2) / 60;
      expect(mosaicAt(path, time)).toMatchObject({ x: expect.closeTo(0.1 + 0.6 * share, 3) as number, y: expect.closeTo(0.5 - 0.3 * share, 3) as number });
    }
  });

  it("照片只有一點；兩點擠在同一個萬分之一秒時留後面那一點", () => {
    const photo = mosaicFrom(json({ seen: [[0, 0]], tracks: [trackOf("a", [[0, 0.5, 0.5, 0.2, 0.2]])] }))!.tracks[0]!.path;
    expect([mosaicAt(photo, 0)?.x, mosaicAt(photo, 0.1)]).toEqual([0.5, null]);
    const tight = mosaicFrom(json({ seen: [], tracks: [trackOf("a", [[1, 0.1, 0.1, 0.1, 0.1], [2, 0.2, 0.1, 0.1, 0.1], [2.00001, 0.9, 0.1, 0.1, 0.1], [3, 0.9, 0.1, 0.1, 0.1]])] }))!.tracks[0]!.path;
    expect([...tight.times]).toEqual([1, 2, 3]);
    expect(mosaicAt(tight, 2)?.x).toBeCloseTo(0.9, 4);
  });

  it("沒改到的那幾條不重解：同一份資料拿到同一個結果", () => {
    const [first, second] = [trackOf("a", WALK), trackOf("b", WALK, { off: true, unsure: [[2, 2.5]] })];
    const before = { seen: [], tracks: [first, second] } as unknown as JsonObject;
    const now = mosaicFrom(before)!;
    expect(mosaicFrom(before)).toBe(now);
    expect(now.tracks.map(({ off, unsure }) => [off, unsure])).toEqual([[false, []], [true, [[2, 2.5]]]]);
    const after = mosaicFrom({ ...before, tracks: [first, { ...second, kind: "spot" }] as unknown as JsonValue })!;
    expect(after.tracks[0]).toBe(now.tracks[0]);
    expect(after.tracks[1]?.kind).toBe("spot");
    expect(after.tracks[0]?.data).toBe(first);
  });

  it.each<[string, unknown]>([
    ["不是物件", 3],
    ["沒有清單", { seen: [] }],
    ["找過的範圍倒過來", { seen: [[3, 2]], tracks: [] }],
    ["代號重複", { seen: [], tracks: [trackOf("a", WALK), trackOf("a", WALK)] }],
    ["種類不認得", { seen: [], tracks: [{ ...trackOf("a", WALK), kind: "car" }] }],
    ["不是 base64", { seen: [], tracks: [{ ...trackOf("a", WALK), path: "％％％" }] }],
    ["少了幾個位元組", { seen: [], tracks: [{ ...trackOf("a", WALK), path: "AAAA" }] }],
    ["空的路徑", { seen: [], tracks: [{ ...trackOf("a", WALK), path: "" }] }],
    ["同一刻有兩點", { seen: [], tracks: [{ ...trackOf("a", WALK), path: btoa("\0".repeat(24)) }] }],
  ])("壞掉的資料（%s）說得出來，也不會讓專案打不開", (_, value) => {
    const asset: JsonObject = { id: "a", cut: { mosaic: json(value) } };
    expect(assetOwnProblem(asset)).toBe("馬賽克的資料不對");
    expect(mosaicOf(asset)).toBeNull();
    expect(validateEditable({ fps: 30, width: 1080, height: 1920, assets: [asset], tracks: [] }).filter(({ level }) => level === "error").map(({ message }) => message)).toEqual(["素材 a：馬賽克的資料不對"]);
  });

  it("樣子：沒設定是臉用馬賽克、字塗滿；壞掉的用預設，也說得出來", () => {
    expect(mosaicStyleOf({})).toEqual(DEFAULT_MOSAIC);
    expect(mosaicStyleOf({ cut: { mosaic: { face: "blur", grow: 1.5 } } })).toEqual({ face: "blur", spot: "solid", grow: 1.5 });
    expect(projectOwnProblem({ cut: { mosaic: { face: "blur", grow: 1.5 } } })).toBeNull();
    for (const mosaic of [{ face: "emoji" }, { grow: 9 }, { spot: 1 }, "blur"] as JsonValue[]) {
      expect(projectOwnProblem({ cut: { mosaic } })).toBe("馬賽克的樣子設定不對");
      expect(mosaicStyleOf({ cut: { mosaic } })).toEqual(DEFAULT_MOSAIC);
    }
  });
});

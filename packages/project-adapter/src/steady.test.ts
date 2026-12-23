import { describe, expect, it } from "vitest";
import type { JsonObject, JsonValue } from "./json";
import { clipOwnProblem, steadyOf } from "./own";
import { sliceSteady, steadyAt, steadyJson, steadyPathOf, type SteadyPath } from "./steady";

const data = (path: SteadyPath) => ({ ...steadyJson(path) }) as unknown as JsonObject;

/** 手機錄影：平均每秒 fps 格，間隔不完全一樣（iPhone 的影片就是這樣）。 */
function shaky(count: number, fps = 30, from = 12.345): SteadyPath {
  const wobble = (index: number, speed: number) => Math.sin(index * speed) * 0.04;
  return {
    zoom: 1.1,
    times: Float64Array.from({ length: count }, (_, index) => from + index / fps + (index % 3) * 0.0007),
    x: Float32Array.from({ length: count }, (_, index) => wobble(index, 0.7)),
    y: Float32Array.from({ length: count }, (_, index) => wobble(index, 1.1)),
    angle: Float32Array.from({ length: count }, (_, index) => wobble(index, 0.3) / 4),
  };
}

describe("防手震的資料", () => {
  it("存起來再讀回來：每一格都還在，時間差不到 0.1 毫秒、位置差不到 0.01%，幾千格也不會越差越多", () => {
    const path = shaky(5400);
    const text = JSON.stringify(steadyJson(path));
    const back = steadyPathOf(JSON.parse(text) as JsonValue)!;
    expect(back.zoom).toBe(1.1);
    expect(back.times.length).toBe(5400);
    for (const index of [0, 1, 2, 2700, 5398, 5399]) {
      expect(Math.abs(back.times[index]! - path.times[index]!)).toBeLessThan(1e-4);
      expect(Math.abs(back.x[index]! - path.x[index]!)).toBeLessThan(1e-5);
      expect(Math.abs(back.y[index]! - path.y[index]!)).toBeLessThan(1e-5);
      expect(Math.abs(back.angle[index]! - path.angle[index]!)).toBeLessThan(1e-5);
    }
    // 三分鐘（5,400 格）約 58 KB。
    expect(text.length).toBeLessThan(60_000);
    // 再存一次一模一樣：切開很多次也不會慢慢走樣。
    expect(steadyJson(back)).toEqual(JSON.parse(text));
  });

  it("查某一秒：拿到那時候顯示的那一格，不是還沒到的下一格；頭尾之外停在最近的一格", () => {
    const path = shaky(60);
    const at = (time: number) => steadyAt(path, time).x;
    expect(at(path.times[10]!)).toBe(path.x[10]);
    // 檔案裡的時間和存下來的差一點點捨入誤差，還是同一格。
    expect(at(path.times[10]! - 1e-4)).toBe(path.x[10]);
    expect(at((path.times[10]! + path.times[11]!) / 2)).toBe(path.x[10]);
    expect([at(0), at(999)]).toEqual([path.x[0], path.x[59]]);
  });

  it("只留一段：範圍裡每一刻的數值不變；範圍整個在外面也至少留一格", () => {
    const path = shaky(600);
    const part = sliceSteady(path, 15, 17);
    expect(part.times.length).toBeLessThan(64);
    for (let time = 15; time <= 17; time += 0.011) expect(steadyAt(part, time)).toEqual(steadyAt(path, time));
    expect([...sliceSteady(path, 500, 600).times]).toEqual([path.times[599]]);
    expect([...sliceSteady(path, 0, 1).times]).toEqual([path.times[0]]);
  });

  it("畫面停很久才有下一格（螢幕錄影）：時間照樣對得上", () => {
    const times = Float64Array.from([0, 0.0333, 25.5, 25.5333]);
    const zero = new Float32Array(4);
    const back = steadyPathOf(data({ zoom: 1.05, times, x: Float32Array.from([0, 0.01, 0.02, 0.03]), y: zero, angle: zero }))!;
    expect(steadyAt(back, 0.0333).x).toBeCloseTo(0.01, 5);
    expect(steadyAt(back, 20).x).toBeCloseTo(0.01, 5);
    expect(steadyAt(back, 25.5).x).toBeCloseTo(0.02, 5);
    expect(steadyAt(back, 25.5333).x).toBeCloseTo(0.03, 5);
  });

  it("超出存得下的範圍：停在上限，不會變成相反的方向", () => {
    const back = steadyPathOf(data({ zoom: 1.5, times: Float64Array.of(0), x: Float32Array.of(0.9), y: Float32Array.of(-0.9), angle: Float32Array.of(0) }))!;
    expect(back.x[0]!).toBeCloseTo(0.32767, 5);
    expect(back.y[0]!).toBeCloseTo(-0.32767, 5);
  });

  it("壞掉的資料當成沒開，並說得出是哪裡不對", () => {
    const good = data(shaky(3));
    const clip = (steady: JsonValue): JsonObject => ({ id: "a", cut: { steady } });
    expect([steadyOf(clip(good))?.times.length, clipOwnProblem(clip(good))]).toEqual([3, null]);
    const text = good.path as string;
    const bad: JsonValue[] = [
      "強", [], {}, { ...good, zoom: 0.9 }, { ...good, zoom: 3 }, { ...good, from: "0" }, { ...good, path: "" }, { ...good, path: 5 },
      // 不是 base64、少了半筆、同一個時間有兩格。
      { ...good, path: "防手震" }, { ...good, path: text.slice(0, -4) }, { ...good, path: btoa("\0".repeat(16)) },
    ];
    for (const steady of bad) {
      expect([steadyOf(clip(steady)), clipOwnProblem(clip(steady))], JSON.stringify(steady).slice(0, 40)).toEqual([null, "防手震的資料不對"]);
    }
    expect(steadyOf({ id: "a" })).toBeNull();
  });

  it("同一個物件只解一次（每次修改專案都會檢查每一段）", () => {
    const steady = data(shaky(100));
    expect(steadyPathOf(steady)).toBe(steadyPathOf(steady));
  });
});

import type { SteadyPath } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { CameraLog } from "./cameraLog";
import { smoothestInside, STEADY_LEVELS, steadyPath, steadySpan, swayOf, type CameraTrack } from "./steady";
import { fakeShot, type FakeShot } from "./testing";

/** 固定的亂數：每次測試都一樣。 */
function random(seed: number) {
  let state = seed;
  return () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1;
}

/** 鏡頭的位置（畫面寬度的幾倍、弧度）→ 每一格相對上一格的移動。內容和鏡頭反方向。 */
function trackOf(place: ReadonlyArray<{ x: number; y: number; angle?: number }>, { fps = 30, ratio = 9 / 16, cuts = [] as number[] } = {}): CameraTrack {
  const step = (key: "x" | "y" | "angle") => Float64Array.from(place, (now, index) => (index ? (place[index - 1]![key] ?? 0) - (now[key] ?? 0) : 0));
  return { times: Float64Array.from(place, (_, index) => index / fps), x: step("x"), y: step("y"), angle: step("angle"), cuts, ratio };
}

/** 防手震之後，畫面內容從上一格到這一格還移動多少（畫面寬度的幾倍）。 */
function leftover(track: CameraTrack, path: SteadyPath): Array<{ x: number; y: number }> {
  return Array.from({ length: track.times.length - 1 }, (_, index) => {
    const at = index + 1;
    const [cos, sin] = [Math.cos(path.angle[at]!), Math.sin(path.angle[at]!)];
    return {
      x: cos * track.x[at]! - sin * track.y[at]! + path.x[at]! - path.x[at - 1]!,
      y: sin * track.x[at]! + cos * track.y[at]! + path.y[at]! - path.y[at - 1]!,
    };
  });
}
const farthest = (moves: ReadonlyArray<{ x: number; y: number }>) => Math.max(...moves.map(({ x, y }) => Math.hypot(x, y)));

describe("防手震的路徑", () => {
  it("晃動比多出來的空間小：畫面完全不動，像用腳架拍", () => {
    const next = random(3);
    const track = trackOf(Array.from({ length: 150 }, () => ({ x: next() * 0.012, y: next() * 0.006, angle: next() * 0.004 })));
    expect(farthest(leftover(track, steadyPath(track, 1.1)))).toBeLessThan(1e-4);
    // 沒防手震時一格最多跳了畫面的 1% 以上。
    expect(farthest(leftover(track, { ...steadyPath(track, 1), x: new Float32Array(150), y: new Float32Array(150), angle: new Float32Array(150) }))).toBeGreaterThan(0.01);
  });

  it("故意轉鏡頭：畫面平順地跟著走，手抖拿掉、轉的方向和速度留著", () => {
    const next = random(5);
    // 停一秒 → 用兩秒往右轉一個畫面寬 → 再停一秒，全程手在抖。
    const pan = (time: number) => (time < 1 ? 0 : time > 3 ? 1 : (time - 1) / 2);
    const track = trackOf(Array.from({ length: 120 }, (_, index) => ({ x: pan(index / 30) + next() * 0.004, y: next() * 0.004 })));
    const moves = leftover(track, steadyPath(track, 1.1));
    // 總共還是往左移一個畫面寬（鏡頭往右，內容往左）；頭尾各可以差到多出來的那一圈（1 ÷ 1.1 的一半，約 0.045）。
    expect(Math.abs(moves.reduce((sum, { x }) => sum + x, 0) + 1)).toBeLessThan(0.0912);
    // 每一格的速度變化很小：原本一格跳 ±0.4%，之後看不出來。
    const change = Math.max(...moves.slice(1).map((move, index) => Math.hypot(move.x - moves[index]!.x, move.y - moves[index]!.y)));
    expect(change).toBeLessThan(0.0015);
    // 轉到一半時的速度和原本差不多。
    expect(moves[59]!.x * 60).toBeGreaterThan(-1.1);
    expect(moves[59]!.x * 60).toBeLessThan(-0.9);
  });

  it("晃得再大也不會露出黑邊：看得到的範圍的四個角一直在畫面裡", () => {
    for (const ratio of [9 / 16, 16 / 9, 1]) {
      for (const { value: zoom } of STEADY_LEVELS) {
        const next = random(Math.round(ratio * 100 + zoom * 1000));
        let [x, y, angle] = [0, 0, 0];
        const track = trackOf(Array.from({ length: 300 }, () => ({ x: (x += next() * 0.05), y: (y += next() * 0.05), angle: (angle += next() * 0.03) })), { ratio });
        const path = steadyPath(track, zoom);
        const [halfX, halfY] = [1 / (2 * zoom), ratio / (2 * zoom)];
        let least = Infinity;
        for (let index = 0; index < 300; index += 1) {
          const [cos, sin] = [Math.cos(path.angle[index]!), Math.sin(path.angle[index]!)];
          for (const [cornerX, cornerY] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
            // 看得到的範圍的角落，在原本的畫面裡是哪裡（反過來：先移回去、再轉回去）。
            const [px, py] = [cornerX * halfX - path.x[index]!, cornerY * halfY - path.y[index]!];
            least = Math.min(least, 0.5 - Math.abs(cos * px + sin * py), ratio / 2 - Math.abs(-sin * px + cos * py));
          }
        }
        expect(least, `比例 ${ratio} 放大 ${zoom}`).toBeGreaterThan(0);
      }
    }
  });

  it("影片本來就換鏡頭的地方：各算各的，不會把前一個鏡頭的位置帶過去", () => {
    const next = random(9);
    const shake = () => Array.from({ length: 60 }, () => ({ x: next() * 0.03, y: next() * 0.03 }));
    const [one, two] = [shake(), shake()];
    const alone = [one, two].map((place) => steadyPath(trackOf(place), 1.1));
    const joined = trackOf([...one, ...two], { cuts: [60] });
    // 接點那一格的「移動」是亂的（兩個不同的地方）：不能拿來用。
    joined.x[60] = 0.7;
    const path = steadyPath(joined, 1.1);
    for (let index = 0; index < 60; index += 1) {
      expect(path.x[index]!).toBeCloseTo(alone[0]!.x[index]!, 4);
      expect(path.x[index + 60]!).toBeCloseTo(alone[1]!.x[index]!, 4);
    }
  });

  it("看不出來的幾格用前後推算；太久都看不出來就當成沒動，不會亂飄", () => {
    const place = Array.from({ length: 90 }, (_, index) => ({ x: index * 0.004, y: 0 }));
    const some = trackOf(place);
    for (const index of [20, 21, 50]) some.x[index] = some.y[index] = some.angle[index] = NaN;
    const [guessed, known] = [steadyPath(some, 1.1), steadyPath(trackOf(place), 1.1)];
    for (let index = 0; index < 90; index += 1) expect(guessed.x[index]!).toBeCloseTo(known.x[index]!, 6);
    const blind = trackOf(place);
    for (let index = 30; index < 60; index += 1) blind.x[index] = blind.y[index] = blind.angle[index] = NaN;
    const path = steadyPath(blind, 1.1);
    expect([...path.x, ...path.y, ...path.angle].every(Number.isFinite)).toBe(true);
    const all = trackOf(place);
    all.x.fill(NaN).fill(0, 0, 1);
    expect(farthest(Array.from(steadyPath(all, 1.1).x, (x) => ({ x, y: 0 })))).toBeLessThan(1e-6);
  });

  it("一格、兩格的片段，和每格間隔不一樣的影片都算得出來", () => {
    expect([...steadyPath(trackOf([{ x: 0, y: 0 }]), 1.1).x]).toEqual([0]);
    expect(steadyPath(trackOf([{ x: 0, y: 0 }, { x: 0.01, y: 0 }]), 1.1).x).toHaveLength(2);
    const next = random(11);
    const uneven = trackOf(Array.from({ length: 200 }, () => ({ x: next() * 0.05, y: 0 })));
    for (let index = 1; index < 200; index += 1) uneven.times[index] = uneven.times[index - 1]! + (index % 7 === 0 ? 0.4 : 0.004);
    expect([...steadyPath(uneven, 1.2).x].every(Number.isFinite)).toBe(true);
  });

  it("管子裡最順的路：筆直的管子走直線；轉彎時不會貼著牆硬轉", () => {
    const times = Float64Array.from({ length: 90 }, (_, index) => index / 30);
    const wavy = Float64Array.from(times, (time) => Math.sin(time * 20) * 0.9);
    const straight = smoothestInside(times, wavy, new Float64Array(90).fill(1));
    expect(Math.max(...straight) - Math.min(...straight)).toBeLessThan(0.01);
    const stairs = Float64Array.from(times, (time) => (time < 1.5 ? 0 : 5));
    const path = smoothestInside(times, stairs, new Float64Array(90).fill(1));
    path.forEach((value, index) => expect(Math.abs(value - stairs[index]!)).toBeLessThanOrEqual(1));
    expect(path[89]! - path[0]!).toBeGreaterThan(3);
  });
});

describe("晃了多少", () => {
  const average = (track: CameraTrack) => {
    const sway = swayOf(track);
    return Math.sqrt(sway.reduce((sum, value) => sum + value * value, 0) / sway.length);
  };

  it("不動、等速轉鏡頭是 0；手抖越大越大；換鏡頭不算晃", () => {
    expect(average(trackOf(Array.from({ length: 90 }, () => ({ x: 0, y: 0 }))))).toBe(0);
    expect(average(trackOf(Array.from({ length: 90 }, (_, index) => ({ x: index * 0.01, y: 0 }))))).toBeLessThan(1e-9);
    const shaky = (size: number) => {
      const next = random(2);
      return average(trackOf(Array.from({ length: 90 }, () => ({ x: next() * size, y: next() * size }))));
    };
    expect(shaky(0.01) / shaky(0.002)).toBeCloseTo(5, 1);
    expect(shaky(0.01)).toBeGreaterThan(0.004);
    const joined = trackOf(Array.from({ length: 90 }, (_, index) => ({ x: index < 45 ? 0 : 3, y: 0 })), { cuts: [45] });
    expect(average(joined)).toBeLessThan(1e-9);
  });

  it("只有轉動的晃也算", () => {
    const next = random(4);
    expect(average(trackOf(Array.from({ length: 90 }, () => ({ x: 0, y: 0, angle: next() * 0.02 }))))).toBeGreaterThan(0.001);
  });
});

describe("一格一格看過去", () => {
  /** 把假的畫面一格一格餵進去。 */
  function watch(shots: ReadonlyArray<FakeShot & { time: number }>): { track: CameraTrack; looked: number } {
    const log = new CameraLog();
    let looked = 0;
    for (const { time, ...shot } of shots) {
      if (!log.wants(time)) continue;
      looked += 1;
      const { width, height, pixels } = fakeShot(shot);
      log.look(time, { width, height, pixels: Uint8ClampedArray.from({ length: pixels.length * 4 }, (_, index) => (index % 4 === 3 ? 255 : pixels[index >> 2]!)) });
    }
    return { track: log.track, looked };
  }

  it("記下每一格的時間和移動，換鏡頭的地方另外記，不當成移動", () => {
    const { track } = watch([
      { time: 0, x: 0 }, { time: 1 / 30, x: 4 }, { time: 2 / 30, x: 4, y: 3 }, { time: 3 / 30, place: 2 }, { time: 4 / 30, place: 2, x: 5 },
    ]);
    expect([...track.times]).toEqual([0, 1 / 30, 2 / 30, 3 / 30, 4 / 30]);
    expect(track.cuts).toEqual([3]);
    expect(track.ratio).toBe(180 / 320);
    const near = (values: Float64Array, wanted: number[]) => wanted.forEach((value, index) => expect(values[index]!).toBeCloseTo(value / 320, 3));
    near(track.x, [0, -4, 0, 0, -5]);
    near(track.y, [0, 0, -3, 0, 0]);
  });

  it("一片黑的幾格：記成看不出來", () => {
    const { track } = watch([{ time: 0 }, { time: 0.1, gain: 0.02 }, { time: 0.2, gain: 0.02 }]);
    expect(Number.isNaN(track.x[2]!)).toBe(true);
  });

  it("一秒 240 格的慢動作影片：隔幾格看一次，中間的照時間分；時間重複的格子略過", () => {
    const shots = Array.from({ length: 13 }, (_, index) => ({ time: index / 240, x: index }));
    const { track, looked } = watch([shots[0]!, ...shots]);
    expect(looked).toBe(4);
    expect(track.times).toHaveLength(13);
    for (let index = 1; index < 13; index += 1) expect(track.x[index]!).toBeCloseTo(-1 / 320, 4);
  });
});

it("要看素材的哪一段：前後多看兩秒，不超出影片", () => {
  expect(steadySpan({ sourceStart: 5, sourceDuration: 3 }, 60)).toEqual({ from: 3, to: 10 });
  expect(steadySpan({ sourceStart: 1, sourceDuration: 3 }, 5)).toEqual({ from: 0, to: 5 });
});

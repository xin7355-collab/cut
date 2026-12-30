import { describe, expect, it } from "vitest";
import type { JsonObject } from "./json";
import {
  curveProblem, extendTiming, isFrozen, sliceTiming, sourceOffsetAt, speedAt, timedDuration, timelineOffsetAt, timingJson, timingOf, timingProblem,
  type ClipTiming, type SpeedPoint,
} from "./timing";

const FPS = 30;
const timing = (patch: Partial<ClipTiming>): ClipTiming => ({ source: 4, rate: 1, curve: null, reverse: false, sound: "keep", ...patch });
/** 中間快、兩頭慢。 */
const RAMP: SpeedPoint[] = [[0, 0.5], [0.25, 0.5], [0.5, 3], [0.75, 0.5], [1, 0.5]];

/** 這段每一格要顯示素材的哪個時間點。 */
function frames(value: ClipTiming): number[] {
  const duration = timedDuration(value, FPS);
  return Array.from({ length: Math.round(duration * FPS) }, (_, index) => sourceOffsetAt(value, duration, index / FPS, 1 / FPS));
}

describe("變速後的長度", () => {
  it("快兩倍剩一半、慢四倍變四倍長；一定是整數格、至少一格", () => {
    expect(timedDuration(timing({ rate: 2 }), FPS)).toBe(2);
    expect(timedDuration(timing({ rate: 0.25 }), FPS)).toBe(16);
    expect(timedDuration(timing({ source: 1, rate: 3 }), FPS)).toBe(10 / 30);
    expect(timedDuration(timing({ source: 0.01, rate: 4 }), FPS)).toBe(1 / 30);
  });

  it("曲線用平均倍數：0.5→3→0.5 的平均是 1.125 倍", () => {
    expect(timedDuration(timing({ source: 9, curve: RAMP }), FPS)).toBe(8);
  });
});

describe("時間軸 ↔ 素材", () => {
  it("沒有變速：同一個秒數", () => {
    expect(sourceOffsetAt(null, 5, 1.25)).toBe(1.25);
    expect(timelineOffsetAt(null, 5, 1.25)).toBe(1.25);
    expect(speedAt(null, 5, 1)).toBe(1);
  });

  it("不管長度怎麼四捨五入到整數格，素材都從頭用到尾", () => {
    for (const rate of [0.25, 0.3, 0.75, 1.5, 3, 4]) {
      const value = timing({ source: 4.0333, rate });
      const duration = timedDuration(value, FPS);
      expect(sourceOffsetAt(value, duration, 0)).toBe(0);
      expect(sourceOffsetAt(value, duration, duration)).toBeCloseTo(4.0333, 9);
    }
  });

  it("原速倒著播：第 i 格就是正著播的倒數第 i 格", () => {
    const forward = frames(timing({ source: 1 }));
    const backward = frames(timing({ source: 1, reverse: true }));
    expect(backward).toHaveLength(30);
    [...forward].reverse().forEach((expected, index) => expect(backward[index]).toBeCloseTo(expected, 9));
    expect(backward.at(-1)).toBeCloseTo(0, 9);
  });

  it("曲線變速：越來越往前、不倒退，慢的地方走得少", () => {
    const value = timing({ source: 9, curve: RAMP });
    const offsets = frames(value);
    offsets.slice(1).forEach((offset, index) => expect(offset).toBeGreaterThan(offsets[index]!));
    // 前四分之一都是 0.5 倍（平均的 0.5/1.125）：8 秒裡的前 2 秒用掉 1 秒素材。
    expect(sourceOffsetAt(value, 8, 2)).toBeCloseTo(1, 9);
    expect(speedAt(value, 8, 1)).toBeCloseTo(0.5, 9);
    expect(speedAt(value, 8, 4)).toBeCloseTo(3, 9);
  });

  it("反推播放頭：和正推互為反函數（固定、曲線、倒轉）", () => {
    for (const value of [timing({ rate: 1.7 }), timing({ source: 9, curve: RAMP }), timing({ source: 9, curve: RAMP, reverse: true })]) {
      const duration = timedDuration(value, FPS);
      for (const local of [0, 0.3, duration / 2, duration * 0.9, duration]) {
        expect(timelineOffsetAt(value, duration, sourceOffsetAt(value, duration, local))).toBeCloseTo(local, 6);
      }
    }
  });

  it("定格：整段都是同一格，速度是 0", () => {
    const value = timing({ source: 0 });
    expect(isFrozen(value)).toBe(true);
    expect(sourceOffsetAt(value, 2, 1.5, 1 / FPS)).toBe(0);
    expect(timelineOffsetAt(value, 2, 0)).toBe(0);
    expect(speedAt(value, 2, 1)).toBe(0);
  });
});

describe("切一段出來", () => {
  /** 切成兩半後各自播，和沒切之前每一格都一樣。 */
  function splitFrames(value: ClipTiming, at: number): number[] {
    const duration = timedDuration(value, FPS);
    const parts: Array<[number, number]> = [[0, at], [at, duration]];
    return parts.flatMap(([from, to]) => {
      const slice = sliceTiming(value, duration, from, to);
      const length = to - from;
      return Array.from({ length: Math.round(length * FPS) }, (_, index) => slice.offset + sourceOffsetAt(slice.timing, length, index / FPS, 1 / FPS));
    });
  }

  it("原速：起點往後移", () => {
    expect(sliceTiming(null, 5, 2, 4)).toEqual({ offset: 2, timing: null });
  });

  it("變速、曲線、倒轉、曲線＋倒轉：切開後每一格都和原本一樣", () => {
    for (const value of [timing({ rate: 1.5 }), timing({ source: 9, curve: RAMP }), timing({ source: 3, rate: 0.5, reverse: true }), timing({ source: 9, curve: RAMP, reverse: true })]) {
      const whole = frames(value);
      const split = splitFrames(value, 1);
      expect(split).toHaveLength(whole.length);
      whole.forEach((expected, index) => expect(split[index]).toBeCloseTo(expected, 6));
    }
  });

  it("定格切開還是定格", () => {
    const value = timing({ source: 0 });
    expect(sliceTiming(value, 2, 0.5, 1)).toEqual({ offset: 0, timing: value });
  });
});

describe("拉長", () => {
  const frame = 1 / FPS;
  /** 每一格顯示素材的第幾秒（從原本的起點算）。 */
  const shown = (value: ClipTiming, duration: number, offset = 0) => Array.from({ length: Math.round(duration * FPS) }, (_, index) => offset + sourceOffsetAt(value, duration, index / FPS, frame));

  it("原速：往前多用一點素材", () => {
    expect(extendTiming(null, 5, 2, 1)).toEqual({ offset: -2, timing: null });
  });

  it("固定變速、曲線、倒轉：原本那一段每一格都不變，多出來的照那一頭的速度接著走", () => {
    for (const value of [timing({ rate: 2 }), timing({ source: 9, curve: RAMP }), timing({ source: 3, rate: 0.5, reverse: true }), timing({ source: 9, curve: RAMP, reverse: true })]) {
      const duration = timedDuration(value, FPS);
      const whole = shown(value, duration);
      const longer = extendTiming(value, duration, 1, 2);
      const frames = shown(longer.timing!, duration + 3, longer.offset);
      whole.forEach((time, index) => expect(frames[index + 30]).toBeCloseTo(time, 6));
      // 頭尾多出來的每一格間隔都一樣：和原本第一格、最後一格的速度相同。
      const step = whole[1]! - whole[0]!;
      for (let index = 0; index < 30; index += 1) expect(frames[index + 1]! - frames[index]!).toBeCloseTo(step, 6);
      const last = whole.at(-1)! - whole.at(-2)!;
      for (let index = frames.length - 60; index < frames.length; index += 1) expect(frames[index]! - frames[index - 1]!).toBeCloseTo(last, 6);
    }
  });

  it("拉長再縮回來就是原本那一段；同一頭拉很多次，曲線的點不會越來越多", () => {
    const value = timing({ source: 9, curve: RAMP });
    const longer = extendTiming(value, 8, 1, 2);
    const back = sliceTiming(longer.timing, 11, 1, 9);
    expect(longer.offset + back.offset).toBeCloseTo(0, 9);
    expect(back.timing!.source).toBeCloseTo(9, 9);
    let many = { timing: value as ClipTiming | null, duration: 8 };
    for (let count = 0; count < 100; count += 1) many = { timing: extendTiming(many.timing, many.duration, 0.1, 0.1).timing, duration: many.duration + 0.2 };
    expect(many.timing!.curve!.length).toBeLessThanOrEqual(RAMP.length + 2);
    expect(curveProblem(many.timing!.curve)).toBeNull();
  });

  it("定格拉長還是停在同一格", () => {
    const value = timing({ source: 0 });
    expect(extendTiming(value, 2, 1, 1)).toEqual({ offset: 0, timing: value });
  });
});

describe("存檔格式", () => {
  it("只寫有意義的欄位，讀回來一樣", () => {
    const cases: Array<[ClipTiming, JsonObject]> = [
      [timing({ rate: 2 }), { source: 4, rate: 2 }],
      [timing({ rate: 1, reverse: true, sound: "mute" }), { source: 4, rate: 1, reverse: true, sound: "mute" }],
      [timing({ curve: [[0, 0.5], [1, 2]], sound: "tape" }), { source: 4, curve: [[0, 0.5], [1, 2]], sound: "tape" }],
      [timing({ source: 0 }), { source: 0 }],
    ];
    for (const [value, json] of cases) {
      expect(timingJson(value)).toEqual(json);
      expect(timingOf({ cut: { time: json } })).toEqual(value);
    }
  });

  it("壞掉的資料：說得出哪裡不對，當成原速", () => {
    const broken: unknown[] = [
      "2x", { time: 2 }, { time: { source: -1 } }, { time: { rate: 2 } }, { time: { source: 4, rate: 0 } }, { time: { source: 4, rate: 50 } },
      { time: { source: 4, sound: "loud" } }, { time: { source: 4, curve: [[0, 1], [1, 2]], sound: "loud" } }, { time: { source: 4, curve: [[0, 1]] } }, { time: { source: 4, curve: [[0, 1], [0.5, 1]] } },
      { time: { source: 4, curve: [[0, 1], [0.6, 1], [0.4, 1], [1, 1]] } }, { time: { source: 4, curve: [[0, 1], [1, 0]] } },
    ];
    for (const cut of broken) {
      const clip = { cut } as JsonObject;
      expect(timingProblem(clip), JSON.stringify(cut)).toBeTypeOf("string");
      expect(timingOf(clip)).toBeNull();
    }
    expect(timingProblem({})).toBeNull();
    expect(timingProblem({ cut: {} })).toBeNull();
    expect(curveProblem(RAMP)).toBeNull();
  });
});

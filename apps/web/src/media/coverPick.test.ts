import { describe, expect, it } from "vitest";
import { bestCovers, coverMoments, coverScore, type CoverCandidate } from "./coverPick";
import { buildRenderPlan } from "./plan";
import { edit, movie, viewOf } from "./testing";

const planOf = (doc: ReturnType<typeof movie>) => buildRenderPlan(doc, viewOf(doc), new Set());

describe("看哪幾格", () => {
  it("整支平均分，離片段頭尾半秒多以上，最多三十格", () => {
    const moments = coverMoments(planOf(movie([20, 40])));
    expect(moments).toHaveLength(30);
    expect(moments.filter(({ segment }) => segment.assetId === "asset-1")).toHaveLength(10);
    for (const { segment, time } of moments) {
      expect(time - segment.start).toBeGreaterThan(0.55);
      expect(segment.end - time).toBeGreaterThan(0.55);
    }
  });

  it("照片、定格一段只看一次；很短的影片看中間；沒有東西是空的", () => {
    expect(coverMoments(planOf(movie([-3, -5]))).map(({ time }) => time)).toEqual([1.5, 5.5]);
    const frozen = edit(movie([4]), { type: "freeze_frame", clipId: "clip-1", at: 1, seconds: 2, freezeId: "still", rightId: "rest" });
    expect(coverMoments(planOf(frozen)).filter(({ segment }) => segment.start === 1).map(({ time }) => time)).toEqual([2]);
    expect(coverMoments(planOf(movie([0.4]))).map(({ time }) => Math.round(time * 10) / 10)).toEqual([0.2]);
    expect(coverMoments(planOf(movie([])))).toEqual([]);
  });
});

describe("適不適合當封面", () => {
  const good = { sharp: 0.7, light: 120, bright: 230 };

  it("模糊、全黑的不要；清楚、亮度剛好、顏色豐富的分數高", () => {
    expect(coverScore({ ...good, sharp: 0.2 }, 1)).toBe(0);
    expect(coverScore({ ...good, bright: 20, light: 8 }, 1)).toBe(0);
    expect(coverScore(good, 1)).toBe(1);
    const order = [coverScore(good, 1), coverScore(good, 0.2), coverScore({ ...good, sharp: 0.35 }, 0.2), coverScore({ sharp: NaN, light: 120, bright: 230 }, 0.2)];
    expect([...order].sort((a, b) => b - a)).toEqual(order);
  });

  it("夜景、過曝往下扣，但不是直接不要", () => {
    const [night, burnt] = [coverScore({ ...good, light: 25 }, 1), coverScore({ ...good, light: 240 }, 1)];
    for (const score of [night, burnt]) {
      expect(score).toBeGreaterThan(0.3);
      expect(score).toBeLessThan(0.7);
    }
  });
});

describe("挑出來的幾張", () => {
  /** scene：縮圖的亮度，差 14 以上算不同場景。 */
  const candidate = (time: number, score: number, scene: number, source = "a"): CoverCandidate => ({ time, score, source, thumb: new Uint8Array(256).fill(scene) });
  const times = (candidates: CoverCandidate[], duration = 60) => bestCovers(candidates, duration).map(({ time }) => time);

  it("好的在前面，同一個場景只留最好的一張，最多六張", () => {
    expect(times([candidate(0, 0.5, 10), candidate(5, 0.9, 100), candidate(8, 0.8, 104), candidate(9, 0.7, 200)])).toEqual([5, 9, 0]);
    expect(times(Array.from({ length: 12 }, (_, index) => candidate(index * 5, 0.5 + index / 100, index * 20)))).toHaveLength(6);
  });

  it("整支同一個場景：挑時間隔開的", () => {
    expect(times([candidate(10, 0.9, 50), candidate(10.5, 0.89, 50), candidate(20, 0.6, 50), candidate(40, 0.7, 50)])).toEqual([10, 40, 20]);
  });

  it("好幾支混剪：不會全部來自最鮮豔的那一支", () => {
    const vivid = Array.from({ length: 6 }, (_, index) => candidate(index * 3, 0.95, index * 20, "vivid"));
    const plain = [candidate(30, 0.6, 130, "plain"), candidate(35, 0.55, 160, "plain")];
    const chosen = bestCovers([...vivid, ...plain], 60).map(({ source }) => source);
    expect(chosen[0]).toBe("vivid");
    expect(chosen.filter((source) => source === "plain")).toHaveLength(2);
  });

  it("看不清楚的不列；全部都看不清楚時還是列出來，不要什麼都沒有", () => {
    expect(times([candidate(0, 0, 10), candidate(5, 0.4, 100)])).toEqual([5]);
    expect(times([candidate(0, 0, 10), candidate(5, 0, 100)])).toEqual([0, 5]);
    expect(times([])).toEqual([]);
  });
});

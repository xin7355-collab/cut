import { describe, expect, it } from "vitest";
import { curveProblem, nominalSpeed, type SpeedPoint } from "@cut/project-adapter";
import { CURVE_PRESETS, curveFromSpeeds, curvePresetOf, curveSpeeds, RATE_CHOICES, rateLabel } from "./speed";

describe("速度面板的選項", () => {
  it("每組內建曲線都合法，換成曲線再換回來是同一組", () => {
    for (const preset of CURVE_PRESETS) {
      const curve = curveFromSpeeds(preset.speeds);
      expect(curveProblem(curve), preset.label).toBeNull();
      expect(curvePresetOf(curveSpeeds(curve)), preset.label).toBe(preset.id);
      // 平均倍數在合理範圍：不會一選就變成原本的十分之一長。
      expect(nominalSpeed({ rate: 1, curve })).toBeGreaterThan(0.8);
      expect(nominalSpeed({ rate: 1, curve })).toBeLessThan(2.5);
    }
    expect(new Set(CURVE_PRESETS.map((preset) => preset.id)).size).toBe(CURVE_PRESETS.length);
  });

  it("超出範圍的倍數夾回 0.25～4；自己調過的曲線不算內建", () => {
    expect(curveFromSpeeds([0.01, 1, 9, 1, 1]).map(([, speed]) => speed)).toEqual([0.25, 1, 4, 1, 1]);
    expect(curvePresetOf([1, 1, 1.1, 1, 1])).toBeNull();
  });

  it("切開過的曲線點數不一樣，照曲線取五個位置的倍數", () => {
    const curve: SpeedPoint[] = [[0, 1], [0.1, 2], [1, 2]];
    expect(curveSpeeds(curve)).toEqual([1, 2, 2, 2, 2]);
  });

  it("倍數的寫法", () => {
    expect(RATE_CHOICES.map(rateLabel)).toEqual(["0.25 倍（慢動作）", "0.5 倍（慢動作）", "0.75 倍（慢動作）", "1 倍（原速）", "1.25 倍", "1.5 倍", "2 倍", "3 倍", "4 倍"]);
  });
});

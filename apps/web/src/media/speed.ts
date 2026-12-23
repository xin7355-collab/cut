import { curveValue, type SpeedPoint } from "@cut/project-adapter";

/** 速度面板的選項與曲線換算（純函式，畫面在 components/SpeedPicker.tsx）。 */

export const RATE_CHOICES: readonly number[] = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

export function rateLabel(rate: number): string {
  const value = Number(rate.toFixed(2));
  return value === 1 ? "1 倍（原速）" : `${value} 倍${value < 1 ? "（慢動作）" : ""}`;
}

/** 介面上調的五個位置：開頭、1/4、中間、3/4、結尾。 */
export const CURVE_POSITIONS: readonly number[] = [0, 0.25, 0.5, 0.75, 1];
export const CURVE_RANGE = { min: 0.25, max: 4 } as const;

export interface CurvePreset {
  id: string;
  label: string;
  speeds: readonly number[];
}

/** 內建的變速曲線，數字是五個位置的倍數。 */
export const CURVE_PRESETS: readonly CurvePreset[] = [
  { id: "slow-down", label: "先快後慢", speeds: [3, 2, 1, 0.6, 0.5] },
  { id: "speed-up", label: "先慢後快", speeds: [0.5, 0.6, 1, 2, 3] },
  { id: "slow-middle", label: "中間變慢", speeds: [2, 1.2, 0.5, 1.2, 2] },
  { id: "fast-middle", label: "中間變快", speeds: [0.6, 1.5, 3, 1.5, 0.6] },
  { id: "pulse", label: "一快一慢", speeds: [2, 0.5, 2, 0.5, 2] },
  { id: "bullet", label: "子彈時間（快、突然很慢、再快）", speeds: [4, 1, 0.25, 1, 4] },
];

export function curveFromSpeeds(speeds: readonly number[]): SpeedPoint[] {
  return CURVE_POSITIONS.map((position, index): SpeedPoint => [position, Math.min(CURVE_RANGE.max, Math.max(CURVE_RANGE.min, speeds[index]!))]);
}

/** 曲線在五個位置的倍數（切開過的曲線點數不一定是五個，照曲線取值）。 */
export function curveSpeeds(curve: readonly SpeedPoint[]): number[] {
  return CURVE_POSITIONS.map((position) => curveValue(curve, position));
}

/** 剛好是哪一組內建曲線；都不是就是 null（自己調過）。 */
export function curvePresetOf(speeds: readonly number[]): string | null {
  return CURVE_PRESETS.find((preset) => preset.speeds.every((speed, index) => Math.abs(speed - speeds[index]!) < 0.005))?.id ?? null;
}

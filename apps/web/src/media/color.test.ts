import { describe, expect, it } from "vitest";
import { NEUTRAL_COLOR, type ColorPatch } from "@cut/editor-core";
import { fixtureText } from "@cut/project-adapter/testing";
import { applyLut, buildLut, createGrade, filterOf, filterPatch, FILTER_PRESETS, gradeOf, gradeKey, splineTable } from "./color";

interface Reference {
  levels: number[];
  grades: { name: string; color: ColorPatch; rgb: string }[];
}

/** Editkin 0.15 的濾鏡鏈交給真的 ffmpeg 算的色票（npm run color:reference 產生）。 */
const reference = JSON.parse(fixtureText("color-reference.json")) as Reference;
const colors = reference.levels.flatMap((red) => reference.levels.flatMap((green) => reference.levels.map((blue) => [red, green, blue] as const)));

function differences(expected: Uint8Array, actual: ArrayLike<number>): { mean: number; max: number } {
  let total = 0;
  let max = 0;
  for (let index = 0; index < expected.length; index += 1) {
    const difference = Math.abs(expected[index]! - Math.round(actual[index]!));
    total += difference;
    max = Math.max(max, difference);
  }
  return { mean: total / expected.length, max };
}

describe("和 Editkin 0.15 的輸出（真的 ffmpeg）比對", () => {
  it.each(reference.grades.map((grade) => [grade.name, grade] as const))("%s：逐點公式平均差不到 0.5 階、最多 6 階", (_name, grade) => {
    const expected = new Uint8Array(Buffer.from(grade.rgb, "base64"));
    const compute = createGrade({ ...NEUTRAL_COLOR, ...grade.color });
    const actual = colors.flatMap(([red, green, blue]) => compute(red, green, blue));
    const { mean, max } = differences(expected, actual);
    // 差異來自 ffmpeg 轉 YUV 時的取捨細節（同一個顏色不調色、只轉一圈也會差 1～2 階）。
    expect(mean, `平均差 ${mean.toFixed(3)}`).toBeLessThan(0.5);
    expect(max, `最大差 ${max}`).toBeLessThanOrEqual(6);
  });

  it.each(reference.grades.map((grade) => [grade.name, grade] as const))("%s：預覽與輸出用的色彩表（內插）平均差不到 1 階、最多 8 階", (_name, grade) => {
    const expected = new Uint8Array(Buffer.from(grade.rgb, "base64"));
    const lut = buildLut({ ...NEUTRAL_COLOR, ...grade.color });
    const pixels = new Uint8ClampedArray(colors.flatMap(([red, green, blue]) => [red, green, blue, 255]));
    applyLut(pixels, lut);
    const actual = Array.from({ length: colors.length * 3 }, (_, index) => pixels[Math.floor(index / 3) * 4 + (index % 3)]!);
    const { mean, max } = differences(expected, actual);
    expect(mean, `平均差 ${mean.toFixed(3)}`).toBeLessThan(1);
    expect(max, `最大差 ${max}`).toBeLessThanOrEqual(8);
  });

  it("色票涵蓋每個手機濾鏡（新增濾鏡後要重跑 npm run color:reference）", () => {
    const names = new Set(reference.grades.map((grade) => grade.name));
    for (const preset of FILTER_PRESETS) expect(names.has(preset.label), preset.label).toBe(true);
    for (const preset of FILTER_PRESETS) {
      expect(reference.grades.find((grade) => grade.name === preset.label)?.color).toEqual(preset.color);
    }
  });
});

describe("gradeOf", () => {
  it("沒有調色、全是預設值：不調色；缺的值照 Editkin 補預設", () => {
    expect(gradeOf(null)).toBeNull();
    expect(gradeOf({})).toBeNull();
    expect(gradeOf({ ...NEUTRAL_COLOR })).toBeNull();
    expect(gradeOf({ saturation: 0 })).toEqual({ ...NEUTRAL_COLOR, saturation: 0 });
  });

  it("超出 Editkin 範圍（Editkin 自己也打不開）：不調色，不畫成別的樣子", () => {
    expect(gradeOf({ saturation: 3.5 })).toBeNull();
    expect(gradeOf({ contrast: 0, saturation: 2 })).toBeNull();
    expect(gradeOf({ hue: Number.NaN })).toBeNull();
  });

  it("同一組值有同一個代號（快取色彩表用）", () => {
    expect(gradeKey({ ...NEUTRAL_COLOR, saturation: 0 })).toBe(gradeKey({ ...NEUTRAL_COLOR, saturation: 0 }));
    expect(gradeKey({ ...NEUTRAL_COLOR, saturation: 0 })).not.toBe(gradeKey({ ...NEUTRAL_COLOR, saturation: 0.01 }));
  });
});

describe("色調曲線與色彩表", () => {
  it("預設的五個點是一條直線：查表不改任何色階", () => {
    const table = splineTable([[0, 0], [0.18, 0.18], [0.5, 0.5], [0.82, 0.82], [1, 1]]);
    expect(Array.from(table)).toEqual(Array.from({ length: 256 }, (_, index) => index));
  });

  it("黑白：每一點紅綠藍幾乎一樣；不調色的色彩表不改任何像素", () => {
    const mono = createGrade({ ...NEUTRAL_COLOR, saturation: 0 });
    for (const [red, green, blue] of [[255, 0, 0], [12, 200, 90], [128, 128, 128]] as const) {
      const [r, g, b] = mono(red, green, blue).map(Math.round);
      // ffmpeg eq 的整數公式把色度放在 127 而不是 128，Editkin 輸出的黑白本來就帶 2～3 階的色偏（色票比對有涵蓋）。
      expect(Math.max(r!, g!, b!) - Math.min(r!, g!, b!), `${red},${green},${blue}`).toBeLessThanOrEqual(4);
    }
    const identity = buildLut({ ...NEUTRAL_COLOR });
    const pixels = new Uint8ClampedArray([0, 0, 0, 255, 17, 99, 201, 128, 255, 255, 255, 0]);
    applyLut(pixels, identity);
    expect(Array.from(pixels)).toEqual([0, 0, 0, 255, 17, 99, 201, 128, 255, 255, 255, 0]);
  });
});

describe("濾鏡", () => {
  it("每個濾鏡都在 Editkin 的範圍內，套上後認得出是哪一個；切回原色把濾鏡的值都重設", () => {
    for (const preset of FILTER_PRESETS) {
      const patch = filterPatch(preset);
      expect(gradeOf({ ...NEUTRAL_COLOR, ...patch }), preset.label).not.toBeNull();
      expect(filterOf({ ...NEUTRAL_COLOR, ...patch })).toBe(preset.id);
    }
    const vintage = { ...NEUTRAL_COLOR, ...filterPatch(FILTER_PRESETS.find((preset) => preset.id === "vintage")!) };
    const vivid = { ...vintage, ...filterPatch(FILTER_PRESETS.find((preset) => preset.id === "vivid")!) };
    // 從復古換成鮮豔：復古的黑色、亮部、色溫不能留著。
    expect(vivid).toMatchObject({ blacks: 0, highlights: 0, temperature: 0, saturation: 1.35, contrast: 1.08 });
    expect(filterOf({ ...vivid, ...filterPatch(null) })).toBe("");
    expect(filterOf(null)).toBe("");
    expect(filterOf({ ...NEUTRAL_COLOR, saturation: 1.2 })).toBe("custom");
  });

  it("電腦版的白平衡不算濾鏡、切換濾鏡也不動它", () => {
    expect(filterOf({ ...NEUTRAL_COLOR, whiteBalanceRed: 0.4 })).toBe("");
    expect(filterPatch(FILTER_PRESETS[0]!)).not.toHaveProperty("whiteBalanceRed");
  });
});

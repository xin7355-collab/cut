import { NEUTRAL_COLOR } from "@cut/editor-core";
import { describe, expect, it } from "vitest";
import { autoColorOf, autoColorOn, autoColorPatch, NO_AUTO_COLOR, type AutoColor } from "./autoColor";
import { createGrade, FILTER_KEYS } from "./color";
import { mainVideoTrack } from "./plan";
import { edit, movie, viewOf } from "./testing";

type Rgb = [number, number, number];

/** 一張假照片：從暗到亮的灰階（牆、衣服），加上一塊綠色（草地）。light、tint 模擬太暗、太亮、偏色。 */
function picture(light: number, tint: Rgb = [1, 1, 1]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(64 * 64 * 4);
  for (let index = 0; index < 64 * 64; index += 1) {
    const level = 0.1 + 0.8 * ((index % 64) / 63);
    const base: Rgb = index < 64 * 48 ? [level, level, level] : [level * 0.3, level * 0.8, level * 0.2];
    base.forEach((value, channel) => {
      data[index * 4 + channel] = Math.round(Math.min(1, value * light * tint[channel]!) * 255);
    });
    data[index * 4 + 3] = 255;
  }
  return data;
}

/** 真的調色公式（color.ts）套上去之後的畫面。 */
function corrected(data: Uint8ClampedArray, value: AutoColor): Uint8ClampedArray {
  const grade = createGrade({ ...NEUTRAL_COLOR, ...autoColorPatch(value) });
  const result = new Uint8ClampedArray(data);
  for (let index = 0; index < data.length; index += 4) result.set(grade(data[index]!, data[index + 1]!, data[index + 2]!), index);
  return result;
}

/** 灰色那一塊的中間亮度（0～1）與紅、綠、藍的平均。 */
function greys(data: Uint8ClampedArray): { middle: number; mean: Rgb } {
  const luma: number[] = [];
  const mean: Rgb = [0, 0, 0];
  for (let index = 0; index < 64 * 48; index += 1) {
    const rgb = [data[index * 4]!, data[index * 4 + 1]!, data[index * 4 + 2]!] as const;
    luma.push((0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255);
    rgb.forEach((value, channel) => {
      mean[channel]! += value / (64 * 48);
    });
  }
  luma.sort((a, b) => a - b);
  return { middle: luma[luma.length / 2]!, mean };
}

describe("autoColorOf：看幾格畫面決定怎麼調", () => {
  it("亮度、顏色都剛好的不動", () => {
    expect(autoColorOf([picture(1)])).toEqual(NO_AUTO_COLOR);
  });

  it("太暗的調亮：真的套上調色公式後，中間亮度回到正常、亮部沒有變成全白", () => {
    const dark = picture(0.4);
    const value = autoColorOf([dark])!;
    expect(value.red).toBeGreaterThan(0.5);
    expect([value.green, value.blue]).toEqual([value.red, value.red]);
    const result = corrected(dark, value);
    expect(greys(dark).middle).toBeLessThan(0.21);
    expect(greys(result).middle).toBeGreaterThan(0.33);
    expect(result.filter((channel, index) => index % 4 < 3 && channel >= 254)).toHaveLength(0);
  });

  it("很暗、但已經有很亮的地方（夜景的燈）：調亮到亮部不會爆掉為止", () => {
    const night = picture(0.2);
    for (let index = 0; index < 64 * 8; index += 1) night.set([255, 255, 255], index * 4);
    expect(Math.max(...Object.values(autoColorOf([night])!).map(Math.abs))).toBeLessThan(0.05);
  });

  it("太亮的調暗，最多 0.7 級", () => {
    const bright = picture(1).map((value, index) => (index % 4 === 3 ? 255 : 255 - (255 - value) * 0.45));
    const value = autoColorOf([bright])!;
    expect(value.red).toBeLessThan(-0.2);
    expect(value.red).toBeGreaterThanOrEqual(-0.7);
    expect(greys(corrected(bright, value)).middle).toBeLessThan(greys(bright).middle);
  });

  it("偏黃的調回來：灰色的地方三個顏色拉近，不會調過頭變成偏藍；草地的綠色不算偏色", () => {
    const warm = picture(1, [1.06, 1, 0.78]);
    const value = autoColorOf([warm])!;
    expect(value.blue).toBeGreaterThan(0.2);
    expect(value.red).toBeLessThan(0);
    const before = greys(warm).mean;
    const after = greys(corrected(warm, value)).mean;
    expect(after[0] - after[2]).toBeGreaterThan(0);
    expect(after[0] - after[2]).toBeLessThan((before[0] - before[2]) * 0.45);
  });

  it("幾乎全黑、沒有畫面、整張透明的看不出怎麼調：null，不亂調", () => {
    expect(autoColorOf([])).toBeNull();
    expect(autoColorOf([new Uint8ClampedArray(64)])).toBeNull();
    const black = new Uint8ClampedArray(64).map((_, index) => (index % 4 === 3 ? 255 : 5));
    expect(autoColorOf([black])).toBeNull();
  });

  it("好幾格一起看：一格暗、兩格正常，不會照最暗的那一格調", () => {
    expect(autoColorOf([picture(0.4), picture(1), picture(1)])!.red).toBeLessThan(autoColorOf([picture(0.4)])!.red);
  });
});

describe("和濾鏡分開存", () => {
  it("讀得回來、取消得掉；換濾鏡不會動到它", () => {
    const patch = autoColorPatch({ red: 0.4, green: 0.3, blue: 0.5 });
    const clipOf = (doc: ReturnType<typeof movie>) => mainVideoTrack(viewOf(doc))!.clips[0]!;
    const doc = edit(movie(), { type: "set_clip_color", clipId: "clip-1", patch });
    expect(autoColorOn(clipOf(doc))).toEqual({ red: 0.4, green: 0.3, blue: 0.5 });
    expect(autoColorOn(clipOf(edit(doc, { type: "set_clip_color", clipId: "clip-1", patch: autoColorPatch(NO_AUTO_COLOR) })))).toBeNull();
    expect(autoColorOn(clipOf(movie()))).toBeNull();
    expect(FILTER_KEYS.filter((key) => key in patch)).toEqual([]);
  });
});

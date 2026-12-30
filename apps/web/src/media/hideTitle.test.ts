import { describe, expect, it } from "vitest";
import { COVER_SIZE, coverOf, hasPerson, hiddenShare, hidingSpot, type Cover } from "./hideTitle";
import type { Size } from "./placement";
import type { TitleBlock } from "./titles";

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };

/** 畫幾塊長方形當作人（0～1：左、上、右、下）。 */
function people(...boxes: readonly (readonly [number, number, number, number])[]): Cover {
  return Uint8Array.from({ length: COVER_SIZE * COVER_SIZE }, (_, index) => {
    const x = ((index % COVER_SIZE) + 0.5) / COVER_SIZE;
    const y = (Math.floor(index / COVER_SIZE) + 0.5) / COVER_SIZE;
    return boxes.some(([left, top, right, bottom]) => x >= left && x < right && y >= top && y < bottom) ? 1 : 0;
  });
}

/** 站在 x 的人：頭寬 0.1、從 top 開始，肩膀以下寬 0.3。 */
const standing = (x: number, top: number) => people([x - 0.05, top, x + 0.05, top + 0.2], [x - 0.15, top + 0.2, x + 0.15, 1]);

/** 幾行字、一行多高、多寬。 */
const block = (width: number, line: number, lines = 1): TitleBlock => ({
  width, height: line * lines, align: "center", font: "",
  lines: Array.from({ length: lines }, (_, index) => ({ text: "字", x: width / 2, y: (index + 0.5) * line })),
});

const boxAt = ({ cx, cy }: { cx: number; cy: number }, { width, height }: Size) => ({ cx, cy, width, height, rotation: 0 });

describe("coverOf：塗滿桃紅色、把人蓋上去之後，哪裡被蓋掉了", () => {
  it("皮膚、黑髮、白衣服、藍衣服都算；還是桃紅的、混到一點點的不算", () => {
    const pixels = new Uint8ClampedArray(COVER_SIZE * COVER_SIZE * 4).fill(255);
    const colors = [[255, 0, 255], [240, 10, 250], [220, 170, 140], [20, 15, 15], [255, 255, 255], [40, 60, 160], [255, 60, 255]];
    colors.forEach((color, index) => pixels.set(color, index * 4));
    expect([...coverOf(pixels).slice(0, colors.length)]).toEqual([0, 0, 1, 1, 1, 1, 0]);
  });
});

describe("hasPerson", () => {
  it("一兩點雜訊、遠遠的一小點不算；佔到畫面 0.5% 以上才算", () => {
    expect([people(), people([0.5, 0.5, 0.52, 0.52]), people([0.5, 0.5, 0.56, 0.6]), standing(0.5, 0.3)].map(hasPerson)).toEqual([false, false, true, true]);
  });
});

describe("hidingSpot：字躲在哪裡最好看", () => {
  it("一行字的中間對齊頭頂，左右對著人：頭只擋住下半截的一小塊", () => {
    const line = block(900, 300);
    const cover = standing(0.4, 0.4);
    const spot = hidingSpot(cover, line, WIDE)!;
    expect(spot.cy).toBeCloseTo(0.4 * 1080, -1);
    expect(spot.cx).toBeCloseTo(0.4 * 1920, -1);
    const share = hiddenShare(cover, boxAt(spot, line), WIDE);
    expect(share).toBeGreaterThan(0.05);
    expect(share).toBeLessThan(0.2);
  });

  it("好幾行：對齊頭頂的是最後一行，上面幾行整行都看得到", () => {
    const lines = block(900, 200, 3);
    const { cy } = hidingSpot(standing(0.5, 0.6), lines, TALL)!;
    // 最後一行的中心在這塊字的 2.5 行高；量人的格子一格是 7.5 像素。
    expect(Math.abs(cy - lines.height / 2 + 2.5 * 200 - 0.6 * 1920)).toBeLessThan(8);
  });

  it("頭頂快碰到畫面上緣、人站在邊邊：字留在畫面裡，離邊緣有一點距離", () => {
    const line = block(900, 300);
    const edge = 0.04 * 1080;
    expect(hidingSpot(standing(0.5, 0.02), line, WIDE)!.cy).toBeCloseTo(150 + edge, 6);
    expect(hidingSpot(standing(0.1, 0.4), line, WIDE)!.cx).toBeCloseTo(450 + edge, 6);
    expect(hidingSpot(standing(0.95, 0.4), line, WIDE)!.cx).toBeCloseTo(1920 - 450 - edge, 6);
    // 字和畫面差不多寬：放正中間，不會為了對著人而跑出去。
    expect(hidingSpot(standing(0.2, 0.4), block(1050, 200), TALL)!.cx).toBe(540);
  });

  it("張開的手、歪一邊的身體不影響左右：看的是頭那一段", () => {
    const reaching = people([0.35, 0.3, 0.45, 0.6], [0.35, 0.6, 1, 0.7], [0.3, 0.6, 0.5, 1]);
    expect(hidingSpot(reaching, block(600, 200), WIDE)!.cx).toBeCloseTo(0.4 * 1920, -1);
  });

  it("頭頂上面的一兩點雜訊不算頭頂；沒有人就不知道要擺哪裡", () => {
    const noisy = standing(0.5, 0.5);
    noisy[COVER_SIZE * 10 + 128] = 1;
    expect(hidingSpot(noisy, block(600, 200), WIDE)!.cy).toBeCloseTo(0.5 * 1080, -1);
    // 沒有人、只有遠遠的一小點。
    for (const nobody of [people(), people([0.5, 0.5, 0.54, 0.54])]) expect(hidingSpot(nobody, block(600, 200), WIDE)).toBeNull();
  });
});

describe("hiddenShare：字有幾成被擋住", () => {
  it("全部、一半、完全沒有；轉過的照轉過的位置算，超出畫面的不算", () => {
    const left = people([0, 0, 0.5, 1]);
    const box = (cx: number, cy: number, rotation = 0) => ({ cx, cy, width: 400, height: 100, rotation });
    expect([box(480, 540), box(960, 540), box(1500, 540)].map((one) => hiddenShare(left, one, WIDE))).toEqual([1, 0.5, 0]);
    // 橫的一條轉 90 度變直的：整條都在左半邊。
    expect([hiddenShare(left, box(890, 540), WIDE), hiddenShare(left, box(890, 540, 90), WIDE)]).toEqual([expect.closeTo(0.67, 1), 1]);
    expect(hiddenShare(people([0, 0, 1, 1]), box(0, 540), WIDE)).toBe(0.5);
  });
});

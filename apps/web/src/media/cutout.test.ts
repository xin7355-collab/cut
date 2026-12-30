import { DEFAULT_KEYS, type ChromaKey } from "@cut/project-adapter";
import { fixtureText } from "@cut/project-adapter/testing";
import { describe, expect, it } from "vitest";
import { brighten, closerLook, cutPixels, eraserPixels, joinMasks, MASK_SIZE, SAME_PLACE, screenColorOf, WHOLE, type PersonMask, type Region } from "./cutout";

interface Reference {
  levels: number[];
  keys: { name: string; key: ChromaKey; rgba: string }[];
}

/** Editkin 0.15 的綠幕濾鏡交給真的 ffmpeg 算的色票（npm run chroma:reference 產生）。 */
const reference = JSON.parse(fixtureText("chroma-reference.json")) as Reference;
const colors = reference.levels.flatMap((red) => reference.levels.flatMap((green) => reference.levels.map((blue) => [red, green, blue] as const)));

describe("綠幕：和 Editkin 0.15 的輸出（真的 ffmpeg）比對", () => {
  it.each(reference.keys.map((item) => [item.name, item] as const))("%s：留著的地方顏色最多差 1 階、透明度最多差 1 階", (_name, { key, rgba }) => {
    const expected = new Uint8Array(Buffer.from(rgba, "base64"));
    const pixels = new Uint8ClampedArray(colors.flatMap(([red, green, blue]) => [red, green, blue, 255]));
    cutPixels(pixels, colors.length, 1, { key, person: null, toPicture: SAME_PLACE });
    let worst = 0;
    pixels.forEach((value, index) => {
      // 完全去掉的地方看不到，顏色是什麼都沒關係。
      if (index % 4 !== 3 && !pixels[index - (index % 4) + 3]) return;
      worst = Math.max(worst, Math.abs(value - expected[index]!));
    });
    expect(worst).toBeLessThanOrEqual(1);
  });
});

/** 一格遮罩：左半邊紅色是人、右半邊藍色是背景；分界可以指定（0～1）。 */
function halfMask(border: number, region = WHOLE): PersonMask {
  const pixels = new Uint8ClampedArray(MASK_SIZE * MASK_SIZE * 4);
  for (let index = 0; index < pixels.length; index += 4) pixels.set(((index / 4) % MASK_SIZE) / MASK_SIZE < border ? [200, 30, 30, 255] : [20, 40, 200, 0], index);
  return { pixels, region };
}

/** 一張畫面：x 小於 border 的是紅色，其他是藍色。 */
function halfPicture(width: number, height: number, border: number): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) pixels.set((x + 0.5) / width < border ? [200, 30, 30, 255] : [20, 40, 200, 255], (y * width + x) * 4);
  return pixels;
}

const alphaRow = (pixels: Uint8ClampedArray, width: number, row = 0) => Array.from({ length: width }, (_, x) => pixels[(row * width + x) * 4 + 3]!);

describe("人像：照原本畫面的顏色修邊", () => {
  it("遮罩差了一兩格，邊緣還是貼著原本畫面的邊", () => {
    // 遮罩說分界在 0.505，實際畫面的分界在 0.5：1000 點寬的畫面，差 5 點。
    const pixels = halfPicture(1000, 1, 0.5);
    cutPixels(pixels, 1000, 1, { key: null, person: halfMask(0.505), toPicture: SAME_PLACE });
    const alpha = alphaRow(pixels, 1000);
    expect(alpha.slice(0, 500).every((value) => value === 255)).toBe(true);
    expect(alpha.slice(500).every((value) => value === 0)).toBe(true);
  });

  it("畫面放大、轉 90 度、只蓋住一塊時，遮罩一樣對得準；蓋不到的地方沒有人", () => {
    // 畫布的右邊是原本畫面的上面（順時針轉 90 度）：x' = v、y' = 1 − u。
    const turned = new Uint8ClampedArray(100 * 100 * 4);
    for (let y = 0; y < 100; y += 1) for (let x = 0; x < 100; x += 1) turned.set((y + 0.5) / 100 < 0.4 ? [200, 30, 30, 255] : [20, 40, 200, 255], (y * 100 + x) * 4);
    // 遮罩只蓋住原本畫面左邊 0～0.8、上面 0～0.5；人在 x < 0.4。
    const region = { x: 0, y: 0, width: 0.8, height: 0.5 };
    cutPixels(turned, 100, 100, { key: null, person: halfMask(0.5, region), toPicture: { a: 0, b: -1, c: 1, d: 0, e: 0, f: 1 } });
    const at = (x: number, y: number) => turned[(y * 100 + x) * 4 + 3]!;
    // 原本畫面 y' = 1 − u < 0.5 才蓋得到：畫布右半邊。
    expect([at(80, 20), at(80, 60), at(20, 20), at(99, 0)]).toEqual([255, 0, 0, 255]);
  });

  it("半透明的邊緣換成人的顏色，不留背景的顏色；本來就透明的地方不動", () => {
    const pixels = halfPicture(1000, 1, 0.5);
    // 分界上的一點：一半紅一半藍（真的照片邊緣都是這樣）。
    pixels.set([110, 35, 115, 255], 500 * 4);
    pixels.set([200, 30, 30, 0], 10 * 4);
    cutPixels(pixels, 1000, 1, { key: null, person: halfMask(0.5), toPicture: SAME_PLACE });
    const [r, , b, alpha] = pixels.slice(500 * 4, 500 * 4 + 4);
    expect([alpha! > 20 && alpha! < 235, r! > 140, b! < 90]).toEqual([true, true, true]);
    expect(pixels[10 * 4 + 3]).toBe(0);
  });

  it("背景剛好在人旁邊換顏色（門框、窗邊）：中間色不會變成從人身上長出來的一條細線", () => {
    // 下半是穿藍衣服的人，上半的牆左邊綠、右邊淺藍；畫面上兩面牆的分界是中間色。
    const [shirt, green, pale, mixed] = [[38, 62, 98], [82, 110, 46], [160, 184, 206], [121, 147, 126]] as const;
    const half = MASK_SIZE / 2;
    const mask: PersonMask = { pixels: new Uint8ClampedArray(MASK_SIZE * MASK_SIZE * 4), region: WHOLE };
    for (let y = 0; y < MASK_SIZE; y += 1) {
      for (let x = 0; x < MASK_SIZE; x += 1) {
        // 人的邊上那一格混著牆和衣服，剛好最像分界的中間色；AI 的遮罩從那裡往外淡掉三格。
        const wall = x < half ? green : pale;
        const color = y > half ? shirt : y < half ? wall : wall.map((value, index) => (value + shirt[index]!) / 2);
        mask.pixels.set([...color, y > half ? 255 : [0, 10, 40, 110, 230][Math.max(0, y - half + 4)]!], (y * MASK_SIZE + x) * 4);
      }
    }
    // 畫面比遮罩細 10 倍，只看分界附近的 20×20 格。
    const [cells, fine] = [20, 10];
    const size = cells * fine;
    const pixels = new Uint8ClampedArray(size * size * 4);
    const border = (cells / 2) * fine;
    for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) pixels.set([...(y >= border ? shirt : x < border ? green : x > border ? pale : mixed), 255], (y * size + x) * 4);
    const span = cells / MASK_SIZE;
    cutPixels(pixels, size, size, { key: null, person: mask, toPicture: { a: span, b: 0, c: 0, d: span, e: 0.5 - span / 2, f: 0.5 - span / 2 } });
    const column = (x: number) => Array.from({ length: border }, (_, y) => pixels[(y * size + x) * 4 + 3]!).filter((alpha) => alpha > 25).length;
    // 兩邊的牆都去得很乾淨；分界那一行最多留一格多（沒有底線時是兩格半，看得到的範圍全部留著）。
    expect([column(border - 5), column(border + 5)]).toEqual([0, 0]);
    expect(column(border)).toBeLessThanOrEqual(fine * 1.3);
  });

  it("綠幕和人像一起用：兩邊都說要留才留", () => {
    const pixels = new Uint8ClampedArray([200, 30, 30, 255, 0, 177, 64, 255, 20, 40, 200, 255, 20, 40, 200, 255]);
    const mask = halfMask(0.5);
    cutPixels(pixels, 4, 1, { key: DEFAULT_KEYS.green, person: mask, toPicture: SAME_PLACE });
    expect(alphaRow(pixels, 4)).toEqual([255, 0, 0, 0]);
  });

  it("閃白是把顏色加上去，透明度不變", () => {
    const pixels = new Uint8ClampedArray([10, 100, 250, 128]);
    brighten(pixels, 0.2);
    expect([...pixels]).toEqual([61, 151, 255, 128]);
  });
});

describe("要不要放大再看一次", () => {
  /** 方框裡是人（0～1）。 */
  const level = (x0: number, y0: number, x1: number, y1: number): PersonMask => {
    const pixels = new Uint8ClampedArray(MASK_SIZE * MASK_SIZE * 4);
    for (let y = Math.round(y0 * MASK_SIZE); y < y1 * MASK_SIZE; y += 1) for (let x = Math.round(x0 * MASK_SIZE); x < x1 * MASK_SIZE; x += 1) pixels[(y * MASK_SIZE + x) * 4 + 3] = 255;
    return { pixels, region: WHOLE };
  };

  it("沒有人、人已經佔滿畫面就不用", () => {
    expect(closerLook(level(0, 0, 0, 0), 16 / 9)).toBeNull();
    expect(closerLook(level(0.05, 0.02, 0.95, 1), 16 / 9)).toBeNull();
  });

  it("四周多留一點、取 1/16 的倍數：人動一點點，範圍不變", () => {
    const first = closerLook(level(0.36, 0.3, 0.68, 0.8), 1);
    expect(first).toEqual({ x: 0.3125, y: 0.1875, width: 0.4375, height: 0.6875 });
    expect(closerLook(level(0.37, 0.305, 0.69, 0.81), 1)).toEqual(first);
  });

  it("一兩個點的雜訊不會把範圍拉到整張", () => {
    const mask = level(0.36, 0.3, 0.68, 0.8);
    mask.pixels[3] = 255;
    mask.pixels[mask.pixels.length - 1] = 255;
    expect(closerLook(mask, 1)).toEqual({ x: 0.3125, y: 0.1875, width: 0.4375, height: 0.6875 });
  });

  it("範圍不會太瘦太扁，靠邊的人也不會超出畫面", () => {
    // 橫的畫面裡站著的人：很瘦，左右要多留，不然壓成正方形會變形。
    const tall = closerLook(level(0.02, 0.1, 0.08, 0.95), 16 / 9)!;
    expect(tall.x).toBe(0);
    expect((tall.width * 16) / 9 / tall.height).toBeGreaterThan(0.3);
    const wide = closerLook(level(0.05, 0.9, 0.95, 1), 9 / 16)!;
    expect([wide.y + wide.height, wide.height > 0.2]).toEqual([1, true]);
  });
});

describe("把人從背景擦掉", () => {
  it("有一點像人的地方就擦：寧可少一圈背景，也不要留下人的顏色", () => {
    const mask = halfMask(0.5);
    mask.pixels[3] = 60;
    mask.pixels[7] = 0;
    const eraser = new Uint8ClampedArray(mask.pixels.length);
    eraserPixels(mask, eraser);
    expect([eraser[3], eraser[7], eraser[11]]).toEqual([255, 0, 255]);
  });
});

describe("看出布幕是什麼顏色", () => {
  /** 中間站一個人（膚色），四周是布幕；有亮有暗。 */
  const studio = (screen: readonly [number, number, number], person = { from: 0.3, to: 0.7 }) => {
    const pixels = new Uint8ClampedArray(60 * 40 * 4);
    for (let y = 0; y < 40; y += 1) {
      for (let x = 0; x < 60; x += 1) {
        const inside = x >= 60 * person.from && x < 60 * person.to && y > 5;
        const shade = ((x + y) % 5) * 4 - 8;
        pixels.set(inside ? [210, 160, 130, 255] : [screen[0] + shade, screen[1] + shade, screen[2] + shade, 255], (y * 60 + x) * 4);
      }
    }
    return pixels;
  };

  it("取四周布幕中間的顏色；換成藍幕也行", () => {
    expect(screenColorOf(studio([40, 160, 80]), 60, 40, "green")).toBe("#28A050");
    expect(screenColorOf(studio([30, 60, 180]), 60, 40, "blue")).toBe("#1E3CB4");
  });

  it("人把四周都擋住了，布幕只露一塊：改看整張", () => {
    const pixels = studio([200, 180, 170], { from: 0, to: 0 });
    for (let y = 12; y < 24; y += 1) for (let x = 20; x < 34; x += 1) pixels.set([20, 170, 60, 255], (y * 60 + x) * 4);
    expect(screenColorOf(pixels, 60, 40, "green")).toBe("#14AA3C");
  });

  it("沒有布幕就說看不出來，不要亂猜", () => {
    expect(screenColorOf(studio([150, 150, 150]), 60, 40, "green")).toBeNull();
    expect(screenColorOf(studio([40, 160, 80]), 60, 40, "blue")).toBeNull();
  });
});

describe("並排：每一格分開看好的遮罩，拼回整張", () => {
  const LEFT: Region = { x: 0, y: 0, width: 0.5, height: 1 };
  const RIGHT: Region = { x: 0.5, y: 0, width: 0.5, height: 1 };
  const at = ({ pixels }: PersonMask, x: number, y: number) => [...pixels.slice((Math.floor(y * MASK_SIZE) * MASK_SIZE + Math.floor(x * MASK_SIZE)) * 4).slice(0, 4)];

  it("每一格的人都在自己那一格的位置；蓋住整張，畫的時候不用再分格子", () => {
    // 左格的人佔那一格的左半（整張的 0～0.25），右格佔 0.5～0.8。
    const joined = joinMasks([halfMask(0.5, LEFT), halfMask(0.6, RIGHT)]);
    expect(joined.region).toEqual(WHOLE);
    expect([0.1, 0.24, 0.26, 0.45, 0.55, 0.79, 0.82, 0.95].map((x) => at(joined, x, 0.5)[3])).toEqual([255, 255, 0, 0, 255, 255, 0, 0]);
    // 顏色也要對，修邊才有東西可以比。
    expect([at(joined, 0.1, 0.5), at(joined, 0.4, 0.5)]).toEqual([[200, 30, 30, 255], [20, 40, 200, 0]]);
  });

  it("放大再看過的那一塊擺回原本的位置；沒看到的地方沒有人", () => {
    // 右格只細看了 0.6～0.8、上面一半：人在 0.6～0.7。
    const joined = joinMasks([halfMask(0, LEFT), halfMask(0.5, { x: 0.6, y: 0, width: 0.2, height: 0.5 })]);
    expect([0.3, 0.55, 0.65, 0.75, 0.9].map((x) => at(joined, x, 0.25)[3])).toEqual([0, 0, 255, 0, 0]);
    expect(at(joined, 0.65, 0.75)[3]).toBe(0);
  });

  it("比整張細很多的遮罩取平均：四條裡有一條是人，就是四分之一，不會剛好漏掉", () => {
    const striped = halfMask(0, { x: 0, y: 0, width: 0.25, height: 0.25 });
    for (let index = 0; index < MASK_SIZE * MASK_SIZE; index += 4) striped.pixels[index * 4 + 3] = 255;
    expect(at(joinMasks([striped]), 0.1, 0.1)[3]).toBe(64);
  });
});

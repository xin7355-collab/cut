import { describe, expect, it } from "vitest";
import { rasterSize } from "./image";

describe("rasterSize：靜止畫面先縮成多大", () => {
  const box = { width: 1080, height: 1920 };

  it("剛好放得進畫面；比畫面小的照片不放大", () => {
    expect(rasterSize({ width: 4032, height: 3024 }, box, 1)).toEqual({ width: 1080, height: 810 });
    expect(rasterSize({ width: 640, height: 480 }, box, 1)).toEqual({ width: 640, height: 480 });
  });

  it("片段放大幾倍就多留幾倍的像素（最多到原圖）：橫的照片填滿直的畫面才不會糊", () => {
    // 4:3 照片填滿 9:16 要放大 2.37 倍：照放大後的大小解。
    expect(rasterSize({ width: 4032, height: 3024 }, box, 2.3704)).toEqual({ width: 2560, height: 1920 });
    expect(rasterSize({ width: 1600, height: 1200 }, box, 4)).toEqual({ width: 1600, height: 1200 });
    // 縮小的（浮水印、子母畫面）照縮小後的大小解：每一格才從大圖縮的話，邊緣會有鋸齒。
    expect(rasterSize({ width: 4032, height: 3024 }, box, 0.5)).toEqual({ width: 540, height: 405 });
  });

  it("再大也有上限（約 4K、最寬 4096）：4800 萬畫素的照片不會把 iPhone 的記憶體吃光", () => {
    const large = rasterSize({ width: 8064, height: 6048 }, { width: 3840, height: 2160 }, 10);
    expect(large.width * large.height).toBeLessThanOrEqual(3840 * 2160 * 1.001);
    const panorama = rasterSize({ width: 16000, height: 1000 }, box, 10);
    expect(panorama.width).toBeLessThanOrEqual(4096);
    expect(panorama.width / panorama.height).toBeCloseTo(16, 1);
  });

  it("極端的比例也至少一個像素", () => {
    expect(rasterSize({ width: 10_000, height: 1 }, box, 1)).toEqual({ width: 1080, height: 1 });
  });
});

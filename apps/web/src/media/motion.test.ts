import { describe, expect, it } from "vitest";
import { greyOf, motionBetween, pyramidOf } from "./motion";
import { fakeShot, type FakeShot } from "./testing";

/** 兩個鏡頭位置之間算出來的移動：x、y 換成小圖的像素。 */
function between(before: FakeShot, after: FakeShot, width = 320, height = 180) {
  const motion = motionBetween(pyramidOf(fakeShot(before, width, height)), pyramidOf(fakeShot(after, width, height)));
  return motion && { ...motion, x: motion.x * width, y: motion.y * width };
}

describe("兩格之間鏡頭動了多少", () => {
  it("小晃動、轉動、放大：誤差不到小圖的十分之一個像素", () => {
    // 鏡頭往右下移：畫面裡的東西往左上跑。
    const moved = between({}, { x: 3.3, y: -1.7 })!;
    expect(Math.abs(moved.x + 3.3) + Math.abs(moved.y - 1.7)).toBeLessThan(0.1);
    const turned = between({}, { angle: 0.02, zoom: 1.03 })!;
    expect(Math.abs(turned.angle - 0.02)).toBeLessThan(0.001);
    expect(Math.abs(turned.scale - 1.03)).toBeLessThan(0.001);
    expect(Math.hypot(turned.x, turned.y)).toBeLessThan(0.1);
  });

  it("直式的影片也一樣", () => {
    const moved = between({}, { x: 4, y: 6 }, 180, 320)!;
    expect(Math.hypot(moved.x + 4, moved.y + 6)).toBeLessThan(0.1);
  });

  it("一格就甩過畫面的兩成也找得到", () => {
    const whip = between({}, { x: 64, y: 5 })!;
    expect(Math.hypot(whip.x + 64, whip.y + 5)).toBeLessThan(0.3);
  });

  it("自動曝光突然變亮，不會被當成移動", () => {
    const brighter = between({ gain: 0.7 }, { x: 1, gain: 0.85 })!;
    expect(Math.hypot(brighter.x + 1, brighter.y)).toBeLessThan(0.15);
  });

  it("手持拍一個走動的人：量到的是鏡頭，不是人", () => {
    for (const share of [0.25, 0.4]) {
      const moved = between({ person: { moved: 0, share } }, { x: 2, y: 1, person: { moved: 5, share } })!;
      expect(Math.hypot(moved.x + 2, moved.y + 1), `人佔 ${share}`).toBeLessThan(0.4);
    }
  });

  it("腳架拍、人在動：鏡頭沒有動（慢慢移動的人也不會混進來）", () => {
    for (const step of [0.8, 2, 6]) {
      const moved = between({ person: { moved: 0, share: 0.45 } }, { person: { moved: step, share: 0.45 } })!;
      expect(Math.hypot(moved.x, moved.y), `人走了 ${step}`).toBeLessThan(0.05);
    }
  });

  it("看不出來的時候說看不出來：一片黑、換了鏡頭", () => {
    expect(between({ gain: 0 }, { gain: 0 })).toBeNull();
    expect(between({ plain: true }, { plain: true, x: 5 })).toBeNull();
    expect(between({}, { place: 1 })).toBeNull();
  });

  it("同樣的兩格每次算出來都一樣", () => {
    expect(between({}, { x: 5, angle: 0.01 })).toEqual(between({}, { x: 5, angle: 0.01 }));
  });

  it("彩色換灰階：全白是 255、全黑是 0，綠色看起來比藍色亮", () => {
    const { pixels } = greyOf(Uint8ClampedArray.from([255, 255, 255, 255, 0, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]), 4, 1);
    expect([pixels[0], pixels[1]]).toEqual([255, 0]);
    expect(pixels[2]!).toBeGreaterThan(pixels[3]!);
  });
});

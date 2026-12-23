import { describe, expect, it } from "vitest";
import { ActionLog } from "./action";
import { motionBetween, pyramidOf } from "./motion";
import { fakeShot, type FakeShot } from "./testing";

/** 一秒 fps 格，看完之後每 0.1 秒量到多少東西在動。 */
function watch(shot: (index: number) => FakeShot, { fps = 30, seconds = 1 } = {}): number[] {
  const log = new ActionLog();
  let before: ReturnType<typeof pyramidOf> | null = null;
  for (let index = 0; index < fps * seconds; index += 1) {
    const now = pyramidOf(fakeShot(shot(index)));
    log.add(index / fps, now[2]!, before && motionBetween(before, now));
    before = now;
  }
  return [...log.track.values];
}
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const walking = (index: number) => ({ moved: 3 * index, share: 0.3 });

describe("畫面裡有多少東西在動", () => {
  it("腳架拍靜物是 0；人走過去就很明顯", () => {
    expect(Math.max(...watch(() => ({})))).toBeLessThan(0.01);
    expect(mean(watch((index) => ({ person: walking(index) })))).toBeGreaterThan(8);
  });

  it("鏡頭自己在移動、轉動、推近、變亮都不算", () => {
    const still = watch((index) => ({ x: 2 * index, y: Math.sin(index), angle: 0.003 * index, zoom: 1 + 0.002 * index, gain: 0.8 + 0.005 * index }));
    const busy = watch((index) => ({ x: 2 * index, y: Math.sin(index), angle: 0.003 * index, zoom: 1 + 0.002 * index, gain: 0.8 + 0.005 * index, person: walking(index) }));
    expect(mean(still)).toBeLessThan(mean(busy) / 4);
  });

  it("60 格和 30 格的影片量到的差不多", () => {
    const slow = mean(watch((index) => ({ person: { moved: 3 * index, share: 0.3 } })));
    const quick = mean(watch((index) => ({ person: { moved: 1.5 * index, share: 0.3 } }), { fps: 60 }));
    expect(Math.abs(quick / slow - 1)).toBeLessThan(0.2);
  });

  it("換鏡頭、中間沒看的地方從頭來過，不會算成有東西在動", () => {
    const cut = watch((index) => ({ place: index < 15 ? 0 : 1 }));
    expect(Math.max(...cut)).toBeLessThan(0.01);
    const log = new ActionLog();
    const [here, there] = [pyramidOf(fakeShot({})), pyramidOf(fakeShot({ x: 40 }))];
    const still = { x: 0, y: 0, angle: 0, scale: 1, agreed: 1 };
    log.add(0, here[2]!, null);
    log.add(5, there[2]!, still);
    expect(log.track.values).toHaveLength(0);
    log.add(5.1, there[2]!, still);
    expect(log.track.values[0]).toBeLessThan(0.01);
  });
});

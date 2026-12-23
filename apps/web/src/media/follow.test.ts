import { followAt, isFollowPath } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { followPlan, isCut, lookTimes, MAX_LOOKS, thumbnailOf, type Sighting } from "./follow";
import type { Detection } from "./people";

const person = (x: number, width = 0.2, top = 0.2, bottom = 0.9, score = 0.9): Detection => ({ kind: "person", score, left: x - width / 2, right: x + width / 2, top, bottom });
const times = (seconds: number, step = 0.25) => Array.from({ length: Math.round(seconds / step) + 1 }, (_, index) => index * step);
/** 每次都一樣的假亂數（−1～1）。 */
const shake = (index: number) => Math.sin(index * 12.9898) * Math.cos(index * 4.1414);
const plan = (sightings: Sighting[], rank = 0, ratio = 16 / 9) => followPlan(sightings, ratio, rank)!;

describe("鏡頭怎麼跟", () => {
  it("站著講話、身體會晃：鏡頭完全不動", () => {
    const { path, people } = plan(times(10).map((time, index) => ({ time, found: [person(0.7 + 0.025 * shake(index))] })));
    expect([path.length, people]).toEqual([1, 1]);
    expect(path[0]![1]).toBeCloseTo(0.7, 1);
  });

  it("從左走到右：跟得上，而且路徑是一小串點", () => {
    const at = (time: number) => (time < 2 ? 0.2 : time > 6 ? 0.8 : 0.2 + (time - 2) * 0.15);
    const { path } = plan(times(8).map((time, index) => ({ time, found: [person(at(time) + 0.01 * shake(index))] })));
    expect(isFollowPath(path)).toBe(true);
    expect(path.length).toBeLessThan(30);
    for (const time of times(8, 0.1)) expect(Math.abs(followAt(path, time).x - at(time))).toBeLessThan(0.035);
    // 停下來之後人在正中間，不是停在旁邊。
    for (const time of [0.5, 7.5]) expect(Math.abs(followAt(path, time).x - at(time))).toBeLessThan(0.005);
    // 慢慢加速、慢慢停：每格的速度變化很小，不會一頓一頓。
    const speeds = times(7.9, 1 / 30).map((time) => (followAt(path, time + 1 / 30).x - followAt(path, time).x) * 30);
    expect(Math.max(...speeds.slice(1).map((speed, index) => Math.abs(speed - speeds[index]!)))).toBeLessThan(0.05);
  });

  it("一直走很久：路徑的點有上限，還是跟得上", () => {
    const at = (time: number) => 0.5 + 0.3 * Math.sin(time * 0.7);
    const { path } = plan(times(3600, 1).map((time) => ({ time, found: [person(at(time))] })));
    expect(path.length).toBeLessThanOrEqual(6002);
    expect(isFollowPath(path)).toBe(true);
    for (const time of times(3600, 7)) expect(Math.abs(followAt(path, time).x - at(time))).toBeLessThan(0.15);
  });

  it("漏看幾格、框錯一次：不會抽動", () => {
    const { path } = plan(times(6).map((time, index) => ({ time, found: index % 5 === 3 ? [] : index === 10 ? [person(0.9)] : [person(0.3)] })));
    expect(path).toHaveLength(1);
    expect(path[0]![1]).toBeCloseTo(0.3, 1);
  });

  it("兩個人：先跟大的、靠中間的；可以換另一個", () => {
    const both = times(4).map((time) => ({ time, found: [person(0.45, 0.3, 0.1, 1), person(0.85, 0.15, 0.4, 0.9)] }));
    expect(plan(both).people).toBe(2);
    expect([plan(both).path[0]![1], plan(both, 1).path[0]![1], plan(both, 7).path[0]![1]].map((x) => Math.round(x * 100) / 100)).toEqual([0.45, 0.85, 0.85]);
  });

  it("主角走出畫面，改跟留下來的人；誰都不在就等在原地", () => {
    const { path } = plan(times(12).map((time) => ({ time, found: [...(time < 4 ? [person(0.3, 0.4, 0, 1)] : []), ...(time > 6 ? [person(0.75, 0.2)] : [])] })));
    expect(followAt(path, 1).x).toBeCloseTo(0.3, 1);
    expect(followAt(path, 11).x).toBeCloseTo(0.75, 1);
    // 一閃而過的路人不列進「換一個人跟」。
    expect(plan(times(8).map((time) => ({ time, found: [person(0.5), ...(time === 3 ? [person(0.9, 0.08, 0.6, 0.8)] : [])] }))).people).toBe(1);
  });

  it("影片本來就剪接過：接點直接跳過去，不是慢慢移", () => {
    const { path } = plan(times(6).map((time) => ({ time, found: [person(time < 3 ? 0.25 : 0.75)], ...(time === 3 ? { cut: 2.9 } : {}) })));
    expect(isFollowPath(path)).toBe(true);
    expect([followAt(path, 2.89).x, followAt(path, 2.9).x].map((x) => Math.round(x * 100) / 100)).toEqual([0.25, 0.75]);
  });

  it("站著的人對準胸口，不是肚子；坐著、特寫對準中間", () => {
    const y = (box: Detection, ratio: number) => plan([{ time: 0, found: [box] }], 0, ratio).path[0]![2];
    // 直的畫面：全身 0.1～0.95，寬 0.4（換成高度是 0.225）。
    expect(y(person(0.5, 0.4, 0.1, 0.95), 9 / 16)).toBeCloseTo(0.1 + 0.4 * (9 / 16) * 0.75, 3);
    expect(y(person(0.5, 0.5, 0.2, 1), 16 / 9)).toBeCloseTo(0.6, 3);
  });

  it("沒有人就跟貓狗；人和貓都在就跟人；什麼都沒有是 null", () => {
    const cat: Detection = { ...person(0.2, 0.3, 0.3, 0.9), kind: "pet" };
    const x = (...found: Detection[]) => plan([{ time: 0, found }]).path[0]![1];
    expect(x(cat)).toBeCloseTo(0.2, 2);
    expect(x(cat, person(0.8))).toBeCloseTo(0.8, 2);
    expect(followPlan([{ time: 0, found: [] }, { time: 1, found: [] }], 1)).toBeNull();
    expect(followPlan([], 1)).toBeNull();
  });
});

describe("分析時看哪些時間點", () => {
  it("一秒三次、頭尾都看；很長的影片看疏一點，總共不超過上限", () => {
    expect(lookTimes(2, 3, 1).map((time) => Math.round(time * 100) / 100)).toEqual([2, 2.33, 2.67, 3]);
    expect(lookTimes(0, 1800, 1800).length).toBe(MAX_LOOKS + 1);
    expect(lookTimes(5, 5, 5)).toEqual([5]);
  });

  it("縮圖：每一小塊的平均亮度；只看有畫面的範圍，補黑的地方不算", () => {
    const stride = 64;
    const pixels = new Uint8ClampedArray(stride * stride * 4);
    for (let y = 0; y < 36; y += 1) for (let x = 0; x < 64; x += 1) pixels.fill(x < 32 ? 200 : 40, (y * stride + x) * 4, (y * stride + x) * 4 + 3);
    const thumb = thumbnailOf({ pixels, width: 64, height: 36 }, stride);
    expect([thumb.length, thumb[0], thumb[7], thumb[8], thumb[255]]).toEqual([256, 200, 200, 40, 40]);
    // 比縮圖還小的畫面也不會除以 0。
    expect([...thumbnailOf({ pixels, width: 4, height: 4 }, stride)].every((value) => value === 200)).toBe(true);
  });

  it("換了鏡頭：整張都不一樣才算，人走動不算", () => {
    const wall = Array.from({ length: 256 }, () => 200);
    const moved = wall.map((value, index) => (index % 16 > 10 ? 60 : value));
    expect([isCut(wall, moved), isCut(wall, wall.map(() => 90))]).toEqual([false, true]);
  });
});

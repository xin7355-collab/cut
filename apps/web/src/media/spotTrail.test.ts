import { describe, expect, it } from "vitest";
import { studied, type Studied } from "./faceWatch";
import { joinTrails, SpotTrail, SpotWatcher, type PathPoint } from "./spotTrail";
import { hung, signShot, type FakeShot, type FakeSign } from "./testing";

const [WIDTH, HEIGHT] = [320, 180];
const FPS = 30;

/** 第 frame 格：鏡頭對著哪裡、牌子在畫面的哪裡。 */
type Scene = (frame: number) => { shot?: FakeShot; sign?: FakeSign | null };

/** 畫過的留著：同一個場景會來回看好幾次，畫圖比要測的程式還慢。 */
const drawn = new WeakMap<Scene, Map<number, Studied>>();

function shown(scene: Scene, frame: number): Studied {
  const frames = drawn.get(scene) ?? new Map<number, Studied>();
  drawn.set(scene, frames);
  let picture = frames.get(frame);
  if (!picture) {
    const { shot = {}, sign } = scene(frame);
    picture = studied(signShot(shot, sign ? [sign] : [], WIDTH, HEIGHT));
    frames.set(frame, picture);
  }
  return picture;
}

const boxOf = (sign: FakeSign, time: number): PathPoint => ({ time, x: sign.x / WIDTH, y: sign.y / HEIGHT, width: sign.width / WIDTH, height: sign.height / HEIGHT, angle: sign.angle ?? 0 });

/** 從第 from 格框起來，跟到第 to 格（可以倒著跟）。 */
function trail(scene: Scene, from: number, to: number, { end = to, fps = FPS } = {}): SpotTrail {
  const spot = new SpotTrail(boxOf(scene(from).sign!, from / fps), shown(scene, from));
  const step = Math.sign(to - from);
  for (let frame = from + step; frame !== to + step && !spot.done; frame += step) spot.step(frame / fps, shown(scene, frame));
  spot.end(end / fps);
  return spot;
}

/** 每一格的框和真正的位置差多少（牌子寬度的幾倍，看最差的那一格）。 */
function worst({ points }: SpotTrail, scene: Scene): number {
  return Math.max(...points.map((point) => {
    const sign = scene(Math.round(point.time * FPS)).sign!;
    return Math.max(Math.hypot(point.x * WIDTH - sign.x, point.y * HEIGHT - sign.y), Math.abs(point.width * WIDTH - sign.width)) / sign.width;
  }));
}

/** 牌子掛在牆上，鏡頭一邊往右移、一邊轉、一邊推近。 */
const wall: Scene = (frame) => {
  const [x, y, angle, zoom] = [frame * 1.6, Math.sin(frame / 7) * 3, frame * -0.002, 1 + frame * 0.004];
  return { shot: { x, y, angle, zoom }, sign: hung({ x: 60, y: 5, width: 54, height: 24 }, { x, y, angle, zoom }, WIDTH, HEIGHT) };
};

describe("框起來的東西往一個方向跟", () => {
  it("鏡頭移動、轉、推近，框都跟得上；往前、往後都一樣", () => {
    const forward = trail(wall, 0, 60);
    expect(forward.points).toHaveLength(61);
    expect(worst(forward, wall)).toBeLessThan(0.04);
    expect(forward.points.at(-1)!.angle).toBeCloseTo(-0.12, 1);
    expect(forward.unsure).toEqual([]);

    const back = trail(wall, 60, 0);
    expect(back.points).toHaveLength(61);
    expect(worst(back, wall)).toBeLessThan(0.04);
    expect(back.unsure).toEqual([]);
  });

  it("鏡頭不動、牌子自己移動（車子開走）也跟得上", () => {
    const car: Scene = (frame) => ({ sign: { x: 60 + frame * 3, y: 100, width: 50, height: 22 } });
    const spot = trail(car, 0, 60);
    expect(worst(spot, car)).toBeLessThan(0.05);
    expect(spot.unsure).toEqual([]);
  });

  it("沒有字的牌子（一片白）：靠它的邊和旁邊一圈跟", () => {
    const blank: Scene = (frame) => ({ ...wall(frame), sign: { ...wall(frame).sign!, blank: true } });
    const spot = trail(blank, 0, 30);
    expect(worst(spot, wall)).toBeLessThan(0.08);
    expect(spot.unsure).toEqual([]);
  });

  it("被擋住一下子：位置先用猜的、記下沒把握的時間，看得到了就接回去", () => {
    const passer: Scene = (frame) => ({ ...wall(frame), sign: { ...wall(frame).sign!, covered: frame >= 20 && frame < 32 ? 1 : 0 } });
    const spot = trail(passer, 0, 60);
    expect(spot.points).toHaveLength(61);
    expect(worst(spot, wall)).toBeLessThan(0.15);
    expect(spot.unsure).toHaveLength(1);
    const [from, to] = spot.unsure[0]!;
    expect(from).toBeGreaterThan(17 / FPS);
    expect(from).toBeLessThan(21 / FPS);
    expect(to).toBeGreaterThan(31 / FPS);
    expect(to).toBeLessThan(40 / FPS);
  });

  it("一直找不到：三秒後停下來，後面不遮，整段都說沒把握", () => {
    // 一秒十格就好：要看的是「三秒」，不是跟得準不準。
    const gone: Scene = (frame) => (frame < 5 ? wall(frame) : { shot: wall(frame).shot, sign: null });
    const spot = trail(gone, 0, 60, { fps: 10 });
    expect(spot.done).toBe(true);
    expect(spot.points.at(-1)!.time).toBeGreaterThan(3);
    expect(spot.points.at(-1)!.time).toBeLessThan(3.8);
    expect(spot.unsure).toHaveLength(1);
    expect(spot.unsure[0]![1]).toBe(spot.points.at(-1)!.time);
  });

  it("走出畫面沒有再回來：整個看不到的那一刻起就不遮，不會說後面三秒都沒把握", () => {
    const leaving: Scene = (frame) => {
      const x = 200 + frame * 5;
      return { sign: { x, y: 90, width: 50, height: 22 } };
    };
    // 第 24 格時中心在 320（畫面的邊），第 29 格整塊出去；之後還是空的，看滿三秒才確定它不會回來。
    const spot = trail(leaving, 0, 200, { fps: 15 });
    const last = spot.points.at(-1)!;
    expect(last.time * 15).toBeGreaterThanOrEqual(24);
    expect(last.time * 15).toBeLessThan(36);
    expect(spot.unsure.every(([from, to]) => to - from < 1.2)).toBe(true);
  });

  it("換了鏡頭就停在新鏡頭的前一刻；倒著跟是停在前一個鏡頭的後一刻", () => {
    const cut: Scene = (frame) => (frame < 30 ? wall(frame) : { shot: { place: 3 }, sign: null });
    const forward = trail(cut, 0, 60);
    expect(forward.done).toBe(true);
    expect(forward.points.at(-1)!.time).toBeCloseTo(30 / FPS - 0.001, 6);
    expect(forward.unsure).toEqual([]);

    const other: Scene = (frame) => (frame >= 30 ? wall(frame) : { shot: { place: 3 }, sign: null });
    const back = trail(other, 50, 0);
    expect(back.points.at(-1)!.time).toBeCloseTo(29 / FPS + 0.001, 6);
  });

  it("看到最後一格：最後的位置留到這一段的結尾", () => {
    const spot = trail(wall, 0, 10, { end: 12 });
    expect(spot.points.at(-1)).toEqual({ ...spot.points.at(-2)!, time: 12 / FPS });
    // 停了之後再給也不理。
    const { length } = spot.points;
    spot.step(20 / FPS, shown(wall, 20));
    spot.end(1);
    expect(spot.points).toHaveLength(length);
  });
});

describe("往前、往後接成一條", () => {
  it("時間從早到晚，框的那一格只有一次", () => {
    const [back, forward] = [trail(wall, 10, 0), trail(wall, 10, 25)];
    const { points, unsure } = joinTrails(back, forward);
    expect(points.map(({ time }) => Math.round(time * FPS))).toEqual(Array.from({ length: 26 }, (_, index) => index));
    expect(unsure).toEqual([]);
  });

  it("兩邊沒把握的都留著", () => {
    const passer: Scene = (frame) => ({ ...wall(frame), sign: { ...wall(frame).sign!, covered: (frame >= 8 && frame < 18) || (frame >= 42 && frame < 52) ? 1 : 0 } });
    expect(joinTrails(trail(passer, 30, 0), trail(passer, 30, 60)).unsure).toHaveLength(2);
  });
});

describe("一格一格收下來", () => {
  it("高速錄影隔著看；看夠了就不用再解", () => {
    const times: number[] = [];
    const watcher = new SpotWatcher((time) => times.push(time) >= 3);
    for (let frame = 0; frame < 20 && !watcher.done; frame += 1) if (watcher.wants(frame / 120)) watcher.look(frame / 120, signShot({}, []));
    expect(times.map((time) => Math.round(time * 120))).toEqual([0, 4, 8]);
    expect(watcher.wants(1)).toBe(false);
  });
});

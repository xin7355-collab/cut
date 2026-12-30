import { describe, expect, it } from "vitest";
import { greyOf, motionBetween, pyramidOf, type Pyramid } from "./motion";
import { carried, glide, SpotFollower, type Patch } from "./spot";
import { hung, signShot, type FakeShot, type FakeSign } from "./testing";

const [WIDTH, HEIGHT] = [320, 180];
const see = (shot: FakeShot, ...signs: FakeSign[]): Pyramid => pyramidOf(greyOf(signShot(shot, signs, WIDTH, HEIGHT).pixels, WIDTH, HEIGHT));
const SIGN: FakeSign = { x: 150, y: 90, width: 48, height: 20 };
const patchOf = ({ x, y, width, height, angle = 0 }: FakeSign): Patch => ({ x, y, width, height, angle });
const STILL = { x: 0, y: 0 };

describe("兩格之間，這一塊跑到哪裡", () => {
  it("自己動一點找得到；一次動很多的，照上一格的速度猜就找得到", () => {
    for (const { dx, dy, speed } of [{ dx: 2, dy: -1, speed: STILL }, { dx: 7, dy: 4, speed: STILL }, { dx: 26, dy: -12, speed: { x: 23, y: -10 } }]) {
      const found = glide(see({}, SIGN), see({}, { ...SIGN, x: SIGN.x + dx, y: SIGN.y + dy }), patchOf(SIGN), speed)!;
      expect(Math.hypot(found.x - SIGN.x - dx, found.y - SIGN.y - dy)).toBeLessThan(0.6);
      expect(found.width / SIGN.width).toBeCloseTo(1, 1);
    }
  });

  it("鏡頭一格甩過畫面的一成：整張一起動，不用猜也找得到", () => {
    const [before, after] = [{}, { x: -32, y: 9 }];
    const [from, to] = [hung({ ...SIGN, x: 0, y: 0 }, before), hung({ ...SIGN, x: 0, y: 0 }, after)];
    const found = glide(see(before, from), see(after, to), patchOf(from), STILL)!;
    expect(Math.hypot(found.x - to.x, found.y - to.y)).toBeLessThan(0.6);
  });

  it("不見了、整張換掉：說找不到，不亂猜", () => {
    expect(glide(see({}, SIGN), see({ place: 4 }), patchOf(SIGN), STILL)).toBeNull();
    expect(glide(see({ plain: true }), see({ plain: true }), patchOf(SIGN), STILL)).toBeNull();
  });
});

describe("照鏡頭的移動推算", () => {
  it("和真正的位置一樣：鏡頭移動、轉、推近", () => {
    const shot = { x: 6, y: -3, angle: 0.05, zoom: 1.08 };
    const camera = motionBetween(see({}), see(shot))!;
    const sign = { ...SIGN, x: 70, y: -40 };
    const [from, to] = [hung(sign, {}), hung(sign, shot)];
    const guess = carried(patchOf(from), camera, { width: WIDTH, height: HEIGHT });
    expect(Math.hypot(guess.x - to.x, guess.y - to.y)).toBeLessThan(0.5);
    expect(guess.width).toBeCloseTo(to.width, 0);
    expect(guess.angle).toBeCloseTo(0.05, 2);
  });
});

describe("跟住一塊", () => {
  /** 一格一格給；回傳每一格的位置。 */
  const run = (frames: readonly (FakeSign | null)[], shot: FakeShot = {}) => {
    let before = see(shot, ...(frames[0] ? [frames[0]] : []));
    const follower = new SpotFollower(before, patchOf(frames[0]!));
    return frames.slice(1).map((sign) => {
      const after = see(shot, ...(sign ? [sign] : []));
      const step = follower.step(before, after, motionBetween(before, after));
      before = after;
      return step;
    });
  };

  it("斜著看：只有寬度變窄也跟得上", () => {
    const steps = run(Array.from({ length: 25 }, (_, frame) => ({ ...SIGN, width: 48 - frame * 0.8 })));
    expect(steps.every(({ sure }) => sure)).toBe(true);
    expect(steps.at(-1)!.patch.width).toBeCloseTo(48 - 24 * 0.8, -0.5);
    expect(Math.abs(steps.at(-1)!.patch.height / SIGN.height - 1)).toBeLessThan(0.12);
  });

  it("擋住一半還是知道在哪", () => {
    const steps = run([SIGN, SIGN, ...Array.from({ length: 6 }, () => ({ ...SIGN, covered: 0.4 }))]);
    for (const { patch } of steps) expect(Math.hypot(patch.x - SIGN.x, patch.y - SIGN.y)).toBeLessThan(3);
  });

  it("開走的車被擋住：照它原本的速度往前猜，出來的時候接得回去", () => {
    const drive = (frame: number): FakeSign => ({ ...SIGN, x: 60 + frame * 4 });
    const steps = run(Array.from({ length: 36 }, (_, frame) => ({ ...drive(frame), covered: frame >= 14 && frame < 24 ? 1 : 0 })));
    const off = steps.map(({ patch }, index) => Math.abs(patch.x - drive(index + 1).x));
    expect(steps.slice(15, 22).some(({ sure }) => !sure)).toBe(true);
    expect(Math.max(...off)).toBeLessThan(14);
    expect(steps.at(-1)!.sure).toBe(true);
    expect(off.at(-1)!).toBeLessThan(2);
  });

  it("旁邊有一塊長得不一樣的牌子：不會跳過去", () => {
    const frames = Array.from({ length: 12 }, () => SIGN);
    let before = see({}, SIGN, { ...SIGN, x: 220, words: 5 });
    const follower = new SpotFollower(before, patchOf(SIGN));
    // 自己被擋住的時候，旁邊那塊還看得到。
    const steps = frames.map((sign, frame) => {
      const after = see({}, { ...sign, covered: frame >= 3 ? 1 : 0 }, { ...SIGN, x: 220, words: 5 });
      const step = follower.step(before, after, motionBetween(before, after));
      before = after;
      return step;
    });
    for (const { patch } of steps) expect(Math.abs(patch.x - SIGN.x)).toBeLessThan(12);
  });
});

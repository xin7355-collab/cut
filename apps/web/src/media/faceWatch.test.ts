import { describe, expect, it, vi } from "vitest";
import type { Face } from "./faces";
import { between, FaceWatcher, studied, type FindFaces } from "./faceWatch";
import type { SmallPicture } from "./footage";
import { signShot, type FakeSign } from "./testing";

const [WIDTH, HEIGHT] = [240, 136];
const FPS = 30;
const SIGN: FakeSign = { x: 100, y: 60, width: 30, height: 30 };
const FACE: Face = { left: 85 / WIDTH, right: 115 / WIDTH, top: 45 / HEIGHT, bottom: 75 / HEIGHT, score: 0.9 };

/** 兩個場景各畫一次就好，每一格給新的一份（AI 會把顏色拿走）。 */
const drawn = [0, 3].map((place) => signShot({ place }, [SIGN], WIDTH, HEIGHT));
const picture = (place = 0): SmallPicture => ({ ...drawn[place]!, pixels: drawn[place]!.pixels.slice() });

/** 從頭看到尾，照要不要等的規則等。回傳每一次給 AI 看的是第幾格、看幾塊。 */
async function watch(count: number, answer: (turn: number) => readonly Face[] | Promise<readonly Face[]>, scene: (frame: number) => number = () => 0) {
  const asked: { frame: number; areas: number }[] = [];
  let now = 0;
  const watcher = new FaceWatcher(0, async (_, areas) => {
    asked.push({ frame: now, areas: areas.length });
    return answer(asked.length - 1);
  });
  for (let frame = 0; frame < count; frame += 1) {
    now = frame;
    const time = frame / FPS;
    if (watcher.wants(time)) await watcher.look(time, picture(scene(frame)));
  }
  now = count;
  return { asked, watcher, traces: await watcher.finish(count / FPS) };
}

describe("一格一格看過去找臉", () => {
  it("一秒給 AI 看三次，最後一格一定再看一次；連成一條", async () => {
    const { asked, traces } = await watch(35, () => [FACE]);
    expect(asked.map(({ frame }) => frame)).toEqual([0, 10, 20, 30, 35]);
    expect(traces).toHaveLength(1);
    expect(traces[0]!.points[0]!.time).toBe(0);
    expect(traces[0]!.points.at(-1)!.time).toBeCloseTo(35 / FPS, 9);
    expect(traces[0]!.seen).toBe(5);
  });

  it("最後一格剛好看過：不用再看一次", async () => {
    expect((await watch(21, () => [FACE])).asked.map(({ frame }) => frame)).toEqual([0, 10, 20]);
  });

  it("換了鏡頭馬上看，新鏡頭的第一格就要遮好", async () => {
    const { asked, traces } = await watch(24, () => [FACE], (frame) => (frame < 13 ? 0 : 1));
    expect(asked.map(({ frame }) => frame)).toEqual([0, 10, 13, 23]);
    expect(traces).toHaveLength(2);
    expect(traces[1]!.points[0]!.time).toBeLessThanOrEqual(13 / FPS);
  });

  it("看到很小的臉：接下來幾次每一小塊都看，之後沒再看到就回到輪流看", async () => {
    const tiny: Face = { ...FACE, right: FACE.left + 4 / WIDTH, bottom: FACE.top + 4 / HEIGHT };
    const { asked } = await watch(100, (turn) => (turn === 1 ? [tiny] : [FACE]));
    expect(asked.map(({ areas }) => areas)).toEqual([15, 15, 35, 35, 35, 35, 35, 35, 15, 15, 15]);
  });

  it("AI 很慢：排到第三次還沒答完就先等，不會越積越多；答案照順序用", async () => {
    let waiting = 0;
    let most = 0;
    const order: number[] = [];
    const late: (() => void)[] = [];
    const { traces } = await watch(60, async (turn) => {
      most = Math.max(most, (waiting += 1));
      // 後面的比前面的先答完，也要照影片的順序接。計時器要等看影片那一邊停下來才輪得到：電腦快慢都是同一個順序。
      await new Promise<void>((resolve) => {
        late.push(resolve);
        setTimeout(() => late.pop()!(), 0);
      });
      waiting -= 1;
      order.push(turn);
      return [FACE];
    });
    expect(most).toBe(3);
    expect(order).not.toEqual([...order].sort((a, b) => a - b));
    expect(traces).toHaveLength(1);
    expect(traces[0]!.points.map(({ time }) => time)).toEqual([...traces[0]!.points.map(({ time }) => time)].sort((a, b) => a - b));
  });

  it("AI 壞掉：錯誤傳得出來，不會當成沒有臉", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    await expect(watch(60, (turn) => (turn ? Promise.reject(new Error("記憶體不夠")) : [FACE]))).rejects.toThrow("記憶體不夠");
    await new Promise((resolve) => setTimeout(resolve, 5));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("高速錄影隔著看：一秒最多三十格", () => {
    const find: FindFaces = async () => [];
    const watcher = new FaceWatcher(0, find);
    const looked = Array.from({ length: 24 }, (_, frame) => frame / 240).filter((time) => watcher.wants(time) && (void watcher.look(time, picture()), true));
    expect(looked.map((time) => Math.round(time * 240))).toEqual([0, 8, 16]);
  });
});

describe("是不是換了鏡頭", () => {
  it("完全不同的畫面是；一樣的不是", () => {
    const [a, b] = [studied(picture(0)), studied(picture(1))];
    expect(between(a, b)).toEqual({ camera: null, cut: true });
    expect(between(a, studied(picture(0)))).toMatchObject({ cut: false, camera: { scale: expect.closeTo(1, 3) } });
  });

  it("畫面全黑看不出移動，但不是換鏡頭", () => {
    const dark = (): SmallPicture => ({ width: WIDTH, height: HEIGHT, pixels: new Uint8ClampedArray(WIDTH * HEIGHT * 4) });
    expect(between(studied(dark()), studied(dark()))).toEqual({ camera: null, cut: false });
  });
});

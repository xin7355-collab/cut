import type { VideoSample, VideoSampleSink } from "mediabunny";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forwardFrames, reverseFrames, stillFrames } from "./frames";
import type { FrameSource } from "./stage";

/** Node 沒有畫布：記得「畫了什麼、有沒有釋放」就夠測順序與記憶體。 */
interface FakeCanvas {
  width: number;
  height: number;
  shows: string | null;
  getContext: () => FakeContext;
}
interface FakeContext {
  canvas: FakeCanvas;
  imageSmoothingQuality?: string;
}

const made: FakeCanvas[] = [];

function fakeCanvas(): FakeCanvas {
  const canvas: FakeCanvas = { width: 0, height: 0, shows: null, getContext: () => context };
  const context: FakeContext = { canvas };
  made.push(canvas);
  return canvas;
}

beforeEach(() => {
  made.length = 0;
  vi.stubGlobal("document", { createElement: () => fakeCanvas() });
});
afterEach(() => vi.unstubAllGlobals());

/** 假的影片：時間 t 的畫面就叫「f<t>」，負的時間沒有畫面。記下解了哪些、有沒有還回去。 */
function fakeSink() {
  const calls: number[][] = [];
  let open = 0;
  let mostOpen = 0;
  const sample = (time: number): VideoSample | null => {
    if (time < 0) return null;
    open += 1;
    mostOpen = Math.max(mostOpen, open);
    return {
      displayWidth: 640,
      displayHeight: 360,
      draw: (ctx: FakeContext) => {
        ctx.canvas.shows = `f${time}`;
      },
      close: () => {
        open -= 1;
      },
    } as unknown as VideoSample;
  };
  const sink = {
    async *samplesAtTimestamps(timestamps: Iterable<number>) {
      const seen: number[] = [];
      calls.push(seen);
      for (const time of timestamps) {
        seen.push(time);
        yield sample(time);
      }
    },
  } as unknown as VideoSampleSink;
  return { sink, calls, stats: () => ({ open, mostOpen }) };
}

/** 畫面是哪一格：畫進一張假畫布看看。 */
function nameOf(source: FrameSource | null): string | null {
  if (!source) return null;
  const target = fakeCanvas();
  const ctx = { canvas: target, drawImage: (canvas: FakeCanvas) => { target.shows = canvas.shows; } };
  source.draw(ctx as unknown as CanvasRenderingContext2D, { x: 0, y: 0, width: 1, height: 1 });
  return target.shows;
}

const range = (from: number, count: number) => Array.from({ length: count }, (_, index) => from + index);
const box = { width: 1920, height: 1080 };

describe("reverseFrames：倒著播", () => {
  it("一批一批往前解、從最後一格往回給，每格都剛好一次", async () => {
    const { sink, calls, stats } = fakeSink();
    // 1080p 一批 8 格：20 格要三批。
    const wanted = range(1, 20).reverse();
    const reader = reverseFrames(sink, wanted, { width: 1920, height: 1080 }, box, 1);
    const shown: (string | null)[] = [];
    for (let index = 0; index < 20; index += 1) shown.push(nameOf(await reader.next()));
    expect(shown).toEqual(wanted.map((time) => `f${time}`));
    expect(calls.map((batch) => batch.length)).toEqual([8, 8, 4]);
    // 交給解碼器的時間一定是由小到大（影片只能往前解）。
    for (const batch of calls) expect([...batch].sort((a, b) => a - b)).toEqual(batch);
    // 解碼器給的畫面馬上還回去：iPhone 的解碼器同時能給的很少，留著會卡住。
    expect(stats()).toEqual({ open: 0, mostOpen: 1 });
    expect(await reader.next()).toBeNull();
    await reader.close();
    // 用過的畫布全部縮成 0（馬上放掉記憶體）；nameOf 自己開的不算。
    expect(made.filter((canvas) => canvas.width > 0)).toEqual([]);
  });

  it("畫面小就一批多解幾格，但最多 24 格", async () => {
    const { sink, calls } = fakeSink();
    const reader = reverseFrames(sink, range(1, 30).reverse(), { width: 320, height: 180 }, box, 1);
    await reader.next();
    expect(calls[0]).toHaveLength(24);
    await reader.close();
  });

  it("並排的好幾支一起倒著播：記憶體大家分著用，一批就少解幾格", async () => {
    const { sink, calls } = fakeSink();
    const reader = reverseFrames(sink, range(1, 20).reverse(), { width: 1920, height: 1080 }, box, 1, 2);
    await reader.next();
    expect(calls[0]).toHaveLength(4);
    await reader.close();
  });

  it("解不出來的格（影片開頭之前）是 null，其他格不會錯位", async () => {
    const { sink } = fakeSink();
    const reader = reverseFrames(sink, [2, 1, -1, -2], { width: 640, height: 360 }, box, 1);
    expect([nameOf(await reader.next()), nameOf(await reader.next()), nameOf(await reader.next()), nameOf(await reader.next())]).toEqual(["f2", "f1", null, null]);
    await reader.close();
  });
});

describe("forwardFrames：往前播", () => {
  it("下一格之前先把上一格還給解碼器；關掉時也還", async () => {
    const { sink, stats } = fakeSink();
    const reader = forwardFrames(sink, [0, 1, 2]);
    expect(nameOf(await reader.next())).toBe("f0");
    expect(nameOf(await reader.next())).toBe("f1");
    expect(stats()).toEqual({ open: 1, mostOpen: 1 });
    await reader.close();
    expect(stats().open).toBe(0);
  });

  it("時間用完之後是 null", async () => {
    const { sink } = fakeSink();
    const reader = forwardFrames(sink, [0]);
    await reader.next();
    expect(await reader.next()).toBeNull();
    await reader.close();
  });
});

describe("stillFrames：照片、定格", () => {
  it("每次都是同一張", async () => {
    const source: FrameSource = { width: 1, height: 1, draw: () => undefined };
    const reader = stillFrames(source);
    expect(await reader.next()).toBe(source);
    expect(await reader.next()).toBe(source);
    await reader.close();
  });
});

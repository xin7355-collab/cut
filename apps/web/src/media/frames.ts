import type { VideoSample, VideoSampleSink } from "mediabunny";
import { canvasOf, rasterSize, releaseCanvas, type Raster } from "./image";
import type { Size } from "./placement";
import type { FrameSource } from "./stage";

/** 依序讀出一段影片的每一格。next 給的畫面在下一次 next 或 close 之前要用完。 */
export interface FrameReader {
  /** 下一格；解不出來（例如時間在第一格之前）是 null。 */
  next(): Promise<FrameSource | null>;
  close(): Promise<void>;
}

function sampleSource(sample: VideoSample): FrameSource {
  // displayWidth／displayHeight 已經照影片的旋轉資訊轉正，draw 也會轉正。
  return { width: sample.displayWidth, height: sample.displayHeight, moment: sample.timestamp, draw: (ctx, rect) => sample.draw(ctx, rect.x, rect.y, rect.width, rect.height) };
}

export function rasterSource(raster: Raster, graded = false): FrameSource {
  const { width, height, moment } = raster;
  return { width, height, moment, graded, draw: (ctx, rect) => ctx.drawImage(raster.canvas, rect.x, rect.y, rect.width, rect.height) };
}

/** 往前播（原速、變速）：同一格要用好幾次時（放慢），函式庫會直接給上一格，不會重解。 */
export function forwardFrames(sink: VideoSampleSink, timestamps: Iterable<number>): FrameReader {
  const iterator = sink.samplesAtTimestamps(timestamps);
  let current: VideoSample | null = null;
  const release = () => {
    current?.close();
    current = null;
  };
  return {
    async next() {
      release();
      const { value } = await iterator.next();
      current = value ?? null;
      return current && sampleSource(current);
    },
    async close() {
      release();
      await iterator.return(undefined);
    },
  };
}

/** 倒著播時一批畫面最多佔多少記憶體：1080p 約 8 格、720p 約 18 格。並排的好幾支一起倒著播，大家分著用。 */
const REVERSE_BYTES = 64 * 1024 * 1024;
const REVERSE_FRAMES = { min: 4, max: 24 };

/**
 * 倒著播：影片只能往前解，所以一次往前解一小批、縮好存在畫布上，再從最後一格往回給。
 * 批次大小照記憶體算：一次解一整段的話，1080p 一秒就要 250 MB，iPhone 會把網頁關掉。
 * 直接留著解碼器給的畫面也不行：iPhone 的解碼器同時能給的畫面很少，留著不還會卡住。
 * timestamps 依播放順序（越來越小）；sharing 是同時有幾支一起倒著播。
 */
export function reverseFrames(sink: VideoSampleSink, timestamps: readonly number[], source: Size, box: Size, zoom: number, sharing = 1): FrameReader {
  const size = rasterSize(source, box, zoom);
  const batch = Math.min(REVERSE_FRAMES.max, Math.max(REVERSE_FRAMES.min, Math.floor(REVERSE_BYTES / sharing / (size.width * size.height * 4))));
  const canvases: HTMLCanvasElement[] = [];
  let cursor = 0;
  let ready: Array<FrameSource | null> = [];

  const load = async () => {
    const wanted = timestamps.slice(cursor, cursor + batch).reverse();
    cursor += wanted.length;
    const loaded: Array<FrameSource | null> = [];
    let index = 0;
    for await (const sample of sink.samplesAtTimestamps(wanted)) {
      if (!sample) {
        loaded.push(null);
        continue;
      }
      try {
        const canvas = (canvases[index] ??= canvasOf(size).canvas);
        index += 1;
        sample.draw(canvas.getContext("2d")!, 0, 0, size.width, size.height);
        loaded.push(rasterSource({ canvas, width: sample.displayWidth, height: sample.displayHeight, moment: sample.timestamp }));
      } finally {
        sample.close();
      }
    }
    // 從後面拿起：loaded 的最後一格（素材時間最晚）最先播。
    ready = loaded;
  };

  return {
    async next() {
      if (!ready.length && cursor < timestamps.length) await load();
      return ready.pop() ?? null;
    },
    async close() {
      canvases.forEach(releaseCanvas);
      canvases.length = 0;
      ready = [];
    },
  };
}

/** 整段同一張（照片、定格）：畫布由呼叫的一方釋放（連續兩段同一張照片會沿用）。 */
export function stillFrames(source: FrameSource | null): FrameReader {
  return { next: async () => source, close: async () => undefined };
}

/** 影片某一刻的一格，縮成輸出用得到的大小（定格、預覽的轉場、封面）；解不出來是 null。 */
export async function rasterizeFrame(sink: VideoSampleSink, timestamp: number, box: Size, zoom = 1): Promise<Raster | null> {
  const sample = await sink.getSample(timestamp);
  if (!sample) return null;
  try {
    const { displayWidth: width, displayHeight: height } = sample;
    const { canvas, ctx } = canvasOf(rasterSize({ width, height }, box, zoom));
    sample.draw(ctx, 0, 0, canvas.width, canvas.height);
    return { canvas, width, height, moment: sample.timestamp };
  } finally {
    sample.close();
  }
}

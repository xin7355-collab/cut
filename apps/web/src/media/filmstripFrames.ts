import { EncodedPacketSink } from "mediabunny";
import { openAsset } from "./decode";
import { keyIsEnough } from "./filmstrip";
import type { LinkedMedia } from "./library";

/** 打開的一支影片，用來解時間軸的縮圖。解影片的程式比較大，用到才下載（filmstripLoader.ts）。 */
export interface StripSource {
  /** 依序解出這幾個時間點（由小到大，素材的秒數）；解不出來的跳過。draw 把那一格填滿整張小畫布（裁中間）。 */
  read(wants: ReadonlyArray<{ time: number; span: number }>, signal: AbortSignal, onFrame: (index: number, draw: (ctx: CanvasRenderingContext2D) => void) => void): Promise<void>;
  close(): void;
}

/** 這支手機解不開這支影片時是 null。 */
export async function openStrip(linked: LinkedMedia): Promise<StripSource | null> {
  const asset = await openAsset(linked);
  const { videoSink, input, startTime } = asset;
  if (!videoSink) {
    input.dispose();
    return null;
  }
  const packets = new EncodedPacketSink((await input.getPrimaryVideoTrack())!);
  const pixels = (linked.info.width ?? 1920) * (linked.info.height ?? 1080);
  return {
    async read(wants, signal, onFrame) {
      const moments: number[] = [];
      for (const { time, span } of wants) {
        const exact = startTime + time;
        // 只看時間、不讀內容：一張縮圖不值得多讀一次檔案。
        const key = await packets.getKeyPacket(exact, { metadataOnly: true });
        moments.push(key && keyIsEnough(exact - key.timestamp, span, pixels) ? key.timestamp : exact);
      }
      let index = 0;
      for await (const sample of videoSink.samplesAtTimestamps(moments)) {
        try {
          if (signal.aborted) return;
          if (sample) onFrame(index, (ctx) => sample.drawWithFit(ctx, { fit: "cover" }));
        } finally {
          sample?.close();
        }
        index += 1;
      }
    },
    close: () => input.dispose(),
  };
}

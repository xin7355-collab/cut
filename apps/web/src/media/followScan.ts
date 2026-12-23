import type { ClipView } from "@cut/project-adapter";
import type { VideoSampleSink } from "mediabunny";
import { difference, isCut, lookTimes, thumbnailOf, type Sighting } from "./follow";
import type { LinkedMedia } from "./library";
import { DETECT_SIZE } from "./people";
import { glimpseOf, peopleIn, prepareVision, type Glimpse } from "./vision";

/** 看片段裡人在哪裡（「畫面跟著人」用）：打開影片、每隔一小段時間看一格。怎麼移在 follow.ts。 */

/** 看過的留著：按「換一個人跟」、取消後又開，不用再等一次。影片重新連結（換了檔案）就重看。 */
const known = new WeakMap<LinkedMedia, Map<string, readonly Sighting[]>>();

interface Look {
  clip: ClipView;
  linked: LinkedMedia;
  /** 用到素材的哪一段（秒）。 */
  from: number;
  to: number;
}

const keyOf = ({ from, to }: Look) => `${from.toFixed(3)}|${to.toFixed(3)}`;

function lookOf(clip: ClipView, linked: LinkedMedia, fps: number): Look {
  if (linked.info.kind === "image") return { clip, linked, from: 0, to: 0 };
  // 看到這段的最後一格為止：再過去一點就是被剪掉的部分，可能已經是別的畫面。
  return { clip, linked, from: clip.sourceStart, to: Math.max(clip.sourceStart, clip.sourceStart + clip.sourceDuration - 1 / fps) };
}

const thumbOf = (glimpse: Glimpse) => thumbnailOf(glimpse, DETECT_SIZE);

/** 新鏡頭從哪一格開始：兩次取樣中間，一半一半找。high 一直是新鏡頭裡某一格的時間，所以差不到一格時就是第一格。 */
async function cutTime(sink: VideoSampleSink, before: { time: number; thumb: Uint8Array }, after: { time: number; thumb: Uint8Array }, frame: number): Promise<number> {
  let [low, high] = [before.time, after.time];
  while (high - low > frame) {
    const sample = await sink.getSample((low + high) / 2);
    if (!sample) break;
    const { timestamp } = sample;
    const thumb = thumbOf(glimpseOf({ width: sample.displayWidth, height: sample.displayHeight, draw: (ctx, rect) => sample.draw(ctx, rect.x, rect.y, rect.width, rect.height) }));
    sample.close();
    // 影格率比專案低的影片，中間那一刻可能就是頭尾的其中一格：不會再更近了。
    if (difference(before.thumb, thumb) <= difference(after.thumb, thumb)) low = (low + high) / 2;
    else if (timestamp < high) high = timestamp;
    else break;
  }
  return high;
}

export interface ScanOptions {
  fps: number;
  signal: AbortSignal;
  /** 0～1；下載引擎的進度另外看 vision.ts 的狀態。 */
  onProgress: (fraction: number) => void;
}

/**
 * 看這些片段裡人在哪裡：片段 id → 每個時間點看到誰。沒連結影片、這支手機解不開的片段不在結果裡。
 * 同一支影片的片段一起看，只打開一次。
 */
export async function scanPeople(clips: readonly ClipView[], media: ReadonlyMap<string, LinkedMedia>, { fps, signal, onProgress }: ScanOptions): Promise<Map<string, readonly Sighting[]>> {
  const looks = clips.flatMap((clip) => {
    const linked = media.get(clip.assetId);
    return linked ? [lookOf(clip, linked, fps)] : [];
  });
  const pending = looks.filter((look) => !known.get(look.linked)?.has(keyOf(look)));
  if (pending.length) {
    await prepareVision("detect");
    const seconds = pending.reduce((sum, { from, to }) => sum + to - from, 0);
    const jobs = pending.map((look) => ({ look, times: lookTimes(look.from, look.to, seconds) }));
    const total = jobs.reduce((sum, { times }) => sum + times.length, 0);
    let done = 0;
    const looked = () => onProgress(Math.min(1, (done += 1) / total));
    const files = new Set(pending.map(({ linked }) => linked));
    for (const linked of files) {
      signal.throwIfAborted();
      const mine = jobs.filter(({ look }) => look.linked === linked).sort((a, b) => a.look.from - b.look.from);
      for (const { look, sightings } of await watch(linked, mine, fps, signal, looked)) {
        if (!known.has(linked)) known.set(linked, new Map());
        known.get(linked)!.set(keyOf(look), sightings);
      }
    }
  }
  return new Map(looks.flatMap((look) => {
    const sightings = known.get(look.linked)?.get(keyOf(look));
    return sightings ? [[look.clip.id, sightings] as const] : [];
  }));
}

async function watch(linked: LinkedMedia, jobs: ReadonlyArray<{ look: Look; times: readonly number[] }>, fps: number, signal: AbortSignal, looked: () => void): Promise<Array<{ look: Look; sightings: Sighting[] }>> {
  const [{ rasterizeImage, releaseCanvas }, { forwardFrames, rasterSource }] = await Promise.all([import("./image"), import("./frames")]);
  if (linked.info.kind === "image") {
    const raster = await rasterizeImage(linked.file, linked.file.name, { width: DETECT_SIZE, height: DETECT_SIZE }, 2);
    const glimpse = glimpseOf(rasterSource(raster));
    releaseCanvas(raster.canvas);
    const found = await peopleIn(glimpse);
    return jobs.map(({ look }) => {
      looked();
      return { look, sightings: [{ time: 0, found }] };
    });
  }
  const { openAsset } = await import("./decode");
  const asset = await openAsset(linked);
  const sink = asset.videoSink;
  try {
    if (!sink) return [];
    const results: Array<{ look: Look; sightings: Sighting[] }> = [];
    for (const { look, times } of jobs) {
      const reader = forwardFrames(sink, times.map((time) => asset.startTime + time));
      const sightings: Sighting[] = [];
      let previous: { time: number; thumb: Uint8Array } | null = null;
      try {
        for (const time of times) {
          signal.throwIfAborted();
          const picture = await reader.next();
          if (picture) {
            const glimpse = glimpseOf(picture);
            const current = { time: picture.moment!, thumb: thumbOf(glimpse) };
            const cut = previous && isCut(previous.thumb, current.thumb) ? (await cutTime(sink, previous, current, 1 / fps)) - asset.startTime : undefined;
            sightings.push({ time, found: await peopleIn(glimpse), ...(cut === undefined ? {} : { cut }) });
            previous = current;
          }
          looked();
        }
      } finally {
        await reader.close();
      }
      results.push({ look, sightings });
    }
    return results;
  } finally {
    asset.input.dispose();
  }
}

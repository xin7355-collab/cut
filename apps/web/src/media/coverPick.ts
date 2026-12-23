import { alignTime, isFrozen } from "@cut/project-adapter";
import { difference, thumbnailOf } from "./follow";
import type { LinkedMedia } from "./library";
import { BLURRY, DARK, lookOf, type Look } from "./looks";
import { greyOf, MOTION_SIZE } from "./motion";
import { outputSize, segmentIndexAt, sourceTimeAt, type RenderPlan, type VisualSegment } from "./plan";
import { sampleMedia, type Sample } from "./samples";

/**
 * 幫使用者挑封面：從整支影片平均取幾格，挑清楚、亮度剛好、顏色豐富的，而且彼此不像。
 * 只負責挑幾張出來，用哪一張由使用者決定（不認人，也不懂哪一格比較有意思）。
 */

/** 最多看幾格、幾張讓使用者選；短影片隔這麼久看一格就夠（秒）。 */
const MOMENTS = 30;
const IDEAS = 6;
const GAP = 0.5;
/** 離片段頭尾這麼遠才看：剪接點附近可能正在轉場、剛按下錄影鍵。 */
const EDGE = 0.6;
/** 縮圖平均差不到這麼多（0～255）就是同一個場景：只留最好的一張。 */
const SAME_SCENE = 14;
/** 同一支影片每挑過一張，下一張的分數打這個折：好幾支混剪時，不會六張都來自顏色最鮮豔的那一支。 */
const AGAIN = 0.8;
/** 給使用者看的小圖，長邊幾像素。 */
const THUMB_SIZE = 400;

export interface CoverMoment {
  segment: VisualSegment;
  /** 時間軸的第幾秒。 */
  time: number;
}

/** 看哪幾格：整支平均分，每一格往片段中間靠；照片、定格一段看一次。 */
export function coverMoments({ video, duration, fps }: Pick<RenderPlan, "video" | "duration" | "fps">): CoverMoment[] {
  const count = Math.min(MOMENTS, Math.max(1, Math.round(duration / GAP)));
  const moments = new Map<number, CoverMoment>();
  for (let index = 0; index < count; index += 1) {
    const at = ((index + 0.5) / count) * duration;
    const segment = video[segmentIndexAt(video, at)];
    if (!segment) continue;
    const { start, end } = segment;
    const edge = Math.min(EDGE, (end - start) / 3);
    const still = segment.kind === "image" || (segment.timing !== undefined && isFrozen(segment.timing));
    const time = alignTime(still ? (start + end) / 2 : Math.min(end - edge, Math.max(start + edge, at)), fps);
    moments.set(time, { segment, time });
  }
  return [...moments.values()];
}

/** 顏色豐不豐富（0～1）：紅綠差、黃藍差散得多開（Hasler 與 Süsstrunk 2003 的彩度量法，60 是很鮮豔）。 */
function colourful({ pixels }: Sample): number {
  let [count, a, b, aa, bb] = [0, 0, 0, 0, 0];
  for (let index = 0; index < pixels.length; index += 4 * 7) {
    const [red, green, blue] = [pixels[index]!, pixels[index + 1]!, pixels[index + 2]!];
    const [one, two] = [red - green, (red + green) / 2 - blue];
    count += 1;
    a += one;
    b += two;
    aa += one * one;
    bb += two * two;
  }
  const [meanA, meanB] = [a / count, b / count];
  const spread = Math.sqrt(Math.max(0, aa / count - meanA ** 2 + bb / count - meanB ** 2));
  return Math.min(1, (spread + 0.3 * Math.hypot(meanA, meanB)) / 60);
}

/** 適不適合當封面（0～1）。看不清楚的（太暗、模糊）是 0；沒有紋路的（一片牆、天空）分數很低。 */
export function coverScore({ sharp, light, bright }: Look, colour: number): number {
  if (bright < DARK || sharp < BLURRY) return 0;
  const clear = Number.isFinite(sharp) ? Math.min(1, sharp / 0.6) : 0.15;
  // 平均亮度 70～180 都算剛好；夜景、過曝的往下扣，不是直接不要。
  const exposed = light < 70 ? 0.3 + (0.7 * light) / 70 : light > 180 ? 1 - (0.7 * (light - 180)) / 75 : 1;
  return clear * exposed * (0.6 + 0.4 * colour);
}

export interface CoverCandidate {
  time: number;
  /** 哪一支影片、哪一張照片。 */
  source: string;
  score: number;
  /** 16×16 的灰階縮圖，比兩格像不像用。 */
  thumb: Uint8Array;
}

/** 最好的幾格，好的在前面。先挑不同場景的；整支都同一個場景（坐著講話）就挑時間隔開的。 */
export function bestCovers(candidates: readonly CoverCandidate[], duration: number): CoverCandidate[] {
  const usable = candidates.filter(({ score }) => score > 0);
  const left = [...(usable.length ? usable : candidates)];
  const chosen: CoverCandidate[] = [];
  const apart = Math.max(1, duration / 20);
  const worth = ({ score, source }: CoverCandidate) => score * AGAIN ** chosen.filter((other) => other.source === source).length;
  for (const fits of [
    (one: CoverCandidate) => chosen.every((other) => difference(one.thumb, other.thumb) >= SAME_SCENE),
    (one: CoverCandidate) => chosen.every((other) => Math.abs(one.time - other.time) >= apart),
  ]) {
    while (chosen.length < IDEAS) {
      const open = left.filter(fits);
      if (!open.length) break;
      const best = open.reduce((kept, candidate) => (worth(candidate) > worth(kept) ? candidate : kept));
      chosen.push(best);
      left.splice(left.indexOf(best), 1);
    }
  }
  return chosen;
}

export interface CoverIdea {
  time: number;
  /** 小圖（data: 網址）：位置、濾鏡、字卡都和輸出一樣，沒有字幕。 */
  picture: string;
}

export interface SuggestOptions {
  plan: RenderPlan;
  media: ReadonlyMap<string, LinkedMedia>;
  signal: AbortSignal;
  /** 0～1。 */
  onProgress: (fraction: number) => void;
}

export async function suggestCovers({ plan, media, signal, onProgress }: SuggestOptions): Promise<CoverIdea[]> {
  const moments = coverMoments(plan).flatMap(({ segment, time }) => {
    const linked = media.get(segment.assetId);
    return linked ? [{ linked, source: segment.assetId, time, at: sourceTimeAt(segment, time, 1 / plan.fps) }] : [];
  });
  const steps = moments.length + IDEAS;
  let done = 0;
  const tick = () => {
    signal.throwIfAborted();
    onProgress(done / steps);
    done += 1;
  };
  const candidates: CoverCandidate[] = [];
  // 同一支影片的幾格一起看：檔案只打開一次。
  for (const linked of new Set(moments.map((moment) => moment.linked))) {
    const mine = moments.filter((moment) => moment.linked === linked);
    const samples = await sampleMedia(linked, mine.map(({ at }) => at), { width: MOTION_SIZE, height: MOTION_SIZE }, tick);
    for (const sample of samples) {
      const score = coverScore(lookOf(greyOf(sample.pixels, sample.width, sample.height)), colourful(sample));
      const thumb = thumbnailOf(sample, sample.width);
      for (const { time, source, at } of mine) if (linked.info.kind === "image" || at === sample.time) candidates.push({ time, source, score, thumb });
    }
  }
  const [{ renderFrame }, { releaseCanvas }] = await Promise.all([import("./cover"), import("./image")]);
  const full = outputSize(plan.width, plan.height, "720p");
  const scale = Math.min(1, THUMB_SIZE / Math.max(full.width, full.height));
  const size = { width: Math.round(full.width * scale), height: Math.round(full.height * scale) };
  const ideas: CoverIdea[] = [];
  for (const { time } of bestCovers(candidates, plan.duration)) {
    tick();
    const { canvas } = await renderFrame({ plan, media, time, size, captions: false });
    ideas.push({ time, picture: canvas.toDataURL("image/jpeg", 0.85) });
    releaseCanvas(canvas);
  }
  return ideas;
}

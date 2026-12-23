import { timelineOffsetAt, type ClipView, type ProjectView } from "@cut/project-adapter";
import type { Span } from "./footage";
import type { Footage } from "./footageScan";
import type { SilenceLevels } from "./silence";

/**
 * 影片很長的時候先看哪裡：剪一支短影音，不必等手機把二十分鐘從頭看到尾。純計算，Node 可測；真的去看在 footageScan.ts。
 * 切成一小塊一小塊，平均分散地看，同一帶先看最大聲的（歡呼、大笑常常在那裡）；看過的夠挑了就停。
 */

/** 還沒看過的加起來不到這麼長（秒）：全部看完，不用挑。 */
export const SHORT_ENOUGH = 180;
/** 一塊大約多長（秒）：放得下一個畫面，又不會把時間都花在同一個地方。 */
const BLOCK = 4;
/** 至少看成品的這麼多倍才有得挑；成品再短也要看這麼多秒。 */
const CHOICE = 3;
const LEAST = 90;
/** 手機夠快的話，第一版看到這麼久（毫秒）才停：看得越多越不會漏掉精彩的。 */
const PATIENCE = 60_000;

/** 片段裡的一小塊（素材的秒數）。 */
export interface Block extends Span {
  clip: ClipView;
}

export interface SkimPlan {
  /** 照這個順序看：不管看到哪裡停，看過的都平均分散在整支影片。 */
  blocks: readonly Block[];
  /** 至少要看幾秒。 */
  enough: number;
  /** 看夠了之後，總共最多看到第幾毫秒。 */
  patience: number;
}

/** 影片片段切成差不多長的小塊；定格只有一格，前後多給一點才解得到那一格。 */
function blocksOf(clip: ClipView, length: number): Block[] {
  const count = Math.max(1, Math.round(clip.sourceDuration / BLOCK));
  const edge = (index: number) => clip.sourceStart + (clip.sourceDuration * index) / count;
  return Array.from({ length: count }, (_, index) => {
    const from = Math.max(0, Math.min(edge(index), length - 0.5));
    return { clip, from, to: Math.max(edge(index + 1), from + 0.5) };
  });
}

/** 這一塊平均多大聲；量不到是 0。 */
function loudnessOf({ clip, from, to }: Block, levels: SilenceLevels | null): number {
  if (!levels || levels.unmeasured.has(clip.id)) return 0;
  const [a, b] = [from, to].map((time) => clip.start + timelineOffsetAt(clip.timing, clip.duration, time - clip.sourceStart)) as [number, number];
  const first = Math.max(0, Math.floor(Math.min(a, b) * levels.fps));
  const heard = levels.peaks.subarray(first, Math.max(first + 1, Math.ceil(Math.max(a, b) * levels.fps)));
  return heard.length ? heard.reduce((sum, peak) => sum + peak, 0) / heard.length : 0;
}

/** 換成「隨時停下來都很平均」的順序：先看頭、中間，再看它們的中間……（把編號的二進位倒過來排）。 */
function spread<Item>(items: readonly Item[]): Item[] {
  const bits = Math.ceil(Math.log2(Math.max(2, items.length)));
  const turned = (index: number) => parseInt([...index.toString(2).padStart(bits, "0")].reverse().join(""), 2);
  return items.map((item, index) => ({ item, at: turned(index) })).sort((a, b) => a.at - b.at).map(({ item }) => item);
}

/**
 * 決定先看哪裡。照長度把整支分成好幾帶（每個片段至少一帶），第一輪每一帶看一塊，第二輪再各看一塊……
 * seconds 是要剪成幾秒；take 是第幾版（從 0 算）：之後的版本先用看過的，不夠挑才再看，不用每次都等。
 */
export function planSkim(view: ProjectView, clips: readonly ClipView[], levels: SilenceLevels | null, { seconds, take }: { seconds: number; take: number }): SkimPlan {
  const videos = clips.flatMap((clip) => {
    const asset = view.assetById.get(clip.assetId);
    return asset?.kind === "video" ? [{ clip, blocks: blocksOf(clip, asset.duration ?? Infinity) }] : [];
  });
  const total = videos.reduce((sum, { clip }) => sum + clip.sourceDuration, 0);
  const enough = Math.max(LEAST, CHOICE * seconds);
  const bands = videos.flatMap(({ clip, blocks }) => {
    const count = Math.min(blocks.length, Math.max(1, Math.round(((enough / BLOCK) * clip.sourceDuration) / total)));
    return Array.from({ length: count }, (_, band) => {
      const [first, last] = [Math.round((band * blocks.length) / count), Math.round(((band + 1) * blocks.length) / count)];
      const middle = (first + last - 1) / 2;
      return blocks.slice(first, last)
        .map((block, index) => ({ block, loud: loudnessOf(block, levels), off: Math.abs(first + index - middle) }))
        .sort((a, b) => b.loud - a.loud || a.off - b.off);
    });
  });
  const rounds = Math.max(0, ...bands.map((band) => band.length));
  return {
    blocks: Array.from({ length: rounds }, (_, round) => spread(bands.flatMap((band) => band[round]?.block ?? []))).flat(),
    enough: enough * (take + 1),
    patience: take ? 0 : PATIENCE,
  };
}

/** 這幾個時間（照順序排）落在 [from, to) 的是第幾個到第幾個。 */
function within(times: Float64Array, { from, to }: Span): [number, number] {
  const since = (time: number) => {
    let [low, high] = [0, times.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (times[middle]! < time) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return [since(from - 1e-6), since(to - 1e-6)];
}

/**
 * 看過的幾塊（照時間排、不重疊）接成一份紀錄；中間沒看的地方是空的，之後不會被挑中。
 * 每一塊的開頭都記成換了鏡頭：和前一塊隔了好幾秒，硬接起來會變成鏡頭突然飛走，被當成晃得很厲害。
 */
export function stitch(parts: ReadonlyArray<Span & { footage: Footage }>): Footage {
  const pieces = parts.map(({ footage: { camera, looks, action }, ...span }) => ({
    camera, looks, action, frames: within(camera.times, span), glances: within(looks.times, span), moves: within(action.times, span),
  }));
  const joined = (row: (piece: (typeof pieces)[number]) => Float64Array | Float32Array) => Float64Array.from(pieces.flatMap((piece) => [...row(piece)]));
  const cuts: number[] = [];
  let count = 0;
  for (const { camera, frames: [first, last] } of pieces) {
    if (last === first) continue;
    if (count) cuts.push(count);
    cuts.push(...camera.cuts.filter((index) => index > first && index < last).map((index) => index - first + count));
    count += last - first;
  }
  return {
    camera: {
      times: joined(({ camera, frames }) => camera.times.subarray(...frames)),
      x: joined(({ camera, frames }) => camera.x.subarray(...frames)),
      y: joined(({ camera, frames }) => camera.y.subarray(...frames)),
      angle: joined(({ camera, frames }) => camera.angle.subarray(...frames)),
      cuts,
      ratio: pieces[0]?.camera.ratio ?? 1,
    },
    looks: { times: joined(({ looks, glances }) => looks.times.subarray(...glances)), looks: pieces.flatMap(({ looks, glances }) => looks.looks.slice(...glances)) },
    action: { times: joined(({ action, moves }) => action.times.subarray(...moves)), values: Float32Array.from(joined(({ action, moves }) => action.values.subarray(...moves))) },
  };
}

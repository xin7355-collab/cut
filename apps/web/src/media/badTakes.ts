import type { EditCommand, KeepRange } from "@cut/editor-core";
import { isFrozen, sourceOffsetAt, type ClipView, type ProjectView } from "@cut/project-adapter";
import { repeats, type Portrait } from "./alike";
import { cutBatch, type Cut } from "./cutShift";
import type { Footage } from "./footageScan";
import { BLURRY, DARK, type Look, type LookTrack } from "./looks";
import { mainVideoTrack } from "./plan";
import { cutCommands, cutsOf, defaultId, type TimeRange } from "./silence";
import { swayOf, type CameraTrack } from "./steady";

/**
 * 找出拍壞的畫面：太暗、晃得很厲害、模糊、拍重複。純計算，Node 可測；看影片的部分在 badTakesScan.ts。
 * 只負責列出來，剪不剪由使用者決定：寧可漏掉幾個，也不要把好的畫面說成拍壞的。
 */

export type BadReason = "dark" | "shaky" | "blurry" | "same";

export const BAD_TEXT: Record<BadReason, string> = { dark: "太暗，幾乎看不到東西", shaky: "晃得很厲害", blurry: "很模糊", same: "拍重複" };

export interface BadPart {
  clipId: string;
  /** 片段裡的第幾秒到第幾秒。 */
  from: number;
  to: number;
  /** 整段都是。 */
  whole: boolean;
  reasons: BadReason[];
  /** 拍重複的：像哪一段（留著的那一段的片段 id）。 */
  like?: string;
  /** 這裡有字幕：畫面不好看，但有人在講話，先不勾。 */
  spoken: boolean;
}

/** 每隔多久判斷一次（秒，片段的時間）。 */
const STEP = 0.1;
/** 壞掉的地方至少要這麼長才列出來；中間好的不到這麼長，就連在一起算。 */
const LEAST = 0.6;
const JOIN = 0.5;
/** 剪完剩下不到這麼長的零頭一起剪掉：一閃就過去，看不清楚。 */
const SCRAP = 0.7;

/**
 * 晃得很厲害要兩個都成立（都是畫面寬度的幾倍，量過真的手持影片）：
 * 位置離前後半秒的平均多遠——平常走路不到 0.02，拿起、放下手機那幾秒 0.03～0.15；
 * 一秒裡來回白走多遠——平常不到 0.1，那幾秒 0.17～0.74。故意快速轉一次鏡頭只往一個方向，沒有白走，不算晃。
 */
const FAR_OFF = 0.03;
const BACK_AND_FORTH = 0.15;
/** 除了一定模糊的（looks.ts 的 BLURRY），不到同一個場景平常的一半、本身也不高的也算：對焦跑掉的那幾秒。 */
const BLURRY_SHARE = 0.45;
const NOT_CRISP = 0.5;

const finite = (values: readonly number[]) => values.filter(Number.isFinite).sort((a, b) => a - b);

/** 時間最接近的那一格是第幾格；離得太遠（那裡沒看過）是 -1。 */
function nearest(times: Float64Array, time: number): number {
  let [low, high] = [0, times.length - 1];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle]! < time) low = middle + 1;
    else high = middle;
  }
  const index = low > 0 && time - times[low - 1]! < Math.abs(times[low]! - time) ? low - 1 : low;
  return times.length && Math.abs(times[index]! - time) < 0.5 ? index : -1;
}

/** 每一格是不是晃得很厲害。同一份紀錄只算一次（剪開的好幾段共用一份）。 */
const jolts = new WeakMap<CameraTrack, Uint8Array>();
function joltsOf(track: CameraTrack): Uint8Array {
  const done = jolts.get(track);
  if (done) return done;
  const { times, x, y, cuts } = track;
  const skipped = new Set(cuts);
  // 累加起來，任何一段時間的合計只要兩頭相減。
  const total = (value: (index: number) => number) => {
    const sums = new Float64Array(times.length + 1);
    for (let index = 0; index < times.length; index += 1) sums[index + 1] = sums[index]! + (skipped.has(index) ? 0 : value(index) || 0);
    return (from: number, to: number) => sums[to]! - sums[from]!;
  };
  const sway = swayOf(track);
  const [squares, along, down, path] = [total((index) => sway[index]! ** 2), total((index) => x[index]!), total((index) => y[index]!), total((index) => Math.hypot(x[index]!, y[index]!))];
  /** 這一格前後各 half 秒是第幾格到第幾格。 */
  const around = (half: number) => {
    let [low, high] = [0, 0];
    return (time: number) => {
      while (time - times[low]! > half) low += 1;
      while (high < times.length && times[high]! - time <= half) high += 1;
      return [low, high] as const;
    };
  };
  const [near, wide] = [around(0.25), around(0.5)];
  const result = Uint8Array.from(times, (time) => {
    const [a, b] = near(time);
    const [from, to] = wide(time);
    const wasted = path(from, to) - Math.hypot(along(from, to), down(from, to));
    return Math.sqrt(squares(a, b) / (b - a)) >= FAR_OFF && wasted >= BACK_AND_FORTH ? 1 : 0;
  });
  jolts.set(track, result);
  return result;
}

function isBlurry(sharp: number, typical: number): boolean {
  return sharp < BLURRY || (sharp < NOT_CRISP && sharp < BLURRY_SHARE * typical);
}

/** 前後三次取中間：一格糊掉（剛好有東西閃過）不算。 */
function sharpAt({ looks }: LookTrack, index: number): number {
  const near = finite([looks[index - 1], looks[index], looks[index + 1]].flatMap((look) => (look ? [look.sharp] : [])));
  return near[near.length >> 1] ?? NaN;
}

/** 每一次看到的那個場景平常多清楚。只和同一個場景比：剪好的影片裡，下一個鏡頭本來就可能比較柔。 */
const usual = new WeakMap<LookTrack, number[]>();
function usualSharp({ looks, camera }: Footage): number[] {
  const done = usual.get(looks);
  if (done) return done;
  const scenes = Array.from(looks.times, (time) => camera.cuts.filter((index) => camera.times[index]! <= time).length);
  const typical = Array.from({ length: camera.cuts.length + 1 }, (_, scene) => {
    const sharp = finite(looks.looks.filter((_look, index) => scenes[index] === scene).map((look) => look.sharp));
    return sharp[Math.floor((sharp.length - 1) * 0.75)] ?? NaN;
  });
  const result = scenes.map((scene) => typical[scene]!);
  usual.set(looks, result);
  return result;
}

/** 片段裡壞掉的地方。 */
function badRuns(clip: ClipView, seen: Footage): Array<{ from: number; to: number; reasons: BadReason[] }> {
  const { looks, camera } = seen;
  const count = Math.max(1, Math.round(clip.duration / STEP));
  const typical = usualSharp(seen);
  const jolted = joltsOf(camera);
  const second = clip.duration / count;
  const found = Array.from({ length: count }, (_, index): BadReason[] => {
    const source = clip.sourceStart + sourceOffsetAt(clip.timing, clip.duration, index * second, second);
    const [at, frame] = [nearest(looks.times, source), nearest(camera.times, source)];
    const reasons: BadReason[] = [];
    if (frame >= 0 && jolted[frame]) reasons.push("shaky");
    // 全黑的地方當然也不清楚，不用再說一次。
    if (at >= 0 && looks.looks[at]!.bright < DARK) reasons.push("dark");
    else if (at >= 0 && isBlurry(sharpAt(looks, at), typical[at]!)) reasons.push("blurry");
    return reasons;
  });

  const runs: Array<[number, number]> = [];
  found.forEach((reasons, index) => {
    if (!reasons.length) return;
    const last = runs.at(-1);
    if (last && (index - last[1]) * second <= JOIN) last[1] = index + 1;
    else runs.push([index, index + 1]);
  });
  const kept = runs.filter(([from, to]) => (to - from) * second >= Math.min(LEAST, clip.duration) - 1e-6);
  for (let index = kept.length - 1; index > 0; index -= 1) {
    if ((kept[index]![0] - kept[index - 1]![1]) * second < SCRAP) kept[index - 1]![1] = kept.splice(index, 1)[0]![1];
  }
  return kept.map(([from, to]) => {
    const share = (reason: BadReason) => found.slice(from, to).filter((reasons) => reasons.includes(reason)).length / (to - from);
    return {
      from: from * second < SCRAP ? 0 : from * second,
      to: clip.duration - to * second < SCRAP ? clip.duration : to * second,
      reasons: (["dark", "shaky", "blurry"] as const).filter((reason) => share(reason) >= 0.25).sort((a, b) => share(b) - share(a)),
    };
  });
}

/** 看過影片之後知道的事（片段 id → …）。 */
export interface Findings {
  footage: ReadonlyMap<string, Footage>;
  /** 照片（一張一格）。 */
  photos: ReadonlyMap<string, Look>;
  portraits: readonly Portrait[];
}

/** 看過的這些片段裡，哪裡拍壞了。依時間排。 */
export function badParts(view: ProjectView, clips: readonly ClipView[], { footage, photos, portraits }: Findings): BadPart[] {
  const spokenBetween = (start: number, end: number) => view.captions.some((caption) => Math.min(caption.end, end) - Math.max(caption.start, start) > 0.2);
  const words = (clip: ClipView) => view.captions.filter((caption) => Math.min(caption.end, clip.end) - Math.max(caption.start, clip.start) > 0.2).map(({ text }) => text).join("\n");
  const parts = clips.flatMap((clip): BadPart[] => {
    const photo = photos.get(clip.id);
    const seen = footage.get(clip.id);
    const part = (from: number, to: number, reasons: BadReason[]): BadPart => {
      const whole = from <= 0 && to >= clip.duration;
      return { clipId: clip.id, from, to, whole, reasons, spoken: spokenBetween(clip.start + from, clip.start + to) };
    };
    if (photo) return photo.bright < DARK ? [part(0, clip.duration, ["dark"])] : isBlurry(photo.sharp, NaN) ? [part(0, clip.duration, ["blurry"])] : [];
    // 定格是使用者自己挑的那一格。
    return seen && !isFrozen(clip.timing) ? badRuns(clip, seen).map(({ from, to, reasons }) => part(from, to, reasons)) : [];
  });

  const crisp = ({ id }: ClipView) => {
    const sharp = photos.has(id) ? [photos.get(id)!.sharp] : finite(footage.get(id)?.looks.looks.map((look) => look.sharp) ?? []);
    return sharp[sharp.length >> 1] || 0;
  };
  const usable = (clip: ClipView) => clip.duration - parts.filter((part) => part.clipId === clip.id).reduce((sum, { from, to }) => sum + to - from, 0);
  /** 留清楚的；差不多清楚就留能用的地方比較長的；再一樣就留前面的。 */
  const better = (a: ClipView, b: ClipView) => {
    const [one, two] = [crisp(a), crisp(b)];
    return Math.abs(one - two) > 0.15 * Math.max(one, two) ? one > two : usable(a) > usable(b) + 0.5;
  };
  // 講的話不一樣就不是重複：同一個位置坐著講好幾段，畫面本來就一樣。
  const comparable = (a: ClipView, b: ClipView) => !words(a) || !words(b) || words(a) === words(b);
  const whole = new Set(parts.filter((part) => part.whole).map(({ clipId }) => clipId));
  const again = repeats(portraits.filter(({ clip }) => !whole.has(clip.id) && !isFrozen(clip.timing)), comparable, better);
  const order = new Map(clips.map((clip, index) => [clip.id, index]));
  return [
    ...parts,
    ...clips.filter(({ id }) => again.has(id)).map((clip): BadPart => ({ clipId: clip.id, from: 0, to: clip.duration, whole: true, reasons: ["same"], like: again.get(clip.id)!, spoken: Boolean(words(clip)) })),
  ].sort((a, b) => order.get(a.clipId)! - order.get(b.clipId)! || a.from - b.from);
}

/** 一開始要不要先勾好：拍重複的看起來一樣、意義可能不同，讓使用者自己勾。 */
export function surelyBad({ reasons, spoken }: BadPart): boolean {
  return !spoken && !reasons.includes("same");
}

export interface BadTakePlan {
  /** 會剪掉的地方（剪之前的時間軸）。 */
  ranges: TimeRange[];
  seconds: number;
  command: EditCommand | null;
  /** 主畫面會整個剪光：不能剪。 */
  nothingLeft: boolean;
}

/** 把勾選的地方剪掉、後面往前補。 */
export function planBadTakes(view: ProjectView, chosen: readonly BadPart[], newId: () => string = defaultId): BadTakePlan {
  const main = mainVideoTrack(view)?.clips ?? [];
  const snap = (seconds: number) => Math.round(seconds * view.fps) / view.fps;
  const cuts: Cut[] = [];
  let kept = 0;
  for (const clip of main) {
    const parts = chosen.filter((part) => part.clipId === clip.id).sort((a, b) => a.from - b.from);
    const keepRanges: KeepRange[] = [];
    let cursor = 0;
    for (const { from, to } of [...parts, { from: clip.duration, to: clip.duration }]) {
      if (snap(from) - cursor > 0.5 / view.fps) keepRanges.push({ start: cursor, end: from >= clip.duration ? clip.duration : snap(from) });
      cursor = Math.max(cursor, snap(to));
    }
    if (!parts.length || keepRanges.length) kept += 1;
    if (!parts.length) continue;
    if (keepRanges.length) {
      cuts.push({ clip, removed: cutsOf(clip, keepRanges), commands: cutCommands(clip, keepRanges, newId) });
      continue;
    }
    // 整段刪掉：它的字幕一起刪，不然會留在原地、壓到後面補上來的那一段。
    const captions = view.captions.filter((caption) => Math.min(caption.end, clip.end) - Math.max(caption.start, clip.start) > (caption.end - caption.start) / 2);
    cuts.push({
      clip,
      removed: [{ start: clip.start, end: clip.end }],
      commands: [...captions.map((caption): EditCommand => ({ type: "delete_caption", captionId: caption.id })), { type: "ripple_delete_clip", clipId: clip.id }],
    });
  }
  const ranges = cuts.flatMap(({ removed }) => removed);
  const commands = kept ? cutBatch(view, cuts, { newId }) : [];
  return {
    ranges,
    seconds: ranges.reduce((sum, { start, end }) => sum + end - start, 0),
    command: commands.length ? { type: "batch", label: "剪掉拍壞的畫面", commands } : null,
    nothingLeft: !kept,
  };
}

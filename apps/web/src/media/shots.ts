import { alignTime, isFrozen, sourceOffsetAt, type ClipView, type ProjectView } from "@cut/project-adapter";
import type { ActionTrack } from "./action";
import { nearest, type BadPart } from "./badTakes";
import type { Watched } from "./badTakesScan";
import { coverScore } from "./coverPick";
import type { Line } from "./director";
import { mainVideoTrack } from "./plan";
import type { SilenceLevels } from "./silence";
import type { CameraTrack } from "./steady";

/**
 * 一鍵短影音：從拍好的影片、照片裡挑出值得留的畫面，排成想要的長度。純計算，Node 可測。
 * 看的是清不清楚、亮度、有沒有東西在動、聲音大不大；不認人、不懂劇情，所以每一版都要讓使用者自己看過。
 */

/** 每隔多久打一次分數（秒，片段的時間）。 */
export const STEP = 0.1;
/** 一個畫面至少要這麼久，再短看不清楚是什麼。 */
export const SHORTEST = 0.7;
/** 錄影的頭尾常常是剛拿穩、要去按停止：這幾秒打折，但不是不能用。 */
const EDGE = 0.5;
const EDGE_WORTH = 0.6;
/** 鏡頭一秒掃過半個畫面以上，是在找下一個要拍的東西，不是在看風景：越快打越多折，最多打對折。 */
const FAST_PAN = 0.5;

/** 有人在講話的一句（字幕），片段裡的第幾秒到第幾秒：要嘛整句留、要嘛整句不留，不會講到一半被剪斷。 */
export interface Phrase {
  from: number;
  to: number;
  /** 哪幾句字幕（時間重疊的算在一起）。 */
  ids: string[];
}

/** 片段從頭到尾每隔 STEP 秒有多值得留（0～1）；0 是拍壞的，不能用。 */
export interface Worth {
  clip: ClipView;
  /** 照片、定格：每一刻都一樣，從頭開始放就好。 */
  still: boolean;
  /** 手機剪不了（鎖定、電腦版的動畫）：整段留著，時間照算。 */
  whole: boolean;
  values: Float32Array;
  phrases: readonly Phrase[];
}

/** 挑出來的一個畫面：片段裡的第幾秒到第幾秒。 */
export interface Shot {
  clipId: string;
  from: number;
  to: number;
  /** 一整句話：長度不能改。 */
  firm?: boolean;
}

/** 字幕的時間不一定剛好包住聲音：前後各多留一點，字頭、尾音才不會被吃掉。和隔壁那句靠太近時照比例分。 */
const BEFORE = 0.15;
const AFTER = 0.3;

/** 這個片段裡講了哪幾句。 */
export function phrasesIn(lines: readonly Line[], clip: ClipView): Phrase[] {
  const phrases: Phrase[] = [];
  let [end, room] = [-Infinity, 0];
  for (const line of lines) {
    if (Math.min(line.end, clip.end) - Math.max(line.start, clip.start) < STEP / 2) continue;
    const last = phrases.at(-1);
    if (last && line.start < end) {
      last.ids.push(line.id);
      end = Math.max(end, line.end);
    } else {
      room = line.start - end;
      if (last) last.to += Math.min(AFTER, (room * 2) / 3);
      phrases.push({ from: line.start - Math.min(BEFORE, room / 3), to: line.end, ids: [line.id] });
      end = line.end;
      continue;
    }
    last.to = end;
  }
  const last = phrases.at(-1);
  if (last) last.to += AFTER;
  return phrases.map(({ from, to, ids }) => ({ from: Math.max(0, from - clip.start), to: Math.min(clip.duration, to - clip.start), ids }));
}

export interface Clues {
  findings: Watched;
  bad: readonly BadPart[];
  /** 時間軸每一格多大聲；這支手機量不到是 null。 */
  levels: SilenceLevels | null;
  /** 不能剪的片段。 */
  fixed: ReadonlySet<string>;
  /** 字幕（照時間排）。 */
  lines: readonly Line[];
}

/**
 * 換成「比平常突出多少」（0～1）：動得多不多、大不大聲，要和同一批影片比才有意義。
 * 整批都差不多（差別只是雜訊）就都算一半。最高的 2% 不看，免得一次誤判把其他的都壓低。
 */
function standout(values: readonly number[], apart: (low: number, high: number) => boolean): (value: number) => number {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const [low, high] = [0.1, 0.98].map((share) => sorted[Math.round((sorted.length - 1) * share)] ?? 0) as [number, number];
  if (!apart(low, high)) return () => 0.5;
  return (value) => (Number.isFinite(value) ? Math.min(1, Math.max(0, (value - low) / (high - low))) : 0.5);
}

/** 前後三次平均：一次一次看會跳來跳去。 */
function around({ times, values }: ActionTrack, time: number): number {
  const at = nearest(times, time);
  if (at < 0) return NaN;
  const near = [values[at - 1], values[at], values[at + 1]].filter((value): value is number => Number.isFinite(value));
  return near.length ? near.reduce((sum, value) => sum + value, 0) / near.length : NaN;
}

/** 那個時候鏡頭掃得多快（一秒幾個畫面寬），看前後各四分之一秒。 */
function panSpeed({ times, x, y }: CameraTrack, time: number): number {
  const at = nearest(times, time);
  if (at < 0) return 0;
  let [first, last] = [at, at];
  while (first > 0 && time - times[first - 1]! < 0.25) first -= 1;
  while (last + 1 < times.length && times[last + 1]! - time < 0.25) last += 1;
  let [across, down] = [0, 0];
  // 只看頭尾差多少：手震來回抖動不算在掃。
  for (let index = first + 1; index <= last; index += 1) {
    across += x[index] || 0;
    down += y[index] || 0;
  }
  return last > first ? Math.hypot(across, down) / (times[last]! - times[first]!) : 0;
}

/** 每個片段的每一刻有多值得留。 */
export function worthOf(view: ProjectView, clips: readonly ClipView[], { findings, bad, levels, fixed, lines }: Clues): Worth[] {
  const rows = clips.map((clip) => {
    const count = Math.max(1, Math.round(clip.duration / STEP));
    const photo = findings.photos.get(clip.id);
    const seen = findings.footage.get(clip.id);
    const asset = view.assetById.get(clip.assetId);
    const spoiled = bad.filter((part) => part.clipId === clip.id);
    const moments = Array.from({ length: count }, (_, index) => {
      const time = (index + 0.5) * STEP;
      const source = clip.sourceStart + sourceOffsetAt(clip.timing, clip.duration, Math.min(time, clip.duration), 1 / view.fps);
      const look = photo ?? seen?.looks.looks[nearest(seen.looks.times, source)];
      const first = levels ? Math.round((clip.start + index * STEP) * levels.fps) : 0;
      const sounds = levels && !levels.unmeasured.has(clip.id) ? levels.peaks.subarray(first, first + Math.max(1, Math.round(STEP * levels.fps))) : null;
      // 錄影的頭尾；使用者自己剪過的開頭、結尾是特地選的，不打折。
      const edge = seen !== undefined && (source < EDGE || (asset?.duration ? source > asset.duration - EDGE : false));
      const hurry = seen ? Math.min(1, Math.max(0, panSpeed(seen.camera, source) / FAST_PAN - 1)) : 0;
      return {
        good: !look || spoiled.some((part) => part.from < time && time < part.to) ? 0 : coverScore(look, 0.5) * (edge ? EDGE_WORTH : 1) * (1 - 0.5 * hurry),
        action: seen ? around(seen.action, source) : NaN,
        loud: sounds?.length ? Math.max(...sounds) : NaN,
      };
    });
    return { clip, moments, still: photo !== undefined || isFrozen(clip.timing), whole: fixed.has(clip.id) };
  });
  const usable = rows.flatMap(({ moments }) => moments).filter(({ good }) => good > 0);
  // 灰階差不到 1.5、聲音差不到一倍，都只是雜訊。
  const lively = standout(usable.map(({ action }) => action), (low, high) => high - low > 1.5);
  const noisy = standout(usable.map(({ loud }) => loud), (low, high) => high > 2 * low);
  return rows.map(({ clip, moments, still, whole }) => ({
    clip, still, whole, phrases: phrasesIn(lines, clip),
    values: Float32Array.from(moments, ({ good, action, loud }) => good * (0.35 + 0.4 * lively(action) + 0.25 * noisy(loud))),
  }));
}

export interface ShotWish {
  /** 剪成幾秒。 */
  target: number;
  /** 一個畫面大約幾秒。 */
  length: number;
  /** 第幾版（從 0 算）：同樣的影片，每一版挑的、節奏都不太一樣。 */
  take: number;
  /** 前幾版用過素材的哪裡：盡量挑別的。 */
  used: readonly UsedPart[];
}

/** 素材的第幾秒到第幾秒。 */
export interface UsedPart {
  assetId: string;
  from: number;
  to: number;
}

/** 剪好的一版用了素材的哪裡。 */
export function partsOf(view: ProjectView): UsedPart[] {
  return (mainVideoTrack(view)?.clips ?? []).map(({ assetId, sourceStart, sourceDuration }) => ({ assetId, from: sourceStart, to: sourceStart + sourceDuration }));
}

/** 每一版的節奏：第一版照風格，之後快一點、慢一點輪流。 */
const PACES = [1, 0.75, 1.3];
export const paceOf = ({ length, take }: Pick<ShotWish, "length" | "take">): number => length * PACES[take % PACES.length]!;

interface Candidate extends Shot {
  worth: number;
  still: boolean;
}

/** 固定的亂數（0～1）：同一版每次算出來都一樣。 */
function chance(...keys: readonly number[]): number {
  let value = 2166136261;
  for (const key of keys) value = Math.imul(value ^ Math.round(key), 16777619);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 2 ** 32;
}

/** 候選的畫面每隔這麼多格一個（STEP 的幾倍）：再密挑出來的也差不多，只會更慢。 */
const HOP = 2;

function candidatesOf({ clip, still, values, phrases }: Worth, length: number): Candidate[] {
  if (still && !phrases.length) return values[0]! > 0 ? [{ clipId: clip.id, from: 0, to: Math.min(length, clip.duration), worth: values[0]!, still }] : [];
  const mean = (from: number, to: number) => values.subarray(from, to).reduce((sum, value) => sum + value, 0) / (to - from);
  const shots: Candidate[] = [];
  const size = Math.max(1, Math.round(length / STEP));
  /** 沒有人講話的一段：每個能用的地方都可以放一個畫面。 */
  const scan = (low: number, high: number) => {
    for (let from = low; from < high; from += 1) {
      if (values[from]! <= 0) continue;
      let end = from;
      while (end < high && values[end]! > 0) end += 1;
      const span = Math.min(size, end - from);
      if (span * STEP >= SHORTEST - 1e-6) {
        for (let start = from; start + span <= end; start += HOP) {
          const to = start + span >= values.length ? clip.duration : (start + span) * STEP;
          shots.push({ clipId: clip.id, from: start * STEP, to, worth: mean(start, start + span), still: false });
        }
      }
      from = end;
    }
  };
  let open = 0;
  for (const { from, to } of phrases) {
    scan(open, Math.floor(from / STEP + 1e-6));
    open = Math.min(values.length, Math.ceil(to / STEP - 1e-6));
    const first = Math.min(open - 1, Math.floor(from / STEP + 1e-6));
    const usable = values.subarray(first, open).filter((value) => value > 0).length / (open - first);
    // 講話的畫面有一點糊沒關係，聽得到就好；大半看不清楚才不要。比風格的節奏長很多的句子打折，不然整支都在講話。
    if (usable > 0.6) shots.push({ clipId: clip.id, from, to, firm: true, worth: mean(first, open) * Math.min(1, (2 * length) / (to - from)), still: false });
  }
  scan(open, values.length);
  return shots;
}

const lengthOf = ({ from, to }: Shot) => to - from;

/** 這個畫面有幾成是前幾版用過的（0～1）。 */
function reuseOf(used: readonly UsedPart[], clip: ClipView, { from, to }: Shot): number {
  const mine = used.filter(({ assetId }) => assetId === clip.assetId);
  if (!mine.length) return 0;
  const [a, b] = [from, to].map((time) => clip.sourceStart + sourceOffsetAt(clip.timing, clip.duration, time, 0)) as [number, number];
  const [low, high] = [Math.min(a, b), Math.max(a, b)];
  // 定格只有一格：那一格用過就是用過。
  if (high - low < 1e-6) return mine.some((part) => part.from <= low + 1e-6 && low <= part.to + 1e-6) ? 1 : 0;
  return mine.reduce((most, part) => Math.max(most, (Math.min(high, part.to) - Math.max(low, part.from)) / (high - low)), 0);
}

/**
 * 挑出畫面，一直挑到夠長（或沒有能用的了）。一次挑一個目前最值得的；同一段裡靠近的、前幾版用過的會打折，
 * 所以每一段都有機會，不會全部集中在同一個地方。回傳的順序是挑的順序：第一個是最好的。
 */
export function chooseShots(worths: readonly Worth[], wish: ShotWish): Shot[] {
  const { target, take, used } = wish;
  const length = paceOf(wish);
  const chosen: Shot[] = worths.filter(({ whole }) => whole).map(({ clip }) => ({ clipId: clip.id, from: 0, to: clip.duration }));
  let total = chosen.reduce((sum, shot) => sum + lengthOf(shot), 0);
  const open = worths.filter(({ whole }) => !whole);
  const seconds = open.reduce((sum, { values }) => sum + values.reduce((count, value) => count + (value > 0 ? STEP : 0), 0), 0);
  // 平均分散開來挑的話每隔 (秒數 × 畫面長度 ÷ 目標) 一個：比這近的算靠近。
  const spread = Math.max(length, (0.75 * seconds * length) / Math.max(length, target));
  let left = open.flatMap((worth, order) => candidatesOf(worth, length).map((shot): Candidate => {
    const luck = take ? 0.85 + 0.3 * chance(take, order, shot.from / STEP) : 1;
    return { ...shot, worth: shot.worth * (1 - 0.6 * reuseOf(used, worth.clip, shot)) * luck };
  }));
  while (target - total > SHORTEST) {
    // 整句話不能剪短：剩下的時間放不下的就不考慮了。
    left = left.filter((one) => !one.firm || lengthOf(one) <= target - total + 1e-6);
    if (!left.length) break;
    const best = left.reduce((kept, one) => (one.worth > kept.worth ? one : kept));
    chosen.push({ clipId: best.clipId, from: best.from, to: best.to, ...(best.firm ? { firm: true } : {}) });
    total += lengthOf(best);
    const middle = (best.from + best.to) / 2;
    left = left.flatMap((one) => {
      if (one.clipId !== best.clipId) return [one];
      if (one === best || one.still) return [];
      // 緊接著的兩個畫面接起來會跳一下，中間至少空半個畫面；連著講的兩句話沒關係。
      const apart = one.firm ? 0 : length / 2;
      if (one.from < best.to + apart - 1e-6 && best.from - apart + 1e-6 < one.to) return [];
      const distance = (one.from + one.to) / 2 - middle;
      return [{ ...one, worth: one.worth * (1 - 0.6 * Math.exp(-((distance / spread) ** 2))) }];
    });
  }
  return chosen;
}

export interface Pacing {
  target: number;
  fps: number;
  /** 一個畫面大約幾秒。 */
  length: number;
  /** 音樂的拍子在第幾秒（照時間排）；沒有音樂是空的。 */
  beats: readonly number[];
}

/** 畫面最多拉長到想要的幾倍：影片不夠長時補時間用，再久就悶了。 */
const MOST = 2.5;
/** 同一段裡前後兩個畫面只隔這麼一點點（秒）：中間不剪，接起來才不會抽一下。 */
const JOIN = 0.6;

/**
 * 照播放順序決定每個畫面實際放多久：加起來剛好是想要的長度，換畫面的那一刻落在拍子上（有音樂的話）。
 * 影片不夠長要拉長時，往前後沒用到、又不是拍壞的地方延伸；還是不夠就短一點，不會硬湊。
 */
export function timeShots(shots: readonly Shot[], worths: readonly Worth[], { target, fps, length, beats }: Pacing): Shot[] {
  const byClip = new Map(worths.map((worth) => [worth.clip.id, worth]));
  const placed = new Map<Shot, Shot>();
  /** 這個畫面前後可以延伸到哪裡：同一段裡別的畫面、沒有挑中的句子、拍壞的地方、片段的頭尾。 */
  const roomOf = (shot: Shot): { low: number; high: number } => {
    const { clip, values, still, phrases } = byClip.get(shot.clipId)!;
    if (still && !phrases.length) return { low: 0, high: clip.duration };
    let [first, last] = [Math.round(shot.from / STEP), Math.min(values.length, Math.round(shot.to / STEP)) - 1];
    while (first > 0 && values[first - 1]! > 0) first -= 1;
    while (last + 1 < values.length && values[last + 1]! > 0) last += 1;
    let [low, high] = [first * STEP, last + 1 >= values.length ? clip.duration : (last + 1) * STEP];
    for (const other of shots) {
      if (other === shot || other.clipId !== shot.clipId) continue;
      const at = placed.get(other) ?? other;
      if (other.from < shot.from) low = Math.max(low, at.to);
      else high = Math.min(high, at.from);
    }
    for (const { from, to } of phrases) {
      if (from < shot.from) low = Math.max(low, to);
      else high = Math.min(high, from);
    }
    return { low, high };
  };
  /** 長度不能改的：不能剪的片段、整句話。 */
  const fixed = (shot: Shot) => shot.firm === true || byClip.get(shot.clipId)!.whole;
  let now = 0;
  let before: Shot | undefined;
  for (const [index, shot] of shots.entries()) {
    const { clip, still, phrases } = byClip.get(shot.clipId)!;
    const firm = fixed(shot);
    // 長度不能改的要多久就多久，剩下的時間其他畫面平分。
    const rest = shots.slice(index);
    const free = target - now - rest.reduce((sum, one) => sum + (fixed(one) ? lengthOf(one) : 0), 0);
    const waiting = rest.filter((one) => !fixed(one)).length;
    const { low, high } = firm ? { low: shot.from, high: shot.to } : roomOf(shot);
    const most = firm ? high - low : Math.min(high - low, MOST * length, free);
    const least = firm ? most : Math.min(SHORTEST, clip.duration);
    if (most < least - 1e-6) continue;
    const wanted = Math.min(most, Math.max(least, free / waiting));
    // 最後一個畫面後面沒有要換的畫面，不用對拍子。
    const beat = waiting > 1 && !firm ? closest(beats, now + wanted, now + least, now + most) : null;
    let duration = Math.max(1 / fps, alignTime(firm ? most : beat === null ? wanted : beat - now, fps));
    let from = still && !phrases.length ? 0 : Math.max(low, Math.min(high - duration, (shot.from + shot.to - duration) / 2));
    // 接著同一段的上一個畫面、中間只差一點點：直接連著放。
    const end = before?.clipId === shot.clipId ? before.to : -Infinity;
    const gap = from - end;
    if (gap >= 0 && gap < JOIN && !phrases.some((phrase) => phrase.to > end + 1e-6 && phrase.from < from - 1e-6)) {
      from = end;
      if (firm) duration = alignTime(duration + gap, fps);
    }
    from = Math.min(clip.duration - duration, alignTime(from, fps));
    before = { clipId: shot.clipId, from, to: from + duration };
    placed.set(shot, before);
    now = alignTime(now + duration, fps);
  }
  return shots.flatMap((shot) => placed.get(shot) ?? []);
}

/** 最靠近 time、又在 [low, high] 裡的那一個。 */
function closest(times: readonly number[], time: number, low: number, high: number): number | null {
  let best: number | null = null;
  for (const one of times) if (one >= low - 1e-6 && one <= high + 1e-6 && (best === null || Math.abs(one - time) < Math.abs(best - time))) best = one;
  return best;
}

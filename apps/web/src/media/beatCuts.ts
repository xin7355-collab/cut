import { alignTime, NARRATION_ROLE, SOUND_EFFECT_ROLE, timelineOffsetAt, type ProjectView } from "@cut/project-adapter";
import type { EditCommand } from "@cut/editor-core";
import type { SongBeats } from "./beats";
import { cutBatch, type Cut } from "./cutShift";
import { soundRole, trackSounds, type AudioSegment } from "./plan";
import { cutCommands, cutsOf, cutTargets, defaultId, SKIP_TEXT, type TimeRange } from "./silence";

/**
 * 卡點：把主畫面的片段剪短一點，讓換畫面的那一刻落在音樂的拍子上（規則，Node 可測）。
 *
 * 音樂不動、只剪畫面，而且只剪「音樂正在放」的那些：片段變短，後面往前補，拍子在時間軸上的位置不變，
 * 所以可以從頭一段一段算下去。片段不會變長（影片沒有多的畫面可以補）。
 */

const EPSILON = 1e-6;

/** nudge：剪一點點，對到最近的拍子；數字：每幾拍換一段。 */
export type BeatMode = "nudge" | 1 | 2 | 4 | 8;

export interface BeatOptions {
  mode: BeatMode;
  /** 剪短時留哪裡。影片開頭常常是手機剛拿穩、結尾是要按停止，中間最好看。 */
  keep: "middle" | "start";
}

/** 可以拿來對拍子的一首音樂。自動接到片尾的，好幾段算一首。 */
export interface Song {
  clipId: string;
  assetId: string;
  /** 內建的配樂是哪一首（songs.ts）；使用者自己的歌是 null。 */
  bundled: string | null;
  name: string;
  segments: AudioSegment[];
}

/** 聲音軌上的音樂。旁白、音效不算；電腦版放的聲音不知道是不是音樂，也列出來讓使用者選。 */
export function songsIn(view: ProjectView): Song[] {
  const clips = new Map(view.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip] as const)));
  const songs = new Map<string, Song>();
  for (const segment of trackSounds(view)) {
    const asset = view.assetById.get(segment.assetId);
    if (!asset || asset.role === NARRATION_ROLE || asset.role === SOUND_EFFECT_ROLE) continue;
    const key = clips.get(segment.clipId)?.loop?.song ?? segment.clipId;
    const song = songs.get(key);
    if (song) song.segments.push(segment);
    else songs.set(key, { clipId: segment.clipId, assetId: segment.assetId, bundled: asset.bundled, name: asset.name, segments: [segment] });
  }
  return [...songs.values()];
}

/** 背景音樂。電腦版放的、不知道是不是音樂的聲音不算。 */
export const musicOf = (view: ProjectView): Song[] => songsIn(view).filter(({ assetId }) => soundRole(view.assetById.get(assetId)) === "music");

/** 用到這首歌的哪一段（素材的秒數）。 */
export function usedRange(song: Song): TimeRange {
  return {
    start: Math.min(...song.segments.map((segment) => segment.sourceStart)),
    end: Math.max(...song.segments.map((segment) => segment.sourceStart + (segment.timing?.source ?? segment.end - segment.start))),
  };
}

export interface TimelineBeat {
  /** 時間軸的第幾秒。 */
  time: number;
  /** 從小節開頭算起是第幾拍（0 = 小節的第一拍）。 */
  order: number;
}

/** 歌的拍子換算成時間軸的時間。從頭再放的音樂，換到下一段的時間點在兩段交疊的中間。 */
export function timelineBeats(song: Song, { beats, downbeat }: SongBeats): TimelineBeat[] {
  const result: TimelineBeat[] = [];
  song.segments.forEach((segment, index) => {
    const [before, after] = [song.segments[index - 1], song.segments[index + 1]];
    const from = before ? (segment.start + before.end) / 2 : segment.start;
    const to = after ? (after.start + segment.end) / 2 : segment.end;
    const length = segment.end - segment.start;
    const source = segment.timing?.source ?? length;
    beats.forEach((beat, number) => {
      const offset = beat - segment.sourceStart;
      if (offset < -EPSILON || offset > source + EPSILON) return;
      const time = segment.start + timelineOffsetAt(segment.timing ?? null, length, offset);
      if (time < from - EPSILON || time > to + EPSILON) return;
      const previous = result.at(-1);
      const next = beats[number + 1];
      // 接的地方前後兩段的拍子可能擠在一起：留先到的那個，不然會多算一拍。
      if (previous && next !== undefined && time - previous.time < ((next - beat) / 2) * (length / source)) return;
      result.push({ time, order: number - downbeat });
    });
  });
  return result;
}

export type BeatSkip = "narration" | "outside" | "short" | "blocked" | "transitions" | "overlap";

export const BEAT_SKIP_TEXT: Record<BeatSkip, string> = {
  narration: "你在上面錄了旁白，剪短的話旁白會對不上畫面",
  outside: "這首音樂沒有放到這裡",
  short: "太短了，再剪就看不清楚",
  blocked: SKIP_TEXT.blocked,
  transitions: SKIP_TEXT.transitions,
  overlap: SKIP_TEXT.overlap,
};

export interface BeatPlan {
  /** 會剪短幾段。 */
  count: number;
  /** 一共剪掉幾秒。 */
  removed: number;
  /** 時間軸上會被剪掉的範圍（剪之前的時間）。 */
  removedRanges: TimeRange[];
  /** 音樂正在放的時候，換畫面的地方有幾個；剪完之後幾個對準拍子。 */
  joints: number;
  aligned: number;
  skipped: Array<{ reason: BeatSkip; count: number }>;
  /** 會被剪到的字幕有幾句（有人講話的影片不適合卡點）。 */
  captions: number;
  command: EditCommand | null;
}

/** 剪完至少要留這麼長，而且至少是原本的幾成：只是要對拍子，不能把一段剪到看不出是什麼。 */
const MIN_SECONDS = 0.3;
const MIN_SHARE = 0.4;

export function planBeatCuts(view: ProjectView, song: Song, analysis: SongBeats, options: BeatOptions, newId: () => string = defaultId): BeatPlan {
  const { fps } = view;
  const beats = timelineBeats(song, analysis);
  const songStart = song.segments[0]!.start;
  const songEnd = Math.max(...song.segments.map((segment) => segment.end));
  const narration = trackSounds(view).filter((segment) => view.assetById.get(segment.assetId)?.role === NARRATION_ROLE);
  // 換畫面的時間要對齊影格，可能比拍子早半格：差不到一格都算在拍子上，不然做第二次會再往前剪一拍。
  const near = 1 / fps - EPSILON;
  const onBeat = (time: number) => beats.some((beat) => Math.abs(beat.time - time) < near);
  /** 每幾拍換一段時，可以換的時間點，和它們通常隔多久。 */
  const every = options.mode === "nudge" ? 1 : options.mode;
  const points = beats.filter((beat) => ((beat.order % every) + every) % every === 0).map((beat) => beat.time);
  const step = median(points.slice(1).map((time, index) => time - points[index]!));

  const cuts: Cut[] = [];
  const skipped = new Map<BeatSkip, number>();
  let shift = 0;
  let joints = 0;
  let aligned = 0;
  const targets = cutTargets(view);
  targets.forEach(({ clip, skip: blocked }, index) => {
    const start = clip.start - shift;
    const end = clip.end - shift;
    const last = index === targets.length - 1;
    /** 剪完在這裡換畫面；不用剪是 null。 */
    const finish = (time: number) => {
      const length = alignTime(time - start, fps);
      const removed = alignTime(clip.duration - length, fps);
      if (removed < 0.5 / fps) return;
      // 開始放音樂之前就在播的片段：剪開頭的話，後面的音樂會跟著往前移，拍子就全部跑掉了。
      const head = options.keep === "middle" && clip.start > songStart - EPSILON ? alignTime(removed / 2, fps) : 0;
      const keepRanges = [{ start: head, end: head + length }];
      cuts.push({ clip, removed: cutsOf(clip, keepRanges), commands: cutCommands(clip, keepRanges, newId) });
      shift += removed;
    };

    const ends = beats.filter((beat) => beat.time < end + near);
    const reason: BeatSkip | null = blocked ?? (narration.some((segment) => segment.start < clip.end - EPSILON && clip.start < segment.end - EPSILON) ? "narration"
      : end < songStart + EPSILON || start > songEnd - EPSILON || !ends.length || ends.at(-1)!.time < start ? "outside" : null);
    if (!reason) {
      const minimum = Math.max(MIN_SECONDS, clip.duration * MIN_SHARE);
      // 至少隔半個間隔：第一拍如果在 0.2 秒，第一段不會只剩 0.2 秒。
      const point = options.mode === "nudge" ? undefined : points.find((time) => time > start + Math.max(MIN_SECONDS, step / 2) - near);
      const nearest = ends.findLast((beat) => beat.time >= start + minimum)?.time;
      if (point !== undefined && point < end + near) finish(point);
      // 最後一段後面沒有要換的畫面，不用為了對拍子剪短。
      else if (!last && nearest !== undefined) finish(nearest);
      else if (!last && !onBeat(end)) count(skipped, "short");
    } else if (!last || options.mode !== "nudge") count(skipped, reason);

    const joint = clip.end - shift;
    if (!last && joint > songStart + EPSILON && joint < songEnd + near) {
      joints += 1;
      if (onBeat(joint)) aligned += 1;
    }
  });

  const removedRanges = cuts.flatMap((cut) => [...cut.removed]);
  const commands = cutBatch(view, cuts, { newId });
  const order: BeatSkip[] = ["narration", "short", "outside", "overlap", "transitions", "blocked"];
  return {
    count: cuts.length,
    removed: shift,
    removedRanges,
    joints,
    aligned,
    skipped: order.filter((reason) => skipped.has(reason)).map((reason) => ({ reason, count: skipped.get(reason)! })),
    captions: view.captions.filter((caption) => removedRanges.some((range) => Math.min(range.end, caption.end) - Math.max(range.start, caption.start) > 0.1)).length,
    command: commands.length ? { type: "batch", label: "卡點", commands } : null,
  };
}

function count<T>(counts: Map<T, number>, key: T): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function median(values: readonly number[]): number {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
}

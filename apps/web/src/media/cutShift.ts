import { alignTime, type ClipView, type GraphicView, type ProjectView, type TrackView } from "@cut/project-adapter";
import type { EditCommand } from "@cut/editor-core";
import { mainEnd, mainVideoTrack, soundRole } from "./plan";
import type { TimeRange } from "./silence";
import { hitOf } from "./sounds";

/**
 * 自動剪（剪空白、AI 剪輯導演、卡點）時，疊在同一段時間上的東西跟著內容走。
 *
 * smart_cut_clip 和 Editkin 一樣，同一段時間還有別的片段就不剪（剪完會對不上）；字卡則是留在原位。
 * 只照這樣做的話，加了一個「叮」、一段旁白，那一段就再也不能自動剪。所以同一批指令裡：
 * 先把疊在上面的片段移到影片後面 → 剪 → 照剪完的時間放回來，最後補上字卡的新時間。復原時一次全部回來。
 */

const EPSILON = 1e-6;

/** 剪一個主畫面片段。 */
export interface Cut {
  clip: ClipView;
  /** 時間軸上被剪掉的範圍（剪之前的時間）。 */
  removed: readonly TimeRange[];
  commands: readonly EditCommand[];
}

/** 剪之前的時間換成剪之後的時間。 */
interface Clock {
  /** 剪掉的範圍（剪之前的時間），合併過、照時間排。 */
  removed: readonly TimeRange[];
  /** 主畫面剪之前、剪之後到第幾秒為止。 */
  before: number;
  after: number;
  /** 這個時間之前一共剪掉幾秒；落在剪掉的範圍裡就是剪接點。 */
  cutBefore: (time: number) => number;
}

/** 剪掉的範圍合併、照時間排：重疊的不能算兩次。 */
function merged(ranges: readonly TimeRange[]): TimeRange[] {
  const result: TimeRange[] = [];
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = result.at(-1);
    if (last && range.start <= last.end + EPSILON) last.end = Math.max(last.end, range.end);
    else result.push({ ...range });
  }
  return result;
}

function clockOf(view: ProjectView, removed: readonly TimeRange[]): Clock {
  const ranges = merged(removed);
  const cutBefore = (time: number) => ranges.reduce((sum, range) => sum + Math.max(0, Math.min(range.end, time) - range.start), 0);
  const before = mainEnd(view);
  return { removed: ranges, before, after: before - cutBefore(before), cutBefore };
}

/**
 * 剪的時候可以讓開的片段：整支都顯示的圖片、自動接到片尾的音樂（剪輯核心自己會對齊），
 * 和手機移得動、剪得短的。鎖定的軌道、電腦版做了動畫的不行。
 */
export function stepsAside(clip: ClipView): boolean {
  return clip.whole || clip.loop !== null || (clip.analysis.canMove && clip.analysis.canRetime);
}

export interface CutBatchOptions {
  /**
   * 聲音軌上講話的聲音（旁白）：預設整段留著、往前移（剪的是沒人講話的地方）。
   * 照字幕剪時要一起剪：字幕可能就是旁白的，只剪畫面的話，那一句還是聽得到。
   */
  cutVoices?: boolean;
  /** 旁白剪開後新片段的 id（測試時給固定的）。 */
  newId?: () => string;
}

/** 一次自動剪的整批指令。 */
export function cutBatch(view: ProjectView, cuts: readonly Cut[], { cutVoices = false, newId = () => globalThis.crypto.randomUUID() }: CutBatchOptions = {}): EditCommand[] {
  if (!cuts.length) return [];
  const removed = cuts.flatMap((cut) => cut.removed);
  const clock = clockOf(view, removed);
  const main = mainVideoTrack(view);
  const tracks = view.tracks.filter((track) => track !== main).map((track) => followers(view, track, cuts, clock, cutVoices ? newId : null));
  return [
    ...tracks.flatMap((track) => track.aside),
    ...cuts.flatMap((cut) => cut.commands),
    ...tracks.flatMap((track) => track.back),
    ...graphicShiftCommands(view, removed),
  ];
}

/** 片段的一部分：沒有剪開的就是整段。時間是剪之前的時間軸。 */
interface Piece {
  id: string;
  clip: ClipView;
  start: number;
  end: number;
}

interface Spot {
  piece: Piece;
  start: number;
  duration: number;
  /** 不能剪短：旁白（話會講不完）、疊在上面的畫面（要看得完）。音效、音樂的尾巴切掉沒關係。 */
  firm: boolean;
}

/**
 * 把片段裡被剪掉的範圍拿掉。away：片段這時候停在原本的時間往後多久的地方。
 * 每一刀只切開、把右邊那段的開頭修掉：剩下的都還在，之後再各自移到新的時間。
 */
function carve(clip: ClipView, removed: readonly TimeRange[], away: number, fps: number, newId: () => string): { pieces: Piece[]; commands: EditCommand[] } {
  const pieces: Piece[] = [{ id: clip.id, clip, start: clip.start, end: clip.end }];
  const commands: EditCommand[] = [];
  const half = 0.5 / fps;
  /** 最後那一段現在停在哪裡。 */
  let parked = alignTime(clip.start + away, fps);
  for (const range of removed) {
    const last = pieces.at(-1)!;
    const from = alignTime(Math.max(range.start, last.start), fps);
    const to = alignTime(Math.min(range.end, last.end), fps);
    if (to - from < half) continue;
    const [head, tail] = [from - last.start > half, last.end - to > half];
    if (!head && !tail) {
      pieces.pop();
      break;
    }
    if (!tail) {
      commands.push({ type: "trim_clip_end", clipId: last.id, seconds: last.end - from });
      last.end = from;
      break;
    }
    if (!head) {
      commands.push({ type: "trim_clip_start", clipId: last.id, seconds: to - last.start });
      last.start = to;
      continue;
    }
    const id = `clip-${newId()}`;
    parked = alignTime(parked + from - last.start, fps);
    commands.push({ type: "split_clip", clipId: last.id, at: parked, newClipId: id }, { type: "trim_clip_start", clipId: id, seconds: to - from });
    pieces.push({ id, clip, start: to, end: last.end });
    last.end = from;
  }
  return { pieces, commands };
}

/** 一條軌道上的片段：先移開的指令、剪完放回來的指令。newId 有給的話，講話的聲音跟著一起剪。 */
function followers(view: ProjectView, track: TrackView, cuts: readonly Cut[], clock: Clock, newId: (() => string) | null): { aside: EditCommand[]; back: EditCommand[] } {
  const clips = track.clips.filter((clip) => !clip.whole && clip.loop === null).sort((a, b) => a.start - b.start);
  const covered = new Set(clips.filter((clip) => cuts.some((cut) => clip.start < cut.clip.end - EPSILON && cut.clip.start < clip.end - EPSILON)));
  // 沒有和剪的片段重疊的，剪輯核心會整批往前補，不用管。
  if (!covered.size) return { aside: [], back: [] };
  const { fps } = view;
  const frame = 1 / fps;
  // 停到所有東西的後面：彼此的間隔不變，不會互相壓到；剪的時候跟著往前補多少都沒關係，之後會直接指定新的時間。
  const away = view.duration + 1;
  const spots: Spot[] = [];
  const gone: ClipView[] = [];
  const carving: EditCommand[] = [];
  for (const clip of clips) {
    const asset = view.assetById.get(clip.assetId);
    const voice = track.kind === "audio" && soundRole(asset) === "voice";
    const firm = track.kind === "video" || voice;
    const { pieces, commands } = voice && newId && covered.has(clip) ? carve(clip, clock.removed, away, fps, newId) : { pieces: [{ id: clip.id, clip, start: clip.start, end: clip.end }], commands: [] };
    carving.push(...commands);
    if (!pieces.length) gone.push(clip);
    // 原本就比影片長的，是使用者自己放的，不幫他縮。
    const inside = clip.end <= clock.before + EPSILON;
    for (const piece of pieces) {
      const length = piece.end - piece.start;
      // 音效對齊的是它打在點上的那一刻（「咻」的最大聲、鼓聲），不是檔案的開頭。
      const point = piece.start + hitOf(asset, clip);
      let start = piece.start - clock.cutBefore(point);
      if (inside && firm) start = Math.min(start, clock.after - length);
      start = alignTime(Math.max(0, start), fps);
      for (let last = spots.at(-1); last && last.start + last.duration > start + EPSILON; last = spots.at(-1)) {
        if (last.firm) {
          start = alignTime(last.start + last.duration, fps);
          break;
        }
        last.duration = alignTime(start - last.start, fps);
        if (last.duration > frame - EPSILON) break;
        gone.push(spots.pop()!.piece.clip);
      }
      const duration = inside ? Math.min(length, alignTime(clock.after - start, fps)) : length;
      if (duration > frame - EPSILON) spots.push({ piece, start, duration, firm });
      else gone.push(clip);
    }
  }
  return {
    // 旁白要在主畫面還沒剪的時候切：主畫面一剪，停在後面的東西會一起往前補，位置就不是這裡算的了。
    aside: [...[...covered].map((clip): EditCommand => ({ type: "move_clip", clipId: clip.id, timelineStart: alignTime(clip.start + away, fps) })), ...carving],
    back: [
      ...gone.map((clip): EditCommand => ({ type: "delete_clip", clipId: clip.id })),
      ...spots.flatMap(({ piece, start, duration }): EditCommand[] => {
        const extra = piece.end - piece.start - duration;
        const moved = covered.has(piece.clip) || Math.abs(start - (piece.start - clock.cutBefore(piece.start))) > EPSILON;
        return [
          ...(extra > EPSILON ? [{ type: "trim_clip_end", clipId: piece.id, seconds: extra } as const] : []),
          ...(moved ? [{ type: "move_clip", clipId: piece.id, timelineStart: start } as const] : []),
        ];
      }),
    ],
  };
}

/**
 * removed：剪之前的時間軸上被剪掉的範圍。長度不變（要看得完）；原本那一刻被剪掉的，從剪接點開始出現。
 * 剪完會超出影片結尾的往前挪：片尾的「謝謝觀看」還是在片尾，不會變成只有字的黑畫面。
 */
export function graphicShiftCommands(view: ProjectView, removed: readonly TimeRange[]): EditCommand[] {
  if (!removed.length) return [];
  const { before, after, cutBefore } = clockOf(view, removed);
  return view.graphics.filter((graphic) => !graphic.whole).flatMap((graphic): EditCommand[] => {
    const earlier = cutBefore(graphic.start);
    // 剪的地方都在它後面、剪完也還放得下：完全不碰。電腦版的時間不一定剛好在格線上，不要順手幫它對齊。
    if (earlier < EPSILON && (graphic.end <= after + EPSILON || graphic.end > before + EPSILON)) return [];
    const { start, duration } = shifted(graphic, graphic.start - earlier, before, after, view.fps);
    // 電腦版的動畫字卡只准改時間（editor-core），長度留著。
    const patch = { timelineStart: start, ...(graphic.supported && Math.abs(duration - graphic.duration) > EPSILON ? { duration } : {}) };
    return Math.abs(start - graphic.start) > EPSILON || "duration" in patch ? [{ type: "update_motion_graphic", graphicId: graphic.id, patch }] : [];
  });
}

function shifted(graphic: GraphicView, moved: number, before: number, after: number, fps: number): { start: number; duration: number } {
  // 原本就比影片長的，是使用者自己放的，不幫他縮。
  if (graphic.end > before + EPSILON) return { start: alignTime(Math.max(0, moved), fps), duration: graphic.duration };
  const duration = Math.min(graphic.duration, after);
  return { start: alignTime(Math.max(0, Math.min(moved, after - duration)), fps), duration };
}

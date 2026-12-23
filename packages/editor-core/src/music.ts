import {
  alignTime, asObjects, BACKGROUND_MUSIC_ROLE, isFiniteNumber, isObject, loopOf, timingOf, usableFrames, withOwn, type JsonObject, type JsonValue,
} from "@cut/project-adapter";
import { EditError } from "./commands";
import { clipIdExists, endOf, EPSILON, mainEnd, num, replaceTrackClips, sortByStart, startOf } from "./support";

/**
 * 自動接到片尾的背景音樂（片段的 cut.loop，掌鏡自己的）。
 *
 * 音樂比影片短就從頭再放一次，一路接到主畫面結束；接的地方重疊一小段，兩段各在自己那一條軌道上。
 * 每一段都是一般的片段，排法和 Editkin 0.15 自動配樂一樣（兩條軌輪流、重疊 min(1.2 秒, 歌長 ÷ 5)）：
 * 背景音樂輸出時頭尾本來就會淡入淡出，重疊的地方聽起來就是交叉淡化，電腦版放出來也一樣。
 *
 * 每個動作做完就重新鋪一次（settleLoops）：影片剪短、加長、換順序，音樂都剛好到片尾。
 * 沒有這個的話，每次改影片都要自己把音樂拉長或剪短，忘了就是最後一段沒有音樂，或是黑畫面配音樂。
 */

const LANE = "audio-music-b";
const CROSSFADE_SECONDS = 1.2;
/** 音樂放完離片尾只剩這麼短：讓它自然結束，不要只為了一兩秒又從前奏開始。很短的歌照比例縮小。 */
const MAX_TAIL_SECONDS = 2;
/** 比這短的聲音不適合重複放（音效、提示音），段數也會多到手機跑不動。 */
export const MIN_LOOP_SECONDS = 3;

export interface LoopPiece {
  /** 從音樂開始的地方算起，第幾格。 */
  at: number;
  frames: number;
}

/** 長 song 格的音樂要鋪滿 span 格，切成哪幾段（都是整數格）。 */
export function loopPieces(span: number, song: number, fps: number): LoopPiece[] {
  if (span < 1 || song < 1) return [];
  const tail = Math.min(Math.round(MAX_TAIL_SECONDS * fps), Math.floor(song / 10));
  const step = Math.max(1, song - Math.min(Math.round(CROSSFADE_SECONDS * fps), Math.floor(song / 5)));
  const pieces: LoopPiece[] = [];
  for (let at = 0; ; at += step) {
    const frames = Math.min(song, span - at);
    pieces.push({ at, frames });
    if (at + frames >= span - tail) return pieces;
  }
}

interface Member {
  trackIndex: number;
  clip: JsonObject;
}

function allClips(doc: JsonObject): Member[] {
  return asObjects(doc.tracks).flatMap((track, trackIndex) => asObjects(track.clips).map((clip) => ({ trackIndex, clip })));
}

/** 每一首自動接的音樂 → 它的每一段（第 1 段在前面）。 */
function songsOf(members: readonly Member[]): Map<string, Member[]> {
  const songs = new Map<string, Member[]>();
  for (const member of members) {
    const loop = loopOf(member.clip);
    if (loop) songs.set(loop.song, [...(songs.get(loop.song) ?? []), member]);
  }
  for (const parts of songs.values()) parts.sort((a, b) => loopOf(a.clip)!.part - loopOf(b.clip)!.part || startOf(a.clip) - startOf(b.clip));
  return songs;
}

/** 和這一段同一首的每一段（含自己）；沒開自動接的回傳空的。 */
function matesOf(doc: JsonObject, clipId: string): Member[] {
  return [...songsOf(allClips(doc)).values()].find((parts) => parts.some((member) => member.clip.id === clipId)) ?? [];
}

function mapMates(doc: JsonObject, mates: readonly Member[], change: (clip: JsonObject) => JsonObject | null): JsonObject {
  const inside = new Set(mates.map((mate) => mate.clip));
  let next = doc;
  for (const index of new Set(mates.map((mate) => mate.trackIndex))) {
    const clips = asObjects(asObjects(doc.tracks)[index]!.clips).flatMap((clip) => {
      if (!inside.has(clip)) return [clip];
      const changed = change(clip);
      return changed ? [changed] : [];
    });
    next = replaceTrackClips(next, index, sortByStart(clips));
  }
  return next;
}

function requireUnlocked(doc: JsonObject, mates: readonly Member[]): void {
  if (mates.some((mate) => asObjects(doc.tracks)[mate.trackIndex]!.locked === true)) {
    throw new EditError("軌道已鎖定（在 Editkin 解鎖後才能改）。", "BLOCKED", "locked-track");
  }
}

/** 整首一起改：音量、刪除、從哪裡開始放。不是自動接的音樂回傳 null，呼叫的一方照一般片段處理。 */
export function editLoop(doc: JsonObject, clipId: string, change: "delete" | { volume: number } | { moveTo: number } | { skip: number }): JsonObject | null {
  const mates = matesOf(doc, clipId);
  if (!mates.length) return null;
  requireUnlocked(doc, mates);
  if (change === "delete") return mapMates(doc, mates, () => null);
  if ("volume" in change) return mapMates(doc, mates, (clip) => ({ ...clip, volume: change.volume }));
  const fps = num(doc.fps);
  const first = mates[0]!.clip;
  if ("moveTo" in change) {
    const moved = mates.find((mate) => mate.clip.id === clipId)!.clip;
    const delta = alignTime(change.moveTo, fps) - startOf(moved);
    if (!Number.isFinite(delta) || startOf(first) + delta < -EPSILON) throw new EditError("片段不能移到 0 秒以前", "OUT_OF_RANGE");
    return mapMates(doc, mates, (clip) => ({ ...clip, timelineStart: Math.max(0, alignTime(startOf(clip) + delta, fps)) }));
  }
  const skip = alignTime(change.skip, fps);
  const left = songSeconds(doc, first) - skip;
  if (!(skip > 0) || left < MIN_LOOP_SECONDS) throw new EditError(`剩下的音樂太短了：至少要留 ${MIN_LOOP_SECONDS} 秒。`, "OUT_OF_RANGE");
  return mapMates(doc, mates, (clip) => ({ ...clip, sourceStart: alignTime(num(clip.sourceStart) + skip, fps) }));
}

/** 從這個片段的起點算起，這首歌還有幾秒。 */
function songSeconds(doc: JsonObject, clip: JsonObject): number {
  const asset = asObjects(doc.assets).find((item) => item.id === clip.assetId);
  return isFiniteNumber(asset?.duration) ? asset.duration - num(clip.sourceStart) : 0;
}

/** 使用者自己切開、剪短：從這個動作起每一段都是一般的片段，不再自動接。 */
export function releaseLoop(doc: JsonObject, clipId: string): JsonObject {
  const mates = matesOf(doc, clipId);
  return mates.length ? mapMates(doc, mates, (clip) => withOwn(clip, { loop: null })) : doc;
}

/** 開：這一段當作第一段，其他的由 settleLoops 補上。關：只留第一段（播完就停）。 */
export function setLoop(doc: JsonObject, trackIndex: number, clip: JsonObject, key: string | null): JsonObject {
  if (key === null) {
    const mates = matesOf(doc, clip.id as string);
    const first = mates[0]?.clip;
    return mapMates(doc, mates, (item) => (item === first ? withOwn(item, { loop: null }) : null));
  }
  const track = asObjects(doc.tracks)[trackIndex]!;
  const asset = asObjects(doc.assets).find((item) => item.id === clip.assetId);
  if (track.kind !== "audio" || asset?.role !== BACKGROUND_MUSIC_ROLE) throw new EditError("只有背景音樂可以自動接到片尾。", "BLOCKED", "not-music");
  if (timingOf(clip)) throw new EditError("變速過的音樂不能自動接到片尾：先把速度改回 1 倍。", "BLOCKED", "timed");
  if (songSeconds(doc, clip) < MIN_LOOP_SECONDS) throw new EditError(`這個聲音不到 ${MIN_LOOP_SECONDS} 秒，太短了，不適合一直重複放。`, "OUT_OF_RANGE");
  const clips = asObjects(track.clips).map((item) => (item === clip ? withOwn(item, { loop: { song: key, part: 1 } }) : item));
  return replaceTrackClips(doc, trackIndex, clips);
}

/** 片段裡的物件各複製一份：每一段是獨立的片段，和分割出來的一樣。 */
function copyOf(clip: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(clip).map(([key, value]) => [key, isObject(value) ? { ...value } : Array.isArray(value) ? [...value] : value]));
}

function unusedId(doc: JsonObject, taken: ReadonlySet<string>, base: string, from: number): string {
  for (let number = from; ; number += 1) {
    const id = `${base}-${number}`;
    if (!taken.has(id) && !clipIdExists(doc, id)) return id;
  }
}

/** 第二條軌道：原本就用著的、或之前加的那條；放得下才用，不然加一條新的。 */
function secondLane(doc: JsonObject, firstTrack: number, mates: readonly Member[], pieces: readonly { start: number; end: number }[]): { doc: JsonObject; index: number } {
  const tracks = asObjects(doc.tracks);
  const own = new Set(mates.map((mate) => mate.clip));
  const current = mates.find((mate) => mate.trackIndex !== firstTrack)?.trackIndex;
  const fits = (track: JsonObject, index: number) => index !== firstTrack && track.kind === "audio" && track.locked !== true
    && (index === current || (typeof track.id === "string" && track.id.startsWith(LANE)))
    && !asObjects(track.clips).some((clip) => !own.has(clip) && pieces.some((piece) => startOf(clip) < piece.end - EPSILON && piece.start < endOf(clip) - EPSILON));
  const index = tracks.findIndex(fits);
  if (index >= 0) return { doc, index };
  let id = LANE;
  for (let number = 2; tracks.some((track) => track.id === id); number += 1) id = `${LANE}-${number}`;
  // 靜音跟第一條一樣：在電腦上把音樂關掉的專案，不會因為接到第二段又響起來。
  const track: JsonObject = { id, name: "配樂 B", kind: "audio", locked: false, muted: tracks[firstTrack]!.muted === true, clips: [] };
  return { doc: { ...doc, tracks: [...(doc.tracks as JsonValue[]), track] }, index: tracks.length };
}

/**
 * 每個動作做完，把自動接的音樂重新鋪到主畫面結尾；後面有另一首音樂時鋪到那一首開始的地方。
 * 已經剛好的不動（沒用到這個功能的檔案，一個位元組都不會變）。
 */
export function settleLoops(doc: JsonObject): JsonObject {
  if (!isFiniteNumber(doc.fps) || doc.fps <= 0) return doc;
  const { fps } = doc;
  // 照時間先後鋪：前一首先讓出位置，後一首才不會被它還沒縮短的那幾段擋到。
  const songs = [...songsOf(allClips(doc))].sort(([, a], [, b]) => startOf(a[0]!.clip) - startOf(b[0]!.clip)).map(([song]) => song);
  if (!songs.length) return doc;
  const end = Math.round(mainEnd(doc) * fps);
  if (end < 1) return doc;
  return songs.reduce((current, song) => settleSong(current, song, end, fps), doc);
}

function settleSong(doc: JsonObject, song: string, end: number, fps: number): JsonObject {
  const frame = (seconds: number) => Math.round(seconds * fps);
  const members = allClips(doc);
  const songs = songsOf(members);
  const mates = songs.get(song)!;
  const first = mates[0]!;
  const tracks = asObjects(doc.tracks);
  if (mates.some((mate) => tracks[mate.trackIndex]!.locked === true || !isFiniteNumber(mate.clip.sourceStart))) return doc;
  const start = frame(startOf(first.clip));

  const music = new Set(asObjects(doc.assets).filter((asset) => asset.role === BACKGROUND_MUSIC_ROLE).map((asset) => asset.id));
  // 別首自動接的音樂只看它從哪裡開始：後面幾段是照它自己的規則鋪的，這時候可能還沒重新鋪好。
  const others = members.filter((member) => {
    const other = loopOf(member.clip)?.song;
    if (other !== undefined) return other !== song && songs.get(other)![0] === member;
    return tracks[member.trackIndex]!.kind === "audio" && (member.trackIndex === first.trackIndex || music.has(member.clip.assetId!));
  });
  // 這一首配的畫面整段刪掉後，下一首會往前補到同一個開頭：讓給下一首。
  const replaced = others.some((member) => frame(startOf(member.clip)) === start && members.indexOf(member) > members.indexOf(first)
    && (loopOf(member.clip) !== null || member.trackIndex === first.trackIndex));
  if (replaced) return mapMates(doc, mates, () => null);
  const span = Math.min(end, ...others.map(({ clip }) => frame(startOf(clip))).filter((value) => value > start)) - start;
  // 影片剪到比音樂開始的地方還短：先留著（輸出頁會提醒後面是黑畫面），影片再加長時照樣接得上。
  if (span < 1) return doc;

  const wanted = loopPieces(span, usableFrames(songSeconds(doc, first.clip), fps), fps).map((piece) => ({
    start: (start + piece.at) / fps, end: (start + piece.at + piece.frames) / fps, duration: piece.frames / fps,
  }));
  if (!wanted.length) return doc;
  const lane = wanted.length > 1 ? secondLane(doc, first.trackIndex, mates, wanted.filter((_, index) => index % 2 === 1)) : { doc, index: first.trackIndex };
  const source = first.clip.sourceStart!;
  const settled = mates.length === wanted.length && mates.every(({ clip, trackIndex }, index) => {
    const piece = wanted[index]!;
    return trackIndex === (index % 2 ? lane.index : first.trackIndex) && clip.sourceStart === source && loopOf(clip)!.part === index + 1
      && Math.abs(startOf(clip) - piece.start) < EPSILON && Math.abs(num(clip.duration) - piece.duration) < EPSILON;
  });
  if (settled) return doc;

  const taken = new Set<string>();
  const laid = wanted.map((piece, index) => {
    const existing = mates[index]?.clip;
    const id = existing ? (existing.id as string) : unusedId(doc, taken, String(first.clip.id), index + 1);
    taken.add(id);
    const trackIndex = index % 2 ? lane.index : first.trackIndex;
    const trackId = asObjects(lane.doc.tracks)[trackIndex]!.id!;
    const clip = withOwn(existing ?? copyOf(first.clip), { loop: { song, part: index + 1 } });
    return { trackIndex, clip: { ...clip, id, trackId, timelineStart: piece.start, sourceStart: source, duration: piece.duration } };
  });
  const old = new Set(mates.map((mate) => mate.clip));
  let next = lane.doc;
  for (const index of new Set([...mates, ...laid].map((item) => item.trackIndex))) {
    const kept = asObjects(asObjects(next.tracks)[index]!.clips).filter((clip) => !old.has(clip));
    next = replaceTrackClips(next, index, sortByStart([...kept, ...laid.filter((item) => item.trackIndex === index).map((item) => item.clip)]));
  }
  return next;
}

/** 在最前面插入影片時，從頭放的音樂還是從頭放（後面的由 settleLoops 重新鋪），不會跟著往後移、讓開頭沒有音樂。 */
export function pinnedToStart(clip: JsonObject): boolean {
  return loopOf(clip) !== null && startOf(clip) < EPSILON;
}

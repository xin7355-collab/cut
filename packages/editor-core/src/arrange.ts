import { alignTime, analyzeClip, asObjects, isFiniteNumber, isObject, isWhole, loopOf, type ClipAnalysis, type JsonObject, type JsonValue } from "@cut/project-adapter";
import { EditError } from "./commands";
import { pinnedToStart } from "./music";
import {
  clean, clipIdExists, endOf, EPSILON, fpsOf, hasUnknownTimedContainers, locate, MAIN_TRACK, mapIfChanged, num, replaceTrackClips, requireAllowed, requireTimeline,
  sortByStart, sortCaptions, startOf, withoutKeys,
} from "./support";

/** 換順序、空出位置、複製：Editkin 沒有對應的指令，是掌鏡自己加的（結果是一般的片段，存出去電腦版照樣能用）。 */

/** 其他軌道的東西至少有這麼多疊在同一段上，換順序時才跟著那段走；橫跨好幾段的（背景音樂、整支的浮水印）留在原位。 */
const BELONGS_SHARE = 0.5;

/** 主畫面軌；鎖定、有看不懂的時間內容時不給動（字幕、特效會錯位）。 */
function mainTrack(doc: JsonObject): { index: number; clips: JsonObject[] } {
  requireTimeline(doc);
  const tracks = asObjects(doc.tracks);
  const index = tracks.findIndex((track) => track.id === MAIN_TRACK);
  const track = tracks[index];
  if (!track) throw new EditError("這份專案沒有主畫面軌", "NOT_FOUND");
  if (track.locked === true) throw new EditError("軌道已鎖定（在 Editkin 解鎖後才能改）。", "BLOCKED", "locked-track");
  if (hasUnknownTimedContainers(doc)) {
    throw new EditError("這份新版專案有手機不認識的時間元素（例如第二條字幕軌），移動片段可能讓它們錯位。請在電腦上做。", "UNKNOWN_TIMED_CONTENT");
  }
  return { index, clips: sortByStart(asObjects(track.clips)) };
}

function analysisOf(doc: JsonObject, trackIndex: number, clip: JsonObject): ClipAnalysis {
  return analyzeClip(doc, trackIndex, asObjects(asObjects(doc.tracks)[trackIndex]!.clips).indexOf(clip));
}

/** 片段的轉場換成別的（null = 沒有）；濾鏡、特效樣式不動。 */
function withTransitions(clip: JsonObject, transitionIn: JsonValue | undefined, transitionOut: JsonValue | undefined): JsonObject {
  const creative = isObject(clip.creative) ? clip.creative : undefined;
  if (!creative && transitionIn === undefined && transitionOut === undefined) return clip;
  const rest = withoutKeys(creative ?? { effectPresetIds: [] }, ["transitionIn", "transitionOut"]);
  return { ...clip, creative: clean({ ...rest, transitionIn, transitionOut }) };
}

const transitionOf = (clip: JsonObject, key: "transitionIn" | "transitionOut"): JsonValue | undefined => (isObject(clip.creative) ? clip.creative[key] : undefined);

interface Move {
  from: number;
  to: number;
  delta: number;
}

/** 一段時間（字幕、字卡、其他軌的片段）屬於哪個主畫面片段：疊最多、而且疊到一半以上的那個；沒有就不跟著走。 */
function ownerOf(moves: readonly Move[], start: number, end: number): Move | null {
  let best: Move | null = null;
  let most = 0;
  for (const move of moves) {
    const overlap = Math.min(end, move.to) - Math.max(start, move.from);
    if (overlap > most + EPSILON) {
      most = overlap;
      best = move;
    }
  }
  return best && most >= (end - start) * BELONGS_SHARE - EPSILON ? best : null;
}

/**
 * 主畫面片段換順序：order 是全部片段的新順序。
 * - 片段之間的空隙、接點的轉場留在原本的位置（第 1 個接點還是同一種轉場），總長度不變；
 * - 字幕、字卡、其他軌道（音效、疊加畫面）跟著它們所在的那一段走；背景音樂、橫跨好幾段的東西留在原位；
 * - 其他軌道搬完會撞在一起時，那一軌整軌不動（寧可留在原位，也不要弄丟或疊在一起）。
 */
export function reorderClips(doc: JsonObject, order: readonly string[]): JsonObject {
  const { index, clips } = mainTrack(doc);
  const byId = new Map(clips.map((clip) => [clip.id as string, clip]));
  if (order.length !== clips.length || new Set(order).size !== order.length || order.some((id) => !byId.has(id))) {
    throw new EditError("新的順序要剛好包含主畫面軌的每一段", "BAD_DATA");
  }
  const fps = fpsOf(doc);
  const moved = order.filter((id, position) => clips[position]!.id !== id).map((id) => byId.get(id)!);
  if (!moved.length) throw new EditError("順序沒有改變", "NO_CHANGE");
  for (const clip of moved) {
    const analysis = analysisOf(doc, index, clip);
    requireAllowed(analysis, analysis.canMove);
  }

  const gaps = clips.map((clip, position) => (position + 1 < clips.length ? Math.max(0, startOf(clips[position + 1]!) - endOf(clip)) : 0));
  let cursor = startOf(clips[0]!);
  const moves: Move[] = [];
  const arranged = order.map((id, position) => {
    const clip = byId.get(id)!;
    const slot = clips[position]!;
    const start = position === 0 ? cursor : alignTime(cursor, fps);
    moves.push({ from: startOf(clip), to: endOf(clip), delta: start - startOf(clip) });
    cursor = start + num(clip.duration) + gaps[position]!;
    const placed = start === startOf(clip) ? clip : { ...clip, timelineStart: start };
    return slot === clip ? placed : withTransitions(placed, transitionOf(slot, "transitionIn"), transitionOf(slot, "transitionOut"));
  });

  const shift = (item: JsonObject, startKey: string): JsonObject => {
    const start = item[startKey];
    const duration = isFiniteNumber(item.duration) ? item.duration : 0;
    if (!isFiniteNumber(start)) return item;
    const owner = ownerOf(moves, start, start + Math.max(duration, EPSILON));
    return owner && owner.delta !== 0 ? { ...item, [startKey]: Math.max(0, start + owner.delta) } : item;
  };
  const background = new Set(asObjects(doc.assets).filter((asset) => asset.role === "background-music").map((asset) => asset.id));
  const tracks = asObjects(doc.tracks).map((item, position) => {
    if (position === index) return { ...item, clips: arranged };
    if (item.locked === true || item.kind === "caption") return item;
    const original = asObjects(item.clips);
    const shifted = original.map((clip) => {
      if (background.has(clip.assetId!)) return clip;
      const next = shift(clip, "timelineStart");
      return next === clip ? clip : { ...next, timelineStart: alignTime(num(next.timelineStart), fps) };
    });
    if (shifted.every((clip, place) => clip === original[place])) return item;
    const ordered = sortByStart(shifted);
    const collides = ordered.some((clip, place) => place > 0 && endOf(ordered[place - 1]!) > startOf(clip) + EPSILON);
    return collides ? item : { ...item, clips: ordered };
  });

  const next: JsonObject = { ...doc, tracks };
  if (Array.isArray(doc.captions)) {
    const original = asObjects(doc.captions);
    const captions = mapIfChanged(original, (caption) => {
      const start = num(caption.start);
      const end = start + num(caption.duration);
      const owner = ownerOf(moves, start, end);
      if (!owner || owner.delta === 0) return caption;
      // 跨到隔壁那段的一點點：隔壁已經換人了，字幕只留在自己這一段裡。
      const from = Math.max(start, owner.from) + owner.delta;
      const to = Math.min(end, owner.to) + owner.delta;
      return { ...caption, start: from, duration: to - from };
    });
    if (captions !== original) next.captions = sortCaptions(captions);
  }
  if (Array.isArray(doc.motionGraphics)) next.motionGraphics = mapIfChanged(asObjects(doc.motionGraphics), (graphic) => shift(graphic, "timelineStart"));
  if (isObject(doc.director) && Array.isArray(doc.director.markers)) {
    next.director = { ...doc.director, markers: mapIfChanged(asObjects(doc.director.markers), (marker) => shift(marker, "time")) };
  }
  return next;
}

/**
 * 在主畫面的第 at 秒空出 seconds 秒，後面全部往後移（插入影片、照片、複製片段用）。at 要在兩段的接縫（或最前、最後）：
 * 落在片段中間要先分割。
 * - 跨過這個點的字幕留在比較多的那一邊，不會拉長蓋到插進來的畫面上；
 * - 跨過這個點的背景音樂、疊加畫面不動（繼續播），整個在後面的才往後移。
 */
export function insertGap(doc: JsonObject, at: number, seconds: number): JsonObject {
  const { index, clips } = mainTrack(doc);
  const fps = fpsOf(doc);
  const length = alignTime(seconds, fps);
  if (!isFiniteNumber(at) || at < 0 || !isFiniteNumber(length) || length < 1 / fps - EPSILON) throw new EditError("要空出的時間不合法", "OUT_OF_RANGE");
  const tolerance = 0.5 / fps;
  const cut = clips.find((clip) => startOf(clip) + tolerance < at && at < endOf(clip) - tolerance);
  if (cut) throw new EditError("要插入的位置在片段中間：先在那裡分割。", "NOT_ADJACENT");
  const after = clips.filter((clip) => startOf(clip) > at - tolerance);
  for (const clip of after) {
    const analysis = analysisOf(doc, index, clip);
    requireAllowed(analysis, analysis.canMove);
  }
  const later = (time: number) => time > at - tolerance;
  const shiftClip = (clip: JsonObject): JsonObject => (later(startOf(clip)) && !pinnedToStart(clip) ? { ...clip, timelineStart: alignTime(startOf(clip) + length, fps) } : clip);
  const tracks = asObjects(doc.tracks).map((item, position) => {
    // 鎖定的軌道不動（和波紋刪除一樣）：使用者鎖起來就是不想被改到。
    if (position !== index && (item.locked === true || item.kind === "caption")) return item;
    const original = asObjects(item.clips);
    const shifted = mapIfChanged(original, shiftClip);
    return shifted === original ? item : { ...item, clips: shifted };
  });
  const next: JsonObject = { ...doc, tracks };
  if (Array.isArray(doc.captions)) {
    next.captions = mapIfChanged(asObjects(doc.captions), (caption) => {
      const start = num(caption.start);
      const end = start + num(caption.duration);
      if (end <= at + tolerance) return caption;
      if (later(start)) return { ...caption, start: start + length };
      return at - start >= end - at ? { ...caption, duration: at - start } : { ...caption, start: at + length, duration: end - at };
    });
  }
  const move = (item: JsonObject, key: string): JsonObject => {
    const time = item[key];
    return isFiniteNumber(time) && later(time) ? { ...item, [key]: time + length } : item;
  };
  if (Array.isArray(doc.motionGraphics)) next.motionGraphics = mapIfChanged(asObjects(doc.motionGraphics), (graphic) => move(graphic, "timelineStart"));
  if (isObject(doc.director) && Array.isArray(doc.director.markers)) {
    next.director = { ...doc.director, markers: mapIfChanged(asObjects(doc.director.markers), (marker) => move(marker, "time")) };
  }
  return next;
}

/**
 * 複製一段，接在它後面。濾鏡、位置、變速都一樣；轉場留在最外面兩頭（中間是同一段接著播，不需要轉場）。
 * 主畫面軌：後面的東西往後移。其他軌道（音效、音樂）：後面剛好有空位才放得下，不推擠別的片段。
 */
export function duplicateClip(doc: JsonObject, clipId: string, newClipId: string): JsonObject {
  const { clip, track, trackIndex, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canRetime);
  if (!newClipId.trim() || clipIdExists(doc, newClipId)) throw new EditError("新片段 id 重複或已經存在");
  if (isWhole(clip)) throw new EditError("這張圖整支都顯示，後面沒有地方放複製的：先改成只顯示一段時間。", "BLOCKED", "whole");
  if (loopOf(clip) !== null) throw new EditError("這首音樂會自動接到片尾，不用複製。", "BLOCKED", "loop");
  const end = endOf(clip);
  const duration = num(clip.duration);
  const onMain = track.id === MAIN_TRACK;
  const room = onMain ? insertGap(doc, end, duration) : doc;
  const current = asObjects(asObjects(room.tracks)[trackIndex]!.clips);
  if (!onMain && current.some((other) => other !== clip && startOf(other) < end + duration - EPSILON && endOf(other) > end + EPSILON)) {
    throw new EditError("這段後面沒有足夠的空位放複製的片段：先把後面那段移開。", "OVERLAP");
  }
  const copy = withTransitions({ ...clip, id: newClipId, timelineStart: end }, undefined, transitionOf(clip, "transitionOut"));
  const first = withTransitions(clip, transitionOf(clip, "transitionIn"), undefined);
  return replaceTrackClips(room, trackIndex, sortByStart([...current.map((item) => (item.id === clipId ? first : item)), copy]));
}

/** Editkin 0.15 的 rename_project：去掉頭尾空白，不可空白。 */
export function renameProject(doc: JsonObject, name: string): JsonObject {
  requireTimeline(doc);
  const trimmed = name.trim();
  if (!trimmed) throw new EditError("專案名稱不可空白", "EMPTY_TEXT");
  return { ...doc, name: trimmed };
}

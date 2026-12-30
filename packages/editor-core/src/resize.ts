import {
  alignTime, asObjects, extendTiming, isFiniteNumber, isFrozen, loopOf, OWN_KEY, sliceTiming, speedAt, timingJson, timingOf, usableFrames, withOwn,
  type JsonObject,
} from "@cut/project-adapter";
import { EditError, type ClipEdge } from "./commands";
import { assetOf, MAX_STILL_SECONDS, replaceAndRipple, snapTime } from "./retime";
import { clean, endOf, EPSILON, locate, MAIN_TRACK, mainEnd, num, replaceTrackClips, requireAllowed, startOf, type Located } from "./support";

/**
 * 用手指拉片段的頭或尾（掌鏡自己的指令）：變短、變長都行，拉過頭還可以拉回來。
 * Editkin 的 trim_clip_start／trim_clip_end 只能變短，後面也不會往前補，會留下一段黑畫面。
 */

/** 最長可以拉到哪裡，是被什麼擋住：素材就這麼長、旁邊有別的片段、照片停留的上限。 */
export type ResizeLimit = "source" | "neighbour" | "still";

export interface ResizeRange {
  min: number;
  max: number;
  limit: ResizeLimit;
}

const LIMIT_MESSAGES: Record<ResizeLimit, string> = {
  source: "已經拉到底了：原本的影片（或聲音）就到這裡。",
  neighbour: "旁邊已經有別的東西：先移開它，或把它縮短。",
  still: `照片和定格最多停 ${MAX_STILL_SECONDS} 秒。`,
};

/** 從這一頭拉的話，片段最短、最長可以是幾秒（都是整數格）。不能拉的片段丟出原因。 */
export function resizeRange(doc: JsonObject, clipId: string, edge: ClipEdge): ResizeRange {
  return rangeOf(doc, resizable(doc, clipId), edge);
}

function resizable(doc: JsonObject, clipId: string): Located {
  const at = locate(doc, clipId);
  requireAllowed(at.analysis, at.analysis.canRetime);
  if (loopOf(at.clip) !== null) throw new EditError("這首音樂會自動接到片尾，不用自己拉：想提早停，先改成「播完就停」。", "BLOCKED", "loop");
  return at;
}

const isStill = (doc: JsonObject, clip: JsonObject) => assetOf(doc, clip)?.kind === "image" || isFrozen(timingOf(clip));

function rangeOf(doc: JsonObject, at: Located, edge: ClipEdge): ResizeRange {
  const { clip, fps, track } = at;
  const duration = num(clip.duration);
  const free: ResizeRange = isStill(doc, clip)
    ? { min: 1 / fps, max: MAX_STILL_SECONDS, limit: "still" }
    : { min: 1 / fps, max: alignTime(duration + usableFrames(spareSeconds(doc, clip, edge), fps) / fps, fps), limit: "source" };
  const room = track.id === MAIN_TRACK ? Infinity : roomFor(track, clip, edge);
  const { max, limit } = room < free.max ? { max: room, limit: "neighbour" as const } : free;
  // 本來就超出範圍的（電腦版重疊的片段、整支都顯示的圖片）：不能再長，但可以變短。
  return { min: Math.min(duration, free.min), max: Math.max(duration, max), limit };
}

/** 素材在這一頭還剩多少沒用到，換算成時間軸上的秒數。 */
function spareSeconds(doc: JsonObject, clip: JsonObject, edge: ClipEdge): number {
  const duration = num(clip.duration);
  const sourceStart = num(clip.sourceStart);
  const timing = timingOf(clip);
  // 倒著播的片段，開頭是素材的後面。
  if ((edge === "start") !== (timing?.reverse ?? false)) return sourceStart / speedAt(timing, duration, edge === "start" ? 0 : duration);
  const length = assetOf(doc, clip)?.duration;
  const rest = isFiniteNumber(length) ? length - sourceStart - (timing?.source ?? duration) : 0;
  return Math.max(0, rest) / speedAt(timing, duration, edge === "start" ? 0 : duration);
}

/** 主畫面以外的軌道不推擠別人：最多拉到隔壁那一段。 */
function roomFor(track: JsonObject, clip: JsonObject, edge: ClipEdge): number {
  const others = asObjects(track.clips).filter((item) => item !== clip);
  if (edge === "end") return Math.min(...others.map(startOf).filter((start) => start > startOf(clip) - EPSILON)) - startOf(clip);
  return endOf(clip) - Math.max(0, ...others.filter((item) => startOf(item) < startOf(clip) + EPSILON).map(endOf));
}

/** 把片段的頭（或尾）拉到剩 seconds 秒。另一頭的畫面不動；主畫面軌後面的東西跟著移，其他軌道只動這一段。 */
export function resizeClip(before: JsonObject, clipId: string, edge: ClipEdge, seconds: number): JsonObject {
  const at = resizable(before, clipId);
  const { clip, fps, track, trackIndex } = at;
  const range = rangeOf(before, at, edge);
  const duration = num(clip.duration);
  const next = alignTime(seconds, fps);
  if (!Number.isFinite(next) || next < range.min - EPSILON) throw new EditError("片段至少要留 1 格。", "OUT_OF_RANGE");
  if (next > range.max + EPSILON) throw new EditError(LIMIT_MESSAGES[range.limit], "OUT_OF_RANGE", range.limit);
  const change = next - duration;
  if (Math.abs(change) < EPSILON) return before;

  const still = isStill(before, clip);
  const updated = clean({ ...clip, ...(still ? { duration: next } : usedSource(clip, edge, next, fps)) });
  const doc = still ? growStill(before, updated) : before;
  if (track.id !== MAIN_TRACK) {
    const moved = edge === "start" ? { ...updated, timelineStart: snapTime(endOf(clip) - next, fps) } : updated;
    return replaceTrackClips(doc, trackIndex, asObjects(track.clips).map((item) => (item === clip ? moved : item)));
  }
  // 拉開頭：片段裡的東西跟著內容往前（或往後）；拉結尾：內容不動，超出新結尾的停在結尾。
  const inside = (local: number) => Math.min(next, Math.max(0, edge === "start" ? local + change : local));
  const rippled = replaceAndRipple(doc, at, [updated], inside, change < 0);
  return change < 0 ? pullInTitles(before, rippled, fps) : rippled;
}

/** 頭尾移過之後，用到素材的哪一段。慢慢推近的起點、終點不變：它是「這一整段」慢慢推，拉長拉短都一樣。 */
function usedSource(clip: JsonObject, edge: ClipEdge, next: number, fps: number): Record<string, number | JsonObject> {
  const duration = num(clip.duration);
  const sourceStart = num(clip.sourceStart);
  const change = next - duration;
  const timing = timingOf(clip);
  if (!timing) return { duration: next, sourceStart: edge === "start" ? Math.max(0, snapTime(sourceStart - change, fps)) : sourceStart };
  const [head, tail] = edge === "start" ? [change, 0] : [0, change];
  const slice = change > 0 ? extendTiming(timing, duration, head, tail) : sliceTiming(timing, duration, -head, duration + tail);
  return {
    duration: next,
    sourceStart: Math.max(0, snapTime(sourceStart + slice.offset, fps)),
    [OWN_KEY]: withOwn(clip, { time: timingJson(slice.timing!) })[OWN_KEY] as JsonObject,
  };
}

/** 照片素材在 Editkin 裡有「長度」（匯入時給 5 秒），片段比它長就整份打不開：跟著加長。 */
function growStill(doc: JsonObject, clip: JsonObject): JsonObject {
  const asset = assetOf(doc, clip);
  const needed = num(clip.sourceStart) + num(clip.duration);
  if (asset?.kind !== "image" || !isFiniteNumber(asset.duration) || needed <= asset.duration) return doc;
  return { ...doc, assets: asObjects(doc.assets).map((item) => (item === asset ? { ...asset, duration: needed } : item)) };
}

/** 最後一段變短後，片尾的字卡（「謝謝觀看」）會多出來變成只有字的黑畫面：往前挪，還是放在片尾。 */
function pullInTitles(before: JsonObject, after: JsonObject, fps: number): JsonObject {
  if (!Array.isArray(after.motionGraphics)) return after;
  const [oldEnd, newEnd] = [mainEnd(before), mainEnd(after)];
  // 原本就比影片長的，是使用者自己放的，不動它。
  const inside = new Set(asObjects(before.motionGraphics).filter((graphic) => endOf(graphic) <= oldEnd + EPSILON).map((graphic) => graphic.id));
  const graphics = asObjects(after.motionGraphics).map((graphic) => {
    if (!inside.has(graphic.id) || endOf(graphic) <= newEnd + EPSILON) return graphic;
    return { ...graphic, timelineStart: alignTime(Math.max(0, newEnd - num(graphic.duration)), fps) };
  });
  return { ...after, motionGraphics: graphics };
}

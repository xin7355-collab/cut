import {
  analyzeClip, asObjects, editabilityOf, isFiniteNumber, isKnownKey, isObject, type ClipAnalysis, type JsonObject, type JsonValue,
} from "@cut/project-adapter";
import { EditError } from "./commands";

/** 各種剪輯指令共用的小工具。文件一律不改原物件：沒改到的部分和舊文件共用（100 步復原才不會吃光手機記憶體）。 */

/** Editkin 0.15 的時間容差（fastCommands.ts／timelineCommands.ts 的 EPSILON）。 */
export const EPSILON = 1e-6;

/** Editkin 預設的主畫面軌。 */
export const MAIN_TRACK = "video-main";

/** 主畫面軌；找不到 Editkin 預設的那條時用第一條畫面軌。 */
export function mainTrackOf(doc: JsonObject): JsonObject | undefined {
  const tracks = asObjects(doc.tracks).filter((track) => track.kind === "video");
  return tracks.find((track) => track.id === MAIN_TRACK) ?? tracks[0];
}

/** 主畫面到第幾秒為止；沒有畫面是 0。 */
export function mainEnd(doc: JsonObject): number {
  return Math.max(0, ...asObjects(mainTrackOf(doc)?.clips).map(endOf));
}

/** 移除值為 undefined 的鍵：JSON.stringify 本來就會略過，這裡讓記憶體裡的文件也維持合法 JSON。 */
export function clean(value: Record<string, JsonValue | undefined>): JsonObject {
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(value)) if (item !== undefined) result[key] = item;
  return result;
}

export function fpsOf(doc: JsonObject): number {
  if (!isFiniteNumber(doc.fps) || doc.fps <= 0) throw new EditError("專案 fps 不合法，無法剪輯", "BAD_DATA");
  return doc.fps;
}

export function startOf(clip: JsonObject): number {
  return isFiniteNumber(clip.timelineStart) ? clip.timelineStart : 0;
}

export function endOf(clip: JsonObject): number {
  return startOf(clip) + (isFiniteNumber(clip.duration) ? clip.duration : 0);
}

export function sortByStart(clips: readonly JsonObject[]): JsonObject[] {
  return [...clips].sort((a, b) => startOf(a) - startOf(b));
}

export function sortCaptions(captions: readonly JsonObject[]): JsonObject[] {
  const startOfCaption = (caption: JsonObject) => (isFiniteNumber(caption.start) ? caption.start : 0);
  return [...captions].sort((a, b) => startOfCaption(a) - startOfCaption(b));
}

export function num(value: JsonValue | undefined): number {
  if (!isFiniteNumber(value)) throw new EditError("片段時間資料不完整，請在電腦上用 Editkin 檢查", "BAD_DATA");
  return value;
}

export function withoutKeys(object: JsonObject, keys: readonly string[]): JsonObject {
  const result: JsonObject = {};
  for (const [key, value] of Object.entries(object)) if (!keys.includes(key)) result[key] = value;
  return result;
}

export function mapIfChanged(items: JsonObject[], transform: (item: JsonObject) => JsonObject): JsonObject[] {
  let output = items;
  items.forEach((item, index) => {
    const mapped = transform(item);
    if (mapped === item) return;
    if (output === items) output = [...items];
    output[index] = mapped;
  });
  return output;
}

export function requireTimeline(doc: JsonObject): void {
  const editable = editabilityOf(doc);
  if (!editable.timeline) throw new EditError(editable.reasons[0] ?? "這份專案的時間軸只能檢視", "READ_ONLY");
}

export interface Located {
  trackIndex: number;
  clipIndex: number;
  track: JsonObject;
  clip: JsonObject;
  fps: number;
  analysis: ClipAnalysis;
}

export function locate(doc: JsonObject, clipId: string): Located {
  requireTimeline(doc);
  const tracks = asObjects(doc.tracks);
  for (let trackIndex = 0; trackIndex < tracks.length; trackIndex += 1) {
    const track = tracks[trackIndex]!;
    const clips = asObjects(track.clips);
    const clipIndex = clips.findIndex((clip) => clip.id === clipId);
    if (clipIndex >= 0) {
      return { trackIndex, clipIndex, track, clip: clips[clipIndex]!, fps: fpsOf(doc), analysis: analyzeClip(doc, trackIndex, clipIndex) };
    }
  }
  throw new EditError(`找不到片段：${clipId}`, "NOT_FOUND");
}

export function requireAllowed(analysis: ClipAnalysis, allowed: boolean): void {
  if (!allowed) throw new EditError(analysis.blockers[0]?.message ?? "這個片段不能在手機上這樣改", "BLOCKED", analysis.blockers[0]?.code);
}

export function replaceTrackClips(doc: JsonObject, trackIndex: number, clips: JsonObject[]): JsonObject {
  const tracks = [...(doc.tracks as JsonValue[])];
  tracks[trackIndex] = { ...(tracks[trackIndex] as JsonObject), clips };
  return { ...doc, tracks };
}

export function clipIdExists(doc: JsonObject, id: string): boolean {
  return asObjects(doc.tracks).some((track) => asObjects(track.clips).some((clip) => clip.id === id));
}

/**
 * 最上層有不認識的陣列或物件（新版 Editkin 的新功能，例如 0.31 起的第二字幕軌），
 * 裡面可能有我們不會一起位移的時間點；波紋刪除、變速會讓它們錯位，所以擋下。
 * 不看 schemaVersion：新版不一定會升版號。
 */
export function hasUnknownTimedContainers(doc: JsonObject): boolean {
  return Object.entries(doc).some(([key, value]) => !isKnownKey("project", key) && (Array.isArray(value) || isObject(value)));
}

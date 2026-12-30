import { MAX_STILL_SECONDS, type EditCommand } from "@cut/editor-core";
import { alignTime, formatClock, isFrozen, NARRATION_ROLE, ZOOM_RANGE, type ClipView, type JsonObject, type ProjectView } from "@cut/project-adapter";
import { tryOut, type Draft } from "./draft";
import { mainEnd, mainVideoTrack, overlayTracks, soundRole } from "./plan";
import type { Problem } from "./preflight";
import type { TimeRange } from "./silence";
import { DEFAULT_ZOOM } from "./slowZoom";
import { LONG_STILL } from "./stillShots";

/** 輸出前檢查：主畫面空著的地方（中間的空隙、播完之後還有別的東西），輸出時就是黑畫面。純計算，Node 可測。 */

const EPSILON = 1e-6;

const share = (item: TimeRange, whole: TimeRange) => Math.max(0, Math.min(item.end, whole.end) - Math.max(item.start, whole.start));

/**
 * 這一段是故意空的（或故意黑的）：上面放了字卡、圖片，而且它們主要就是放在這裡（黑底的「第一章」「謝謝觀看」）。
 * 從頭到尾都在的浮水印、頻道名稱不算：它們不是為了這一段放的。
 */
export function onPurpose(view: ProjectView, blank: TimeRange): boolean {
  const pictures = overlayTracks(view).filter((track) => !track.muted).flatMap((track) => track.clips.filter((clip) => !clip.hidden && !clip.whole));
  const placed = [...view.graphics.filter((graphic) => graphic.supported && !graphic.whole), ...pictures]
    .filter((item) => share(item, blank) >= (item.end - item.start) / 2);
  return placed.reduce((sum, item) => sum + share(item, blank), 0) >= (blank.end - blank.start) / 2;
}

/** 主畫面的片段之間（和第一段之前）空著的地方。 */
export function gapsOf(view: ProjectView): TimeRange[] {
  const gaps: TimeRange[] = [];
  let cursor = 0;
  for (const clip of [...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start)) {
    if (clip.start - cursor >= 0.5 / view.fps) gaps.push({ start: cursor, end: clip.start });
    cursor = Math.max(cursor, clip.end);
  }
  return gaps.filter((gap) => !onPurpose(view, gap));
}

export function gapProblems(view: ProjectView, doc: JsonObject): Problem[] {
  return gapsOf(view).map(({ start, end }): Problem => {
    const { blocked } = tryOut(doc, (draft) => draft.apply({ type: "close_gap", at: start }));
    return {
      id: `gap-${start.toFixed(3)}`,
      title: `${formatClock(start)} 起有 ${(end - start).toFixed(1)} 秒沒有畫面`,
      why: blocked ?? "輸出會突然黑一下：後面的往前補就好了。",
      at: start,
      fix: blocked ? null : { how: "close", label: "往前補", at: start },
      sure: true,
    };
  });
}

/** 主畫面播完之後還多出來的那一段；沒有、或是故意放的片尾字卡就是 null。 */
export function tailOf(view: ProjectView): TimeRange | null {
  const start = mainEnd(view);
  if (start <= 0 || view.duration - start < 0.5 / view.fps) return null;
  const tail = { start, end: view.duration };
  return onPurpose(view, tail) ? null : tail;
}

/** 比主畫面長的是哪些。 */
function whatSticksOut(view: ProjectView, end: number): string[] {
  const later = (items: readonly TimeRange[]) => items.some((item) => item.end > end + EPSILON);
  const sounds = view.tracks.filter((track) => track.kind === "audio").flatMap((track) => track.clips);
  const role = (clip: ClipView) => soundRole(view.assetById.get(clip.assetId));
  return [
    ["旁白", sounds.filter((clip) => isNarration(view, clip))],
    ["背景音樂", sounds.filter((clip) => role(clip) === "music")],
    ["音效", sounds.filter((clip) => role(clip) === "effect")],
    ["聲音", sounds.filter((clip) => role(clip) === "voice" && !isNarration(view, clip))],
    ["疊在上面的畫面", overlayTracks(view).flatMap((track) => track.clips)],
    ["字幕", view.captions],
    ["字卡", view.graphics],
  ].flatMap(([name, items]) => (later(items as readonly TimeRange[]) ? [name as string] : []));
}

const isNarration = (view: ProjectView, clip: ClipView) => view.assetById.get(clip.assetId)?.role === NARRATION_ROLE;
/** 聽得到的旁白：講到一半不能剪。關掉聲音的和其他聲音一樣處理。 */
const spokenClips = (view: ProjectView) => view.tracks.filter((track) => track.kind === "audio" && !track.muted).flatMap((track) => track.clips)
  .filter((clip) => isNarration(view, clip) && !clip.hidden && clip.volume > 0);

export function tailProblem(view: ProjectView, doc: JsonObject): Problem | null {
  const tail = tailOf(view);
  if (!tail) return null;
  const { start, end } = tail;
  const { draft, blocked } = tryOut(doc, closeTail);
  const mended = !blocked && !tailOf(draft.view);
  const held = mended && mainEnd(draft.view) > start + EPSILON;
  const pictures = (from: ProjectView) => overlayTracks(from).reduce((sum, track) => sum + track.clips.length, 0);
  const lost = mended ? [
    ...(draft.view.captions.length < view.captions.length ? [`${view.captions.length - draft.view.captions.length} 句字幕`] : []),
    ...(pictures(draft.view) < pictures(view) ? [`${pictures(view) - pictures(draft.view)} 個疊在上面的畫面`] : []),
  ] : [];
  const what = whatSticksOut(view, start).join("、") || "其他軌道";
  return {
    id: "tail",
    title: `最後 ${(end - start).toFixed(1)} 秒沒有畫面`,
    why: `主畫面在 ${formatClock(start)} 就播完了，${what}還沒完${
      !mended ? "，手機沒辦法自動收好：把它縮短、移到前面，或在最後加照片、影片。"
        : held ? "：讓最後的畫面停住，等旁白講完。"
          : `：一起收在影片結束的地方${lost.length ? `（影片結束之後的 ${lost.join("、")}會拿掉）` : ""}。`}`,
    at: start,
    fix: mended ? { how: "tail", label: held ? "停住最後的畫面" : "收在片尾" } : null,
    sure: !lost.length,
  };
}

/**
 * 把片尾收好：旁白還沒講完就讓最後的畫面停住等它（講到一半不能剪），其他比影片長的收到影片結束的地方。
 * 每一步都看最新的副本：前面剪掉幾段之後，音樂可能又比影片長。
 */
export function closeTail(draft: Draft): void {
  const { view } = draft;
  const end = mainEnd(view);
  const spoken = Math.max(end, ...spokenClips(view).map((clip) => clip.end));
  if (spoken - end >= 0.5 / view.fps) holdLast(draft, Math.ceil((spoken - end) * view.fps - EPSILON) / view.fps);
  draft.apply(trimAfter(draft.view, mainEnd(draft.view)));
}

/** 讓最後的畫面再停 seconds 秒。停很久的話順便慢慢推近：完全不動看起來像當機。 */
function holdLast(draft: Draft, seconds: number): void {
  const before = draft.view;
  const last = mainVideoTrack(before)!.clips.reduce((latest, clip) => (clip.end > latest.end ? clip : latest));
  const push = (clipId: string, from: number, length: number): EditCommand[] =>
    (length > LONG_STILL && last.analysis.canMove ? [{ type: "set_clip_own", clipId, patch: { motion: { from, to: Math.min(ZOOM_RANGE.max, from * DEFAULT_ZOOM) } } }] : []);
  if (before.assetById.get(last.assetId)?.kind === "image" || isFrozen(last.timing)) {
    const length = Math.min(MAX_STILL_SECONDS, last.duration + seconds);
    draft.apply([{ type: "resize_clip", clipId: last.id, edge: "end", seconds: length }, ...(last.motion ? [] : push(last.id, 1, length))]);
  } else {
    const freezeId = `clip-${globalThis.crypto.randomUUID()}`;
    const length = Math.min(MAX_STILL_SECONDS, seconds);
    draft.apply([{ type: "freeze_frame", clipId: last.id, at: last.end, seconds: length, freezeId }, ...push(freezeId, last.motion?.to ?? 1, length)]);
  }
  // 主畫面變長，剪輯核心把片尾之後的東西一起往後推了：旁白和它的字幕本來就在對的時間，放回去。
  draft.apply(putBack(before, draft.view));
}

/** 位置變了的（主畫面以外）放回原本的時間。由前往後放：前面的先讓開，後面的才有位子。 */
function putBack(before: ProjectView, after: ProjectView): EditCommand[] {
  const moved = <Item extends { id: string; start: number }>(was: readonly Item[], now: readonly Item[]) => {
    const starts = new Map(was.map(({ id, start }) => [id, start]));
    return now.flatMap(({ id, start }) => (Math.abs((starts.get(id) ?? start) - start) > EPSILON ? [{ id, start: starts.get(id)! }] : [])).sort((a, b) => a.start - b.start);
  };
  const others = (view: ProjectView) => view.tracks.filter((track) => track !== mainVideoTrack(view)).flatMap((track) => track.clips).filter((clip) => !clip.whole && !clip.loop);
  return [
    ...moved(others(before), others(after)).map(({ id, start }): EditCommand => ({ type: "move_clip", clipId: id, timelineStart: start })),
    ...moved(before.captions, after.captions).map(({ id, start }): EditCommand => ({ type: "update_caption", captionId: id, patch: { start } })),
    ...moved(before.graphics.filter(({ whole }) => !whole), after.graphics.filter(({ whole }) => !whole))
      .map(({ id, start }): EditCommand => ({ type: "update_motion_graphic", graphicId: id, patch: { timelineStart: start } })),
  ];
}

/** 影片結束（end）之後的東西：跨過去的收短，整個在後面的拿掉。字卡不剪短也不丟：往前挪，還是放在片尾。聽得到的旁白不動。 */
function trimAfter(view: ProjectView, end: number): EditCommand[] {
  const half = 0.5 / view.fps;
  const main = mainVideoTrack(view);
  const spoken = new Set(spokenClips(view));
  return [
    ...view.tracks.filter((track) => track !== main).flatMap((track) => track.clips.filter((clip) => clip.end > end + EPSILON && !clip.whole && !spoken.has(clip)))
      .map((clip): EditCommand => (clip.start >= end - half ? { type: "delete_clip", clipId: clip.id } : { type: "trim_clip_end", clipId: clip.id, seconds: clip.end - end })),
    ...view.captions.filter((caption) => caption.end > end + EPSILON)
      .map((caption): EditCommand => (caption.start >= end - half ? { type: "delete_caption", captionId: caption.id } : { type: "update_caption", captionId: caption.id, patch: { duration: end - caption.start } })),
    ...view.graphics.filter((graphic) => graphic.end > end + EPSILON && !graphic.whole).map((graphic): EditCommand => {
      const duration = Math.min(end, graphic.end - graphic.start);
      const cut = graphic.end - graphic.start - duration > EPSILON;
      return { type: "update_motion_graphic", graphicId: graphic.id, patch: { timelineStart: alignTime(end - duration, view.fps), ...(cut ? { duration } : {}) } };
    }),
  ];
}

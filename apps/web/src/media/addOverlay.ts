import { newMediaAsset, newTimelineClip, usableFrames, type ClipView, type ProjectView, type TrackView, type TransformView } from "@cut/project-adapter";
import type { AssetInput, ClipInput, EditCommand, TransformPatch } from "@cut/editor-core";
import type { Span } from "../state/selection";
import type { PickedMedia } from "./addMedia";
import { anchorCentre, anchorOf, clipBox, clipCentrePatch, type Anchor } from "./overlayPlace";
import type { Size } from "./placement";
import { mainEnd, overlayTracks } from "./plan";
import { spanWithin } from "./titleStyles";
import { containRect } from "./transitions";

/** 在主畫面上面疊圖片（Logo、浮水印）或影片（子母畫面）：加軌道、加素材、擺到角落，一筆可以復原。 */

/** 最多疊幾層；同一時間最多幾支影片（每支都要一個解碼器，再多 iPhone 會解不動）。 */
export const MAX_OVERLAY_TRACKS = 4;
const MAX_VIDEOS_AT_ONCE = 2;

/** 剛加進來的大小：長邊佔畫面短邊的幾成。 */
const SIZE = { picture: 0.45, mark: 0.2, movie: 0.45 };
const PICTURE_SECONDS = 4;

export type OverlayPlan = { ok: true; command: EditCommand; assetId: string; clipId: string; span: Span } | { ok: false; error: string };

/** 讓長邊等於畫面短邊的 share 倍時，片段要縮放幾倍。 */
export function scaleForShare(source: Size, project: Size, share: number): number {
  const rect = containRect(source.width, source.height, project);
  return Number(((share * Math.min(project.width, project.height)) / Math.max(rect.width, rect.height)).toFixed(4));
}

/** 現在長邊佔畫面短邊的幾成。 */
export function shareOf(transform: TransformView, source: Size, project: Size): number {
  const rect = containRect(source.width, source.height, project);
  return (transform.scale * Math.max(rect.width, rect.height)) / Math.min(project.width, project.height);
}

/** 放到九宮格的某一格。 */
export function anchorClipPatch(anchor: Anchor, transform: TransformView, shape: "rounded" | "circle" | null, source: Size, project: Size): Pick<TransformView, "x" | "y"> {
  const box = clipBox(transform, shape, source, project);
  const { cx, cy } = anchorCentre(anchor, box, box.rotation, project);
  return clipCentrePatch(cx, cy, project);
}

/** 改大小、角度：在九宮格上的維持靠同一邊，其他以中心縮放。 */
export function resizeClipPatch(before: TransformView, change: Partial<Pick<TransformView, "scale" | "rotation">>, shape: "rounded" | "circle" | null, source: Size, project: Size): TransformPatch {
  const anchor = anchorOf(clipBox(before, shape, source, project), project);
  const after = { ...before, ...change };
  return { ...change, ...(anchor ? anchorClipPatch(anchor, after, shape, source, project) : {}) };
}

const overlaps = (clip: { start: number; end: number }, start: number, end: number) => clip.start < end - 1e-6 && clip.end > start + 1e-6;

/** 找一條這段時間空著的疊加軌；沒有就要新開一條。 */
function freeTrack(view: ProjectView, start: number, end: number): TrackView | null {
  return overlayTracks(view).find((track) => !track.locked && !track.muted && !track.clips.some((clip) => overlaps(clip, start, end))) ?? null;
}

export function planOverlay(view: ProjectView, picked: PickedMedia, options: { playhead: number; whole: boolean; newId?: () => string }): OverlayPlan {
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID());
  const { info, name } = picked;
  if (mainEnd(view) <= 0) return { ok: false, error: "要先有主畫面的影片，才能在上面疊東西。" };
  if (info.kind === "audio") return { ok: false, error: `「${name}」是聲音檔，不能疊在畫面上。` };
  if (info.kind === "video" && !info.videoDecodable) return { ok: false, error: `這個瀏覽器解不開「${name}」：請用 iPhone 的 Safari，或把相機格式改成「最相容」。` };
  if (!info.width || !info.height) return { ok: false, error: `讀不到「${name}」的畫面大小，請換一個檔案。` };
  const source = { width: info.width, height: info.height };
  const movie = info.kind === "video";
  const whole = !movie && options.whole;
  const available = movie ? usableFrames(info.duration, view.fps) / view.fps : PICTURE_SECONDS;
  if (available <= 0) return { ok: false, error: `「${name}」太短了。` };
  // 子母畫面從播放頭開始放到影片結束為止（或自己播完）；圖片可以往前挪，不讓它只出現一下下。
  const span = whole ? { timelineStart: 0, duration: spanWithin(view, 0, mainEnd(view)).duration }
    : spanWithin(view, options.playhead, movie ? Math.max(1 / view.fps, Math.min(available, mainEnd(view) - options.playhead)) : available);
  const end = span.timelineStart + span.duration;
  if (movie) {
    const others = overlayTracks(view).flatMap((track) => track.clips).filter((clip) => view.assetById.get(clip.assetId)?.kind === "video" && overlaps(clip, span.timelineStart, end));
    if (others.length >= MAX_VIDEOS_AT_ONCE) return { ok: false, error: `同一時間最多疊 ${MAX_VIDEOS_AT_ONCE} 支影片：再多 iPhone 會解不動。把播放頭移到別的地方，或先刪掉一支。` };
  }
  const free = freeTrack(view, span.timelineStart, end);
  const existing = overlayTracks(view).length;
  if (!free && existing >= MAX_OVERLAY_TRACKS) return { ok: false, error: `最多疊 ${MAX_OVERLAY_TRACKS} 層：先刪掉一個，或把播放頭移到沒有疊東西的地方。` };

  const trackId = free?.id ?? `track-${newId()}`;
  const assetId = `asset-${newId()}`;
  const clipId = `clip-${newId()}`;
  const shape = movie ? "rounded" as const : null;
  const scale = scaleForShare(source, view, movie ? SIZE.movie : whole ? SIZE.mark : SIZE.picture);
  const opacity = whole ? 0.85 : 1;
  const place = { x: 0, y: 0, scale, rotation: 0, opacity };
  const anchor: Anchor = movie ? "bottom-right" : whole ? "top-right" : "middle-center";
  const asset = newMediaAsset({ id: assetId, name, kind: info.kind, duration: info.duration, width: info.width, height: info.height });
  // 子母畫面預設靜音：兩支影片的聲音疊在一起聽不清楚，要的話再自己打開。
  const clip = newTimelineClip({ id: clipId, assetId, trackId, timelineStart: span.timelineStart, sourceStart: 0, duration: Math.min(span.duration, available), volume: movie ? 0 : 1 });
  const commands: EditCommand[] = [
    ...(free ? [] : [{ type: "add_track" as const, track: { id: trackId, name: `疊加 ${existing + 1}`, kind: "video" as const, locked: false, muted: false, clips: [] } }]),
    { type: "import_asset", asset: asset as unknown as AssetInput },
    { type: "add_clip", clip: clip as ClipInput },
    { type: "update_clip_transform", clipId, patch: { scale, opacity, ...anchorClipPatch(anchor, place, shape, source, view) } },
    ...(shape || whole ? [{ type: "set_clip_own" as const, clipId, patch: { ...(shape ? { shape } : {}), ...(whole ? { whole: true as const } : {}) } }] : []),
  ];
  return { ok: true, command: { type: "batch", label: movie ? "加子母畫面" : whole ? "加圖片浮水印" : "加圖片", commands }, assetId, clipId, span: { start: span.timelineStart, duration: span.duration } };
}

/** 換形狀：圓形只留中間的正方形，範圍變小了。在九宮格上的照新的範圍重新靠好，才不會離開角落；自己拖過的不動。 */
export function reshapeClipPatch(transform: TransformView, before: ClipView["shape"], after: ClipView["shape"], source: Size, project: Size): TransformPatch | null {
  const anchor = anchorOf(clipBox(transform, before, source, project), project);
  return anchor ? anchorClipPatch(anchor, transform, after, source, project) : null;
}

/** 圖片不要整支都顯示了：從播放頭開始留 4 秒。先縮短再移動，才不會暫時超出影片結尾。 */
export function releaseWholeCommands(view: ProjectView, clip: ClipView, playhead: number): EditCommand[] {
  const { timelineStart, duration } = spanWithin(view, playhead, PICTURE_SECONDS);
  return [
    { type: "set_clip_own", clipId: clip.id, patch: { whole: null } },
    ...(clip.duration - duration > 1e-6 ? [{ type: "trim_clip_end" as const, clipId: clip.id, seconds: clip.duration - duration }] : []),
    ...(timelineStart > 0 ? [{ type: "move_clip" as const, clipId: clip.id, timelineStart }] : []),
  ];
}

export interface OverlayClip {
  id: string;
  transform: TransformView;
  shape: "rounded" | "circle" | null;
  source: Size | null;
  editable: boolean;
}

/**
 * 換畫面比例後疊加的畫面要跟著改（Editkin 不會動片段的位置）：大小照短邊維持同樣的比例，
 * 在九宮格上的維持同一格，自己拖過的維持相對位置；不然從直式換成橫式，原本在右上角的 Logo 會跑到中間。
 */
export function reframeOverlays(clips: readonly OverlayClip[], from: Size, to: Size): EditCommand[] {
  return clips.flatMap((clip): EditCommand[] => {
    const { source, transform, shape } = clip;
    if (!clip.editable || !source) return [];
    const scale = scaleForShare(source, to, shareOf(transform, source, from));
    const box = clipBox(transform, shape, source, from);
    const anchor = anchorOf(box, from);
    const moved = anchor ? anchorClipPatch(anchor, { ...transform, scale }, shape, source, to)
      : clipCentrePatch((box.cx / from.width) * to.width, (box.cy / from.height) * to.height, to);
    return [{ type: "update_clip_transform", clipId: clip.id, patch: { scale, ...moved } }];
  });
}

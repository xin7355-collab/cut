import type { EditCommand, KeepRange } from "@cut/editor-core";
import { alignTime, type ProjectView } from "@cut/project-adapter";
import { cutBatch, type Cut } from "./cutShift";
import { mainEnd, mainVideoTrack, soundRole } from "./plan";
import { cutDownTo, defaultId, type TimeRange } from "./silence";

/** 剪掉主畫面的幾個地方、後面往前補（找拍壞的畫面、一鍵短影音、用說的剪共用）。純計算，Node 可測。 */

/** 片段裡要拿掉的一段（片段自己的秒數）。 */
export interface ClipPart {
  clipId: string;
  from: number;
  to: number;
}

export interface RemoveOptions {
  /** 旁白也一起剪（使用者說「剪掉第 10 到 15 秒」，那幾秒的旁白也不要）。預設整段留著、往前移。 */
  cutVoices?: boolean;
  newId?: () => string;
}

export interface Removal {
  /** 會剪掉的地方（剪之前的時間軸）。 */
  ranges: TimeRange[];
  seconds: number;
  commands: EditCommand[];
  /** 主畫面會整個剪光：不能剪。 */
  nothingLeft: boolean;
}

export function removeParts(view: ProjectView, chosen: readonly ClipPart[], { cutVoices = false, newId = defaultId }: RemoveOptions = {}): Removal {
  const main = mainVideoTrack(view)?.clips ?? [];
  const snap = (seconds: number) => alignTime(seconds, view.fps);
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
    if (parts.length) cuts.push(cutDownTo(view, clip, keepRanges, newId));
  }
  const ranges = cuts.flatMap(({ removed }) => removed);
  return {
    ranges,
    seconds: ranges.reduce((sum, { start, end }) => sum + end - start, 0),
    commands: kept ? cutBatch(view, cuts, { cutVoices, newId }) : [],
    nothingLeft: !kept,
  };
}

/**
 * 疊在剪掉的畫面上的貼圖、子母畫面、音效、字卡：跟著那個畫面一起拿掉，不然會跑到不相干的畫面上。
 * 開頭的標題、片尾的「謝謝觀看」不是跟著畫面的，留著（剪的時候會自己移到新的開頭、結尾）。
 */
export function lostCommands(view: ProjectView, removed: readonly TimeRange[]): EditCommand[] {
  const gone = ({ start, end }: TimeRange) => removed.reduce((sum, range) => sum + Math.max(0, Math.min(end, range.end) - Math.max(start, range.start)), 0) > (end - start) / 2;
  const main = mainVideoTrack(view);
  const finish = mainEnd(view);
  return [
    ...view.tracks.filter((track) => track !== main && !track.locked).flatMap((track) => track.clips
      .filter((clip) => !clip.whole && !clip.loop && clip.analysis.canDelete && (track.kind === "video" || soundRole(view.assetById.get(clip.assetId)) === "effect") && gone(clip))
      .map((clip): EditCommand => ({ type: "delete_clip", clipId: clip.id }))),
    ...view.graphics.filter((graphic) => graphic.supported && !graphic.whole && graphic.start > 0.5 && graphic.end < finish - 0.5 && gone(graphic))
      .map((graphic): EditCommand => ({ type: "delete_motion_graphic", graphicId: graphic.id })),
  ];
}

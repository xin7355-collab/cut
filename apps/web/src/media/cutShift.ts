import { alignTime, type GraphicView, type ProjectView } from "@cut/project-adapter";
import type { EditCommand } from "@cut/editor-core";
import { mainEnd } from "./plan";
import type { TimeRange } from "./silence";

/**
 * 自動剪（剪空白、AI 剪輯導演）之後，字卡、貼圖跟著內容往前移。
 *
 * Editkin 0.15 的 smart_cut_clip 只移片段和字幕，字卡留在原位：剪掉 20 秒的停頓後，標題會晚 20 秒才出現。
 * 手機把字卡的新時間一起放進同一批指令（update_motion_graphic），復原時一起回來。
 */

const EPSILON = 1e-6;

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

/**
 * removed：剪之前的時間軸上被剪掉的範圍。長度不變（要看得完）；原本那一刻被剪掉的，從剪接點開始出現。
 * 剪完會超出影片結尾的往前挪：片尾的「謝謝觀看」還是在片尾，不會變成只有字的黑畫面。
 */
export function graphicShiftCommands(view: ProjectView, removed: readonly TimeRange[]): EditCommand[] {
  const ranges = merged(removed);
  if (!ranges.length) return [];
  const cutBefore = (time: number) => ranges.reduce((sum, range) => sum + Math.max(0, Math.min(range.end, time) - range.start), 0);
  const before = mainEnd(view);
  const after = before - cutBefore(before);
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

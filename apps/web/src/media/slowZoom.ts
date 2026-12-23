import type { EditCommand } from "@cut/editor-core";
import type { ClipView, ProjectView, SlowZoom } from "@cut/project-adapter";
import { isAnimated, mainVideoTrack } from "./plan";

/** 鏡頭慢慢推近、拉遠：照片不會動，加上這個就不像投影片；講話的片段也常用來強調重點。 */

export const ZOOM_AMOUNTS = [
  { value: 1.08, label: "輕微" },
  { value: 1.15, label: "普通" },
  { value: 1.3, label: "明顯" },
] as const;
export const DEFAULT_ZOOM = 1.15;

export type ZoomMove = "in" | "out";

export function slowZoom(move: ZoomMove, amount: number): SlowZoom {
  return move === "in" ? { from: 1, to: amount } : { from: amount, to: 1 };
}

/** 片段現在怎麼動；剪開過的（從中間的倍數開始）是 custom。 */
export function zoomMoveOf(motion: SlowZoom | null): { move: ZoomMove | "none" | "custom"; amount: number } {
  if (!motion) return { move: "none", amount: DEFAULT_ZOOM };
  if (motion.from === 1) return { move: "in", amount: motion.to };
  if (motion.to === 1) return { move: "out", amount: motion.from };
  return { move: "custom", amount: Math.max(motion.from, motion.to) };
}

export const zoomable = (clip: ClipView): boolean => clip.analysis.canMove && !isAnimated(clip);

export interface ZoomPlan {
  commands: EditCommand[];
  /** 鎖住或有電腦版動畫、沒有改的片段數。 */
  skipped: number;
}

/**
 * 主畫面的照片（或每一段）一次設好。turns：推近、拉遠輪流，連續好幾張照片看起來比較不單調。
 * 換成 none 是全部拿掉。
 */
export function planSlowZoom(view: ProjectView, who: "photos" | "all", how: ZoomMove | "turns" | "none", amount: number): ZoomPlan {
  const clips = [...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start)
    .filter((clip) => who === "all" || view.assetById.get(clip.assetId)?.kind === "image");
  const targets = clips.filter(zoomable);
  const commands = targets.flatMap((clip, index): EditCommand[] => {
    const motion = how === "none" ? null : slowZoom(how === "turns" ? (index % 2 ? "out" : "in") : how, amount);
    const same = motion?.from === clip.motion?.from && motion?.to === clip.motion?.to;
    return same ? [] : [{ type: "set_clip_own", clipId: clip.id, patch: { motion } }];
  });
  return { commands, skipped: clips.length - targets.length };
}

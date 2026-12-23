import { NEUTRAL_COLOR, type CaptionStylePatch, type ColorPatch, type EditCommand, type TransitionInput } from "@cut/editor-core";
import type { Karaoke, ProjectView } from "@cut/project-adapter";
import { FILTER_KEYS, filterOf, FILTER_PRESETS } from "./color";
import { isAnimated, mainVideoTrack } from "./plan";
import { jointCommands, joints, transitionLabel } from "./transitions";

/** 「我的風格」：字幕樣式（含逐字變色）、濾鏡、轉場記成一組，下一支影片一次套用。 */
export interface StyleParts {
  caption: CaptionStylePatch | null;
  /** 跟著字幕樣式一起套；null 是「不用逐字變色」，沒有這一項是 0.15.0 以前存的，套用時不動。 */
  karaoke?: Karaoke | null;
  color: ColorPatch | null;
  transition: TransitionInput | null;
}
export type StylePart = Exclude<keyof StyleParts, "karaoke">;

export const PART_LABELS: Record<StylePart, string> = { caption: "字幕樣式", color: "濾鏡", transition: "轉場" };

/** 出現最多（照 weight 加總）的值；沒有就是 null。 */
function mostUsed<T>(items: ReadonlyArray<{ value: T; key: string; weight: number }>): T | null {
  const totals = new Map<string, { value: T; weight: number }>();
  for (const item of items) {
    const total = totals.get(item.key);
    if (total) total.weight += item.weight;
    else totals.set(item.key, { value: item.value, weight: item.weight });
  }
  return [...totals.values()].sort((a, b) => b.weight - a.weight)[0]?.value ?? null;
}

/** 這個專案現在的樣子：濾鏡取用得最久的那個、轉場取用得最多的那個（原色、沒轉場不算）。 */
export function styleOf(view: ProjectView): StyleParts {
  const clips = mainVideoTrack(view)?.clips ?? [];
  return {
    caption: view.captionStyle && { ...view.captionStyle },
    karaoke: view.karaoke,
    color: mostUsed(clips.flatMap((clip) => {
      if (!clip.color || filterOf(clip.color) === "") return [];
      // 白平衡是電腦版對每段素材個別校的色：不算風格。
      const value: ColorPatch = {};
      for (const key of FILTER_KEYS) value[key] = clip.color[key] ?? NEUTRAL_COLOR[key];
      return [{ value, key: JSON.stringify(value), weight: clip.duration }];
    })),
    transition: mostUsed(clips.flatMap(({ transitionOut }) => (
      transitionOut ? [{ value: { presetId: transitionOut.presetId, duration: transitionOut.duration }, key: `${transitionOut.presetId}|${transitionOut.duration}`, weight: 1 }] : []
    ))),
  };
}

/** 給人看的內容說明，例如「字幕 54 級、濾鏡「暖色」、轉場「交叉溶解」」。 */
export function describeStyle(parts: StyleParts): string {
  const items: string[] = [];
  if (parts.caption?.fontSize) items.push(`字幕 ${Math.round(parts.caption.fontSize)} 級${parts.karaoke ? "（逐字變色）" : ""}`);
  if (parts.color) items.push(`濾鏡「${colorName(parts.color)}」`);
  if (parts.transition) items.push(`轉場「${transitionLabel(parts.transition.presetId)}」`);
  return items.join("、") || "沒有特別的設定";
}

function colorName(color: ColorPatch): string {
  return FILTER_PRESETS.find((preset) => preset.id === filterOf(color))?.label ?? "自訂";
}

export interface StylePlan {
  command: EditCommand | null;
  /** 鎖住或有動畫、沒有套到的片段數。 */
  skipped: number;
}

/** 把風格套到整支影片：字幕樣式一次、每一段的濾鏡、每個接點的轉場。wanted 是使用者勾的部分。 */
export function styleCommands(view: ProjectView, name: string, parts: StyleParts, wanted: ReadonlySet<StylePart>): StylePlan {
  const clips = mainVideoTrack(view)?.clips ?? [];
  const commands: EditCommand[] = [];
  const skipped = new Set<string>();
  if (parts.caption && wanted.has("caption") && view.editable.captionStyle && view.captionStyle) {
    commands.push({ type: "set_caption_style", patch: { ...parts.caption } });
    if (parts.karaoke !== undefined && view.editable.timeline) commands.push({ type: "set_project_own", patch: { karaoke: parts.karaoke } });
  }
  if (parts.color && wanted.has("color")) {
    for (const clip of clips) {
      if (clip.analysis.canMove && !isAnimated(clip)) commands.push({ type: "set_clip_color", clipId: clip.id, patch: { ...parts.color } });
      else skipped.add(clip.id);
    }
  }
  if (parts.transition && wanted.has("transition")) {
    for (const joint of joints(clips, view.fps)) {
      if (joint.left.analysis.canMove && joint.right.analysis.canMove) commands.push(...jointCommands(joint.left.id, joint.right.id, { ...parts.transition }));
      else skipped.add(joint.left.id);
    }
  }
  return { command: commands.length ? { type: "batch", label: `套用風格：${name}`, commands } : null, skipped: skipped.size };
}

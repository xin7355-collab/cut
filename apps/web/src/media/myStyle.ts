import { NEUTRAL_COLOR, type CaptionStylePatch, type ColorPatch, type EditCommand, type TransitionInput } from "@cut/editor-core";
import { DEFAULT_EMPHASIS, type Emphasis, type Karaoke, type ProjectView } from "@cut/project-adapter";
import { FILTER_KEYS, filterOf, FILTER_PRESETS } from "./color";
import { isAnimated, mainVideoTrack } from "./plan";
import { jointCommands, joints, transitionLabel } from "./transitions";

/** 「我的風格」：字幕樣式（含逐字變色、重點字的樣子）、濾鏡、轉場記成一組，下一支影片一次套用。 */
export interface StyleParts {
  caption: CaptionStylePatch | null;
  /** 跟著字幕樣式一起套；null 是「不用逐字變色」，沒有這一項是 0.15.0 以前存的，套用時不動。 */
  karaoke?: Karaoke | null;
  /** 重點字的顏色、大小，也跟著字幕樣式一起套；null 是預設的樣子，沒有這一項是 0.27.0 以前存的。哪些字是重點不記：每支影片講的不一樣。 */
  emphasis?: Emphasis | null;
  color: ColorPatch | null;
  /** every：每幾個接點放一次，其他的直接切換；沒寫就是每個接點都放。"none" 是這個風格不用轉場，套用時有的也拿掉。 */
  transition: (TransitionInput & { every?: number }) | "none" | null;
}
export type StylePart = Exclude<keyof StyleParts, "karaoke" | "emphasis">;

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
    emphasis: view.emphasis.color === DEFAULT_EMPHASIS.color && view.emphasis.scale === DEFAULT_EMPHASIS.scale ? null : view.emphasis,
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
export function describeStyle({ caption, karaoke, emphasis, color, transition }: StyleParts): string {
  const items: string[] = [];
  const extras = [...(karaoke ? ["逐字變色"] : []), ...(emphasis ? [`重點字 ${Math.round(emphasis.scale * 100)}%`] : [])];
  if (caption?.fontSize) items.push(`字幕 ${Math.round(caption.fontSize)} 級${extras.length ? `（${extras.join("、")}）` : ""}`);
  if (color) items.push(filterOf(color) ? `濾鏡「${FILTER_PRESETS.find(({ id }) => id === filterOf(color))?.label ?? "自訂"}」` : "不用濾鏡");
  if (transition === "none") items.push("不用轉場");
  else if (transition) items.push(`轉場「${transitionLabel(transition.presetId)}」${(transition.every ?? 1) > 1 ? `每 ${transition.every} 個接點一次` : ""}`);
  return items.join("、") || "沒有特別的設定";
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
    if (view.editable.timeline) {
      if (parts.karaoke !== undefined) commands.push({ type: "set_project_own", patch: { karaoke: parts.karaoke } });
      if (parts.emphasis !== undefined) commands.push({ type: "set_project_own", patch: { emphasis: parts.emphasis } });
    }
  }
  if (parts.color && wanted.has("color")) {
    for (const clip of clips) {
      if (clip.analysis.canMove && !isAnimated(clip)) commands.push({ type: "set_clip_color", clipId: clip.id, patch: { ...parts.color } });
      else skipped.add(clip.id);
    }
  }
  if (parts.transition && wanted.has("transition")) {
    const { transition } = parts;
    joints(clips, view.fps).forEach(({ left, right }, index) => {
      const value = transition !== "none" && (index + 1) % (transition.every ?? 1) === 0 ? { presetId: transition.presetId, duration: transition.duration } : null;
      if (!value && !left.transitionOut && !right.transitionIn) return;
      if (left.analysis.canMove && right.analysis.canMove) commands.push(...jointCommands(left.id, right.id, value));
      else skipped.add(left.id);
    });
  }
  return { command: commands.length ? { type: "batch", label: `套用風格：${name}`, commands } : null, skipped: skipped.size };
}

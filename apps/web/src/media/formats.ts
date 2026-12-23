import { applyEdit, type EditCommand } from "@cut/editor-core";
import { buildView, type ClipView, type JsonObject, type ProjectView } from "@cut/project-adapter";
import { reframeOverlays, type OverlayClip } from "./addOverlay";
import type { Measure } from "./captions";
import type { Sighting } from "./follow";
import { followCommands, worthFollowing } from "./followEdit";
import type { LinkedMedia } from "./library";
import { buildRenderPlan, framable, mainVideoTrack, overlayTracks, sourceSizeOf, type RenderPlan } from "./plan";
import { reframe, type CANVAS_FORMATS, type FramedClip, type Size } from "./placement";
import { reframeTitles } from "./titleStyles";

/** 換畫面比例要改什麼，和「同一支影片一次輸出好幾種比例」。純計算，Node 可測。 */

export type CanvasFormat = (typeof CANVAS_FORMATS)[number];

type Media = ReadonlyMap<string, LinkedMedia>;

/** 「9:16 直式（Reels、Shorts、限時動態）」只留「9:16 直式」。 */
export const formatName = ({ label }: CanvasFormat) => label.replace(/（.*）/, "");

export function framedClip(view: ProjectView, media: Media, clip: ClipView): FramedClip {
  return { id: clip.id, transform: clip.transform, source: sourceSizeOf(view, media, clip.assetId), editable: framable(clip) };
}

/** 換成 next 這種畫面大小的全部修改：主畫面每一段、疊加的畫面、字卡。wanted：主畫面全部改成這種擺法；不給就各自維持原本的。 */
export function formatCommands(view: ProjectView, media: Media, next: Size, measure: Measure, wanted?: "fit" | "fill"): EditCommand[] {
  const clips = (mainVideoTrack(view)?.clips ?? []).map((clip) => framedClip(view, media, clip));
  const overlays = overlayTracks(view).flatMap((track) => track.clips).map((clip): OverlayClip => ({ ...framedClip(view, media, clip), shape: clip.shape }));
  return [
    { type: "set_project_resolution", width: next.width, height: next.height },
    ...reframe(clips, view, next, wanted).map(([clipId, patch]): EditCommand => ({ type: "update_clip_transform", clipId, patch })),
    ...reframeOverlays(overlays, view, next),
    ...reframeTitles(view, next, measure),
  ];
}

/** 做成別的比例時，比例不合的部分：fill 裁掉（中間留著）、follow 裁掉但對著人、blur 完整顯示，空的地方放模糊的同一個畫面。 */
export type Placing = "fill" | "follow" | "blur";

/** 換了比例要跟著人裁的片段：填滿之後真的有被裁掉的地方，而且還沒自己設過跟誰。 */
export function clipsToFollow(view: ProjectView, media: Media, formats: readonly Size[]): ClipView[] {
  return (mainVideoTrack(view)?.clips ?? []).filter((clip) => {
    const source = sourceSizeOf(view, media, clip.assetId);
    return framable(clip) && !clip.follow && !clip.hidden && source !== null && formats.some((format) => worthFollowing(clip, source, format));
  });
}

export interface FormatOptions {
  doc: JsonObject;
  view: ProjectView;
  media: Media;
  measure: Measure;
  placing: Placing;
  /** 每一段裡的人在哪裡（placing 是 follow 才有）。 */
  sightings?: ReadonlyMap<string, readonly Sighting[]>;
}

export interface FormatVersion {
  plan: RenderPlan;
  /** 這個版本要讓使用者知道的事。 */
  notes: string[];
}

/** 同一支影片做成 format 這種比例：回傳拿去輸出的規劃，使用者的專案完全不動。 */
export function versionIn(format: CanvasFormat, { doc, view, media, measure, placing, sightings }: FormatOptions): FormatVersion {
  const change = (current: JsonObject, commands: EditCommand[]) => (commands.length ? applyEdit(current, { type: "batch", label: `輸出 ${format.id}`, commands }).doc : current);
  let next = change(doc, [
    ...formatCommands(view, media, format, measure, placing === "blur" ? "fit" : "fill"),
    // 自己選過背景（白色、某個顏色）的照樣用自己選的。
    ...(placing === "blur" && view.backdrop === null ? [{ type: "set_project_own", patch: { backdrop: "blur" } } as const] : []),
  ]);
  const notes: string[] = [];
  if (sightings?.size) {
    const reframed = buildView(next);
    const clips = (mainVideoTrack(reframed)?.clips ?? []).filter((clip) => sightings.has(clip.id));
    let nobody = 0;
    next = change(next, clips.flatMap((clip) => {
      const source = sourceSizeOf(reframed, media, clip.assetId);
      if (!source || !worthFollowing(clip, source, reframed)) return [];
      const commands = followCommands(clip, source, reframed, sightings.get(clip.id)!);
      if (!commands) nobody += 1;
      return commands ?? [];
    }));
    if (nobody) notes.push(`${nobody} 段沒看到人，畫面對著中間。`);
  }
  const locked = (mainVideoTrack(view)?.clips ?? []).filter((clip) => !framable(clip)).length;
  if (locked) notes.push(`${locked} 段鎖住了或有動畫，照原本的大小放，可能會有黑邊。`);
  return { plan: buildRenderPlan(next, buildView(next), new Set(media.keys())), notes };
}

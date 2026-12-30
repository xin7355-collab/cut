import type { EditCommand } from "@cut/editor-core";
import { captionMargin, EDITKIN_DEFAULT_CAPTION_STYLE, type ClipView, type JsonObject, type ProjectView } from "@cut/project-adapter";
import { reframeOverlays, type OverlayClip } from "./addOverlay";
import type { Measure } from "./captions";
import { Draft } from "./draft";
import type { Sighting } from "./follow";
import { followCommands, worthFollowing } from "./followEdit";
import type { LinkedMedia } from "./library";
import { safeArea } from "./overlayPlace";
import { buildRenderPlan, clipSizeOf, framable, mainVideoTrack, overlayTracks, sourceSizeOf, type RenderPlan } from "./plan";
import { reframe, type CANVAS_FORMATS, type FramedClip, type Size } from "./placement";
import { reframeTitles } from "./titleStyles";

/** 換畫面比例要改什麼，和「同一支影片一次輸出好幾種比例」。純計算，Node 可測。 */

export type CanvasFormat = (typeof CANVAS_FORMATS)[number];

type Media = ReadonlyMap<string, LinkedMedia>;

/** 「9:16 直式（Reels、Shorts、限時動態）」只留「9:16 直式」。 */
export const formatName = ({ label }: CanvasFormat) => label.replace(/（.*）/, "");

export function framedClip(view: ProjectView, media: Media, clip: ClipView): FramedClip {
  return { id: clip.id, transform: clip.transform, source: clipSizeOf(view, media, clip), editable: framable(clip) };
}

/** 換成 next 這種畫面大小的全部修改：主畫面每一段、疊加的畫面、字卡。wanted：主畫面全部改成這種擺法；不給就各自維持原本的。 */
export function formatCommands(view: ProjectView, media: Media, next: Size, measure: Measure, wanted?: "fit" | "fill"): EditCommand[] {
  const main = mainVideoTrack(view)?.clips ?? [];
  const clips = main.filter(({ side }) => !side).map((clip) => framedClip(view, media, clip));
  // 並排的那幾段會照新的比例重新排，一樣剛好蓋滿：只有自己移過的位置要換算。
  const moved = main.filter((clip) => clip.side && framable(clip) && (clip.transform.x !== 0 || clip.transform.y !== 0));
  const overlays = overlayTracks(view).flatMap((track) => track.clips).map((clip): OverlayClip => ({ ...framedClip(view, media, clip), shape: clip.shape }));
  return [
    { type: "set_project_resolution", width: next.width, height: next.height },
    ...reframe(clips, view, next, wanted).map(([clipId, patch]): EditCommand => ({ type: "update_clip_transform", clipId, patch })),
    ...moved.map(({ id, transform: { x, y } }): EditCommand => ({ type: "update_clip_transform", clipId: id, patch: { x: (x * next.width) / view.width, y: (y * next.height) / view.height } })),
    ...reframeOverlays(overlays, view, next),
    ...reframeTitles(view, next, measure),
    ...recaption(view, next),
  ];
}

/**
 * 字幕離上下邊緣的距離存的是像素：畫面換了高度，不跟著換算的話，直的放在下面兩成的字幕，換成橫的會跑到畫面中間；
 * 橫的換成直的則會落在 App 按鈕的下面。沒調過的換成新比例的標準位置，自己調過的照比例換算。
 */
function recaption(view: ProjectView, next: Size): EditCommand[] {
  const style = view.captionStyle;
  if (!style || !view.editable.captionStyle) return [];
  const [tall, willBeTall] = [view.height > view.width, next.height > next.width];
  const move = (margin: number, alignment: number) => {
    const scaled = Math.round((margin * next.height) / view.height);
    if (tall === willBeTall) return scaled;
    if (margin === captionMargin(view) || margin === EDITKIN_DEFAULT_CAPTION_STYLE.marginV) return captionMargin(next);
    // 橫的影片沒有東西會蓋住邊緣，放得比較靠邊；換成直的至少要離開按鈕（上面是標題列）。
    return willBeTall ? Math.max(scaled, alignment > 6 ? Math.round(safeArea(next).top * next.height) : captionMargin(next)) : scaled;
  };
  const margin = move(style.marginV, style.alignment);
  return [
    ...(margin === style.marginV ? [] : [{ type: "set_caption_style", patch: { marginV: margin } } as const]),
    ...view.captions.flatMap(({ id, look }): EditCommand[] => {
      if (look?.marginV === undefined) return [];
      const own = move(look.marginV, look.alignment ?? style.alignment);
      return own === look.marginV ? [] : [{ type: "set_caption_own", captionId: id, patch: { style: { ...look, marginV: own } } }];
    }),
  ];
}

/** 做成別的比例時，比例不合的部分：fill 裁掉（中間留著）、follow 裁掉但對著人、blur 完整顯示，空的地方放模糊的同一個畫面。 */
export type Placing = "fill" | "follow" | "blur";

export const PLACINGS: readonly { value: Placing; label: string }[] = [
  { value: "fill", label: "裁掉放不下的，留中間" },
  { value: "follow", label: "裁掉放不下的，對著人（AI 找人）" },
  { value: "blur", label: "整個畫面都留著，空的地方放模糊背景" },
];

/** 換了比例要跟著人裁的片段：填滿之後真的有被裁掉的地方，而且還沒自己設過跟誰。 */
export function clipsToFollow(view: ProjectView, media: Media, formats: readonly Size[]): ClipView[] {
  return (mainVideoTrack(view)?.clips ?? []).filter((clip) => {
    const source = sourceSizeOf(view, media, clip.assetId);
    return framable(clip) && !clip.side && !clip.follow && !clip.hidden && source !== null && formats.some((format) => worthFollowing(clip, source, format));
  });
}

export interface FormatOptions {
  media: Media;
  measure: Measure;
  placing: Placing;
  /** 每一段裡的人在哪裡（placing 是 follow 才有）。 */
  sightings?: ReadonlyMap<string, readonly Sighting[]>;
}

/** 整支換成 format 這種比例（一次輸出好幾種比例、一鍵短影音共用）。回傳要讓使用者知道的事。 */
export function changeFormat(draft: Draft, format: Size, { media, measure, placing, sightings }: FormatOptions): string[] {
  const { view } = draft;
  const locked = (mainVideoTrack(view)?.clips ?? []).filter((clip) => !framable(clip)).length;
  draft.apply([
    ...formatCommands(view, media, format, measure, placing === "blur" ? "fit" : "fill"),
    // 自己選過背景（白色、某個顏色）的照樣用自己選的；黑色的換掉，這一項寫的就是放模糊背景。
    ...(placing === "blur" && view.backdrop === null ? [{ type: "set_project_own", patch: { backdrop: "blur" } } as const] : []),
  ]);
  let nobody = 0;
  if (sightings?.size) {
    const reframed = draft.view;
    draft.apply((mainVideoTrack(reframed)?.clips ?? []).filter((clip) => sightings.has(clip.id)).flatMap((clip) => {
      const source = sourceSizeOf(reframed, media, clip.assetId);
      if (!source || !worthFollowing(clip, source, reframed)) return [];
      const commands = followCommands(clip, source, reframed, sightings.get(clip.id)!);
      if (!commands) nobody += 1;
      return commands ?? [];
    }));
  }
  return [
    ...(nobody ? [`${nobody} 段沒看到人，畫面對著中間。`] : []),
    ...(locked ? [`${locked} 段鎖住了或有動畫，照原本的大小放，旁邊可能會空出來。`] : []),
  ];
}

export interface FormatVersion {
  plan: RenderPlan;
  /** 這個版本要讓使用者知道的事。 */
  notes: string[];
}

/** 同一支影片做成 format 這種比例：回傳拿去輸出的規劃，使用者的專案完全不動。 */
export function versionIn(format: CanvasFormat, doc: JsonObject, options: FormatOptions): FormatVersion {
  const draft = new Draft(doc);
  const notes = changeFormat(draft, format, options);
  return { plan: buildRenderPlan(draft.doc, draft.view, new Set(options.media.keys())), notes };
}

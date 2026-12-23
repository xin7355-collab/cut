import type { ColorValues } from "@cut/editor-core";
import {
  asObjects, BACKGROUND_MUSIC_ROLE, isFrozen, isObject, sourceOffsetAt, type AssetView, type CaptionView, type ClipTiming, type JsonObject, type ProjectView,
  type TrackView, type TransformView,
} from "@cut/project-adapter";
import { captionDrawStyle, type CaptionDrawStyle } from "./captions";
import { gradeOf } from "./color";
import { isNeutralTransform } from "./placement";
import { segmentTransitions, transitionKind, type SegmentTransitions } from "./transitions";

/** 時間軸上一段要畫出來（或要出聲）的片段，時間單位是秒。 */
export interface Segment {
  clipId: string;
  assetId: string;
  start: number;
  end: number;
  sourceStart: number;
  /** 變速、倒轉、定格（原速沒有）。 */
  timing?: ClipTiming;
}

/** 主畫面軌上要畫的一段：影片逐格解碼；照片整段顯示同一張。 */
export interface VisualSegment extends Segment {
  kind: "video" | "image";
  /** 頭尾的轉場（手機畫得出來的才有）。 */
  transitions?: SegmentTransitions;
  /** 濾鏡／調色（不是原色才有）。 */
  grade?: ColorValues;
  /** 位置、縮放、旋轉、不透明度（不是 Editkin 預設擺法才有）。 */
  transform?: TransformView;
}

export interface AudioSegment extends Segment {
  volume: number;
  /** 背景音樂（素材標了 Editkin 的 background-music）：輸出時頭尾淡入淡出、有人講話時壓低；其他聲音都算人聲那一路。 */
  music: boolean;
}

export interface RenderPlan {
  width: number;
  height: number;
  fps: number;
  duration: number;
  frameCount: number;
  /** 主畫面軌的片段（影片與照片），依時間排序。 */
  video: VisualSegment[];
  /** 要混進輸出的聲音：主畫面軌片段自己的聲音＋聲音軌（靜音的軌道不算）。 */
  audio: AudioSegment[];
  captions: CaptionView[];
  captionStyle: CaptionDrawStyle | null;
  /** 輸出需要、但還沒連結手機檔案的影片與照片：缺一個就不能輸出（畫面會黑掉一段）。 */
  missingVideo: AssetView[];
  /** 沒連結的聲音素材（例如背景音樂）：照樣能輸出，只是少了那段聲音，所以只提醒。 */
  missingAudio: AssetView[];
  /** 手機輸出做不到、會被略過的電腦版效果。 */
  warnings: string[];
}

const EPSILON = 1e-6;

/** 主畫面軌：Editkin 預設的 video-main；沒有就用第一條畫面軌。 */
export function mainVideoTrack(view: ProjectView): TrackView | null {
  return view.tracks.find((track) => track.kind === "video" && track.id === "video-main") ?? view.tracks.find((track) => track.kind === "video") ?? null;
}

/** 有關鍵影格或表達式動畫的片段：Editkin 的調色與位置跟著動畫走，手機不畫、也不讓改（改了和電腦版不一致）。 */
export function isAnimated(clip: TrackView["clips"][number]): boolean {
  return clip.analysis.blockers.some((blocker) => blocker.code === "keyframes" || blocker.code === "expressions");
}

export function segmentOf(clip: TrackView["clips"][number]): Segment {
  return { clipId: clip.id, assetId: clip.assetId, start: clip.start, end: clip.end, sourceStart: clip.sourceStart, ...(clip.timing ? { timing: clip.timing } : {}) };
}

/** 變速的設定讓這段沒有聲音：選了靜音，或是倒轉、定格（倒著播的聲音沒有用處，照慣例拿掉）。 */
export function isSilentTiming(timing: ClipTiming | null | undefined): boolean {
  return Boolean(timing && (timing.sound === "mute" || timing.reverse || isFrozen(timing)));
}

/** 主畫面軌上「畫得出來」的片段（影片或照片素材、長度大於 0），依時間排序。預覽與輸出共用。 */
export function visualSegments(view: ProjectView): VisualSegment[] {
  const track = mainVideoTrack(view);
  if (!track) return [];
  return track.clips.flatMap((clip): VisualSegment[] => {
    const asset = view.assetById.get(clip.assetId);
    if (clip.duration <= EPSILON || !asset || asset.isComposition || (asset.kind !== "video" && asset.kind !== "image")) return [];
    const transitions = segmentTransitions(clip);
    // 有動畫的片段不畫調色與位置（輸出前會提醒動畫不會出現）。
    const animated = isAnimated(clip);
    const grade = animated ? null : gradeOf(clip.color);
    const transform = animated || isNeutralTransform(clip.transform) ? null : clip.transform;
    return [{ ...segmentOf(clip), kind: asset.kind, ...(transitions ? { transitions } : {}), ...(grade ? { grade } : {}), ...(transform ? { transform } : {}) }];
  }).sort((a, b) => a.start - b.start);
}

function audibleSegments(view: ProjectView, track: TrackView): AudioSegment[] {
  if (track.muted) return [];
  return track.clips.flatMap((clip): AudioSegment[] => {
    const asset = view.assetById.get(clip.assetId);
    if (!asset || clip.duration <= EPSILON || clip.volume <= 0 || isSilentTiming(clip.timing) || asset.isComposition || (asset.kind !== "video" && asset.kind !== "audio")) return [];
    return [{ ...segmentOf(clip), volume: clip.volume, music: asset.role === BACKGROUND_MUSIC_ROLE }];
  });
}

/** 聲音軌（背景音樂、旁白）上要出聲的片段，依時間排序。預覽另外用一個播放器播它們，輸出時和主畫面的聲音混在一起。 */
export function musicSegments(view: ProjectView): AudioSegment[] {
  return view.tracks.filter((track) => track.kind === "audio").flatMap((track) => audibleSegments(view, track)).sort((a, b) => a.start - b.start);
}

/**
 * 自動字幕只聽主畫面軌（影片本身的聲音）：背景音樂混進去，Whisper 會把旋律聽成字，
 * 或在只有音樂的段落編出「謝謝觀看」之類的句子。旁白放在聲音軌的專案，由使用者勾選改用完整的 plan。
 */
export function mainTrackSpeech(plan: Pick<RenderPlan, "audio" | "duration" | "missingAudio">, view: ProjectView): Pick<RenderPlan, "audio" | "duration" | "missingAudio"> {
  const ids = new Set(mainVideoTrack(view)?.clips.map((clip) => clip.id));
  const audio = plan.audio.filter((segment) => ids.has(segment.clipId));
  const used = new Set(audio.map((segment) => segment.assetId));
  return { audio, duration: plan.duration, missingAudio: plan.missingAudio.filter((asset) => used.has(asset.id)) };
}

/**
 * 播放頭在哪個片段：從 hint 開始往後找（逐格輸出時位置只會往前走，不必每格從頭找）。
 * 片段開頭算、結尾不算：剛好在接點上的那一格屬於下一段。
 */
export function segmentIndexAt(segments: readonly Segment[], time: number, hint = 0): number {
  const from = hint > 0 && hint < segments.length && segments[hint]!.start - EPSILON <= time ? hint : 0;
  for (let index = from; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (time < segment.start - EPSILON) return -1;
    if (time < segment.end - EPSILON) return index;
  }
  return -1;
}

/**
 * 時間軸的 time 秒要顯示素材的第幾秒（變速、倒轉、定格都算進去）。
 * frame 是一格多長：倒著播時要多退一格，第一格才會是最後一個畫面（timing.ts）。
 */
export function sourceTimeAt(segment: Segment, time: number, frame = 0): number {
  return segment.sourceStart + sourceOffsetAt(segment.timing ?? null, segment.end - segment.start, time - segment.start, frame);
}

/** 電腦版才有、手機輸出做不到的效果：列出來讓使用者知道輸出的影片會少什麼，而不是默默不見。 */
function unsupportedEffects(doc: JsonObject, view: ProjectView, main: TrackView | null): string[] {
  const warnings: string[] = [];
  const extraVideo = view.tracks.filter((track) => track.kind === "video" && track !== main && track.clips.length).length;
  if (extraVideo) warnings.push(`另外 ${extraVideo} 條畫面軌（疊在主畫面上的畫面）不會輸出。`);
  const rawMain = asObjects(doc.tracks).find((track) => track.id === main?.id);
  const effects = asObjects(rawMain?.clips).filter((clip) => {
    const creative = isObject(clip.creative) ? clip.creative : null;
    // 轉場另外算：認得的樣式手機會畫，不認得的下面單獨提醒。
    const creativeUsed = creative !== null && Object.entries(creative).some(([key, value]) => {
      if (key === "transitionIn" || key === "transitionOut") return false;
      if (Array.isArray(value)) return value.length > 0;
      return value !== undefined && value !== null;
    });
    // 欄位依 Editkin 0.15 的片段格式：這些有設定時畫面會跟原片不同。調色（color）與位置（transform）手機會畫，不算。
    // 表達式動畫也算：手機畫不出來，有調色或位置的話也照原樣輸出（visualSegments），要讓使用者知道。
    // 父子圖層（layer.parentClipId）：Editkin 輸出時會疊上父圖層的位置縮放，手機只畫片段自己的。
    const parented = isObject(clip.layer) && typeof clip.layer.parentClipId === "string" && clip.layer.parentClipId !== "";
    return creativeUsed || parented || asObjects(clip.keyframes).length > 0
      || (isObject(clip.expressions) && Object.keys(clip.expressions).length > 0)
      || asObjects(clip.masks).length > 0 || ["transform3d", "floatingFrame", "layout", "chromaKey"].some((key) => clip[key] !== undefined && clip[key] !== null);
  }).length;
  if (effects) warnings.push(`${effects} 個片段有電腦版的濾鏡樣式、特效、遮罩、父子圖層連動或動畫，手機輸出時這些效果不會出現。`);
  const unknownTransitions = (main?.clips ?? []).flatMap((clip) => [clip.transitionIn, clip.transitionOut])
    .filter((transition) => transition !== null && !transitionKind(transition.presetId))
    .map((transition) => transition!.presetId);
  if (unknownTransitions.length) {
    warnings.push(`${unknownTransitions.length} 個轉場是手機不認得的樣式（${[...new Set(unknownTransitions)].slice(0, 3).join("、")}），輸出時那裡會直接切換。`);
  }
  if (asObjects(doc.motionGraphics).length) warnings.push("動態圖卡（標題動畫）不會輸出。");
  const unplayable = main?.clips.filter((clip) => {
    const asset = view.assetById.get(clip.assetId);
    return !asset || (asset.kind !== "video" && asset.kind !== "image") || asset.isComposition;
  }).length ?? 0;
  if (unplayable) warnings.push(`主畫面軌有 ${unplayable} 個片段是巢狀合成或找不到素材，手機輸出時那段會是黑畫面。`);
  return warnings;
}

/** 把專案整理成「輸出要做的事」。linked：已經連結手機檔案的素材 id。 */
export function buildRenderPlan(doc: JsonObject, view: ProjectView, linked: ReadonlySet<string>): RenderPlan {
  const main = mainVideoTrack(view);
  const video = visualSegments(view);
  const audio = [...(main ? audibleSegments(view, main) : []), ...musicSegments(view)].sort((a, b) => a.start - b.start);

  const unique = (ids: string[]) => [...new Set(ids)].map((id) => view.assetById.get(id)).filter((asset): asset is AssetView => Boolean(asset));
  const missingVideo = unique(video.map((segment) => segment.assetId).filter((id) => !linked.has(id)));
  const videoIds = new Set(video.map((segment) => segment.assetId));
  const missingAudio = unique(audio.map((segment) => segment.assetId).filter((id) => !linked.has(id) && !videoIds.has(id)));

  const duration = view.duration;
  return {
    width: view.width,
    height: view.height,
    fps: view.fps,
    duration,
    frameCount: Math.max(0, Math.round(duration * view.fps)),
    video,
    audio,
    captions: view.captions.filter((caption) => caption.text.trim() && caption.duration > EPSILON),
    captionStyle: captionDrawStyle(doc),
    missingVideo,
    missingAudio,
    warnings: unsupportedEffects(doc, view, main),
  };
}

export type QualityId = "1080p" | "720p";

/** 輸出尺寸：短邊縮到 1080 或 720（不放大），寬高取偶數（H.264 編碼器的要求）。 */
export function outputSize(width: number, height: number, quality: QualityId): { width: number; height: number } {
  const target = quality === "720p" ? 720 : 1080;
  const scale = Math.min(1, target / Math.max(1, Math.min(width, height)));
  const even = (value: number) => Math.max(2, Math.round((value * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

/** 位元率：1080p 約 10 Mbps、720p 約 5 Mbps（手機錄影的一半左右，畫質夠、檔案不會太大）。 */
export function videoBitrate(size: { width: number; height: number }, fps: number): number {
  const pixelsPerSecond = size.width * size.height * Math.min(60, Math.max(1, fps));
  return Math.round(Math.min(20_000_000, Math.max(1_000_000, pixelsPerSecond * 0.16)));
}

export const AUDIO_BITRATE = 160_000;

/** 估計輸出檔大小（位元組），給「要不要整個放在記憶體」的判斷與畫面提示用。 */
export function estimateBytes(plan: Pick<RenderPlan, "duration" | "width" | "height" | "fps">, quality: QualityId, withAudio: boolean): number {
  const size = outputSize(plan.width, plan.height, quality);
  const bits = (videoBitrate(size, plan.fps) + (withAudio ? AUDIO_BITRATE : 0)) * plan.duration;
  return Math.round((bits / 8) * 1.05);
}

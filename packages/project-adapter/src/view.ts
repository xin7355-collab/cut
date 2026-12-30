import { asObjects, isFiniteNumber, isObject, num, str, type JsonObject } from "./json";
import { analyzeClip, externalReferences, type ClipAnalysis } from "./analysis";
import { captionLookOf, captionMarksOf, type CaptionLook, type CaptionStyleView } from "./captionLook";
import { bundledSoundId } from "./create";
import { chromaKeyOf, type Behind, type ChromaKey, type FollowPath } from "./cutout";
import { schemaStatusOf, type SchemaStatus } from "./format";
import { graphicsOf, type GraphicView } from "./graphics";
import type { Mosaic, MosaicStyle } from "./mosaic";
import {
  backdropOf, behindOf, duckOf, emphasisOf, followOf, isPersonOnly, isWhole, karaokeOf, loopOf, mosaicOf, mosaicStyleOf, motionOf, scriptOf, shapeOf, sideOf, steadyOf, voiceOf, type Backdrop,
  type ClipShape, type Emphasis, type Karaoke, type LoopPart, type SlowZoom, type VoiceKind,
} from "./own";
import type { SideBySide } from "./side";
import type { SteadyPath } from "./steady";
import { timingOf, type ClipTiming } from "./timing";

export type AssetKind = "video" | "audio" | "image" | "other";

export interface AssetView {
  id: string;
  name: string;
  kind: AssetKind;
  duration: number | null;
  /** 只取檔名，不顯示完整路徑（路徑常含電腦使用者名稱）。 */
  fileName: string;
  width: number | null;
  height: number | null;
  isComposition: boolean;
  /** 素材的用途（Editkin MediaAsset.role），例如背景音樂的 "background-music"；沒有是 null。 */
  role: string | null;
  /** 掌鏡內建的音效、配樂是哪一個；使用者自己的檔案是 null。 */
  bundled: string | null;
  /** 裡面要遮的臉、車牌（素材的時間）；沒找過、沒框過是 null。 */
  mosaic: Mosaic | null;
}

/** 轉場（Editkin 的 CreativeTransition）：樣式 id 與秒數。樣式手機不一定認得，輸出時由 transitions.ts 判斷。 */
export interface TransitionView {
  presetId: string;
  duration: number;
}

/**
 * 片段的平面位置（Editkin 的 Transform2D）：x、y 是專案畫布的像素（0 = 置中），scale 以畫布中心縮放，
 * rotation 是順時針的度數，opacity 是不透明度。缺的或不合法的值用 Editkin 的預設（置中、原大小、不旋轉、不透明），畫面才不會整個不見。
 */
export interface TransformView {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
}

export interface ClipView {
  id: string;
  assetId: string;
  trackId: string;
  start: number;
  sourceStart: number;
  /** 用到素材幾秒：原速就是 duration；變速後不一樣，定格是 0。 */
  sourceDuration: number;
  duration: number;
  end: number;
  volume: number;
  /** 變速、倒轉、定格（掌鏡自己的資料）；原速是 null。 */
  timing: ClipTiming | null;
  /** 片段開頭的轉場（入場）；沒有是 null。 */
  transitionIn: TransitionView | null;
  /** 片段結尾的轉場（離場）；沒有是 null。 */
  transitionOut: TransitionView | null;
  /** 調色值（Editkin 的 ColorAdjustments，只收數字）；片段沒有調色資料是 null。缺的值由使用的一方照 Editkin 補預設。 */
  color: Readonly<Record<string, number>> | null;
  transform: TransformView;
  /** 鏡頭慢慢推近、拉遠；不動是 null。 */
  motion: SlowZoom | null;
  /** 疊加畫面的形狀；長方形是 null。 */
  shape: ClipShape | null;
  /** 綠幕、藍幕去背；沒有是 null。 */
  chroma: ChromaKey | null;
  /** 只留人（手機上的 AI 去背）。 */
  person: boolean;
  /** 去背之後，後面放什麼；不放是 null。 */
  behind: Behind | null;
  /** 畫面跟著人走；沒開是 null。 */
  follow: FollowPath | null;
  /** 防手震；沒開是 null。 */
  steady: SteadyPath | null;
  /** 並排：同一段裡一起放的其他畫面；沒有是 null。 */
  side: SideBySide | null;
  /** 整支都顯示（圖片、浮水印）：時間跟著主畫面走。 */
  whole: boolean;
  /** 自動接到片尾的背景音樂：哪一首的第幾段；其他片段是 null。 */
  loop: LoopPart | null;
  /** 這段播的時候，影片本身的聲音剩幾倍（旁白用）；null = 照原樣。 */
  duck: number | null;
  /** 聲音變成哪一種（低沉、機器人…）；null = 原本的聲音。 */
  voice: VoiceKind | null;
  /** 在電腦上關掉的圖層，或只用來控制別的圖層的（調整、控制圖層）：Editkin 不畫它本身、也不出聲。 */
  hidden: boolean;
  analysis: ClipAnalysis;
}

export interface TrackView {
  index: number;
  id: string;
  name: string;
  kind: string;
  locked: boolean;
  muted: boolean;
  clips: ClipView[];
}

export interface CaptionView {
  index: number;
  id: string;
  text: string;
  start: number;
  duration: number;
  end: number;
  translation: { text: string; language: string } | null;
  /** 這一句自己的樣式；和整部片一樣是 null。 */
  look: CaptionLook | null;
  /** 這一句要放大、變色的重點字；沒有就是空的。 */
  marks: readonly string[];
  templateOwned: boolean;
  deletable: boolean;
}

export interface Editability {
  timeline: boolean;
  captions: boolean;
  captionStyle: boolean;
  reasons: string[];
}

export interface ProjectView {
  id: string;
  name: string;
  fps: number;
  width: number;
  height: number;
  revision: number | null;
  schemaVersion: number | null;
  schemaStatus: SchemaStatus;
  duration: number;
  assets: AssetView[];
  assetById: Map<string, AssetView>;
  tracks: TrackView[];
  captions: CaptionView[];
  captionStyle: CaptionStyleView | null;
  /** 講到哪個字，哪個字變色；沒開是 null。 */
  karaoke: Karaoke | null;
  /** 重點字變成什麼顏色、多大。 */
  emphasis: Emphasis;
  /** 標題字卡、貼圖（Editkin 的 motionGraphics），照存檔的順序：後面的畫在上面。 */
  graphics: GraphicView[];
  /** 畫面蓋不滿時後面放什麼；null 是黑色。 */
  backdrop: Backdrop | null;
  /** 馬賽克遮成什麼樣子、多大（整個專案一組）。 */
  mosaicStyle: MosaicStyle;
  /** 錄旁白時要唸的稿子；沒有是空的。 */
  script: string;
  editable: Editability;
}

export function fileNameFromUri(uri: string): string {
  let value = uri;
  if (/^file:\/\//i.test(value)) {
    try {
      value = decodeURIComponent(new URL(value).pathname);
    } catch {
      /* 保留原字串 */
    }
  }
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? value;
}

function assetKind(value: unknown): AssetKind {
  return value === "video" || value === "audio" || value === "image" ? value : "other";
}

/**
 * 判斷時間軸／字幕／字幕樣式能不能改。剪輯核心每個動作都會呼叫，所以不建整份畫面資料。
 */
export function editabilityOf(doc: JsonObject): Editability {
  const { status } = schemaStatusOf(doc.schemaVersion);
  const reasons: string[] = [];
  const tracksRaw = doc.tracks;
  const timelineShapeOk = Array.isArray(tracksRaw) && asObjects(tracksRaw).every((track) => typeof track.id === "string" && Array.isArray(track.clips));
  if (!timelineShapeOk) reasons.push("軌道結構與已知格式不同，時間軸只能檢視。");
  if (status === "unknown") reasons.push("找不到可辨識的 schemaVersion，只能檢視。");
  const captionsOk = Array.isArray(doc.captions);
  if (!captionsOk) reasons.push("沒有找到字幕清單（新版可能改了字幕結構），字幕只能檢視。");
  const styleOk = isObject(doc.captionStyle);
  if (!styleOk) reasons.push("沒有找到字幕樣式，樣式只能檢視。");
  return {
    timeline: timelineShapeOk && status !== "unknown",
    captions: captionsOk && status !== "unknown",
    captionStyle: styleOk && status !== "unknown",
    reasons,
  };
}

function colorOf(value: unknown): Readonly<Record<string, number>> | null {
  if (!isObject(value)) return null;
  const entries = Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]));
  return Object.fromEntries(entries);
}

const NEUTRAL_TRANSFORM: Readonly<TransformView> = Object.freeze({ x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 });

function transformOf(value: unknown): TransformView {
  const source = isObject(value) ? value : {};
  const pick = (key: keyof TransformView, valid: (value: number) => boolean = () => true) => {
    const item = source[key];
    return isFiniteNumber(item) && valid(item) ? item : NEUTRAL_TRANSFORM[key];
  };
  return { x: pick("x"), y: pick("y"), scale: pick("scale", (value) => value > 0), rotation: pick("rotation"), opacity: pick("opacity", (value) => value >= 0 && value <= 1) };
}

/** Editkin 0.15 的輸出：layer.enabled 不是 false、role 是 content（或沒寫）才是看得到、聽得到的內容。 */
function isHidden(layer: unknown): boolean {
  return isObject(layer) && (layer.enabled === false || (layer.role !== undefined && layer.role !== "content"));
}

/** 和剪輯核心同一個判斷（isObject）：不是物件的值不算轉場。 */
function transitionOf(value: unknown): TransitionView | null {
  if (!isObject(value)) return null;
  return { presetId: str(value.presetId) ?? "", duration: num(value.duration) ?? 0 };
}

export function buildView(doc: JsonObject): ProjectView {
  const { schemaVersion, status } = schemaStatusOf(doc.schemaVersion);
  const fps = num(doc.fps) ?? 30;
  const editable = editabilityOf(doc);
  const tracksRaw = doc.tracks;

  const assets = asObjects(doc.assets).map((asset): AssetView => {
    const uri = str(asset.uri) ?? "";
    return {
      id: str(asset.id) ?? "",
      name: str(asset.name) ?? fileNameFromUri(uri),
      kind: assetKind(asset.kind),
      duration: num(asset.duration) ?? null,
      fileName: fileNameFromUri(uri),
      width: num(asset.width) ?? null,
      height: num(asset.height) ?? null,
      isComposition: typeof asset.compositionId === "string",
      role: str(asset.role) ?? null,
      bundled: bundledSoundId(uri),
      mosaic: mosaicOf(asset),
    };
  });
  const assetById = new Map(assets.map((asset) => [asset.id, asset]));

  const tracks = asObjects(tracksRaw).map((track, trackIndex): TrackView => ({
    index: trackIndex,
    id: str(track.id) ?? `#${trackIndex}`,
    name: str(track.name) ?? `軌道 ${trackIndex + 1}`,
    kind: str(track.kind) ?? "unknown",
    locked: track.locked === true,
    muted: track.muted === true,
    clips: asObjects(track.clips).map((clip, clipIndex): ClipView => {
      const start = num(clip.timelineStart) ?? 0;
      const duration = num(clip.duration) ?? 0;
      const creative = isObject(clip.creative) ? clip.creative : undefined;
      const timing = timingOf(clip);
      return {
        id: str(clip.id) ?? `#${trackIndex}.${clipIndex}`,
        assetId: str(clip.assetId) ?? "",
        trackId: str(clip.trackId) ?? "",
        start,
        sourceStart: num(clip.sourceStart) ?? 0,
        sourceDuration: timing ? timing.source : duration,
        duration,
        end: start + duration,
        volume: num(clip.volume) ?? 1,
        timing,
        transitionIn: transitionOf(creative?.transitionIn),
        transitionOut: transitionOf(creative?.transitionOut),
        color: colorOf(clip.color),
        transform: transformOf(clip.transform),
        motion: motionOf(clip),
        shape: shapeOf(clip),
        chroma: chromaKeyOf(clip),
        person: isPersonOnly(clip),
        behind: behindOf(clip),
        follow: followOf(clip),
        steady: steadyOf(clip),
        side: sideOf(clip),
        whole: isWhole(clip),
        loop: loopOf(clip),
        duck: duckOf(clip),
        voice: voiceOf(clip),
        hidden: isHidden(clip.layer),
        analysis: analyzeClip(doc, trackIndex, clipIndex),
      };
    }),
  }));

  const captions = asObjects(doc.captions).map((caption, index): CaptionView => {
    const start = num(caption.start) ?? 0;
    const duration = num(caption.duration) ?? 0;
    const translation = isObject(caption.translation) && typeof caption.translation.text === "string" && typeof caption.translation.language === "string"
      ? { text: caption.translation.text, language: caption.translation.language }
      : null;
    const id = str(caption.id) ?? `#${index}`;
    return {
      index,
      id,
      text: str(caption.text) ?? "",
      start,
      duration,
      end: start + duration,
      translation,
      look: captionLookOf(caption),
      marks: captionMarksOf(caption),
      templateOwned: isObject(caption.templateOwner),
      deletable: editable.captions && externalReferences(doc, id).length === 0,
    };
  });

  let captionStyle: CaptionStyleView | null = null;
  if (isObject(doc.captionStyle)) {
    const style = doc.captionStyle;
    captionStyle = {
      fontFamily: str(style.fontFamily) ?? "Noto Sans TC",
      fontSize: num(style.fontSize) ?? 54,
      color: str(style.color) ?? "#FFFFFF",
      outlineColor: str(style.outlineColor) ?? "#000000",
      outlineWidth: num(style.outlineWidth) ?? 0,
      alignment: num(style.alignment) ?? 2,
      marginV: num(style.marginV) ?? 72,
      bold: style.bold === true,
      italic: style.italic === true,
      backgroundColor: str(style.backgroundColor) ?? "#00000000",
      translationFontSize: num(style.translationFontSize) ?? 36,
      translationColor: str(style.translationColor) ?? "#DCE8FF",
    };
  }

  const graphics = graphicsOf(doc);
  const ends = [
    ...tracks.flatMap((track) => track.clips.map((clip) => clip.end)),
    ...captions.map((caption) => caption.end),
    ...graphics.map((graphic) => graphic.end),
  ].filter(isFiniteNumber);

  return {
    id: str(doc.id) ?? "",
    name: str(doc.name) ?? "未命名影片",
    fps,
    width: num(doc.width) ?? 1920,
    height: num(doc.height) ?? 1080,
    revision: num(doc.revision) ?? null,
    schemaVersion,
    schemaStatus: status,
    duration: ends.length ? Math.max(...ends) : 0,
    assets,
    assetById,
    tracks,
    captions,
    captionStyle,
    karaoke: karaokeOf(doc),
    emphasis: emphasisOf(doc),
    graphics,
    backdrop: backdropOf(doc),
    mosaicStyle: mosaicStyleOf(doc),
    script: scriptOf(doc),
    editable,
  };
}

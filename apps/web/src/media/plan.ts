import type { ColorValues } from "@cut/editor-core";
import {
  asObjects, BACKGROUND_MUSIC_ROLE, chromaKeyOf, DEFAULT_CROP, formatClock, isFrozen, isObject, NARRATION_ROLE, SOUND_EFFECT_ROLE, sourceOffsetAt, type AssetView, type Backdrop, type Behind, type CaptionView, type ChromaKey, type ClipShape,
  type ClipTiming, type ClipView, type FollowPath, type GraphicView, type JsonObject, type Karaoke, type MosaicStyle, type MosaicTrack, type ProjectView, type SideCrop, type SideLayout, type SlowZoom, type SteadyPath,
  type TrackView, type TransformView, type VoiceKind,
} from "@cut/project-adapter";
import { captionDrawStyle, type CaptionDrawStyle } from "./captions";
import { gradeOf } from "./color";
import type { LinkedMedia } from "./library";
import type { DuckWindow } from "./mastering";
import { isNeutralTransform, type Size } from "./placement";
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

/** 要畫的一段（主畫面，或疊在上面的）：影片逐格解碼；照片整段顯示同一張。 */
export interface VisualSegment extends Segment {
  kind: "video" | "image";
  /** 頭尾的轉場（手機畫得出來的才有）。 */
  transitions?: SegmentTransitions;
  /** 濾鏡／調色（不是原色才有）。 */
  grade?: ColorValues;
  /** 位置、縮放、旋轉、不透明度（不是 Editkin 預設擺法才有）。 */
  transform?: TransformView;
  /** 鏡頭慢慢推近、拉遠。 */
  motion?: SlowZoom;
  /** 剪成圓角、圓形（疊加的畫面才有）。 */
  shape?: ClipShape;
  /** 綠幕、藍幕去背。 */
  chroma?: ChromaKey;
  /** 人像去背：只留下人。 */
  person?: true;
  /** 去背後放在後面的東西（有去背才有）。 */
  behind?: Behind;
  /** 畫面跟著人走的路徑（主畫面才有）。 */
  follow?: FollowPath;
  /** 防手震：每一格往回移多少。 */
  steady?: SteadyPath;
  /** 並排：這一段其實是兩三個畫面排在一起（主畫面才有）。位置、濾鏡、轉場都是對著排好的那一整張。 */
  side?: SideView;
  /** 畫面裡要打馬賽克的地方；並排的在每一格自己的 segment 裡。 */
  mosaic?: SegmentMosaic;
  /** 去背後放在後面的照片裡，要打馬賽克的地方。 */
  behindMosaic?: SegmentMosaic;
}

/** 這一段會看到的臉、車牌（素材的時間）和遮成什麼樣子。 */
export interface SegmentMosaic {
  tracks: readonly MosaicTrack[];
  style: MosaicStyle;
  /** 遮的東西、樣子有一個不同就不同：留著的舊畫面要不要重做看它。拿掉一個再框一個，代號會一樣，所以位置也算。 */
  key: string;
}

/** 並排的一格。 */
export interface SideCell {
  /** 這一格的畫面：時間和這一段一模一樣的一段，只是素材不同。 */
  segment: VisualSegment;
  crop: SideCrop;
  /** 專案裡記的畫面大小：還沒連結檔案時挑排法用。 */
  recorded: Size | null;
}

export interface SideView {
  /** 沒選是 null：照畫面的長相自動挑（sideBySide.ts）。 */
  layout: SideLayout | null;
  /** 每一格，照格子的順序；第 own 格是這一段自己的畫面。 */
  cells: readonly SideCell[];
  own: number;
  /** 中間的線；沒有是 null。 */
  line: string | null;
  /** 每一格標的字；都不標是 null。 */
  labels: readonly string[] | null;
}

/**
 * 這段聲音輸出時怎麼處理：
 * - music：背景音樂（素材標了 Editkin 的 background-music）。頭尾淡入淡出、有人講話時壓低。
 * - effect：音效。不降噪（人聲降噪會把它當成噪音濾掉）、不拿去辨識字幕，其他和人聲一樣。
 * - voice：其他全部（影片本身的聲音、旁白、電腦版放的聲音），和 Editkin 一樣當成人聲那一路。
 */
export type SoundRole = "voice" | "music" | "effect";

export interface AudioSegment extends Segment {
  volume: number;
  role: SoundRole;
  /** 影片本身的聲音：旁白講話的這幾段要變小聲。 */
  ducks?: readonly DuckWindow[];
  /** 變聲（只有人聲那一路）。 */
  voice?: VoiceKind;
}

export interface RenderPlan {
  width: number;
  height: number;
  fps: number;
  duration: number;
  frameCount: number;
  /** 主畫面軌的片段（影片與照片），依時間排序。 */
  video: VisualSegment[];
  /** 主畫面蓋不滿時後面放什麼；null 是黑色。 */
  backdrop: Backdrop | null;
  /** 疊在主畫面上的片段（子母畫面、圖片、浮水印），一軌一組，後面的在上面。 */
  overlays: VisualSegment[][];
  /** 標題字卡、貼圖（手機畫得出來的），後面的在上面。 */
  graphics: GraphicView[];
  /** 要混進輸出的聲音：主畫面軌與疊加畫面自己的聲音＋聲音軌（靜音的軌道不算）。 */
  audio: AudioSegment[];
  captions: CaptionView[];
  captionStyle: CaptionDrawStyle | null;
  /** 講到哪個字，哪個字變色；沒開是 null。 */
  karaoke: Karaoke | null;
  /** 輸出需要、但還沒連結手機檔案的影片與照片：缺一個就不能輸出（畫面會黑掉一段）。 */
  missingVideo: AssetView[];
  /** 沒連結的疊加畫面（子母畫面、浮水印）：照樣能輸出，只是不會出現，所以只提醒。 */
  missingOverlays: AssetView[];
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

/** 主畫面到第幾秒為止：疊加的東西、字卡、聲音超過這裡的話，影片最後會多出一段黑畫面。 */
export function mainEnd(view: ProjectView): number {
  return Math.max(0, ...(mainVideoTrack(view)?.clips ?? []).map((clip) => clip.end));
}

/** 有關鍵影格或表達式動畫的片段：Editkin 的調色與位置跟著動畫走，手機不畫、也不讓改（改了和電腦版不一致）。 */
export function isAnimated(clip: TrackView["clips"][number]): boolean {
  return clip.analysis.blockers.some((blocker) => blocker.code === "keyframes" || blocker.code === "expressions");
}

const sizeOf = (item: { width: number | null; height: number | null } | null | undefined): Size | null => (item?.width && item.height ? { width: item.width, height: item.height } : null);

/** 素材畫面轉正後的大小：先看連結的檔案（手機讀到的、直拍已轉正），沒有才用專案裡記的素材寬高。 */
export function sourceSizeOf(view: ProjectView, media: ReadonlyMap<string, LinkedMedia>, assetId: string): Size | null {
  return sizeOf(media.get(assetId)?.info) ?? sizeOf(view.assetById.get(assetId));
}

/** 片段整個畫面的大小：並排的是排好的那一整張（和影片一樣大），其他的就是素材。 */
export function clipSizeOf(view: ProjectView, media: ReadonlyMap<string, LinkedMedia>, clip: Pick<ClipView, "assetId" | "side">): Size | null {
  return clip.side ? { width: view.width, height: view.height } : sourceSizeOf(view, media, clip.assetId);
}

/** 並排的每一格畫面多大：連結的檔案優先，沒有才用專案裡記的。 */
export function cellSizeOf(media: ReadonlyMap<string, LinkedMedia>, { segment, recorded }: SideCell): Size | null {
  return sizeOf(media.get(segment.assetId)?.info) ?? recorded;
}

/** 鎖住的片段不能改；有動畫的片段 Editkin 的位置跟著動畫走，手機改了會和電腦版不一致。 */
export function framable(clip: TrackView["clips"][number]): boolean {
  return clip.analysis.canMove && !isAnimated(clip);
}

export function segmentOf(clip: TrackView["clips"][number]): Segment {
  return { clipId: clip.id, assetId: clip.assetId, start: clip.start, end: clip.end, sourceStart: clip.sourceStart, ...(clip.timing ? { timing: clip.timing } : {}) };
}

/** 變速的設定讓這段沒有聲音：選了靜音，或是倒轉、定格（倒著播的聲音沒有用處，照慣例拿掉）。 */
export function isSilentTiming(timing: ClipTiming | null | undefined): boolean {
  return Boolean(timing && (timing.sound === "mute" || timing.reverse || isFrozen(timing)));
}

/** 畫這一段要不要先找出人在哪。under：這一刻有字躲在人後面（綠幕的不用找：留下來的就是前面的東西）。 */
export function needsPerson(segment: Pick<VisualSegment, "chroma" | "person">, under: boolean): boolean {
  return segment.person === true || (under && segment.chroma === undefined);
}

/** 並排的某一格自己在慢慢推近：就算每一格都是照片，排出來的那一張每一刻也不一樣。 */
export function zoomsInside({ side }: Pick<VisualSegment, "side">): boolean {
  return side?.cells.some((cell) => cell.segment.motion) ?? false;
}

/** 這一段有去背（綠幕、人像）。 */
export function isCutOut(segment: Pick<VisualSegment, "chroma" | "person">): boolean {
  return segment.chroma !== undefined || segment.person === true;
}

/** 去背後放在後面的照片（素材 id）；沒有是 null。 */
export function behindPhotoOf({ behind }: Pick<VisualSegment, "behind">): string | null {
  return typeof behind === "object" ? behind.asset : null;
}

/** 看得到素材的哪幾秒（變速、倒轉、定格都算進去）。超過檔案結尾的（並排時比較短的那一支）一直停在最後一格。 */
export function shownSpanOf(segment: Segment, { duration }: Pick<AssetView, "duration">): { from: number; to: number } {
  const [first, last] = [segment.start, segment.end].map((time) => Math.min(sourceTimeAt(segment, time), duration ?? Infinity)) as [number, number];
  return { from: Math.min(first, last), to: Math.max(first, last) };
}

/** 差不到一格的也算進去：片段的頭尾和影格的時間會差一點點。 */
const NEARLY_SECONDS = 0.1;

/** 這一段用到的那幾秒裡，有哪些要打馬賽克；都沒有（或使用者說不用遮）就沒有這一項，照樣用最省電的方法播。 */
function mosaicOver(view: ProjectView, asset: AssetView | undefined, segment: Segment): SegmentMosaic | undefined {
  if (!asset?.mosaic) return undefined;
  const { from, to } = shownSpanOf(segment, asset);
  const tracks = asset.mosaic.tracks.filter(({ off, path: { times } }) => !off && (asset.kind === "image" || (times[0]! <= to + NEARLY_SECONDS && times.at(-1)! >= from - NEARLY_SECONDS)));
  const style = view.mosaicStyle;
  return tracks.length ? { tracks, style, key: [style.face, style.spot, style.grow, ...tracks.map(({ id, data }) => `${id}@${data.from}:${data.path.slice(0, 32)}`)].join() } : undefined;
}

/** 去背的設定。後面放的東西要有去背才看得到；「原本的背景弄模糊」要認得出人才做得到。 */
export function cutoutOf({ chroma, person, behind }: TrackView["clips"][number]): Pick<VisualSegment, "chroma" | "person" | "behind"> {
  if (!chroma && !person) return {};
  return { ...(chroma ? { chroma } : {}), ...(person ? { person } : {}), ...(behind && (person || behind !== "blur") ? { behind } : {}) };
}

/** 並排的其他畫面（不含這一段自己的）。 */
export function besideOf({ side }: Pick<VisualSegment, "side">): VisualSegment[] {
  return side ? side.cells.filter((_, index) => index !== side.own).map(({ segment }) => segment) : [];
}

/** 這一段除了自己的素材，還要用到哪些：去背後放在後面的照片、並排的其他畫面。少了哪一個，畫面就會缺一塊。 */
export function companionsOf(segment: Pick<VisualSegment, "behind" | "side">): string[] {
  return [behindPhotoOf(segment), ...besideOf(segment).map(({ assetId }) => assetId)].filter((id) => id !== null);
}

const isPicture = (asset: AssetView | undefined): asset is AssetView & { kind: "video" | "image" } => Boolean(asset) && !asset!.isComposition && (asset!.kind === "video" || asset!.kind === "image");

/**
 * 把這一段換成「兩三個畫面排在一起」。慢慢推近、防手震是每一格自己的事：整張一起推近的話，邊上標的字會被推到畫面外。
 * 去背、跟著人走不能和並排一起用（寫進專案時就擋了）。有素材不見了就照一般的片段畫，檢查專案時會說是哪一個。
 */
function besides(view: ProjectView, { side }: ClipView, segment: VisualSegment): VisualSegment {
  const assets = side?.others.map(({ asset }) => view.assetById.get(asset)) ?? [];
  if (!side || !assets.every(isPicture)) return segment;
  const { motion, steady, chroma, person, behind, follow, mosaic, behindMosaic, ...whole } = segment;
  const { clipId, assetId, kind, start, end, sourceStart, timing } = whole;
  const cell = (picture: Pick<VisualSegment, "assetId" | "kind" | "sourceStart" | "steady">, crop: SideCrop | null): SideCell => {
    const one: VisualSegment = { clipId, start, end, ...(timing ? { timing } : {}), ...(motion ? { motion } : {}), ...picture };
    const asset = view.assetById.get(picture.assetId);
    const mosaic = mosaicOver(view, asset, one);
    return { segment: { ...one, ...(mosaic ? { mosaic } : {}) }, crop: crop ?? DEFAULT_CROP, recorded: sizeOf(asset) };
  };
  const cells = side.others.map((other, index) => cell({ assetId: other.asset, kind: assets[index]!.kind as "video" | "image", sourceStart: sourceStart + other.shift }, other.crop));
  cells.splice(side.at, 0, cell({ assetId, kind, sourceStart, ...(steady ? { steady } : {}) }, side.crop));
  return { ...whole, side: { layout: side.layout, cells, own: side.at, line: side.line, labels: side.labels } };
}

/** 一條軌道上「畫得出來」的片段（影片或照片素材、長度大於 0、沒有在電腦上關掉），依時間排序。main：主畫面才會跟著人走、並排。 */
function drawableSegments(view: ProjectView, track: TrackView, main: boolean): VisualSegment[] {
  return track.clips.flatMap((clip): VisualSegment[] => {
    const asset = view.assetById.get(clip.assetId);
    if (clip.duration <= EPSILON || clip.hidden || !isPicture(asset)) return [];
    const transitions = segmentTransitions(clip);
    // 有動畫的片段不畫調色與位置（輸出前會提醒動畫不會出現）。
    const animated = isAnimated(clip);
    const grade = animated ? null : gradeOf(clip.color);
    const transform = animated || isNeutralTransform(clip.transform) ? null : clip.transform;
    const cutout = cutoutOf(clip);
    const photo = behindPhotoOf(cutout);
    const mosaic = mosaicOver(view, asset, segmentOf(clip));
    const behindMosaic = photo === null ? undefined : mosaicOver(view, view.assetById.get(photo), segmentOf(clip));
    const segment: VisualSegment = {
      ...segmentOf(clip),
      kind: asset.kind,
      ...(transitions ? { transitions } : {}),
      ...(grade ? { grade } : {}),
      ...(transform ? { transform } : {}),
      ...(clip.motion && !animated ? { motion: clip.motion } : {}),
      ...(clip.shape ? { shape: clip.shape } : {}),
      ...cutout,
      ...(mosaic ? { mosaic } : {}),
      ...(behindMosaic ? { behindMosaic } : {}),
      ...(clip.follow && main && !animated ? { follow: clip.follow } : {}),
      // 防手震是把素材自己的晃動移掉，和位置動畫不衝突。
      ...(clip.steady && asset.kind === "video" ? { steady: clip.steady } : {}),
    };
    return [main ? besides(view, clip, segment) : segment];
  }).sort((a, b) => a.start - b.start);
}

/** 主畫面軌上要畫的片段。預覽與輸出共用。 */
export function visualSegments(view: ProjectView): VisualSegment[] {
  const track = mainVideoTrack(view);
  return track ? drawableSegments(view, track, true) : [];
}

/** 疊在主畫面上的畫面軌（照 Editkin：軌道順序越後面越上面、靜音的軌道不畫）。 */
export function overlayTracks(view: ProjectView): TrackView[] {
  const main = mainVideoTrack(view);
  return view.tracks.filter((track) => track.kind === "video" && track !== main);
}

/** 疊加的片段，一軌一組；沒有東西可以畫的軌道不列。 */
export function overlaySegments(view: ProjectView): VisualSegment[][] {
  return overlayTracks(view).filter((track) => !track.muted).map((track) => drawableSegments(view, track, false)).filter((segments) => segments.length > 0);
}

/** 手機畫得出來的字卡、貼圖。 */
export function titlesOf(view: ProjectView): GraphicView[] {
  return view.graphics.filter((graphic) => graphic.supported);
}

function audibleSegments(view: ProjectView, track: TrackView): AudioSegment[] {
  if (track.muted) return [];
  return track.clips.flatMap((clip): AudioSegment[] => {
    const asset = view.assetById.get(clip.assetId);
    if (!asset || clip.duration <= EPSILON || clip.hidden || clip.volume <= 0 || isSilentTiming(clip.timing) || asset.isComposition || (asset.kind !== "video" && asset.kind !== "audio")) return [];
    const role = soundRole(asset);
    return [{ ...segmentOf(clip), volume: clip.volume, role, ...(clip.voice && role === "voice" ? { voice: clip.voice } : {}) }];
  });
}

export function soundRole(asset: AssetView | undefined): SoundRole {
  return asset?.role === BACKGROUND_MUSIC_ROLE ? "music" : asset?.role === SOUND_EFFECT_ROLE ? "effect" : "voice";
}

/** 聲音軌（背景音樂、音效、旁白）上要出聲的片段，依時間排序。預覽另外播它們，輸出時和主畫面的聲音混在一起。 */
export function trackSounds(view: ProjectView): AudioSegment[] {
  return view.tracks.filter((track) => track.kind === "audio").flatMap((track) => audibleSegments(view, track)).sort((a, b) => a.start - b.start);
}

/** 主畫面每一段影片本身的聲音：音量（倍數；0 是沒有聲音）、變聲。片段 id → 設定，預覽用。 */
export function mainSounds(view: ProjectView): Map<string, { volume: number; voice: VoiceKind | null }> {
  const main = mainVideoTrack(view);
  return new Map(main?.clips.map((clip) => [clip.id, { volume: main.muted ? 0 : Math.max(0, clip.volume), voice: clip.voice }]));
}

/** 旁白講話、影片本身的聲音要讓開的時間（聲音軌上有設定的片段）。旁白自己沒有聲音（靜音、音量 0）就不用讓。 */
export function duckWindows(view: ProjectView): DuckWindow[] {
  return view.tracks.filter((track) => track.kind === "audio").flatMap((track) => {
    const audible = new Set(audibleSegments(view, track).map((segment) => segment.clipId));
    return track.clips.flatMap((clip) => (clip.duck !== null && clip.duck < 1 && audible.has(clip.id) ? [{ start: clip.start, end: clip.end, level: clip.duck }] : []));
  });
}

/** 整支會出聲的片段（主畫面、疊加的畫面、聲音軌），依時間排序。 */
export function soundSegments(view: ProjectView): AudioSegment[] {
  const main = mainVideoTrack(view);
  const ducks = duckWindows(view);
  const own = [...(main ? audibleSegments(view, main) : []), ...overlayTracks(view).flatMap((track) => audibleSegments(view, track))]
    .map((segment) => (ducks.length ? { ...segment, ducks } : segment));
  return [...own, ...trackSounds(view)].sort((a, b) => a.start - b.start);
}

/** 自動字幕另外聽聲音軌的哪些：旁白（一定是講話，預設就聽）；沒有旁白時是其他聲音（可能是音樂，要自己勾）。 */
export interface ExtraSpeech {
  kind: "narration" | "other";
  count: number;
}

/**
 * 自動字幕只聽主畫面軌（影片本身的聲音）：背景音樂混進去，Whisper 會把旋律聽成字，
 * 或在只有音樂的段落編出「謝謝觀看」之類的句子。旁白、電腦版放在聲音軌的錄音，用 withExtra 一起聽。
 */
export function speechOf(plan: Pick<RenderPlan, "audio" | "duration" | "missingAudio">, view: ProjectView, withExtra: boolean): Pick<RenderPlan, "audio" | "duration" | "missingAudio"> & { extra: ExtraSpeech | null } {
  const main = new Set(mainVideoTrack(view)?.clips.map((clip) => clip.id));
  const others = plan.audio.filter((segment) => !main.has(segment.clipId) && segment.role !== "effect");
  const narration = others.filter((segment) => view.assetById.get(segment.assetId)?.role === NARRATION_ROLE);
  const extra = narration.length ? narration : others;
  const audio = plan.audio.filter((segment) => main.has(segment.clipId) || (withExtra && extra.includes(segment)));
  const used = new Set(audio.map((segment) => segment.assetId));
  return {
    audio, duration: plan.duration, missingAudio: plan.missingAudio.filter((asset) => used.has(asset.id)),
    extra: extra.length ? { kind: narration.length ? "narration" : "other", count: extra.length } : null,
  };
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
  // 並排的另一支影片可以比這一段晚開始：還沒開始的那一小段停在它的第一格，不是黑的。
  return Math.max(0, segment.sourceStart + sourceOffsetAt(segment.timing ?? null, segment.end - segment.start, time - segment.start, frame));
}

/** <video> 沒辦法自己播的影片片段：倒轉、定格。預覽時要一格一格跳。 */
export function isStepped(segment: Segment): boolean {
  return Boolean(segment.timing && (segment.timing.reverse || isFrozen(segment.timing)));
}

/** 電腦版才有、手機輸出做不到的效果：列出來讓使用者知道輸出的影片會少什麼，而不是默默不見。 */
function unsupportedEffects(doc: JsonObject, view: ProjectView, main: TrackView | null): string[] {
  const warnings: string[] = [];
  const drawn = [...(main ? [main] : []), ...overlayTracks(view).filter((track) => !track.muted)];
  const drawnIds = new Set(drawn.map((track) => track.id));
  const effects = asObjects(doc.tracks).filter((track) => drawnIds.has(String(track.id))).flatMap((track) => asObjects(track.clips)).filter((clip) => {
    const layer = isObject(clip.layer) ? clip.layer : {};
    // 在電腦上關掉的圖層：電腦輸出也看不到它的效果。
    if (layer.enabled === false) return false;
    const creative = isObject(clip.creative) ? clip.creative : null;
    // 轉場另外算：認得的樣式手機會畫，不認得的下面單獨提醒。
    const creativeUsed = creative !== null && Object.entries(creative).some(([key, value]) => {
      if (key === "transitionIn" || key === "transitionOut") return false;
      if (Array.isArray(value)) return value.length > 0;
      return value !== undefined && value !== null;
    });
    // 欄位依 Editkin 0.15 的片段格式：這些有設定時畫面會跟原片不同。調色（color）與位置（transform）手機會畫，不算。
    // 表達式動畫也算：手機畫不出來，有調色或位置的話也照原樣輸出（visualSegments），要讓使用者知道。
    // 圖層：父子連動（Editkin 會疊上父圖層的位置縮放）、色彩增值之類的混合模式、軌道遮罩、調整圖層，手機只畫片段自己的。
    const layered = (typeof layer.parentClipId === "string" && layer.parentClipId !== "") || (layer.blendMode ?? "normal") !== "normal" || isObject(layer.trackMatte) || layer.role === "adjustment";
    return creativeUsed || layered || asObjects(clip.keyframes).length > 0
      || (isObject(clip.expressions) && Object.keys(clip.expressions).length > 0)
      || asObjects(clip.masks).length > 0 || ["transform3d", "floatingFrame", "layout"].some((key) => clip[key] !== undefined && clip[key] !== null)
      // 綠幕去背手機會畫；數字壞掉、看不懂的才算。
      || (isObject(clip.chromaKey) && clip.chromaKey.enabled === true && !chromaKeyOf(clip));
  }).length;
  if (effects) warnings.push(`${effects} 個片段有電腦版的濾鏡樣式、特效、遮罩、圖層混合、父子圖層連動或動畫，手機輸出時這些效果不會出現。`);
  const unknownTransitions = drawn.flatMap((track) => track.clips).flatMap((clip) => [clip.transitionIn, clip.transitionOut])
    .filter((transition) => transition !== null && !transitionKind(transition.presetId))
    .map((transition) => transition!.presetId);
  if (unknownTransitions.length) {
    warnings.push(`${unknownTransitions.length} 個轉場是手機不認得的樣式（${[...new Set(unknownTransitions)].slice(0, 3).join("、")}），輸出時那裡會直接切換。`);
  }
  const rich = view.graphics.filter((graphic) => !graphic.supported).length;
  if (rich) warnings.push(`${rich} 張電腦版的動畫字卡（逐字動畫、跟著主體跑的標籤）不會輸出。`);
  const unplayable = (track: TrackView) => track.clips.filter((clip) => !clip.hidden).filter((clip) => {
    const asset = view.assetById.get(clip.assetId);
    return !asset || (asset.kind !== "video" && asset.kind !== "image") || asset.isComposition;
  }).length;
  const blank = main ? unplayable(main) : 0;
  if (blank) warnings.push(`主畫面軌有 ${blank} 個片段是巢狀合成或找不到素材，手機輸出時那段會是黑畫面。`);
  const absent = drawn.filter((track) => track !== main).reduce((sum, track) => sum + unplayable(track), 0);
  if (absent) warnings.push(`疊在上面的畫面有 ${absent} 個是巢狀合成或找不到素材，手機輸出時不會出現。`);
  return warnings;
}

/** 把專案整理成「輸出要做的事」。linked：已經連結手機檔案的素材 id。 */
export function buildRenderPlan(doc: JsonObject, view: ProjectView, linked: ReadonlySet<string>): RenderPlan {
  const main = mainVideoTrack(view);
  const video = visualSegments(view);
  // 沒連結的疊加畫面在輸出時跳過（missingOverlays 會提醒），主畫面沒連結才擋下來。
  const allOverlays = overlaySegments(view);
  const overlays = allOverlays.map((segments) => segments.filter((segment) => linked.has(segment.assetId))).filter((segments) => segments.length > 0);
  const audio = soundSegments(view);

  const unlinked = (ids: string[], except: ReadonlySet<string> = new Set()) => [...new Set(ids)]
    .filter((id) => !linked.has(id) && !except.has(id))
    .map((id) => view.assetById.get(id))
    .filter((asset): asset is AssetView => Boolean(asset));
  const videoIds = new Set(video.map((segment) => segment.assetId));
  const overlayIds = allOverlays.flat().map((segment) => segment.assetId);
  // 去背後放在後面的照片、並排的其他畫面：沒有的話那裡會是一片黑，和主畫面沒連結一樣要先擋下來。
  const missingVideo = unlinked([...videoIds, ...[...video, ...overlays.flat()].flatMap(companionsOf)]);
  const missingOverlays = unlinked(overlayIds, videoIds);
  const missingAudio = unlinked(audio.map((segment) => segment.assetId), new Set([...videoIds, ...overlayIds]));

  const duration = view.duration;
  return {
    width: view.width,
    height: view.height,
    fps: view.fps,
    duration,
    frameCount: Math.max(0, Math.round(duration * view.fps)),
    video,
    backdrop: view.backdrop,
    overlays,
    graphics: titlesOf(view),
    audio,
    captions: view.captions.filter((caption) => caption.text.trim() && caption.duration > EPSILON),
    captionStyle: captionDrawStyle(doc),
    karaoke: view.karaoke,
    missingVideo,
    missingOverlays,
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

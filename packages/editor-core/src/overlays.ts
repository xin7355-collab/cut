import {
  alignTime, asObjects, assetOwnProblem, BACKGROUND_MUSIC_ROLE, behindOf, behindProblem, chromaKeyOf, clipOwnProblem, externalReferences, followOf, graphicProblem, GRAPHIC_SCHEMA,
  isFiniteNumber, isObject, isPersonOnly, isWhole, OWN_KEY, projectOwnProblem, sideAssetProblem, sideOf, SOUND_EFFECT_ROLE, withOwn, type JsonObject, type JsonValue,
} from "@cut/project-adapter";
import { EditError, type AssetOwnPatch, type ClipOwnPatch, type GraphicInput, type GraphicPatch, type ProjectOwnPatch, type TrackInput } from "./commands";
import { setLoop } from "./music";
import { EPSILON, locate, MAIN_TRACK, mainEnd, mainTrackOf, mapIfChanged, replaceTrackClips, requireAllowed, requireTimeline } from "./support";

/** 疊在主畫面上的東西（字卡、貼圖、圖片、子母畫面的軌道），以及掌鏡自己的畫面設定。 */

/** 手機建立、修改字卡只用這些欄位：其他（逐字動畫、跟著主體跑、外觀素材包）是電腦版的，手機畫不出來。 */
const GRAPHIC_KEYS: ReadonlySet<string> = new Set([
  "schema", "id", "name", "kind", "text", "timelineStart", "duration", "x", "y", "width", "fontSize", "fontFamily", "fontWeight", "letterSpacing",
  "outlineWidth", "shadowDepth", "cornerRadius", "textColor", "backgroundColor", "accentColor", "animation", "offsetX", "offsetY", OWN_KEY,
]);

function graphicsIn(doc: JsonObject): JsonObject[] {
  requireTimeline(doc);
  if (doc.motionGraphics !== undefined && !Array.isArray(doc.motionGraphics)) throw new EditError("這份專案的字卡格式看不懂，只能檢視。", "READ_ONLY");
  return asObjects(doc.motionGraphics);
}

function checkGraphic(graphic: JsonObject): void {
  const problem = graphicProblem(graphic);
  if (problem) throw new EditError(problem, "OUT_OF_RANGE");
}

/** Editkin 0.15 add_motion_graphic：id 不能重複，加在最後（畫在最上面）。手機只加自己畫得出來的那種。 */
export function addMotionGraphic(doc: JsonObject, input: GraphicInput): JsonObject {
  const graphics = graphicsIn(doc);
  if (graphics.some((graphic) => graphic.id === input.id)) throw new EditError(`字卡 id 已存在：${input.id}`);
  if (input.schema !== GRAPHIC_SCHEMA || Object.keys(input).some((key) => !GRAPHIC_KEYS.has(key))) {
    throw new EditError("這種字卡是電腦版的動畫樣式，請在電腦上用 Editkin 加。", "BLOCKED", "rich-graphic");
  }
  checkGraphic(input);
  return { ...doc, motionGraphics: [...graphics, { ...input }] };
}

/**
 * Editkin 0.15 update_motion_graphic：把 patch 蓋上去再檢查整張。
 * 電腦版的動畫字卡、跟著主體跑的標籤手機畫不出來，只准移動時間（自動剪空白後要跟著往前移），其他請在電腦上改。
 * 自己改了時間的字卡就不再「整支都顯示」，不然下一個動作又會被拉回整支。
 */
export function updateMotionGraphic(doc: JsonObject, graphicId: string, patch: GraphicPatch): JsonObject {
  const graphics = graphicsIn(doc);
  const graphic = graphics.find((item) => item.id === graphicId);
  if (!graphic) throw new EditError(`找不到字卡：${graphicId}`, "NOT_FOUND");
  const keys = Object.keys(patch);
  const bad = keys.find((key) => key === "schema" || key === "id" || !GRAPHIC_KEYS.has(key));
  if (bad) throw new EditError(`字卡的「${bad}」不能在手機上改`, "BAD_DATA");
  const plain = graphic.schema === GRAPHIC_SCHEMA && graphic.trackId === undefined;
  if (!plain && keys.some((key) => key !== "timelineStart")) {
    throw new EditError("這張是電腦版的動畫字卡，手機只能刪除：要改內容請在電腦上用 Editkin。", "BLOCKED", "rich-graphic");
  }
  const { [OWN_KEY]: own, ...fields } = patch;
  let next: JsonObject = { ...graphic, ...fields };
  if (isObject(own)) next[OWN_KEY] = own;
  else if (own === null) delete next[OWN_KEY];
  else if (("timelineStart" in fields || "duration" in fields) && isWhole(next)) next = withOwn(next, { whole: null });
  checkGraphic(next);
  return { ...doc, motionGraphics: graphics.map((item) => (item === graphic ? next : item)) };
}

/** Editkin 0.15 delete_motion_graphic。新版的東西指著它的話擋下：刪了會留下斷掉的參照。 */
export function deleteMotionGraphic(doc: JsonObject, graphicId: string): JsonObject {
  const graphics = graphicsIn(doc);
  if (!graphics.some((item) => item.id === graphicId)) throw new EditError(`找不到字卡：${graphicId}`, "NOT_FOUND");
  if (externalReferences(doc, graphicId).length) throw new EditError("這張字卡被其他新版元素參照，請在電腦上刪除。", "BLOCKED");
  return { ...doc, motionGraphics: graphics.filter((item) => item.id !== graphicId) };
}

/** Editkin 0.15 add_track：加在最後，畫面軌就是疊在最上層。手機只加空的軌道。 */
export function addTrack(doc: JsonObject, input: TrackInput): JsonObject {
  requireTimeline(doc);
  if (typeof input.id !== "string" || !input.id.trim() || typeof input.name !== "string") throw new EditError("軌道缺少 id 或名稱", "BAD_DATA");
  if (asObjects(doc.tracks).some((track) => track.id === input.id)) throw new EditError(`軌道 id 已存在：${input.id}`);
  const plain = (input.kind === "video" || input.kind === "audio") && input.locked === false && input.muted === false && Array.isArray(input.clips) && !input.clips.length
    && Object.keys(input).every((key) => ["id", "name", "kind", "locked", "muted", "clips"].includes(key));
  if (!plain) throw new EditError("手機只能加空的畫面軌或聲音軌", "BLOCKED", "track-kind");
  return { ...doc, tracks: [...(doc.tracks as JsonValue[]), { ...input }] };
}

const CLIP_OWN_KEYS: ReadonlySet<string> = new Set<keyof ClipOwnPatch>(["motion", "shape", "whole", "loop", "duck", "voice", "cutout", "behind", "follow", "steady", "side"]);

/** 並排的片段不能去背、跟著人走：那兩種都是對著「一個畫面」做的，並排時不知道是哪一格。存得進去卻看不出效果，不如直接說。 */
export const BESIDE = "並排的畫面不能去背，也不能跟著人走：先拆開，或把那個設定拿掉。";

/** 片段自己的設定：畫面的（慢慢推近、形狀、整支都顯示、去背、跟著人走、防手震、並排）和聲音的（自動接到片尾、講話時影片變小聲、變聲）。變速存在同一個欄位，不會被動到。 */
export function setClipOwn(doc: JsonObject, clipId: string, patch: ClipOwnPatch): JsonObject {
  const { trackIndex, track, clip, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canMove);
  const unknown = Object.keys(patch).find((key) => !CLIP_OWN_KEYS.has(key));
  if (unknown) throw new EditError(`不認識的畫面設定：${unknown}`, "BAD_DATA");
  if (patch.loop !== undefined) {
    if (Object.keys(patch).length > 1) throw new EditError("音樂自動接到片尾要單獨設定", "BAD_DATA");
    const problem = clipOwnProblem(withOwn(clip, { loop: patch.loop === null ? null : { song: patch.loop, part: 1 } }));
    if (problem) throw new EditError(problem, "OUT_OF_RANGE");
    return setLoop(doc, trackIndex, clip, patch.loop);
  }
  const { duck, voice, ...picture } = patch;
  if (Object.keys(picture).length && track.kind !== "video") throw new EditError("只有畫面可以這樣設定，聲音不行。", "BLOCKED", "track-kind");
  if (duck !== undefined && track.kind !== "audio") throw new EditError("只有聲音軌上的聲音（旁白）可以讓影片變小聲。", "BLOCKED", "track-kind");
  const animated = analysis.blockers.find((blocker) => blocker.code === "keyframes" || blocker.code === "expressions");
  if ((patch.motion || patch.follow) && animated) throw new EditError("這段有電腦版的動畫，畫面已經會跟著動：請在電腦上用 Editkin 調。", "BLOCKED", animated.code);
  if ((patch.shape || patch.whole) && track.id === MAIN_TRACK) throw new EditError("這個設定只給疊在上面的畫面用，主畫面不行。", "BLOCKED", "main-track");
  if (patch.side && track.id !== MAIN_TRACK) throw new EditError("並排只能用在主畫面；疊在上面的畫面，自己擺位置就好。", "BLOCKED", "not-main");
  const asset = asObjects(doc.assets).find((item) => item.id === clip.assetId);
  if (voice && (asset?.kind === "image" || asset?.role === BACKGROUND_MUSIC_ROLE || asset?.role === SOUND_EFFECT_ROLE)) {
    throw new EditError("變聲是給人講話的聲音用的：照片沒有聲音，音樂、音效也不行。", "BLOCKED", "not-voice");
  }
  if (patch.steady && asset?.kind !== "video") throw new EditError("只有影片會晃，照片不用防手震。", "BLOCKED", "still");
  if (patch.whole && asset?.kind !== "image") throw new EditError("只有圖片可以整支都顯示；影片播完就沒有了。", "BLOCKED", "not-still");
  const updated = withOwn(clip, patch as unknown as Record<string, JsonValue | undefined>);
  const problem = clipOwnProblem(updated);
  if (problem) throw new EditError(problem, "OUT_OF_RANGE");
  const missing = behindProblem(doc, behindOf(updated)) ?? sideAssetProblem(doc, sideOf(updated));
  if (missing) throw new EditError(missing, "NOT_FOUND");
  if (sideOf(updated) && (isPersonOnly(updated) || followOf(updated) || chromaKeyOf(updated))) throw new EditError(BESIDE, "BLOCKED", "side");
  return replaceTrackClips(doc, trackIndex, asObjects(track.clips).map((item) => (item === clip ? updated : item)));
}

const PROJECT_OWN_KEYS: ReadonlySet<string> = new Set<keyof ProjectOwnPatch>(["backdrop", "karaoke", "emphasis", "mosaic", "script"]);

export function setProjectOwn(doc: JsonObject, patch: ProjectOwnPatch): JsonObject {
  requireTimeline(doc);
  const unknown = Object.keys(patch).find((key) => !PROJECT_OWN_KEYS.has(key));
  if (unknown) throw new EditError(`不認識的專案設定：${unknown}`, "BAD_DATA");
  const next = withOwn(doc, patch as Record<string, JsonValue | undefined>);
  const problem = projectOwnProblem(next);
  if (problem) throw new EditError(problem, "OUT_OF_RANGE");
  return next;
}

const ASSET_OWN_KEYS: ReadonlySet<string> = new Set<keyof AssetOwnPatch>(["mosaic"]);

/** 素材的設定（要遮的臉、車牌）：不管哪一段用到這支影片都一樣，鎖住的軌道也會跟著變。 */
export function setAssetOwn(doc: JsonObject, assetId: string, patch: AssetOwnPatch): JsonObject {
  requireTimeline(doc);
  const unknown = Object.keys(patch).find((key) => !ASSET_OWN_KEYS.has(key));
  if (unknown) throw new EditError(`不認識的素材設定：${unknown}`, "BAD_DATA");
  const assets = asObjects(doc.assets);
  const asset = assets.find((item) => item.id === assetId);
  if (!asset) throw new EditError(`找不到素材：${assetId}`, "NOT_FOUND");
  if (asset.kind !== "video" && asset.kind !== "image") throw new EditError("只有影片、照片有畫面可以遮。", "BLOCKED", "no-picture");
  const next = withOwn(asset, patch as unknown as Record<string, JsonValue | undefined>);
  const problem = assetOwnProblem(next);
  if (problem) throw new EditError(problem, "OUT_OF_RANGE");
  return { ...doc, assets: (doc.assets as JsonValue[]).map((item) => (item === asset ? next : item)) };
}

/** 使用者自己動了時間：從這個動作起不再「整支都顯示」。 */
export function releaseWhole(doc: JsonObject, clipId: string): JsonObject {
  const tracks = asObjects(doc.tracks);
  const trackIndex = tracks.findIndex((track) => asObjects(track.clips).some((clip) => clip.id === clipId && isWhole(clip)));
  if (trackIndex < 0) return doc;
  return replaceTrackClips(doc, trackIndex, asObjects(tracks[trackIndex]!.clips).map((clip) => (clip.id === clipId ? withOwn(clip, { whole: null }) : clip)));
}

/**
 * 「整支都顯示」的字卡、圖片：每個動作做完就重新對齊主畫面的頭尾。
 * 不做的話，影片剪短之後浮水印還留在原本的長度，輸出的影片後面會多出一段黑畫面；加長則是後半段沒有浮水印。
 */
export function settleWhole(doc: JsonObject): JsonObject {
  if (!isFiniteNumber(doc.fps) || doc.fps <= 0) return doc;
  const end = mainEnd(doc);
  if (end <= 0) return doc;
  const length = alignTime(end, doc.fps);
  const stretch = (item: JsonObject): JsonObject => {
    if (!isWhole(item) || (item.timelineStart === 0 && isFiniteNumber(item.duration) && Math.abs(item.duration - length) < EPSILON)) return item;
    return { ...item, timelineStart: 0, duration: length };
  };

  let next = doc;
  const needed = new Map<JsonValue, number>();
  const main = mainTrackOf(doc);
  asObjects(doc.tracks).forEach((track, index) => {
    if (track === main) return;
    const original = asObjects(track.clips);
    const clips = mapIfChanged(original, stretch);
    if (clips === original) return;
    next = replaceTrackClips(next, index, clips);
    for (const clip of clips) if (isWhole(clip)) needed.set(clip.assetId!, (isFiniteNumber(clip.sourceStart) ? clip.sourceStart : 0) + length);
  });
  if (needed.size) {
    // 照片素材在 Editkin 裡有「長度」，片段比它長就整份打不開：照片本來就能停多久都行，跟著加長。
    const assets = mapIfChanged(asObjects(doc.assets), (asset) => {
      const wanted = needed.get(asset.id!);
      return wanted !== undefined && isFiniteNumber(asset.duration) && asset.duration < wanted ? { ...asset, duration: wanted } : asset;
    });
    if (assets !== doc.assets) next = { ...next, assets };
  }
  if (Array.isArray(doc.motionGraphics)) {
    const original = asObjects(doc.motionGraphics);
    const graphics = mapIfChanged(original, stretch);
    if (graphics !== original) next = { ...next, motionGraphics: graphics };
  }
  return next;
}

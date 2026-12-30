import {
  alignTime, asObjects, captionOwnProblem, CAPTION_STYLE_RULES, chromaKeyConflict, chromaKeyProblem, editabilityOf, EDITKIN_DEFAULT_LAYER, externalReferences, isFiniteNumber, isObject, isWhole,
  loopOf, newErrors, sideOf, validateEditable, withOwn, type Issue, type JsonObject, type JsonValue,
} from "@cut/project-adapter";
import { closeGap, duplicateClip, insertGap, renameProject, reorderClips } from "./arrange";
import {
  COLOR_KEYS, EditError, TRANSFORM_KEYS, type AssetInput, type CaptionInput, type CaptionOwnPatch, type CaptionPatch, type CaptionStylePatch, type ClipInput,
  type ColorKey, type ColorPatch, type ColorValues, type CreativePatch, type EditCommand, type KeepRange, type TransformKey, type TransformPatch, type TransformValues,
} from "./commands";
import { editLoop, releaseLoop, settleLoops } from "./music";
import { addMotionGraphic, addTrack, BESIDE, deleteMotionGraphic, releaseWhole, setAssetOwn, setClipOwn, setProjectOwn, settleWhole, updateMotionGraphic } from "./overlays";
import { replaceClipSource } from "./replace";
import { resizeClip } from "./resize";
import { freezeFrame, pieceFields, setClipSpeed, setStillDuration, sliceFields } from "./retime";
import {
  clean, clipIdExists, endOf, EPSILON, fpsOf, hasUnknownTimedContainers, locate, MAIN_TRACK, mapIfChanged, num, replaceTrackClips, requireAllowed, requireTimeline,
  sortByStart, sortCaptions, startOf, withoutKeys,
} from "./support";

export interface ApplyOptions {
  /** 測試或對照用：指定新片段／字幕 id 的產生方式。 */
  idFactory?: (prefix: "clip" | "caption") => string;
}

export interface ApplyResult {
  doc: JsonObject;
  /** 補上自動產生的 id 後的指令：可以原樣重播，也能送進 Editkin 對照。 */
  command: EditCommand;
}

type IdFactory = NonNullable<ApplyOptions["idFactory"]>;

const issueCache = new WeakMap<JsonObject, Issue[]>();
function issuesOf(doc: JsonObject): Issue[] {
  let issues = issueCache.get(doc);
  if (!issues) {
    issues = validateEditable(doc);
    issueCache.set(doc, issues);
  }
  return issues;
}

function defaultId(prefix: "clip" | "caption"): string {
  return `${prefix}-${globalThis.crypto.randomUUID()}`;
}

/**
 * 套用一個剪輯動作，回傳新文件。舊文件完全不變；沒改到的分支與舊文件共用同一個物件，
 * 所以保留 100 步復原也只多存「改到的那幾條路徑」，不會吃光手機記憶體。
 * 任何讓專案多出一個 Editkin 規則錯誤的結果都拒絕；原檔本來就有的問題不算（避免因為看不懂新版語意就整份不能改）。
 */
export function applyEdit(doc: JsonObject, command: EditCommand, options: ApplyOptions = {}): ApplyResult {
  const idFactory = options.idFactory ?? defaultId;
  let resolved: EditCommand;
  let next: JsonObject;
  if (command.type === "batch") {
    if (!command.commands.length) throw new EditError("沒有要執行的動作");
    // Editkin 的 batch 是逐一做完「原始動作」、最後才整理一次轉場（commands.ts commandInternal → normalizeCreativeTransitions）。
    // 若每一步都先整理，「修剪開頭＋往後移」這種組合會在中間狀態誤刪右側轉場。
    let current = doc;
    const children: EditCommand[] = [];
    for (const child of command.commands) {
      if (child.type === "batch") throw new EditError("批次動作不能巢狀");
      const result = applyRaw(current, child, idFactory);
      current = result.doc;
      children.push(result.command);
    }
    resolved = { ...command, commands: children };
    next = settleTransitions(doc, current, batchSettleMode(command.commands));
  } else {
    const result = applyRaw(doc, command, idFactory);
    resolved = result.command;
    next = settleTransitions(doc, result.doc, SETTLE_MODE[command.type]);
  }
  next = settleLoops(settleWhole(next));
  const problems = newErrors(issuesOf(doc), issuesOf(next));
  if (problems.length) throw new EditError(`這樣改 Editkin 會打不開：${problems[0]!.message}`, "WOULD_BREAK_EDITKIN");
  return { doc: next, command: resolved };
}

/**
 * 轉場整理方式，照 Editkin 0.15 每個指令實際走的路徑：
 * - full：完整路徑（applyCommand → normalizeCreativeTransitions），相鄰容差半格、轉場長度不超過片段。
 * - fast：快速路徑（fastCommands.ts clearBrokenTransitions），相鄰容差 1e-6、不重新夾長度。
 * - none：不碰轉場。
 */
type SettleMode = "full" | "fast" | "none";
const SETTLE_MODE: Record<Exclude<EditCommand["type"], "batch">, SettleMode> = {
  split_clip: "full",
  delete_clip: "full",
  ripple_delete_clip: "full",
  move_clip: "fast",
  trim_clip_start: "fast",
  trim_clip_end: "fast",
  set_clip_volume: "none",
  smart_cut_clip: "full",
  // 只匯入素材不碰軌道；加片段走 Editkin 的快速路徑（手機只收沒有特效的片段，Editkin 對這種片段一定走快速路徑）。
  import_asset: "none",
  add_clip: "fast",
  // Editkin 的快速路徑不處理 set_clip_creative：走完整路徑，整理時把轉場長度夾到片段長度以內。
  set_clip_creative: "full",
  // Editkin 的快速路徑（applyFastClipProperty）：只換片段的調色值，不整理轉場。
  set_clip_color: "none",
  // 和調色同一條快速路徑：只換片段的位置值。
  update_clip_transform: "none",
  // Editkin 的快速路徑不收綠幕：走完整路徑整理轉場。
  set_clip_chroma_key: "full",
  // 下面這些 Editkin 沒有快速路徑：走完整路徑整理轉場（原本的軌道沒有被換掉，實際上不會改到轉場）。
  set_project_resolution: "full",
  add_track: "full",
  add_motion_graphic: "full",
  update_motion_graphic: "full",
  delete_motion_graphic: "full",
  // 掌鏡自己的指令：長度會變，轉場可能比片段長，要完整整理。
  set_clip_speed: "full",
  freeze_frame: "full",
  set_still_duration: "full",
  resize_clip: "full",
  reorder_clips: "full",
  insert_gap: "full",
  close_gap: "full",
  duplicate_clip: "full",
  // 只換片段的素材和起點，時間軸上的位置、長度不變。
  replace_clip_source: "none",
  set_clip_own: "none",
  set_project_own: "none",
  set_asset_own: "none",
  set_caption_own: "none",
  rename_project: "none",
  add_caption: "none",
  update_caption: "none",
  delete_caption: "none",
  set_caption_style: "none",
};

/** Editkin 批次的快速路徑（fastCommands.ts applyFastCommand）只認這兩種形狀，其他批次都走完整路徑。 */
function batchSettleMode(commands: readonly EditCommand[]): SettleMode {
  const [first, second] = commands;
  if (commands.length === 1 && first?.type === "add_clip") return "fast";
  if (commands.length === 2 && first?.type === "import_asset" && second?.type === "add_clip" && second.clip.assetId === first.asset.id) return "fast";
  return "full";
}

/** 直接改片段時間的動作：對「整支都顯示」的圖片做，就是不要它再跟著整支走了。 */
const RETIMING: ReadonlySet<EditCommand["type"]> = new Set(["split_clip", "move_clip", "trim_clip_start", "trim_clip_end", "set_still_duration", "resize_clip"]);

function applyRaw(before: JsonObject, command: Exclude<EditCommand, { type: "batch" }>, idFactory: IdFactory): ApplyResult {
  const doc = "clipId" in command && RETIMING.has(command.type) ? releaseWhole(before, command.clipId) : before;
  switch (command.type) {
    case "split_clip": {
      const newClipId = command.newClipId ?? idFactory("clip");
      return { doc: splitClip(doc, command.clipId, command.at, newClipId), command: { ...command, newClipId } };
    }
    case "delete_clip":
      return { doc: deleteClip(doc, command.clipId, false), command };
    case "ripple_delete_clip":
      return { doc: deleteClip(doc, command.clipId, true), command };
    case "move_clip":
      return { doc: moveClip(doc, command.clipId, command.timelineStart), command };
    case "trim_clip_start":
      return { doc: trimClip(doc, command.clipId, command.seconds, "start"), command };
    case "trim_clip_end":
      return { doc: trimClip(doc, command.clipId, command.seconds, "end"), command };
    case "set_clip_volume":
      return { doc: setVolume(doc, command.clipId, command.volume), command };
    case "smart_cut_clip": {
      const segmentIds = command.segmentIds ?? command.keepRanges.map((_, index) => (index === 0 ? command.clipId : idFactory("clip")));
      return { doc: smartCutClip(doc, command.clipId, command.keepRanges, segmentIds), command: { ...command, segmentIds } };
    }
    case "import_asset":
      return { doc: importAsset(doc, command.asset), command };
    case "add_clip":
      return { doc: addClip(doc, command.clip), command };
    case "set_clip_creative":
      return { doc: setClipCreative(doc, command.clipId, command.patch), command };
    case "set_clip_color":
      return { doc: setClipColor(doc, command.clipId, command.patch), command };
    case "update_clip_transform":
      return { doc: updateClipTransform(doc, command.clipId, command.patch), command };
    case "set_clip_chroma_key":
      return { doc: setClipChromaKey(doc, command.clipId, command.settings), command };
    case "set_project_resolution":
      return { doc: setProjectResolution(doc, command.width, command.height), command };
    case "add_track":
      return { doc: addTrack(doc, command.track), command };
    case "add_motion_graphic":
      return { doc: addMotionGraphic(doc, command.graphic), command };
    case "update_motion_graphic":
      return { doc: updateMotionGraphic(doc, command.graphicId, command.patch), command };
    case "delete_motion_graphic":
      return { doc: deleteMotionGraphic(doc, command.graphicId), command };
    case "set_clip_speed":
      return { doc: setClipSpeed(doc, command.clipId, command.speed), command };
    case "freeze_frame": {
      const freezeId = command.freezeId ?? idFactory("clip");
      const rightId = command.rightId ?? idFactory("clip");
      return { doc: freezeFrame(doc, command.clipId, command.at, command.seconds, freezeId, rightId), command: { ...command, freezeId, rightId } };
    }
    case "set_still_duration":
      return { doc: setStillDuration(doc, command.clipId, command.seconds), command };
    case "resize_clip":
      return { doc: resizeClip(doc, command.clipId, command.edge, command.seconds), command };
    case "reorder_clips":
      return { doc: reorderClips(doc, command.order), command };
    case "insert_gap":
      return { doc: insertGap(doc, command.at, command.seconds), command };
    case "close_gap":
      return { doc: closeGap(doc, command.at), command };
    case "duplicate_clip": {
      const newClipId = command.newClipId ?? idFactory("clip");
      return { doc: duplicateClip(doc, command.clipId, newClipId), command: { ...command, newClipId } };
    }
    case "replace_clip_source":
      return { doc: replaceClipSource(doc, command), command };
    case "set_clip_own":
      return { doc: setClipOwn(doc, command.clipId, command.patch), command };
    case "set_project_own":
      return { doc: setProjectOwn(doc, command.patch), command };
    case "set_asset_own":
      return { doc: setAssetOwn(doc, command.assetId, command.patch), command };
    case "set_caption_own":
      return { doc: setCaptionOwn(doc, command.captionId, command.patch), command };
    case "rename_project":
      return { doc: renameProject(doc, command.name), command };
    case "add_caption": {
      const caption = { ...command.caption, id: command.caption.id ?? idFactory("caption") };
      return { doc: addCaption(doc, caption), command: { type: "add_caption", caption } };
    }
    case "update_caption":
      return { doc: updateCaption(doc, command.captionId, command.patch), command };
    case "delete_caption":
      return { doc: deleteCaption(doc, command.captionId), command };
    case "set_caption_style":
      return { doc: setCaptionStyle(doc, command.patch), command };
  }
}

// ───────────── 轉場整理 ─────────────

/** 只整理「這次真的被換掉的軌道」：結構共享讓我們用物件參照就能判斷，沒動到的軌道一個位元組都不改。 */
function settleTransitions(before: JsonObject, after: JsonObject, mode: SettleMode): JsonObject {
  if (mode === "none" || after.tracks === before.tracks || !Array.isArray(after.tracks)) return after;
  const beforeTracks = Array.isArray(before.tracks) ? before.tracks : [];
  const fps = fpsOf(after);
  let changed = false;
  const tracks = after.tracks.map((track, index) => {
    if (!isObject(track) || track === beforeTracks[index]) return track;
    const clips = asObjects(track.clips);
    const settled = mode === "full" ? normalizeTransitionsFull(clips, fps) : clearBrokenTransitions(clips);
    if (settled === clips) return track;
    changed = true;
    return { ...track, clips: settled };
  });
  return changed ? { ...after, tracks } : after;
}

/** Editkin 0.15 normalizeCreativeTransitions（commands.ts）。 */
function normalizeTransitionsFull(clips: JsonObject[], fps: number): JsonObject[] {
  const tolerance = 0.5 / fps;
  const ordered = sortByStart(clips);
  const replaced = new Map<JsonObject, JsonObject>();
  ordered.forEach((clip, index) => {
    if (!isObject(clip.creative)) return;
    const previous = ordered[index - 1];
    const next = ordered[index + 1];
    const duration = isFiniteNumber(clip.duration) ? clip.duration : 0;
    let creative = clip.creative;
    const drop: string[] = [];
    if (isObject(creative.transitionIn) && (!previous || Math.abs(endOf(previous) - startOf(clip)) > tolerance)) drop.push("transitionIn");
    if (isObject(creative.transitionOut) && (!next || Math.abs(endOf(clip) - startOf(next)) > tolerance)) drop.push("transitionOut");
    if (drop.length) creative = withoutKeys(creative, drop);
    for (const key of ["transitionIn", "transitionOut"] as const) {
      const transition: JsonValue | undefined = creative[key];
      if (isObject(transition) && isFiniteNumber(transition.duration) && transition.duration > duration) {
        creative = { ...creative, [key]: { ...transition, duration } };
      }
    }
    if (creative !== clip.creative) replaced.set(clip, { ...clip, creative });
  });
  return replaced.size ? clips.map((clip) => replaced.get(clip) ?? clip) : clips;
}

/** Editkin 0.15 clearBrokenTransitions（fastCommands.ts）：依軌道現有順序判斷相鄰。 */
function clearBrokenTransitions(clips: JsonObject[]): JsonObject[] {
  let output = clips;
  clips.forEach((clip, index) => {
    if (!isObject(clip.creative)) return;
    const previous = clips[index - 1];
    const next = clips[index + 1];
    const drop: string[] = [];
    if (isObject(clip.creative.transitionIn) && (!previous || Math.abs(endOf(previous) - startOf(clip)) > EPSILON)) drop.push("transitionIn");
    if (isObject(clip.creative.transitionOut) && (!next || Math.abs(endOf(clip) - startOf(next)) > EPSILON)) drop.push("transitionOut");
    if (!drop.length) return;
    if (output === clips) output = [...clips];
    output[index] = { ...clip, creative: withoutKeys(clip.creative, drop) };
  });
  return output;
}

// ───────────── 片段 ─────────────

function splitClip(before: JsonObject, clipId: string, at: number, newClipId: string): JsonObject {
  const doc = releaseLoop(before, clipId);
  const { trackIndex, clipIndex, track, clip, fps, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canRetime);
  if (!newClipId.trim()) throw new EditError("新片段 id 不可空白");
  const timelineStart = num(clip.timelineStart);
  const duration = num(clip.duration);
  const splitAt = alignTime(at, fps);
  if (splitAt <= timelineStart || splitAt >= timelineStart + duration) {
    throw new EditError("分割位置必須在片段內部（把播放頭移到片段中間再分割）", "OUT_OF_RANGE");
  }
  if (clipIdExists(doc, newClipId)) throw new EditError(`新片段 id 已存在：${newClipId}`);
  const leftDuration = alignTime(splitAt - timelineStart, fps);
  const creative = isObject(clip.creative) ? clip.creative : undefined;
  const left = clean({ ...clip, ...pieceFields(clip, 0, leftDuration, fps), creative: creative ? withoutKeys(creative, ["transitionOut"]) : undefined });
  // canRetime 已保證沒有關鍵影格、遮罩、表達式：切點的畫面狀態就是片段本身的 transform／color（Editkin animatedClipState 同結果）。
  const right = clean({
    ...left,
    id: newClipId,
    timelineStart: splitAt,
    ...pieceFields(clip, leftDuration, duration, fps),
    transform: isObject(clip.transform) ? { ...clip.transform } : clip.transform,
    color: isObject(clip.color) ? { ...clip.color } : clip.color,
    creative: creative ? clean({
      ...creative,
      effectPresetIds: Array.isArray(creative.effectPresetIds) ? [...creative.effectPresetIds] : creative.effectPresetIds,
      transitionIn: undefined,
      transitionOut: isObject(creative.transitionOut) ? { ...creative.transitionOut } : undefined,
    }) : undefined,
    keyframes: Array.isArray(clip.keyframes) ? [] : clip.keyframes,
  });
  const clips = [...asObjects(track.clips)];
  clips[clipIndex] = left;
  clips.push(right);
  return replaceTrackClips(doc, trackIndex, sortByStart(clips));
}

function deleteClip(doc: JsonObject, clipId: string, ripple: boolean): JsonObject {
  const { trackIndex, track, clip, fps, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canDelete);
  // 自動接到片尾的音樂是一整首：只刪其中一段，下一步又會被補回來。
  const song = editLoop(doc, clipId, "delete");
  if (song) return song;
  const rippleStart = alignTime(num(clip.timelineStart) + num(clip.duration), fps);
  const rippleDuration = num(clip.duration);
  const isMainVideo = track.id === MAIN_TRACK;
  if (ripple && isMainVideo && hasUnknownTimedContainers(doc)) {
    throw new EditError("這份新版專案有手機不認識的時間元素（例如第二條字幕軌），波紋刪除可能讓它們錯位。請改用一般刪除，或在電腦上做。", "UNKNOWN_TIMED_CONTENT");
  }
  const shift = (value: number) => alignTime(Math.max(0, value - rippleDuration), fps);
  const sourceTracks = asObjects(doc.tracks);
  const tracks = sourceTracks.map((item, index) => {
    const original = asObjects(item.clips);
    let clips = index === trackIndex ? original.filter((candidate) => candidate.id !== clipId) : original;
    // 刪掉後清掉其他片段指向它的父子／遮罩參照（Editkin 0.15 delete_clip 同樣處理），否則 Editkin 會拒開。
    clips = mapIfChanged(clips, (candidate) => detachLayerReferences(candidate, clipId));
    const affected = ripple && (isMainVideo ? item.locked !== true && item.kind !== "caption" : index === trackIndex);
    if (affected) {
      const shifted = mapIfChanged(clips, (candidate) => (isFiniteNumber(candidate.timelineStart) && candidate.timelineStart + EPSILON >= rippleStart
        ? { ...candidate, timelineStart: shift(candidate.timelineStart) }
        : candidate));
      clips = shifted === clips ? clips : sortByStart(shifted);
    }
    return clips === original ? item : { ...item, clips };
  });
  let next: JsonObject = { ...doc, tracks };
  if (ripple && isMainVideo) next = rippleProjectLevel(next, rippleStart, shift);
  return next;
}

function detachLayerReferences(clip: JsonObject, removedId: string): JsonObject {
  if (!isObject(clip.layer)) return clip;
  const layer = clip.layer;
  const drop: string[] = [];
  if (layer.parentClipId === removedId) drop.push("parentClipId");
  if (isObject(layer.trackMatte) && layer.trackMatte.sourceClipId === removedId) drop.push("trackMatte");
  return drop.length ? { ...clip, layer: withoutKeys(layer, drop) } : clip;
}

/** Editkin 0.15 ripple_delete_clip：主視訊軌的波紋刪除會一起移動字幕、動態圖卡與導演台註記。 */
function rippleProjectLevel(doc: JsonObject, rippleStart: number, shift: (value: number) => number): JsonObject {
  const later = (value: JsonValue | undefined): value is number => isFiniteNumber(value) && value + EPSILON >= rippleStart;
  const next: JsonObject = { ...doc };
  if (Array.isArray(doc.captions)) {
    const captions = mapIfChanged(asObjects(doc.captions), (caption) => (later(caption.start) ? { ...caption, start: shift(caption.start) } : caption));
    if (captions !== asObjects(doc.captions)) next.captions = captions;
  }
  if (Array.isArray(doc.motionGraphics)) {
    const graphics = mapIfChanged(asObjects(doc.motionGraphics), (graphic) => (later(graphic.timelineStart) ? { ...graphic, timelineStart: shift(graphic.timelineStart) } : graphic));
    if (graphics !== asObjects(doc.motionGraphics)) next.motionGraphics = graphics;
  }
  if (isObject(doc.director) && Array.isArray(doc.director.markers)) {
    const original = asObjects(doc.director.markers);
    const markers = mapIfChanged(original, (marker) => (later(marker.time) ? { ...marker, time: shift(marker.time) } : marker));
    if (markers !== original) next.director = { ...doc.director, markers };
  }
  return next;
}

function moveClip(doc: JsonObject, clipId: string, timelineStart: number): JsonObject {
  const { trackIndex, track, clip, fps, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canMove);
  const song = editLoop(doc, clipId, { moveTo: timelineStart });
  if (song) return song;
  const aligned = alignTime(timelineStart, fps);
  if (!Number.isFinite(aligned)) throw new EditError("移動位置不合法", "OUT_OF_RANGE");
  if (aligned < 0) throw new EditError("片段不能移到 0 秒以前", "OUT_OF_RANGE");
  const clips = asObjects(track.clips).map((candidate) => (candidate === clip ? { ...clip, timelineStart: aligned } : candidate));
  return replaceTrackClips(doc, trackIndex, sortByStart(clips));
}

function trimClip(before: JsonObject, clipId: string, rawSeconds: number, edge: "start" | "end"): JsonObject {
  // 剪開頭是跳過前奏，整首照樣自動接；剪結尾是要它早點停，就不再自動接了。
  const song = edge === "start" ? editLoop(before, clipId, { skip: rawSeconds }) : null;
  if (song) return song;
  const doc = releaseLoop(before, clipId);
  const { trackIndex, track, clip, fps, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canRetime);
  const duration = num(clip.duration);
  const seconds = alignTime(rawSeconds, fps);
  if (!(seconds > 0 && seconds < duration)) throw new EditError("剪掉的長度必須大於 0、而且比片段短", "OUT_OF_RANGE");
  const nextDuration = alignTime(duration - seconds, fps);
  let creative = isObject(clip.creative) ? clip.creative : undefined;
  if (creative) {
    for (const key of ["transitionIn", "transitionOut"] as const) {
      const transition: JsonValue | undefined = creative[key];
      if (isObject(transition) && isFiniteNumber(transition.duration) && transition.duration > nextDuration) {
        creative = { ...creative, [key]: { ...transition, duration: nextDuration } };
      }
    }
  }
  const updated = clean({
    ...clip,
    ...(edge === "start" ? sliceFields(clip, seconds, duration, fps) : sliceFields(clip, 0, nextDuration, fps)),
    creative,
    // 沒有關鍵影格（canRetime 已保證）：新起點的畫面狀態就是片段本身（Editkin 也會寫回一份 transform／color 副本）。
    transform: edge === "start" && isObject(clip.transform) ? { ...clip.transform } : clip.transform,
    color: edge === "start" && isObject(clip.color) ? { ...clip.color } : clip.color,
  });
  const clips = asObjects(track.clips).map((candidate) => (candidate === clip ? updated : candidate));
  return replaceTrackClips(doc, trackIndex, clips);
}

function setVolume(doc: JsonObject, clipId: string, volume: number): JsonObject {
  const { trackIndex, track, clip, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canMove);
  if (!Number.isFinite(volume) || volume < 0 || volume > 2) throw new EditError("音量必須介於 0% 與 200%", "OUT_OF_RANGE");
  const song = editLoop(doc, clipId, { volume });
  if (song) return song;
  const clips = asObjects(track.clips).map((candidate) => (candidate === clip ? { ...clip, volume } : candidate));
  return replaceTrackClips(doc, trackIndex, clips);
}

/**
 * Editkin 0.15 smart_cut_clip（smartCut.ts）的語意，自己實作：只留 ranges（片段內的秒數），依序接在原位置，
 * 剪掉的長度讓「所有軌道」上原片段之後的片段往前補，字幕照保留的部分重新對應時間（落在剪掉範圍的縮短，短於一格就刪掉）。
 * 和 Editkin 一樣：同一段時間有其他片段（例如背景音樂）就不做——那些片段不會跟著剪，剪完會對不上畫面。
 */
function smartCutClip(doc: JsonObject, clipId: string, keepRanges: readonly KeepRange[], segmentIds: readonly string[]): JsonObject {
  const { trackIndex, clip, fps, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canRetime);
  // Editkin 會把原片段的轉場複製到每一小段（共用同一個物件），結果每一刀都有轉場：先擋下，介面會先移除轉場再剪。
  if (isObject(clip.creative) && (isObject(clip.creative.transitionIn) || isObject(clip.creative.transitionOut))) {
    throw new EditError("片段有轉場：先移除轉場再自動剪，不然每一刀都會有轉場。", "BLOCKED", "transitions");
  }
  if (hasUnknownTimedContainers(doc)) {
    throw new EditError("這份新版專案有手機不認識的時間元素（例如第二條字幕軌），自動剪可能讓它們錯位。請在電腦上做。", "UNKNOWN_TIMED_CONTENT");
  }
  if (!editabilityOf(doc).captions) throw new EditError("這份專案的字幕只能檢視，自動剪會改到字幕時間，請在電腦上做。", "READ_ONLY");
  if (!keepRanges.length || segmentIds.length !== keepRanges.length || segmentIds[0] !== clipId) {
    throw new EditError("要保留的範圍和片段 id 對不起來");
  }
  if (new Set(segmentIds).size !== segmentIds.length || segmentIds.slice(1).some((id) => !id.trim() || clipIdExists(doc, id))) {
    throw new EditError("新片段 id 重複或已經存在");
  }
  const tolerance = 0.5 / fps;
  const duration = num(clip.duration);
  const ranges = keepRanges.map((range) => ({ start: alignTime(range.start, fps), end: alignTime(range.end, fps) }));
  ranges.forEach((range, index) => {
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start < 0 || range.end <= range.start
      || range.end > duration + tolerance || (index > 0 && range.start < ranges[index - 1]!.end - tolerance)) {
      throw new EditError("要保留的範圍必須由前到後、互不重疊，而且在片段裡面", "OUT_OF_RANGE");
    }
  });
  const clipStart = num(clip.timelineStart);
  const clipEnd = clipStart + duration;
  for (const other of asObjects(doc.tracks).flatMap((track) => asObjects(track.clips))) {
    // 「整支都顯示」的圖片、自動接到片尾的音樂剪完會自己對齊新的長度，不會對不上。
    if (other.id !== clipId && !isWhole(other) && loopOf(other) === null && startOf(other) < clipEnd - EPSILON && clipStart < endOf(other) - EPSILON) {
      throw new EditError("同一段時間還有其他片段（例如背景音樂）：先移開它再自動剪，不然剪完會對不上畫面。", "OVERLAPPING_CLIPS");
    }
  }

  let cursor = clipStart;
  const segments = ranges.map((range, index) => {
    const time = pieceFields(clip, range.start, Math.min(range.end, duration), fps);
    // canRetime 已保證沒有關鍵影格、遮罩、表達式：每一段的畫面狀態就是片段本身的 transform／color（Editkin animatedClipState 同結果）。
    const segment = clean({
      ...clip,
      id: segmentIds[index]!,
      timelineStart: cursor,
      ...time,
      transform: isObject(clip.transform) ? { ...clip.transform } : clip.transform,
      color: isObject(clip.color) ? { ...clip.color } : clip.color,
      keyframes: Array.isArray(clip.keyframes) ? [] : clip.keyframes,
    });
    cursor = alignTime(cursor + time.duration, fps);
    return segment;
  });
  const removed = alignTime(duration - (cursor - clipStart), fps);
  const keptBefore = (relative: number) => ranges.reduce((sum, range) => sum + Math.max(0, Math.min(relative, range.end) - range.start), 0);
  const mapTime = (time: number) => {
    if (time <= clipStart) return time;
    if (time >= clipEnd) return alignTime(time - removed, fps);
    return alignTime(clipStart + keptBefore(time - clipStart), fps);
  };
  const kept = new Set(segmentIds);
  const tracks = asObjects(doc.tracks).map((track, index) => {
    const original = asObjects(track.clips);
    let clips = index === trackIndex ? sortByStart([...original.filter((item) => item.id !== clipId), ...segments]) : original;
    // Editkin 這裡用半格的容差、而且所有軌道都移（鎖定的也是），跟波紋刪除不同。
    if (removed > 0) {
      clips = mapIfChanged(clips, (item) => {
        if (kept.has(item.id as string) || !isFiniteNumber(item.timelineStart)) return item;
        if (item.timelineStart >= clipEnd - tolerance) return { ...item, timelineStart: alignTime(item.timelineStart - removed, fps) };
        // 自動接的音樂可以從片段中間開始放：起點換算成剪完的時間，後面幾段會重新鋪。
        return loopOf(item) !== null && item.timelineStart > clipStart ? { ...item, timelineStart: mapTime(item.timelineStart) } : item;
      });
    }
    return clips === original ? track : { ...track, clips };
  });

  const captions = sortCaptions(asObjects(doc.captions).flatMap((caption) => {
    const start = mapTime(num(caption.start));
    const end = mapTime(num(caption.start) + num(caption.duration));
    const captionDuration = alignTime(end - start, fps);
    return captionDuration >= 1 / fps ? [{ ...caption, start, duration: captionDuration }] : [];
  }));
  return { ...doc, tracks, captions };
}

// ───────────── 素材與新片段 ─────────────

const ASSET_KINDS: ReadonlySet<string> = new Set(["video", "audio", "image"]);

/** Editkin 0.15 import_asset：素材 id 不可重複，名稱、檔名不可空白，長度大於 0（projectValidation.ts validateMediaAsset）。 */
function importAsset(doc: JsonObject, input: AssetInput): JsonObject {
  requireTimeline(doc);
  if (doc.assets !== undefined && !Array.isArray(doc.assets)) throw new EditError("素材清單的格式看不懂，請在電腦上加素材", "READ_ONLY");
  const assets = Array.isArray(doc.assets) ? doc.assets : [];
  if (typeof input.id !== "string" || !input.id.trim()) throw new EditError("素材 id 不可空白");
  if (asObjects(assets).some((asset) => asset.id === input.id)) throw new EditError(`素材 id 已存在：${input.id}`);
  if (!ASSET_KINDS.has(input.kind)) throw new EditError("素材只能是影片、聲音或照片", "OUT_OF_RANGE");
  if (typeof input.name !== "string" || !input.name.trim() || typeof input.uri !== "string" || !input.uri.trim()) {
    throw new EditError("素材缺少名稱或檔名", "BAD_DATA");
  }
  if (!isFiniteNumber(input.duration) || input.duration <= 0) throw new EditError("素材長度必須大於 0 秒", "OUT_OF_RANGE");
  // 和 Editkin 0.15 的指令檢查一樣：用途只要是文字就收（不認得的值 Editkin 當一般素材）；不是文字兩邊都拒絕。
  if (input.role !== undefined && typeof input.role !== "string") throw new EditError("素材用途的格式不對", "BAD_DATA");
  // Editkin 的完整路徑不檢查寬高，但畫面要用寬高算縮放，0 或負數會讓輸出整片黑：手機刻意擋下。
  for (const value of [input.width, input.height]) {
    if (value !== undefined && (!isFiniteNumber(value) || value <= 0)) throw new EditError("素材的寬高不合法", "OUT_OF_RANGE");
  }
  const asset = clean({ id: input.id, name: input.name, kind: input.kind, uri: input.uri, duration: input.duration, role: input.role, width: input.width, height: input.height });
  return { ...doc, assets: [...assets, asset] };
}

/** add_clip 只收這些欄位：有其他欄位（特效、版面、遮罩、2.5D…）的片段請在電腦上加。 */
const PLAIN_CLIP_KEYS: ReadonlySet<string> = new Set([
  "id", "assetId", "trackId", "timelineStart", "sourceStart", "duration", "volume", "transform", "color", "keyframes", "layer", "expressions",
]);

/**
 * Editkin 0.15 片段調色值的合法範圍（projectValidation.ts validateClipForTrack）。
 * 白平衡三個通道舊檔可以沒有（Editkin 開檔時補 0）；其他欄位是指令檢查的必要欄位。
 */
export const COLOR_RANGES: Readonly<Record<ColorKey, readonly [number, number]>> = {
  brightness: [-1, 1], contrast: [0.1, 3], saturation: [0, 3], hue: [-180, 180], exposure: [-5, 5],
  temperature: [-1, 1], tint: [-1, 1], pivot: [0.1, 0.9], shadows: [-1, 1], highlights: [-1, 1], blacks: [-1, 1], whites: [-1, 1],
  whiteBalanceRed: [-4, 4], whiteBalanceGreen: [-4, 4], whiteBalanceBlue: [-4, 4],
};
const OPTIONAL_COLOR_KEYS: ReadonlySet<string> = new Set(["whiteBalanceRed", "whiteBalanceGreen", "whiteBalanceBlue"]);

/** Editkin 0.15 的預設調色（types.ts DEFAULT_COLOR）：開檔時缺的值用這些補，所有值都是這些時畫面和原片一樣。 */
export const NEUTRAL_COLOR: Readonly<ColorValues> = Object.freeze({
  brightness: 0, contrast: 1, saturation: 1, hue: 0, exposure: 0, temperature: 0, tint: 0,
  whiteBalanceRed: 0, whiteBalanceGreen: 0, whiteBalanceBlue: 0, pivot: 0.5, shadows: 0, highlights: 0, blacks: 0, whites: 0,
});

const isColorKey = (key: string): key is ColorKey => Object.hasOwn(COLOR_RANGES, key);

/** 已知調色值哪一個超出 Editkin 的範圍（缺的值照 Editkin 開檔時補預設，不算錯；新版 Editkin 的欄位不檢查）。 */
function colorRangeProblem(color: JsonObject): string | null {
  for (const key of COLOR_KEYS) {
    const value = color[key] ?? NEUTRAL_COLOR[key];
    const [min, max] = COLOR_RANGES[key];
    if (!isFiniteNumber(value) || value < min || value > max) return `調色「${COLOR_LABELS[key]}」必須介於 ${min} 與 ${max}`;
  }
  return null;
}

const COLOR_LABELS: Readonly<Record<ColorKey, string>> = {
  brightness: "亮度", contrast: "對比", saturation: "飽和度", hue: "色相", exposure: "曝光", temperature: "色溫", tint: "色調",
  pivot: "對比中心", shadows: "陰影", highlights: "亮部", blacks: "黑色", whites: "白色",
  whiteBalanceRed: "白平衡紅", whiteBalanceGreen: "白平衡綠", whiteBalanceBlue: "白平衡藍",
};

/**
 * Editkin 0.15 set_clip_color（fastCommands.ts applyFastClipProperty＋validateClipForTrack），自己實作：
 * patch 合併進原本的調色值（沒寫的不動），合併後每個值都要在 Editkin 的範圍內。
 * 原本沒有調色資料的片段補上 Editkin 的預設值（Editkin 開檔時也是這樣補，存檔就會寫出完整的一組）。
 * 手機另外擋：
 * - 鎖定的軌道；
 * - 有關鍵影格或表達式動畫的片段：Editkin 輸出時調色跟著動畫的值走，改片段本身的值看不出效果，會誤以為壞了；
 * - 不認得的欄位（Editkin 的指令檢查會默默濾掉，手機寧可說清楚，免得以為改到了）。
 */
function setClipColor(doc: JsonObject, clipId: string, patch: ColorPatch): JsonObject {
  const { trackIndex, track, clip, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canMove);
  const animated = analysis.blockers.find((blocker) => blocker.code === "keyframes" || blocker.code === "expressions");
  if (animated) throw new EditError("這段有關鍵影格或表達式動畫，調色會跟著動畫變：請在電腦上用 Editkin 調。", "BLOCKED", animated.code);
  if (!isObject(patch as JsonValue)) throw new EditError("調色資料不完整", "BAD_DATA");
  for (const [key, value] of Object.entries(patch)) {
    if (!isColorKey(key)) throw new EditError(`不認識的調色欄位：${key}`, "BAD_DATA");
    if (!isFiniteNumber(value)) throw new EditError(`調色「${COLOR_LABELS[key]}」不是數字`, "BAD_DATA");
  }
  const color: JsonObject = { ...(isObject(clip.color) ? clip.color : NEUTRAL_COLOR), ...(patch as JsonObject) };
  const problem = colorRangeProblem(color);
  if (problem) throw new EditError(problem, "OUT_OF_RANGE");
  const clips = asObjects(track.clips).map((candidate) => (candidate === clip ? { ...clip, color } : candidate));
  return replaceTrackClips(doc, trackIndex, clips);
}

/**
 * Editkin 0.15 set_clip_chroma_key：整組換掉或拿掉。
 * 手機另外擋聲音軌（Editkin 收，但沒有意義）和鎖定的軌道；動畫片段可以改：去背不跟著關鍵影格走。
 */
function setClipChromaKey(doc: JsonObject, clipId: string, settings: JsonObject | undefined): JsonObject {
  const { trackIndex, track, clip, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canMove);
  if (track.kind !== "video") throw new EditError("只有畫面可以去背，聲音不行。", "BLOCKED", "track-kind");
  if (settings !== undefined) {
    const problem = chromaKeyProblem(settings);
    if (problem) throw new EditError(problem, "OUT_OF_RANGE");
    const conflict = settings.enabled === true ? chromaKeyConflict(doc, clip) : null;
    if (conflict) throw new EditError(conflict, "BLOCKED", "chroma-key");
    if (sideOf(clip)) throw new EditError(BESIDE, "BLOCKED", "side");
  }
  const next = settings === undefined ? withoutKeys(clip, ["chromaKey"]) : { ...clip, chromaKey: { ...settings } };
  return replaceTrackClips(doc, trackIndex, asObjects(track.clips).map((candidate) => (candidate === clip ? next : candidate)));
}

/** 調色值哪裡不合法（null = 合法）。調色功能也用同一份規則，兩邊的範圍才不會不一樣。 */
export function colorProblem(color: JsonValue | undefined): string | null {
  if (!isObject(color)) return "缺少調色資料";
  for (const [key, [min, max]] of Object.entries(COLOR_RANGES)) {
    const value = color[key];
    if (value === undefined && OPTIONAL_COLOR_KEYS.has(key)) continue;
    if (!isFiniteNumber(value) || value < min || value > max) return `調色「${key}」必須介於 ${min} 與 ${max}`;
  }
  const unknown = Object.keys(color).find((key) => !(key in COLOR_RANGES));
  return unknown ? `不認識的調色欄位：${unknown}` : null;
}

// ───────────── 位置與畫面比例 ─────────────

/** Editkin 0.15 的預設位置（types.ts DEFAULT_TRANSFORM）：置中、原大小、不旋轉、不透明。 */
export const NEUTRAL_TRANSFORM: Readonly<TransformValues> = Object.freeze({ x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 });

const TRANSFORM_LABELS: Readonly<Record<TransformKey, string>> = { x: "左右位置", y: "上下位置", scale: "縮放", rotation: "旋轉", opacity: "不透明度" };
const isTransformKey = (key: string): key is TransformKey => (TRANSFORM_KEYS as readonly string[]).includes(key);

/**
 * 位置值哪裡不合法（null = 合法），照 Editkin 0.15 validateClipForTrack：x、y、旋轉是有限的數字，縮放大於 0，不透明度 0～1。
 * （Editkin 那邊縮放只檢查「大於 0」，無限大是在指令檢查就被擋掉；專案檔是 JSON，存不了無限大。）
 */
export function transformProblem(transform: JsonValue | undefined): string | null {
  if (!isObject(transform)) return "缺少位置資料";
  for (const key of TRANSFORM_KEYS) if (!isFiniteNumber(transform[key])) return `「${TRANSFORM_LABELS[key]}」不是數字`;
  if ((transform.scale as number) <= 0) return "縮放必須大於 0";
  if ((transform.opacity as number) < 0 || (transform.opacity as number) > 1) return "不透明度必須介於 0 與 1";
  return null;
}

/**
 * Editkin 0.15 update_clip_transform（fastCommands.ts applyFastClipProperty＋validateClipForTrack），自己實作：
 * patch 合併進原本的位置值（沒寫的不動），合併後照 transformProblem 檢查。
 * 手機另外擋（和調色一樣）：鎖定的軌道；有關鍵影格或表達式動畫的片段（Editkin 輸出時位置跟著動畫走，改了看不出效果）；
 * 不認得的欄位（Editkin 的指令檢查會默默濾掉，手機寧可說清楚）。
 */
function updateClipTransform(doc: JsonObject, clipId: string, patch: TransformPatch): JsonObject {
  const { trackIndex, track, clip, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canMove);
  const animated = analysis.blockers.find((blocker) => blocker.code === "keyframes" || blocker.code === "expressions");
  if (animated) throw new EditError("這段有關鍵影格或表達式動畫，位置與大小會跟著動畫變：請在電腦上用 Editkin 調。", "BLOCKED", animated.code);
  if (!isObject(patch as JsonValue)) throw new EditError("位置資料不完整", "BAD_DATA");
  for (const [key, value] of Object.entries(patch)) {
    if (!isTransformKey(key)) throw new EditError(`不認識的位置欄位：${key}`, "BAD_DATA");
    if (!isFiniteNumber(value)) throw new EditError(`「${TRANSFORM_LABELS[key]}」不是數字`, "BAD_DATA");
  }
  // 沒有位置資料（或缺欄位）的舊片段照 Editkin 開檔時的預設補上；原本就有的欄位與順序不動。
  const transform: JsonObject = { ...(isObject(clip.transform) ? clip.transform : {}), ...(patch as JsonObject) };
  for (const key of TRANSFORM_KEYS) if (transform[key] === undefined) transform[key] = NEUTRAL_TRANSFORM[key];
  const problem = transformProblem(transform);
  if (problem) throw new EditError(problem, "OUT_OF_RANGE");
  const clips = asObjects(track.clips).map((candidate) => (candidate === clip ? { ...clip, transform } : candidate));
  return replaceTrackClips(doc, trackIndex, clips);
}

/** 動態圖卡縮放後還要符合的 Editkin 0.15 範圍（projectValidation.ts、schema.ts、motionCompositionV2Contract.ts）；超出就是存不了檔。 */
function graphicOutOfRange(graphic: JsonObject): boolean {
  const over = (value: JsonValue | undefined, max: number) => isFiniteNumber(value) && value > max;
  if (over(graphic.outlineWidth, 30) || over(graphic.shadowDepth, 40)) return true;
  const layout = graphic.layoutV2;
  if (!isObject(layout)) return false;
  return over(layout.minFontSize, 384) || over(layout.lineGap, 128)
    || (isFiniteNumber(layout.minFontSize) && isFiniteNumber(graphic.fontSize) && layout.minFontSize > graphic.fontSize);
}

/** Editkin 0.15 set_project_resolution 對一張動態圖卡做的縮放：四捨五入到小數 6 位，字級最小 1、自動縮字下限最小 8，其他最小 0（字距可以是負的）。 */
function scaleGraphic(graphic: JsonObject, scale: number): JsonObject {
  const round = (value: number) => Math.round(value * scale * 1_000_000) / 1_000_000;
  const scaled = (value: JsonValue | undefined, minimum = 0): JsonValue | undefined => (isFiniteNumber(value) ? Math.max(minimum, round(value)) : value);
  const next: JsonObject = { ...graphic };
  const assign = (target: JsonObject, key: string, value: JsonValue | undefined) => {
    if (value !== undefined) target[key] = value;
  };
  assign(next, "fontSize", scaled(graphic.fontSize, 1));
  if (graphic.letterSpacing !== undefined) assign(next, "letterSpacing", isFiniteNumber(graphic.letterSpacing) ? round(graphic.letterSpacing) : graphic.letterSpacing);
  for (const key of ["outlineWidth", "shadowDepth", "cornerRadius"] as const) if (graphic[key] !== undefined) assign(next, key, scaled(graphic[key]));
  if (isObject(graphic.layoutV2)) {
    const layout: JsonObject = { ...graphic.layoutV2 };
    assign(layout, "minFontSize", scaled(graphic.layoutV2.minFontSize, 8));
    assign(layout, "lineGap", scaled(graphic.layoutV2.lineGap));
    next.layoutV2 = layout;
  }
  return next;
}

/**
 * Editkin 0.15 set_project_resolution（commands.ts），自己實作：寬高要是正整數；高度改變時，動態圖卡的字級、字距、外框、陰影、圓角、
 * 自動縮字下限與行距跟著「新高度 ÷ 舊高度」等比例縮放（字幕樣式不縮放，Editkin 也不縮）。片段的位置值不動：
 * 素材本來就是等比例放進新的畫布（比例不同時留黑邊），要填滿畫面由使用者另外調整位置與大小。
 * 手機另外擋：
 * - 有浮動畫框（floatingFrame）的片段：它的版面跟畫布比例綁在一起（例如直式畫框只能放在直式畫布），請在電腦上改；
 * - 縮放後超出範圍的動態圖卡：Editkin 也會拒絕，先說清楚是哪一張。
 */
function setProjectResolution(doc: JsonObject, width: number, height: number): JsonObject {
  requireTimeline(doc);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new EditError("畫布寬高必須是正整數", "OUT_OF_RANGE");
  if (asObjects(doc.tracks).some((track) => asObjects(track.clips).some((clip) => clip.floatingFrame !== undefined && clip.floatingFrame !== null))) {
    throw new EditError("有片段用了浮動畫框，它的版面跟著畫布比例：改畫面比例請在電腦上用 Editkin 做。", "BLOCKED", "floating-frame");
  }
  const oldHeight = doc.height;
  const scale = isFiniteNumber(oldHeight) && oldHeight > 0 ? height / oldHeight : 1;
  let motionGraphics = doc.motionGraphics;
  if (scale !== 1 && Array.isArray(motionGraphics)) {
    motionGraphics = motionGraphics.map((graphic) => (isObject(graphic) ? scaleGraphic(graphic, scale) : graphic));
    const broken = asObjects(motionGraphics).find(graphicOutOfRange);
    if (broken) {
      throw new EditError(`畫面改成 ${width}×${height} 後，動態圖卡「${String(broken.name ?? broken.id)}」的字級、外框或陰影會超出 Editkin 的範圍：請在電腦上改。`, "OUT_OF_RANGE");
    }
  }
  return { ...doc, width, height, ...(motionGraphics !== doc.motionGraphics ? { motionGraphics } : {}) };
}

function isPlainClip(clip: ClipInput): boolean {
  const layer = { ...EDITKIN_DEFAULT_LAYER, ...(isObject(clip.layer) ? clip.layer : {}) };
  return Object.keys(clip).every((key) => PLAIN_CLIP_KEYS.has(key))
    && (clip.keyframes === undefined || (Array.isArray(clip.keyframes) && clip.keyframes.length === 0))
    && (clip.layer === undefined || isObject(clip.layer))
    && (clip.expressions === undefined || (isObject(clip.expressions) && Object.keys(clip.expressions).length === 0))
    && Object.keys(layer).every((key) => key === "enabled" || key === "blendMode" || key === "role")
    && layer.enabled === true && layer.blendMode === "normal" && layer.role === "content";
}

/**
 * Editkin 0.15 add_clip 的快速路徑（fastCommands.ts applyFastAddClip＋validateClipForTrack）：素材、軌道要存在，
 * 片段在素材長度內、軌道收得下這種素材、不和同軌其他片段重疊。手機另外不加到鎖定軌、字幕軌，也不收有特效的片段。
 */
function addClip(doc: JsonObject, input: ClipInput): JsonObject {
  requireTimeline(doc);
  if (isObject(doc.scene25d) && doc.scene25d.enabled === true) {
    throw new EditError("這份專案開了 2.5D 場景，加片段請在電腦上用 Editkin 做。", "BLOCKED", "scene25d");
  }
  if (typeof input.id !== "string" || !input.id.trim()) throw new EditError("片段 id 不可空白");
  if (clipIdExists(doc, input.id)) throw new EditError(`片段 id 已存在：${input.id}`);
  const asset = asObjects(doc.assets).find((candidate) => candidate.id === input.assetId);
  if (!asset) throw new EditError(`找不到素材：${String(input.assetId)}`, "NOT_FOUND");
  const tracks = asObjects(doc.tracks);
  const trackIndex = tracks.findIndex((track) => track.id === input.trackId);
  const track = tracks[trackIndex];
  if (!track) throw new EditError(`找不到軌道：${String(input.trackId)}`, "NOT_FOUND");
  if (track.locked === true) throw new EditError("軌道已鎖定（在 Editkin 解鎖後才能加片段）。", "BLOCKED", "locked-track");
  if (track.kind !== "video" && track.kind !== "audio") throw new EditError("片段只能加到畫面軌或聲音軌", "BLOCKED", "track-kind");
  if (!isPlainClip(input)) throw new EditError("這個片段有動畫、特效或版面設定，請在電腦上用 Editkin 加。", "BLOCKED", "rich-clip");

  const { timelineStart, sourceStart, duration, volume } = input;
  if (![timelineStart, sourceStart, duration, volume].every(isFiniteNumber)) throw new EditError("片段時間資料不完整", "BAD_DATA");
  const start = timelineStart as number;
  const length = duration as number;
  if (start < 0 || (sourceStart as number) < 0 || length <= 0) throw new EditError("片段的時間範圍不合法", "OUT_OF_RANGE");
  if ((volume as number) < 0 || (volume as number) > 2) throw new EditError("音量必須介於 0% 與 200%", "OUT_OF_RANGE");
  const transform = input.transform;
  if (!isObject(transform) || Object.keys(transform).some((key) => !isTransformKey(key)) || transformProblem(transform)) {
    throw new EditError("片段的位置、縮放或透明度不合法", "OUT_OF_RANGE");
  }
  const badColor = colorProblem(input.color);
  if (badColor) throw new EditError(badColor, "OUT_OF_RANGE");
  if (isFiniteNumber(asset.duration) && (sourceStart as number) + length > asset.duration + EPSILON) {
    throw new EditError("片段比素材還長", "OUT_OF_RANGE");
  }
  const allowed = track.kind === "video" ? ["video", "image"] : ["audio", "video"];
  if (!allowed.includes(asset.kind as string)) {
    throw new EditError(track.kind === "video" ? "畫面軌只能放影片或照片" : "聲音軌只能放聲音或影片", "TRACK_KIND");
  }
  const end = start + length;
  // 自動接到片尾的音樂會讓出位置（settleLoops）；讓不開的（壓到它的開頭）最後檢查時擋下。
  if (asObjects(track.clips).some((other) => loopOf(other) === null && startOf(other) < end - EPSILON && start < endOf(other) - EPSILON)) {
    throw new EditError("這個時間已經有片段了：換個時間點，或先把那段移開。", "OVERLAP");
  }
  const clip: JsonObject = {
    ...input,
    transform: { ...transform },
    color: { ...(input.color as JsonObject) },
    keyframes: [],
    layer: { ...EDITKIN_DEFAULT_LAYER, ...(isObject(input.layer) ? input.layer : {}) },
    expressions: {},
  };
  return replaceTrackClips(doc, trackIndex, sortByStart([...asObjects(track.clips), clip]));
}

// ───────────── 轉場 ─────────────

/** Editkin 0.15 的轉場長度規則（projectValidation.ts）：至少一格、最多 2 秒，而且不超過片段本身。 */
export const MAX_TRANSITION_SECONDS = 2;

/**
 * Editkin 0.15 set_clip_creative（commands.ts）裡和轉場有關的部分，自己實作：
 * 入場轉場要有「緊接在前面」的片段、離場轉場要有「緊接在後面」的片段（容差半格）；null 移除、沒寫的不動。
 * 片段原本的濾鏡、特效樣式原封保留；沒有 creative 的片段照 Editkin 補上 { effectPresetIds: [] }。
 * 長度比片段長時，完整整理（normalizeTransitionsFull）會夾到片段長度——和 Editkin 一樣，所以先用夾過的長度檢查範圍。
 */
function setClipCreative(doc: JsonObject, clipId: string, patch: CreativePatch): JsonObject {
  const { trackIndex, track, clip, fps, analysis } = locate(doc, clipId);
  requireAllowed(analysis, analysis.canMove);
  const clipDuration = num(clip.duration);
  const ordered = sortByStart(asObjects(track.clips));
  const index = ordered.indexOf(clip);
  const previous = ordered[index - 1];
  const next = ordered[index + 1];
  const tolerance = 0.5 / fps;
  let creative: JsonObject = isObject(clip.creative) ? clip.creative : { effectPresetIds: [] };
  for (const key of ["transitionIn", "transitionOut"] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value === null) {
      creative = withoutKeys(creative, [key]);
      continue;
    }
    if (typeof value.presetId !== "string" || !value.presetId.trim()) throw new EditError("沒有選轉場樣式", "BAD_DATA");
    if (!isFiniteNumber(value.duration)) throw new EditError("轉場長度不是數字", "BAD_DATA");
    const effective = Math.min(value.duration, clipDuration);
    if (effective < 1 / fps || effective > MAX_TRANSITION_SECONDS) {
      throw new EditError(`轉場長度要在 1 格（約 ${Math.ceil(1000 / fps)} 毫秒）到 ${MAX_TRANSITION_SECONDS} 秒之間`, "OUT_OF_RANGE");
    }
    if (key === "transitionIn" && (!previous || Math.abs(endOf(previous) - startOf(clip)) > tolerance)) {
      throw new EditError("這段前面沒有緊接著的片段，不能加入場轉場（中間有空隙或它是第一段）。", "NOT_ADJACENT");
    }
    if (key === "transitionOut" && (!next || Math.abs(endOf(clip) - startOf(next)) > tolerance)) {
      throw new EditError("這段後面沒有緊接著的片段，不能加離場轉場（中間有空隙或它是最後一段）。", "NOT_ADJACENT");
    }
    creative = { ...creative, [key]: { presetId: value.presetId, duration: value.duration } };
  }
  const clips = asObjects(track.clips).map((candidate) => (candidate === clip ? { ...clip, creative } : candidate));
  return replaceTrackClips(doc, trackIndex, clips);
}

// ───────────── 字幕 ─────────────

function editableCaptions(doc: JsonObject): JsonObject[] {
  const editable = editabilityOf(doc);
  if (!editable.captions) throw new EditError(editable.reasons.find((reason) => reason.includes("字幕")) ?? "這份專案的字幕只能檢視", "READ_ONLY");
  return asObjects(doc.captions);
}

function checkCaptionText(text: string): void {
  if (!text.trim()) throw new EditError("字幕不可空白（要刪掉請按刪除）", "EMPTY_TEXT");
}

function checkCaptionTiming(start: number, duration: number): void {
  if (!Number.isFinite(start) || start < 0) throw new EditError("字幕開始時間不能早於 0 秒", "OUT_OF_RANGE");
  if (!Number.isFinite(duration) || duration <= 0) throw new EditError("字幕長度至少要 1 格", "OUT_OF_RANGE");
}

function addCaption(doc: JsonObject, caption: CaptionInput & { id: string }): JsonObject {
  const captions = editableCaptions(doc);
  checkCaptionText(caption.text);
  if (captions.some((item) => item.id === caption.id)) throw new EditError(`字幕 id 已存在：${caption.id}`);
  const fps = fpsOf(doc);
  // Editkin 的 add_caption 不對齊影格；這裡先對齊，避免手機手勢產生 1.0333333 這類卡在兩格之間的時間。
  const start = alignTime(caption.start, fps);
  const duration = alignTime(caption.duration, fps);
  checkCaptionTiming(start, duration);
  return { ...doc, captions: sortCaptions([...captions, { id: caption.id, text: caption.text, start, duration }]) };
}

function updateCaption(doc: JsonObject, captionId: string, patch: CaptionPatch): JsonObject {
  const captions = editableCaptions(doc);
  const index = captions.findIndex((item) => item.id === captionId);
  if (index < 0) throw new EditError(`找不到字幕：${captionId}`, "NOT_FOUND");
  if (patch.text !== undefined) checkCaptionText(patch.text);
  if (patch.translation && (!patch.translation.text.trim() || !patch.translation.language.trim())) {
    throw new EditError("第二行翻譯不可空白（要移除請清空後按移除）", "EMPTY_TEXT");
  }
  const fps = fpsOf(doc);
  const current = captions[index]!;
  const start = patch.start === undefined ? current.start : alignTime(patch.start, fps);
  const duration = patch.duration === undefined ? current.duration : alignTime(patch.duration, fps);
  if (patch.start !== undefined || patch.duration !== undefined) checkCaptionTiming(start as number, duration as number);
  const updated = clean({
    ...current,
    text: patch.text ?? current.text,
    start,
    duration,
    translation: patch.translation === undefined ? current.translation : patch.translation === null ? undefined : { ...patch.translation },
  });
  const next = [...captions];
  next[index] = updated;
  return { ...doc, captions: sortCaptions(next) };
}

function deleteCaption(doc: JsonObject, captionId: string): JsonObject {
  const captions = editableCaptions(doc);
  if (!captions.some((item) => item.id === captionId)) throw new EditError(`找不到字幕：${captionId}`, "NOT_FOUND");
  if (externalReferences(doc, captionId).length) throw new EditError("這句字幕被其他新版元素參照，請在電腦上刪除。", "BLOCKED");
  return { ...doc, captions: captions.filter((item) => item.id !== captionId) };
}

const CAPTION_OWN_KEYS: ReadonlySet<string> = new Set<keyof CaptionOwnPatch>(["style", "marks"]);

/** 這一句自己的樣式（只記和整部片不一樣的欄位）、重點字：整組換掉，空的就拿掉。 */
function setCaptionOwn(doc: JsonObject, captionId: string, patch: CaptionOwnPatch): JsonObject {
  const captions = editableCaptions(doc);
  const caption = captions.find((item) => item.id === captionId);
  if (!caption) throw new EditError(`找不到字幕：${captionId}`, "NOT_FOUND");
  const unknown = Object.keys(patch).find((key) => !CAPTION_OWN_KEYS.has(key));
  if (unknown) throw new EditError(`不認識的字幕設定：${unknown}`, "BAD_DATA");
  const { style, marks } = patch;
  if (style === undefined && marks === undefined) return doc;
  const next = withOwn(caption, {
    ...(style === undefined ? {} : { style: style && Object.keys(style).length ? { ...style } : null }),
    ...(marks === undefined ? {} : { marks: marks?.length ? [...marks] : null }),
  });
  const problem = captionOwnProblem(next);
  if (problem) throw new EditError(problem, "OUT_OF_RANGE");
  return { ...doc, captions: captions.map((item) => (item === caption ? next : item)) };
}

function setCaptionStyle(doc: JsonObject, patch: CaptionStylePatch): JsonObject {
  const editable = editabilityOf(doc);
  if (!editable.captionStyle || !isObject(doc.captionStyle)) throw new EditError("這份專案的字幕樣式只能檢視", "READ_ONLY");
  const entries = Object.entries(patch).filter(([, value]) => value !== undefined) as Array<[keyof CaptionStylePatch, JsonValue]>;
  if (!entries.length) throw new EditError("沒有要修改的樣式");
  for (const [key, value] of entries) {
    const rule = CAPTION_STYLE_RULES[key];
    if (!rule) throw new EditError(`不支援的字幕樣式欄位：${String(key)}`);
    if (!rule(value)) throw new EditError(`字幕樣式「${String(key)}」的值不合法`, "OUT_OF_RANGE");
  }
  return { ...doc, captionStyle: { ...doc.captionStyle, ...Object.fromEntries(entries) } };
}

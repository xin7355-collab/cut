import { captionOwnProblem } from "./captionLook";
import { behindProblem, chromaKeyConflict, chromaKeyProblem } from "./cutout";
import { graphicProblem } from "./graphics";
import { asObjects, isFiniteNumber, isObject, type JsonObject } from "./json";
import { assetOwnProblem, behindOf, clipOwnProblem, projectOwnProblem, sideOf } from "./own";
import { sideAssetProblem } from "./side";
import { timingOf, timingProblem } from "./timing";

const EPSILON = 1e-6;

export interface Issue {
  /** 用來比較「這次修改有沒有製造新問題」的穩定鍵。 */
  key: string;
  level: "error" | "warning";
  message: string;
}

/**
 * Editkin 0.15 validateProject（src/domain/projectValidation.ts）中，與「軌道、片段時間、字幕、字幕樣式、字卡」有關的規則。
 * 只檢查手機會動到的部分；其餘（調色、遮罩、2.5D…）原封不動，交給 Editkin 自己驗。
 */
export function validateEditable(doc: JsonObject): Issue[] {
  const issues: Issue[] = [];
  const error = (key: string, message: string) => issues.push({ key, level: "error", message });
  const warning = (key: string, message: string) => issues.push({ key, level: "warning", message });

  const fps = doc.fps;
  if (!isFiniteNumber(fps) || fps <= 0) error("project|fps", "專案 fps 不合法");
  for (const key of ["width", "height"] as const) {
    const value = doc[key];
    if (!isFiniteNumber(value) || value <= 0) error(`project|${key}`, "專案解析度不合法");
  }
  if (doc.revision !== undefined && (!isFiniteNumber(doc.revision) || !Number.isInteger(doc.revision) || doc.revision < 0)) error("project|revision", "專案 revision 不合法");
  const badProject = projectOwnProblem(doc);
  if (badProject) error("project|own", badProject);

  const assets = new Map<string, JsonObject>();
  for (const asset of asObjects(doc.assets)) {
    if (typeof asset.id !== "string") continue;
    assets.set(asset.id, asset);
    const badAsset = assetOwnProblem(asset);
    if (badAsset) error(`asset-own|${asset.id}`, `素材 ${asset.id}：${badAsset}`);
  }

  const trackIds = new Set<string>();
  const clipIds = new Set<string>();
  asObjects(doc.tracks).forEach((track, trackIndex) => {
    const trackId = typeof track.id === "string" ? track.id : `#${trackIndex}`;
    const trackName = typeof track.name === "string" ? track.name : trackId;
    if (trackIds.has(trackId)) error(`track-dup|${trackId}`, `重複軌道 id：${trackId}`);
    trackIds.add(trackId);
    const kind = track.kind;
    if (kind !== "video" && kind !== "audio" && kind !== "caption") warning(`track-kind|${trackId}`, `軌道 ${trackName} 的類型「${String(kind)}」是新版類型，手機只顯示不修改`);
    const clips = asObjects(track.clips);
    const ordered = [...clips].sort((a, b) => numberOr(a.timelineStart, 0) - numberOr(b.timelineStart, 0));
    ordered.forEach((clip, index) => {
      const clipId = typeof clip.id === "string" ? clip.id : `#${trackIndex}.${index}`;
      if (clipIds.has(clipId)) error(`clip-dup|${clipId}`, `重複片段 id：${clipId}`);
      clipIds.add(clipId);
      if (clip.trackId !== trackId) error(`clip-track|${clipId}`, `片段 ${clipId} 的 trackId 與所在軌道不一致`);
      const start = clip.timelineStart;
      const source = clip.sourceStart;
      const duration = clip.duration;
      if (!isFiniteNumber(start) || !isFiniteNumber(source) || !isFiniteNumber(duration) || start < 0 || source < 0 || duration <= 0) {
        error(`clip-range|${clipId}`, `片段 ${clipId} 的時間範圍不合法`);
        return;
      }
      if (clip.volume !== undefined && (!isFiniteNumber(clip.volume) || clip.volume < 0 || clip.volume > 2)) error(`clip-volume|${clipId}`, `片段 ${clipId} 的音量必須介於 0 與 2`);
      const asset = typeof clip.assetId === "string" ? assets.get(clip.assetId) : undefined;
      if (!asset) error(`clip-asset|${clipId}`, `片段 ${clipId} 找不到素材 ${String(clip.assetId)}`);
      else {
        // 變速的片段看實際用到素材幾秒（掌鏡自己的規則；Editkin 不認得變速，見 clipsEditkinRejects）。
        const used = timingOf(clip)?.source ?? duration;
        if (isFiniteNumber(asset.duration) && source + used > asset.duration + EPSILON) error(`clip-bounds|${clipId}`, `片段 ${clipId} 超過素材時長`);
        if (kind === "audio" && asset.kind !== "audio" && asset.kind !== "video") error(`clip-kind|${clipId}`, `音訊軌不能放 ${String(asset.kind)} 素材`);
        if (kind === "video" && asset.kind !== "video" && asset.kind !== "image") error(`clip-kind|${clipId}`, `視訊軌不能放 ${String(asset.kind)} 素材`);
      }
      const badTiming = timingProblem(clip);
      if (badTiming) error(`clip-time|${clipId}`, `片段 ${clipId}：${badTiming}`);
      const badOwn = clipOwnProblem(clip);
      if (badOwn) error(`clip-own|${clipId}`, `片段 ${clipId}：${badOwn}`);
      const badBehind = behindProblem(doc, behindOf(clip));
      if (badBehind) error(`clip-behind|${clipId}`, `片段 ${clipId}：${badBehind}`);
      const badSide = sideAssetProblem(doc, sideOf(clip));
      if (badSide) error(`clip-side|${clipId}`, `片段 ${clipId}：${badSide}`);
      if (clip.chromaKey !== undefined) {
        const badKey = chromaKeyProblem(clip.chromaKey) ?? (isObject(clip.chromaKey) && clip.chromaKey.enabled === true ? chromaKeyConflict(doc, clip) : null);
        if (badKey) error(`clip-chroma|${clipId}`, `片段 ${clipId}：${badKey}`);
      }
      const previous = ordered[index - 1];
      const next = ordered[index + 1];
      if (previous && numberOr(previous.timelineStart, 0) + numberOr(previous.duration, 0) > start + EPSILON) {
        error(`overlap|${trackId}|${String(previous.id)}|${clipId}`, `軌道「${trackName}」的片段重疊：${String(previous.id)} / ${clipId}`);
      }
      const creative = isObject(clip.creative) ? clip.creative : undefined;
      if (creative?.transitionIn && (!previous || Math.abs(numberOr(previous.timelineStart, 0) + numberOr(previous.duration, 0) - start) > EPSILON)) {
        error(`transition-in|${clipId}`, `片段 ${clipId} 的入場轉場需要前方相鄰片段`);
      }
      if (creative?.transitionOut && (!next || Math.abs(start + duration - numberOr(next.timelineStart, 0)) > EPSILON)) {
        error(`transition-out|${clipId}`, `片段 ${clipId} 的離場轉場需要後方相鄰片段`);
      }
      // 轉場長度：至少一格、最多 2 秒、不超過片段（Editkin 0.15 validateClipForTrack）。
      for (const transition of [creative?.transitionIn, creative?.transitionOut]) {
        if (!transition) continue;
        const valid = isObject(transition) && typeof transition.presetId === "string" && transition.presetId.trim().length > 0
          && isFiniteNumber(transition.duration) && (!isFiniteNumber(fps) || transition.duration >= 1 / fps) && transition.duration <= Math.min(2, duration);
        if (!valid) error(`transition|${clipId}`, `片段 ${clipId} 的轉場不合法`);
      }
      const keyframeIds = new Set<string>();
      let previousTime = -1;
      for (const keyframe of asObjects(clip.keyframes)) {
        const id = typeof keyframe.id === "string" ? keyframe.id : "";
        const time = keyframe.time;
        if (!id.trim() || keyframeIds.has(id) || !isFiniteNumber(time) || time < 0 || time > duration + EPSILON || time <= previousTime) {
          error(`keyframe|${clipId}`, `片段 ${clipId} 的關鍵影格時間不合法、重複或未排序`);
          break;
        }
        keyframeIds.add(id);
        previousTime = time;
      }
    });
  });

  if (Array.isArray(doc.captions)) {
    const captionIds = new Set<string>();
    asObjects(doc.captions).forEach((caption, index) => {
      const id = typeof caption.id === "string" ? caption.id : `#${index}`;
      if (captionIds.has(id)) error(`caption-dup|${id}`, `重複字幕 id：${id}`);
      captionIds.add(id);
      if (typeof caption.text !== "string" || !caption.text.trim()) error(`caption-text|${id}`, "字幕不可空白");
      const translation = caption.translation;
      if (translation !== undefined && (!isObject(translation) || typeof translation.text !== "string" || !translation.text.trim() || typeof translation.language !== "string" || !translation.language.trim())) {
        error(`caption-translation|${id}`, "字幕的第二行翻譯不合法");
      }
      if (!isFiniteNumber(caption.start) || !isFiniteNumber(caption.duration) || caption.start < 0 || caption.duration <= 0) error(`caption-range|${id}`, "字幕的時間範圍不合法");
      const badOwn = captionOwnProblem(caption);
      if (badOwn) error(`caption-own|${id}`, badOwn);
    });
  }

  const graphicIds = new Set<string>();
  asObjects(doc.motionGraphics).forEach((graphic, index) => {
    const id = typeof graphic.id === "string" ? graphic.id : `#${index}`;
    if (graphicIds.has(id)) error(`graphic-dup|${id}`, `重複字卡 id：${id}`);
    graphicIds.add(id);
    const problem = graphicProblem(graphic);
    if (problem) error(`graphic|${id}`, `${problem}（${id}）`);
  });

  const style = doc.captionStyle;
  if (isObject(style)) {
    const positive = (key: string) => isFiniteNumber(style[key]) && (style[key] as number) > 0;
    const nonNegative = (key: string) => isFiniteNumber(style[key]) && (style[key] as number) >= 0;
    const text = (key: string) => typeof style[key] === "string" && (style[key] as string).trim().length > 0;
    const alignment = style.alignment;
    if (!text("presetId") || !text("fontFamily") || !positive("fontSize") || !nonNegative("outlineWidth") || !nonNegative("marginV")
      || !nonNegative("shadow") || !isFiniteNumber(style.letterSpacing) || !text("translationFontFamily") || !positive("translationFontSize")
      || !text("translationColor") || !(isFiniteNumber(alignment) && Number.isInteger(alignment) && alignment >= 1 && alignment <= 9)) {
      error("caption-style", "字幕樣式不合法");
    }
  }
  return issues;
}

/**
 * 電腦版 Editkin 會說「超過素材時長」而整份打不開的片段 id：放慢、定格後比剩下的素材還長的。
 * Editkin 不認得變速，只看「起點＋長度」有沒有超過素材。存出專案檔前要先講，不能讓使用者回到電腦才發現打不開。
 */
export function clipsEditkinRejects(doc: JsonObject): string[] {
  const durations = new Map(asObjects(doc.assets).map((asset) => [asset.id, asset.duration]));
  return asObjects(doc.tracks).flatMap((track) => asObjects(track.clips)).filter((clip) => {
    const total = durations.get(clip.assetId!);
    return timingOf(clip) !== null && isFiniteNumber(total) && numberOr(clip.sourceStart, 0) + numberOr(clip.duration, 0) > total + EPSILON;
  }).map((clip) => String(clip.id));
}

function numberOr(value: unknown, fallback: number): number {
  return isFiniteNumber(value) ? value : fallback;
}

/** 修改後新出現的錯誤（原檔就有的不算，避免因為我們不懂新版語意而整份不能改）。 */
export function newErrors(before: readonly Issue[], after: readonly Issue[]): Issue[] {
  const existing = new Set(before.filter((issue) => issue.level === "error").map((issue) => issue.key));
  return after.filter((issue) => issue.level === "error" && !existing.has(issue.key));
}

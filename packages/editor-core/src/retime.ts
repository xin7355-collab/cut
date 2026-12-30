import {
  alignTime, asObjects, curveProblem, followOf, isFiniteNumber, isFrozen, isObject, loopOf, motionOf, OWN_KEY, roundTime, sliceFollow, sliceMotion, sliceSteady, sliceTiming, sourceOffsetAt,
  SPEED_RANGE, steadyJson, steadyOf, timedDuration, timelineOffsetAt, timingJson, timingOf, withOwn, type ClipTiming, type JsonObject, type JsonValue, type SlowZoom,
} from "@cut/project-adapter";
import { EditError, type ClipSpeedInput } from "./commands";
import {
  clean, clipIdExists, endOf, EPSILON, hasUnknownTimedContainers, locate, MAIN_TRACK, mapIfChanged, num, requireAllowed, sortByStart, sortCaptions, startOf,
  withoutKeys, type Located,
} from "./support";

/** 變速、倒轉、定格、停留多久：Editkin 沒有這些指令，是掌鏡自己加的（資料存在 clip.cut.time，見 project-adapter 的 timing.ts）。 */

/** 定格與照片最長停幾秒：再長多半是手滑多打一個 0，而且輸出要等很久。 */
export const MAX_STILL_SECONDS = 60;

/** 換掉片段裡掌鏡自己的時間資料（變速、慢慢推近；null = 拿掉），其他的原封不動；都沒有了就連欄位一起拿掉（undefined）。 */
function ownFields(clip: JsonObject, patch: { time?: ClipTiming | null; motion?: SlowZoom | null }): { [OWN_KEY]: JsonValue | undefined } {
  const { time, motion } = patch;
  return { [OWN_KEY]: withOwn(clip, {
    ...(time !== undefined ? { time: time && timingJson(time) } : {}),
    ...(motion !== undefined ? { motion: motion && { ...motion } } : {}),
  })[OWN_KEY] };
}

/**
 * 只留片段的第 from～to 秒時，和時間有關的欄位要變成什麼（分割、修剪、自動剪空白共用）。
 * 原速的片段起點對齊整數格，和 Editkin 一樣；變速的片段起點是換算出來的素材時間，對齊的話切開的兩半會差一點點、畫面會跳。
 */
export function sliceFields(clip: JsonObject, from: number, to: number, fps: number): { sourceStart: number; duration: number; [OWN_KEY]?: JsonValue | undefined } {
  const total = num(clip.duration);
  const duration = alignTime(to - from, fps);
  const sourceStart = num(clip.sourceStart);
  const timing = timingOf(clip);
  const zoom = motionOf(clip);
  const motion = zoom ? { motion: sliceMotion(zoom, from / total, to / total) } : {};
  if (!timing) return { sourceStart: from > 0 ? alignTime(sourceStart + from, fps) : sourceStart, duration, ...(zoom ? ownFields(clip, motion) : {}) };
  const slice = sliceTiming(timing, total, from, to);
  return { sourceStart: roundTime(sourceStart + slice.offset), duration, ...ownFields(clip, { time: slice.timing, ...motion }) };
}

/** 切開的每一段，「跟著人」的路徑前後多留幾秒：之後把這一段拉長一點也還跟得到。防手震一格一筆，留少一點。 */
const FOLLOW_MARGIN = 5;
const STEADY_MARGIN = 1;

/**
 * 「跟著人」「防手震」的路徑只留這一段用得到的；沒有這兩種設定的原封不動。
 * 很長的影片整條路徑有一兩百 KB：每段都整條帶著，自動剪成一百多段後專案檔會多好幾 MB。
 */
function nearbyPaths(piece: JsonObject): JsonObject {
  const follow = followOf(piece);
  const steady = steadyOf(piece);
  if (!follow && !steady) return piece;
  const start = num(piece.sourceStart);
  const end = start + (timingOf(piece)?.source ?? num(piece.duration));
  return withOwn(piece, {
    ...(follow ? { follow: { path: sliceFollow(follow, start - FOLLOW_MARGIN, end + FOLLOW_MARGIN).map((point) => [...point]) } } : {}),
    ...(steady ? { steady: { ...steadyJson(sliceSteady(steady, start - STEADY_MARGIN, end + STEADY_MARGIN)) } } : {}),
  });
}

/** 切成好幾段時，其中一段的欄位。 */
export function pieceFields(clip: JsonObject, from: number, to: number, fps: number): ReturnType<typeof sliceFields> {
  const fields = sliceFields(clip, from, to, fps);
  return { ...fields, [OWN_KEY]: nearbyPaths({ ...clip, ...(fields as JsonObject) })[OWN_KEY] };
}

/**
 * 把一個片段換成一段或幾段、長度可能不同，後面的東西跟著走（變速、定格、改停留時間、拉頭尾共用）。
 * inside：片段裡原本的第幾秒 → 新的第幾秒。
 * - 主畫面軌：字幕、字卡、導演註記、其他沒鎖的軌道都跟著畫面走。片段裡面的時間點照 inside 換算（講到那句話時字幕還是那句），
 *   片段之後的整批平移。字幕頭尾都換算（畫面變快字幕就跟著變短）；其他東西只移起點、長度不變。
 * - 其他軌道（音樂、疊加畫面）的片段：位置是對著主畫面擺的，不能因為它變短就全部往前補；只在變長、壓到同一軌後面的片段時往後推。
 * cutting：有一部分被剪掉了，只在那裡的字幕跟著拿掉（和自動剪空白一樣）；不是剪掉的話，再短也留一格。
 */
export function replaceAndRipple(doc: JsonObject, at: Located, parts: readonly JsonObject[], inside: (local: number) => number, cutting = false): JsonObject {
  const { trackIndex, track, clip, fps } = at;
  const start = num(clip.timelineStart);
  const oldEnd = start + num(clip.duration);
  const newEnd = endOf(parts.at(-1)!);
  const sourceTracks = asObjects(doc.tracks);

  if (track.id !== MAIN_TRACK) {
    const others = asObjects(track.clips).filter((item) => item !== clip);
    const tracks = [...sourceTracks];
    tracks[trackIndex] = { ...track, clips: pushApart(sortByStart([...others, ...parts]), (item) => item, fps) };
    return { ...doc, tracks };
  }

  if (hasUnknownTimedContainers(doc)) {
    throw new EditError("這份新版專案有手機不認識的時間元素（例如第二條字幕軌），改片段長度可能讓它們錯位。請在電腦上做。", "UNKNOWN_TIMED_CONTENT");
  }
  const tolerance = 0.5 / fps;
  const mapTime = (time: number): number => {
    if (time <= start + EPSILON) return time;
    if (time >= oldEnd - tolerance) return time + newEnd - oldEnd;
    return start + inside(time - start);
  };
  /**
   * 字幕、字卡、註記存換算出來的實際時間，不對齊整數格（Editkin 的字幕本來就可以不對齊）：
   * 對齊的話，試了 3 倍再改回原速，字幕會差一格，多試幾次越差越多。
   */
  const mapExact = (time: number): number => {
    const mapped = mapTime(time);
    return mapped === time ? time : snapTime(mapped, fps);
  };
  const shiftClip = (item: JsonObject): JsonObject => {
    if (!isFiniteNumber(item.timelineStart)) return item;
    const mapped = mapTime(item.timelineStart);
    return mapped === item.timelineStart ? item : { ...item, timelineStart: alignTime(mapped, fps) };
  };
  const tracks = sourceTracks.map((item, index) => {
    const original = asObjects(item.clips);
    if (index === trackIndex) return { ...item, clips: sortByStart([...original.filter((candidate) => candidate !== clip).map(shiftClip), ...parts]) };
    // 鎖定的軌道不動（和波紋刪除一樣）：使用者鎖起來就是不想被改到。
    if (item.locked === true || item.kind === "caption") return item;
    const clips = pushApart(sortByStart(original), shiftClip, fps);
    return clips.every((candidate, position) => candidate === original[position]) ? item : { ...item, clips };
  });

  const next: JsonObject = { ...doc, tracks };
  if (Array.isArray(doc.captions)) {
    const original = asObjects(doc.captions);
    // 剛好從這段開頭開始、在這段結尾結束的字幕，講的是這一段：片段頭尾拉長時，字幕不能跟著蓋到多出來的地方。
    const mapFrom = (time: number) => (Math.abs(time - start) < EPSILON ? snapTime(start + inside(0), fps) : mapExact(time));
    const mapTo = (time: number) => (Math.abs(time - oldEnd) < EPSILON ? snapTime(start + inside(oldEnd - start), fps) : mapExact(time));
    const gone = new Set<JsonObject>();
    const captions = mapIfChanged(original, (caption) => {
      const from = num(caption.start);
      const to = from + num(caption.duration);
      // 完全在前面的字幕一個位元都不動。
      if (to <= start + EPSILON) return caption;
      const mappedStart = mapFrom(from);
      const length = roundTime(mapTo(to) - mappedStart);
      if (cutting && length < 1 / fps - EPSILON) gone.add(caption);
      return { ...caption, start: mappedStart, duration: Math.max(1 / fps, length) };
    });
    if (captions !== original) next.captions = sortCaptions(captions.filter((_, index) => !gone.has(original[index]!)));
  }
  if (Array.isArray(doc.motionGraphics)) next.motionGraphics = mapIfChanged(asObjects(doc.motionGraphics), (graphic) => moveKey(graphic, "timelineStart", mapExact));
  if (isObject(doc.director) && Array.isArray(doc.director.markers)) {
    next.director = { ...doc.director, markers: mapIfChanged(asObjects(doc.director.markers), (marker) => moveKey(marker, "time", mapExact)) };
  }
  return next;
}

function moveKey(item: JsonObject, key: string, mapTime: (time: number) => number): JsonObject {
  const time = item[key];
  if (!isFiniteNumber(time)) return item;
  const mapped = mapTime(time);
  return mapped === time ? item : { ...item, [key]: mapped };
}

/** 依序移動同一軌的片段，移完會重疊的往後推到剛好接著。原本就重疊的（檔案本來就有問題）不管，只處理這次造成的。 */
function pushApart(ordered: readonly JsonObject[], move: (clip: JsonObject) => JsonObject, fps: number): JsonObject[] {
  let previousEnd = -Infinity;
  return ordered.map((clip) => {
    const moved = move(clip);
    const start = startOf(moved);
    const pushed = start < previousEnd - EPSILON ? { ...moved, timelineStart: alignTime(previousEnd, fps) } : moved;
    previousEnd = Math.max(previousEnd, endOf(pushed));
    return pushed;
  });
}

/** 剛好在整數格上（浮點誤差以內）就用整數格的值，不在的照原樣：不硬對齊，來回改才不會越差越多。 */
export function snapTime(time: number, fps: number): number {
  const aligned = alignTime(time, fps);
  return Math.abs(aligned - time) < EPSILON ? aligned : roundTime(time);
}

export function assetOf(doc: JsonObject, clip: JsonObject): JsonObject | undefined {
  return asObjects(doc.assets).find((asset) => asset.id === clip.assetId);
}

/** 恢復原速後的長度：對齊整數格；無條件進位會超過素材時少一格（Editkin 會說超過素材時長）。 */
function plainDuration(source: number, sourceStart: number, asset: JsonObject | undefined, fps: number): number {
  const aligned = alignTime(source, fps);
  const available = isFiniteNumber(asset?.duration) ? asset.duration - sourceStart : Infinity;
  const frames = aligned <= available + EPSILON ? Math.round(aligned * fps) : Math.floor(available * fps + 1e-6);
  return Math.max(1, frames) / fps;
}

/**
 * 變速：固定倍數、曲線、倒轉、聲音怎麼處理；null 或「1 倍、不倒轉」= 恢復原速。
 * 用到的素材範圍不變，時間軸上的長度跟著變，後面的東西照 replaceAndRipple 移動。
 */
export function setClipSpeed(doc: JsonObject, clipId: string, speed: ClipSpeedInput | null): JsonObject {
  const at = locate(doc, clipId);
  const { clip, fps, analysis } = at;
  requireAllowed(analysis, analysis.canRetime);
  const asset = assetOf(doc, clip);
  if (asset?.kind !== "video" && asset?.kind !== "audio") throw new EditError("照片是靜止的，沒有速度可以調：要停久一點請改「停留」秒數。", "BLOCKED", "still");
  const current = timingOf(clip);
  if (current && isFrozen(current)) throw new EditError("定格是靜止的畫面，沒有速度可以調：請改「停留」秒數。", "BLOCKED", "still");
  if (loopOf(clip) !== null) throw new EditError("這首音樂會自動接到片尾，不能變速：先改成「播完就停」。", "BLOCKED", "loop");
  if (speed?.reverse && (asset.kind === "audio" || at.track.kind === "audio")) throw new EditError("只有聲音的片段不能倒轉。", "BLOCKED", "audio-reverse");

  const rate = speed?.rate ?? 1;
  if (!isFiniteNumber(rate) || rate < SPEED_RANGE.min || rate > SPEED_RANGE.max) {
    throw new EditError(`速度要在 ${SPEED_RANGE.min}～${SPEED_RANGE.max} 倍之間`, "OUT_OF_RANGE");
  }
  const badCurve = speed?.curve ? curveProblem(speed.curve) : null;
  if (badCurve) throw new EditError(badCurve, "OUT_OF_RANGE");

  const duration = num(clip.duration);
  const next: ClipTiming = {
    source: current ? current.source : duration,
    rate,
    curve: speed?.curve ? speed.curve.map(([position, value]) => [position, value]) : null,
    reverse: speed?.reverse === true,
    sound: speed?.sound ?? "keep",
  };
  const plain = !next.curve && next.rate === 1 && !next.reverse;
  const nextDuration = plain ? plainDuration(next.source, num(clip.sourceStart), asset, fps) : timedDuration(next, fps);
  const updated = clean({ ...clip, duration: nextDuration, ...ownFields(clip, { time: plain ? null : next }) });

  // 同一個方向：照素材內容對應（字幕跟著那句話走）。改成倒著播時內容前後顛倒，字幕照比例縮放就好，順序不變。
  const sameDirection = (current?.reverse ?? false) === next.reverse;
  const inside = (local: number) => sameDirection
    ? timelineOffsetAt(plain ? null : next, nextDuration, sourceOffsetAt(current, duration, local))
    : (local / duration) * nextDuration;
  return replaceAndRipple(doc, at, [updated], (local) => Math.min(nextDuration, inside(local)));
}

/** 定格：把片段在 at 那一格停住 seconds 秒（插在播放頭，後面往後移）。播放頭在片段頭尾時接在前面或後面，不用切開。 */
export function freezeFrame(doc: JsonObject, clipId: string, at: number, seconds: number, freezeId: string, rightId: string): JsonObject {
  const located = locate(doc, clipId);
  const { clip, fps, analysis, track } = located;
  requireAllowed(analysis, analysis.canRetime);
  const asset = assetOf(doc, clip);
  const timing = timingOf(clip);
  if (track.kind !== "video" || asset?.kind !== "video" || isFrozen(timing)) {
    throw new EditError("只有影片片段可以定格；照片和已經定格的畫面，直接改「停留」秒數就好。", "BLOCKED", "still");
  }
  const hold = checkedStill(seconds, fps);
  const start = num(clip.timelineStart);
  const duration = num(clip.duration);
  const split = alignTime(at - start, fps);
  if (!Number.isFinite(split) || split < 0 || split > duration + EPSILON) throw new EditError("播放頭要在這個片段裡（移到想停住的那一格）。", "OUT_OF_RANGE");
  for (const id of [freezeId, rightId]) if (!id.trim() || clipIdExists(doc, id)) throw new EditError("新片段 id 重複或已經存在");
  if (freezeId === rightId) throw new EditError("新片段 id 重複或已經存在");

  // 播放頭停在結尾時畫面上看到的是最後一格。
  const shown = Math.min(split, alignTime(duration - 1 / fps, fps));
  const frozen: ClipTiming = { source: 0, rate: 1, curve: null, reverse: false, sound: "keep" };
  const creative = isObject(clip.creative) ? clip.creative : undefined;
  const atEdge = split < EPSILON || split > duration - EPSILON;
  // 慢慢推近的片段：停住的那段維持那一刻的大小，不會突然縮回去。
  const zoom = sliceMotion(motionOf(clip), split / duration, split / duration);
  const pieces: Array<{ id: string; fields: Record<string, JsonValue | undefined> }> = [];
  if (split >= EPSILON) pieces.push({ id: clipId, fields: atEdge ? {} : pieceFields(clip, 0, split, fps) });
  const held = { sourceStart: roundTime(num(clip.sourceStart) + sourceOffsetAt(timing, duration, shown, 1 / fps)), duration: hold };
  pieces.push({ id: freezeId, fields: { ...held, [OWN_KEY]: nearbyPaths(clean({ ...clip, ...held, ...ownFields(clip, { time: frozen, motion: zoom }) }))[OWN_KEY] } });
  if (split <= duration - EPSILON) pieces.push({ id: atEdge ? clipId : rightId, fields: atEdge ? {} : pieceFields(clip, split, duration, fps) });

  let cursor = start;
  const parts = pieces.map(({ id, fields }, index) => {
    // 轉場留在最外面兩頭：第一段留入場、最後一段留離場，中間是同一支影片接著播，不需要轉場。
    const drop = [...(index > 0 ? ["transitionIn"] : []), ...(index < pieces.length - 1 ? ["transitionOut"] : [])];
    const part = clean({ ...clip, id, timelineStart: cursor, ...fields, creative: creative ? withoutKeys(creative, drop) : undefined });
    cursor = alignTime(cursor + num(part.duration), fps);
    return part;
  });
  return replaceAndRipple(doc, located, parts, (local) => (local < split - EPSILON ? local : local + hold));
}

function checkedStill(seconds: number, fps: number): number {
  const aligned = alignTime(seconds, fps);
  if (!Number.isFinite(aligned) || aligned < 1 / fps - EPSILON || aligned > MAX_STILL_SECONDS + EPSILON) {
    throw new EditError(`停留時間要在 1 格到 ${MAX_STILL_SECONDS} 秒之間`, "OUT_OF_RANGE");
  }
  return aligned;
}

/**
 * 照片或定格停留幾秒，後面往後（或往前）移。
 * 照片素材在 Editkin 裡有「長度」（匯入時給 5 秒），片段比它長就整份打不開：照片本來就能停多久都行，素材的長度跟著加長。
 */
export function setStillDuration(doc: JsonObject, clipId: string, seconds: number): JsonObject {
  const at = locate(doc, clipId);
  const { clip, fps, analysis } = at;
  requireAllowed(analysis, analysis.canRetime);
  const asset = assetOf(doc, clip);
  const photo = asset?.kind === "image";
  if (!photo && !isFrozen(timingOf(clip))) throw new EditError("只有照片和定格可以直接改停留秒數；影片請用修剪或變速。", "BLOCKED", "not-still");
  const duration = num(clip.duration);
  const nextDuration = checkedStill(seconds, fps);
  const needed = num(clip.sourceStart) + nextDuration;
  const grown = photo && isFiniteNumber(asset.duration) && needed > asset.duration
    ? { ...doc, assets: (doc.assets as JsonValue[]).map((item) => (item === asset ? { ...asset, duration: needed } : item)) }
    : doc;
  return replaceAndRipple(grown, at, [{ ...clip, duration: nextDuration }], (local) => (local / duration) * nextDuration);
}

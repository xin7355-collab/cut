import { alignTime, asObjects, isFiniteNumber, timingOf, withOwn, type JsonObject } from "@cut/project-adapter";
import { EditError, type EditCommand } from "./commands";
import { EPSILON, locate, num, replaceTrackClips, requireAllowed } from "./support";

const isMovie = (asset: JsonObject | undefined) => asset?.kind === "video" && typeof asset.compositionId !== "string";
const isPhoto = (asset: JsonObject | undefined) => asset?.kind === "image" && typeof asset.compositionId !== "string";

/**
 * 換掉一段的畫面（聲音跟著換）：位置、長度、濾鏡、轉場、速度都不變，只有「哪個檔案、從第幾秒開始」變。
 * 和 Editkin 快照的規則一樣：起點要在整數格上（變速的例外）、新的影片不夠長就拒絕，不會偷偷縮短。照片可以換照片（Editkin 只收影片）；
 * 影片換照片不行：變速、音量對照片沒有意義，照片換影片則不知道要從哪裡開始播、多長。
 */
export function replaceClipSource(doc: JsonObject, command: Extract<EditCommand, { type: "replace_clip_source" }>): JsonObject {
  const { trackIndex, track, clip, fps, analysis } = locate(doc, command.clipId);
  requireAllowed(analysis, analysis.canRetime);
  if (clip.assetId !== command.expectedAssetId) throw new EditError("這一段的素材已經換過了：重新選一次再換。", "STALE");
  if (clip.assetId === command.assetId) throw new EditError("已經是這個素材了。", "NO_CHANGE");
  if (track.kind !== "video") throw new EditError("只有畫面可以換，聲音請刪掉重新加。", "BLOCKED", "track-kind");
  const assets = asObjects(doc.assets);
  const [before, after] = [command.expectedAssetId, command.assetId].map((id) => assets.find((asset) => asset.id === id));
  if (!after) throw new EditError(`找不到素材：${command.assetId}`, "NOT_FOUND");
  if (!(isMovie(before) && isMovie(after)) && !(isPhoto(before) && isPhoto(after))) throw new EditError("影片只能換成影片、照片只能換成照片。", "BLOCKED", "kind");

  const { sourceStart } = command;
  const timing = timingOf(clip);
  // 變速的片段，起點是換算出來的素材時間，本來就不在整數格上（見 sliceFields）。
  const offGrid = !timing && Math.abs(alignTime(sourceStart, fps) - sourceStart) > EPSILON;
  if (!isFiniteNumber(sourceStart) || sourceStart < 0 || offGrid) throw new EditError("新素材的起點不合法", "OUT_OF_RANGE");
  const needed = sourceStart + (timing?.source ?? num(clip.duration));
  const tooShort = isFiniteNumber(after.duration) && needed > after.duration + EPSILON;
  if (tooShort && !isPhoto(after)) throw new EditError("新的影片從這裡開始不夠長：換個起點，或先把這一段縮短。", "OUT_OF_RANGE", "source");
  // 照片本來就能停多久都行，Editkin 卻把它記成有長度的素材：不夠就跟著加長。
  const grown = tooShort ? { ...doc, assets: assets.map((asset) => (asset === after ? { ...after, duration: needed } : asset)) } : doc;
  // 防手震、跟著人的路徑記的是原本那支影片裡的東西在哪裡，套在別的影片上只會亂晃。
  const updated = withOwn({ ...clip, assetId: command.assetId, sourceStart }, { steady: null, follow: null });
  return replaceTrackClips(grown, trackIndex, asObjects(track.clips).map((item) => (item === clip ? updated : item)));
}

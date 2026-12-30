import type { EditCommand } from "@cut/editor-core";
import type { ClipView, FollowPath } from "@cut/project-adapter";
import { followPlan, type Sighting } from "./follow";
import { fillScale, hasRoom, type Size } from "./placement";

/** 「畫面跟著人」要存什麼。純計算，Node 可測。 */

/** 跟著人的時候畫面要多大：至少填滿；本來就放得更大的不縮回去。 */
function followScale(clip: ClipView, source: Size, project: Size): number {
  return Math.max(clip.transform.scale, fillScale(source, project, clip.transform.rotation) ?? 0);
}

/** 填滿之後有沒有被裁掉的部分：沒有的話（影片和畫面的比例一樣）不用跟。 */
export function worthFollowing(clip: ClipView, source: Size, project: Size): boolean {
  return hasRoom({ scale: followScale(clip, source, project), rotation: clip.transform.rotation }, source, project);
}

/** 這一段跟著人要做的修改；整段都沒看到人（貓狗）是 null。rank：跟第幾顯眼的人。 */
export function followCommands(clip: ClipView, source: Size, project: Size, sightings: readonly Sighting[], rank = 0): EditCommand[] | null {
  const plan = followPlan(sightings, source.width / source.height, rank);
  if (!plan) return null;
  const { x, y, scale } = clip.transform;
  // 位置交給 AI：原本自己移過的歸零，不然人會偏一邊。
  const place = { x: 0, y: 0, scale: followScale(clip, source, project) };
  return [
    ...(x !== 0 || y !== 0 || Math.abs(scale - place.scale) > 1e-9 ? [{ type: "update_clip_transform" as const, clipId: clip.id, patch: place }] : []),
    ...(samePath(clip.follow, plan.path) ? [] : [{ type: "set_clip_own" as const, clipId: clip.id, patch: { follow: { path: plan.path } } }]),
  ];
}

/** 片段拉長過：有一部分在看過的範圍外面，那裡畫面會停在最後看到人的地方。 */
export function followFallsShort({ follow, sourceStart, sourceDuration }: Pick<ClipView, "follow" | "sourceStart" | "sourceDuration">): boolean {
  if (!follow) return false;
  // 人站著不動時，路徑只記到最後一次移動：差一秒以內不算。
  const slack = 1;
  return follow[0]![0] > sourceStart + slack || follow.at(-1)![0] < sourceStart + sourceDuration - slack;
}

const samePath = (a: FollowPath | null, b: FollowPath) => a !== null && JSON.stringify(a) === JSON.stringify(b);

/** 「換一個人跟」：現在跟的是第幾個人，換成下一個。這一段只看到一個人是 null。 */
export function nextPerson(clip: ClipView, source: Size, sightings: readonly Sighting[]): number | null {
  const ratio = source.width / source.height;
  const people = followPlan(sightings, ratio)?.people ?? 0;
  if (people < 2) return null;
  const current = Array.from({ length: people }, (_, rank) => rank).findIndex((rank) => samePath(clip.follow, followPlan(sightings, ratio, rank)!.path));
  return (current + 1) % people;
}

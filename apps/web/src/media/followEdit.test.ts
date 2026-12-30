import { describe, expect, it } from "vitest";
import type { EditCommand } from "@cut/editor-core";
import type { JsonObject } from "@cut/project-adapter";
import type { Sighting } from "./follow";
import { followCommands, followFallsShort, nextPerson, worthFollowing } from "./followEdit";
import type { Detection } from "./people";
import { edit, movie, viewOf } from "./testing";

/** 1920×1080 的影片放進 1080×1920 的直式專案。 */
const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };
const project = () => ({ ...movie([4], WIDE), ...TALL });
const clipOf = (doc: JsonObject) => viewOf(doc).tracks[0]!.clips[0]!;
const person = (x: number, width = 0.2): Detection => ({ kind: "person", score: 0.9, left: x - width / 2, right: x + width / 2, top: 0.2, bottom: 0.9 });
const seen = (...found: Detection[]): Sighting[] => [0, 1, 2, 3].map((time) => ({ time, found }));
const place = (x: number, y: number, scale: number): EditCommand => ({ type: "update_clip_transform", clipId: "clip-1", patch: { x, y, scale } });
const follow = (doc: JsonObject, sightings: Sighting[], rank = 0) => edit(doc, ...followCommands(clipOf(doc), WIDE, TALL, sightings, rank)!);

describe("畫面跟著人：要存什麼", () => {
  it("放大到填滿、對準人；再按一次沒有東西要改", () => {
    const doc = follow(project(), seen(person(0.7)));
    const { transform, follow: path } = clipOf(doc);
    expect([transform.x, transform.y, transform.scale]).toEqual([0, 0, 3.1605]);
    expect(path).toEqual([[0, 0.7, expect.closeTo(0.4667, 3)]]);
    expect(followCommands(clipOf(doc), WIDE, TALL, seen(person(0.7)))).toEqual([]);
  });

  it("本來就放得更大的維持大小；自己移過的位置歸零", () => {
    const { transform } = clipOf(follow(edit(project(), place(120, -40, 4)), seen(person(0.3))));
    expect([transform.x, transform.y, transform.scale]).toEqual([0, 0, 4]);
  });

  it("沒看到人就不改", () => {
    expect(followCommands(clipOf(project()), WIDE, TALL, seen())).toBeNull();
  });

  it("比例和畫面一樣：沒有裁掉的部分，不用跟；自己放大過的就有", () => {
    const same = movie([4]);
    expect([worthFollowing(clipOf(project()), WIDE, TALL), worthFollowing(clipOf(same), TALL, TALL), worthFollowing(clipOf(edit(same, place(0, 0, 1.5))), TALL, TALL)]).toEqual([true, false, true]);
  });

  it("片段拉長超出看過的範圍：認得出來；人站著不動、差不到一秒的不算", () => {
    // 第 0～3 秒看到人一路往右走，片段用到素材的第 0～4 秒。
    const walking = [0, 1, 2, 3].map((time) => ({ time, found: [person(0.3 + time * 0.15)] }));
    const clip = clipOf(follow(project(), walking));
    const [first, last] = [clip.follow![0]![0], clip.follow!.at(-1)![0]];
    const uses = (from: number, to: number) => followFallsShort({ follow: clip.follow, sourceStart: from, sourceDuration: to - from });
    expect([uses(first, last), uses(first - 0.9, last + 0.9)]).toEqual([false, false]);
    expect([uses(first - 1.1, last), uses(first, last + 1.1)]).toEqual([true, true]);
    expect(followFallsShort({ follow: null, sourceStart: 0, sourceDuration: 60 })).toBe(false);
  });

  it("換一個人跟：輪流換，只有一個人就不能換", () => {
    const both = seen(person(0.4, 0.3), person(0.85, 0.2));
    const doc = follow(project(), both);
    expect(nextPerson(clipOf(doc), WIDE, both)).toBe(1);
    const other = follow(doc, both, 1);
    expect(clipOf(other).follow![0]![1]).toBeCloseTo(0.85, 2);
    expect(nextPerson(clipOf(other), WIDE, both)).toBe(0);
    expect(nextPerson(clipOf(doc), WIDE, seen(person(0.4)))).toBeNull();
  });
});

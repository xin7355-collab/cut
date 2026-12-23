import { describe, expect, it } from "vitest";
import { asObjects, type JsonObject } from "@cut/project-adapter";
import { mainVideoTrack } from "./plan";
import { planSlowZoom, slowZoom, ZOOM_AMOUNTS, zoomMoveOf } from "./slowZoom";
import { edit, movie, viewOf } from "./testing";

const motions = (doc: JsonObject) => mainVideoTrack(viewOf(doc))!.clips.map((clip) => zoomMoveOf(clip.motion).move);
const apply = (doc: JsonObject, ...args: [Parameters<typeof planSlowZoom>[1], Parameters<typeof planSlowZoom>[2], number?]) =>
  edit(doc, ...planSlowZoom(viewOf(doc), args[0], args[1], args[2] ?? 1.15).commands);

describe("慢慢推近、拉遠", () => {
  it("推近是 1 → 幅度、拉遠是幅度 → 1；讀回來分得出來", () => {
    for (const { value } of ZOOM_AMOUNTS) {
      expect(zoomMoveOf(slowZoom("in", value))).toEqual({ move: "in", amount: value });
      expect(zoomMoveOf(slowZoom("out", value))).toEqual({ move: "out", amount: value });
    }
    expect(zoomMoveOf(null).move).toBe("none");
    expect(zoomMoveOf({ from: 1.1, to: 1.2 })).toEqual({ move: "custom", amount: 1.2 });
  });

  it("只有照片：照順序推近、拉遠輪流，影片不動；每一段；全部拿掉", () => {
    // 照片、影片、照片、照片。
    const doc = movie([-3, 4, -3, -3]);
    expect(motions(apply(doc, "photos", "turns"))).toEqual(["in", "none", "out", "in"]);
    expect(motions(apply(doc, "all", "out"))).toEqual(["out", "out", "out", "out"]);
    expect(motions(apply(apply(doc, "all", "in"), "all", "none"))).toEqual(["none", "none", "none", "none"]);
  });

  it("已經是這樣的不重複送；鎖住、有電腦版動畫的跳過並算出幾段", () => {
    const doc = movie([-3, -3]);
    expect(planSlowZoom(viewOf(apply(doc, "photos", "in")), "photos", "in", 1.15)).toEqual({ commands: [], skipped: 0 });
    const animated: JsonObject = {
      ...doc,
      tracks: asObjects(doc.tracks).map((track) => ({
        ...track, clips: asObjects(track.clips).map((clip) => (clip.id === "clip-1" ? { ...clip, keyframes: [{ id: "k", time: 0 }] } : clip)),
      })),
    };
    const plan = planSlowZoom(viewOf(animated), "photos", "turns", 1.3);
    expect(plan.skipped).toBe(1);
    expect(plan.commands).toEqual([{ type: "set_clip_own", clipId: "clip-2", patch: { motion: { from: 1, to: 1.3 } } }]);
  });
});

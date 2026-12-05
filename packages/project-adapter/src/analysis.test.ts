import { describe, expect, it } from "vitest";
import { parseEditkinText } from "./format";
import { analyzeClip, buildReferenceIndex, classifyReference } from "./analysis";
import { fixtureText } from "./testing";
import type { JsonObject } from "./json";

function doc(name: string): JsonObject {
  const result = parseEditkinText(fixtureText(name));
  if (!result.ok) throw new Error(result.message);
  return result.doc;
}

describe("analyzeClip", () => {
  it("一般片段全部可操作", () => {
    const analysis = analyzeClip(doc("penghu-trip.editkin.json"), 0, 0);
    expect(analysis).toMatchObject({ clipId: "clip-beach", canRetime: true, canDelete: true, canMove: true, blockers: [] });
  });

  it("關鍵影格擋分割，不擋刪除與移動", () => {
    const analysis = analyzeClip(doc("advanced.editkin.json"), 0, 1);
    expect(analysis.clipId).toBe("clip-animated");
    expect(analysis.canRetime).toBe(false);
    expect(analysis.canDelete).toBe(true);
    expect(analysis.blockers.map((blocker) => blocker.code)).toEqual(["keyframes"]);
  });

  it("鎖定軌道全部唯讀", () => {
    const analysis = analyzeClip(doc("advanced.editkin.json"), 2, 0);
    expect(analysis).toMatchObject({ canRetime: false, canDelete: false, canMove: false });
  });

  it("被圖層父子關係參照：可刪（刪除時會清掉參照），可切", () => {
    const analysis = analyzeClip(doc("advanced.editkin.json"), 0, 0);
    expect(analysis.clipId).toBe("clip-plain");
    expect(analysis).toMatchObject({ canRetime: true, canDelete: true });
  });

  it("新版欄位（變速）擋分割；被未知元素參照擋刪除", () => {
    const newer = doc("newer-schema.editkin.json");
    const speed = analyzeClip(newer, 0, 1);
    expect(speed.canRetime).toBe(false);
    expect(speed.canDelete).toBe(true);
    expect(speed.blockers[0]?.message).toContain("speed");
    const cutout = analyzeClip(newer, 0, 2);
    expect(cutout.canDelete).toBe(false);
    expect(cutout.canRetime).toBe(false);
    expect(cutout.blockers.map((blocker) => blocker.code)).toEqual(["external-reference"]);
    expect(cutout.blockers[0]?.message).toContain("cutouts[0].clipId");
  });
});

describe("references", () => {
  it("自己的 id 不算參照，已知的參照位置有分類", () => {
    const index = buildReferenceIndex(doc("advanced.editkin.json"));
    const paths = index.references.get("clip-plain") ?? [];
    expect(paths).toEqual([["tracks", 1, "clips", 0, "layer", "parentClipId"]]);
    expect(classifyReference(paths[0]!)).toBe("layer");
    expect(classifyReference(["motionTracks", 0, "clipId"])).toBe("motion");
    expect(classifyReference(["templateApplication", "applied", "clips", 0, "clipId"])).toBe("template");
    expect(classifyReference(["cutouts", 0, "clipId"])).toBe("external");
  });
});

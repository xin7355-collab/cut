import { describe, expect, it } from "vitest";
import { parseEditkinText } from "./format";
import { newErrors, validateEditable } from "./validate";
import { fixtureText } from "./testing";
import type { JsonObject } from "./json";

function doc(name: string): JsonObject {
  const result = parseEditkinText(fixtureText(name));
  if (!result.ok) throw new Error(result.message);
  return result.doc;
}

describe("validateEditable", () => {
  it.each(["penghu-trip.editkin.json", "vertical-23976.editkin.json", "advanced.editkin.json", "newer-schema.editkin.json"])("%s 原檔沒有錯誤", (name) => {
    expect(validateEditable(doc(name)).filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("抓出重疊、超出素材、音量、空白字幕、斷掉的轉場", () => {
    const project = structuredClone(doc("penghu-trip.editkin.json")) as any;
    project.tracks[0].clips[1].timelineStart = 4; // 與第一段重疊
    project.tracks[0].clips[0].sourceStart = 10; // 10 + 5 > 12 秒素材
    project.tracks[1].clips[0].volume = 2.5;
    project.captions[0].text = "   ";
    project.tracks[0].clips[2].timelineStart = 12; // 離開前一段，入場轉場失去相鄰片段
    const keys = validateEditable(project).map((issue) => issue.key);
    expect(keys).toEqual(expect.arrayContaining([
      "overlap|video-main|clip-beach|clip-boat",
      "clip-bounds|clip-beach",
      "clip-volume|clip-music",
      "caption-text|caption-1",
      "transition-in|clip-sunset",
    ]));
  });

  it("newErrors 只回報新出現的錯誤", () => {
    const before = [{ key: "a", level: "error" as const, message: "a" }];
    const after = [...before, { key: "b", level: "error" as const, message: "b" }, { key: "c", level: "warning" as const, message: "c" }];
    expect(newErrors(before, after).map((issue) => issue.key)).toEqual(["b"]);
  });
});

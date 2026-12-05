import { describe, expect, it } from "vitest";
import { parseEditkinText, type ParsedEditkin } from "./format";
import { buildInventory, jsonShapeReport, shapeReport } from "./inventory";
import { fixtureText } from "./testing";

function parsed(name: string): ParsedEditkin {
  const result = parseEditkinText(fixtureText(name));
  if (!result.ok) throw new Error(result.message);
  return result;
}

describe("buildInventory", () => {
  it("0.15 格式的樣本沒有新版欄位", () => {
    const inventory = buildInventory(parsed("penghu-trip.editkin.json").doc);
    expect(inventory.unknownTotal).toBe(0);
    expect(inventory.counts).toMatchObject({ clips: 4, captions: 4, assets: { video: 3, audio: 1 }, tracks: { video: 1, audio: 1, caption: 1 } });
  });

  it("找出新版欄位與它們的下一層欄位名稱", () => {
    const inventory = buildInventory(parsed("newer-schema.editkin.json").doc);
    const project = inventory.entities.find((entity) => entity.entity === "project")!;
    expect(project.unknown.map((stat) => stat.key)).toEqual(["captionTracks", "cutouts"]);
    expect(project.unknown[0]!.childKeys).toMatchObject({ id: 1, cues: 1, language: 1 });
    const clip = inventory.entities.find((entity) => entity.entity === "clip")!;
    expect(clip.unknown).toEqual([{ key: "speed", count: 1, types: { number: 1 } }]);
    const asset = inventory.entities.find((entity) => entity.entity === "asset")!;
    expect(asset.unknown.map((stat) => stat.key)).toEqual(["fingerprint"]);
  });
});

describe("shapeReport", () => {
  it("不含字幕文字、素材檔名、路徑", () => {
    const report = shapeReport(parsed("penghu-trip.editkin.json"));
    for (const secret of ["第一天抵達澎湖", "IMG_0001", "D:\\", "Editkin\\Projects", "summer.mp3", "澎湖旅遊紀錄"]) {
      expect(report).not.toContain(secret);
    }
    expect(report).toContain("schemaVersion=8");
    expect(report).toContain("片段=4");
  });

  it("新版欄位寫進報告，供調整轉接層", () => {
    const report = shapeReport(parsed("newer-schema.editkin.json"));
    expect(report).toContain("captionTracks:array×1");
    expect(report).toContain("speed:number×1");
    expect(report).not.toContain("Hello");
    expect(report).not.toContain("新版字幕一");
  });
});

describe("jsonShapeReport", () => {
  it("只列路徑與型別，不含任何值", () => {
    const report = jsonShapeReport({ name: "秘密專案", items: [{ path: "C:\\Users\\王小明\\a.mp4", n: 1 }, { path: "x", n: 2 }], flag: true });
    expect(report).toContain("$.items[].path string×2");
    expect(report).toContain("$.items[].n number×2");
    expect(report).not.toContain("秘密");
    expect(report).not.toContain("王小明");
  });
});

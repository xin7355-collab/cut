import { describe, expect, it } from "vitest";
import { createPhoneProject, defaultPhoneProjectName, phoneCanvas, PHONE_PROJECT_FPS, usableFrames, type PhoneMediaInfo } from "./create";
import { parseEditkinText } from "./format";
import { validateEditable } from "./validate";
import { buildView } from "./view";
import { buildInventory } from "./inventory";

function fixedIds() {
  let next = 0;
  return () => `id${++next}`;
}

const NOW = new Date("2026-12-05T06:30:00.000Z");
const portrait: PhoneMediaInfo = { name: "IMG_0101.MOV", duration: 3.2, width: 1080, height: 1920 };
const landscape: PhoneMediaInfo = { name: "IMG_0102.MP4", duration: 5, width: 1920, height: 1080 };

describe("createPhoneProject", () => {
  it("影片依序接在主畫面軌：格數無條件捨去、位置連續、聲音與字幕軌留空", () => {
    const project = createPhoneProject([portrait, landscape], { name: "海邊", now: NOW, newId: fixedIds() });
    const view = buildView(project.doc);
    expect(view.fps).toBe(PHONE_PROJECT_FPS);
    expect([view.width, view.height]).toEqual([1080, 1920]);
    const [main, audio, captions] = view.tracks;
    expect(main?.clips.map((clip) => [clip.start, clip.duration, clip.sourceStart])).toEqual([[0, 96 / 30, 0], [96 / 30, 5, 0]]);
    expect(audio?.clips).toEqual([]);
    expect(captions?.clips).toEqual([]);
    expect(view.duration).toBe(96 / 30 + 5);
    expect(project.assetIds).toEqual(main?.clips.map((clip) => clip.assetId));
    // 素材只記檔名（手機拿不到完整路徑），尺寸是轉正後的大小。
    expect(view.assets.map((asset) => [asset.name, asset.fileName, asset.width, asset.height, asset.duration])).toEqual([
      ["IMG_0101.MOV", "IMG_0101.MOV", 1080, 1920, 3.2],
      ["IMG_0102.MP4", "IMG_0102.MP4", 1920, 1080, 5],
    ]);
  });

  it("產生的檔案就是 Editkin 0.15 格式：認得出版本、排版一字不差、沒有不認識的欄位、沒有規則錯誤", () => {
    const project = createPhoneProject([portrait, landscape], { name: "海邊", now: NOW, newId: fixedIds() });
    const parsed = parseEditkinText(project.text);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.schemaStatus).toBe("known");
    expect(parsed.roundTripExact).toBe(true);
    expect(parsed.warnings).toEqual([]);
    expect(buildInventory(parsed.doc).unknownTotal).toBe(0);
    expect(validateEditable(parsed.doc).filter((issue) => issue.level === "error")).toEqual([]);
    expect(project.text.endsWith("}\n")).toBe(true);
    expect(parsed.doc).toMatchObject({ schemaVersion: 8, revision: 0, id: "project-id5", name: "海邊", editorialProfile: "auto", updatedAt: NOW.toISOString() });
  });

  it("手機建立的片段都能分割、修剪、刪除", () => {
    const view = buildView(createPhoneProject([portrait, landscape], { name: "海邊", now: NOW }).doc);
    for (const clip of view.tracks[0]!.clips) expect(clip.analysis).toMatchObject({ canRetime: true, canDelete: true, canMove: true });
    expect(view.editable).toMatchObject({ timeline: true, captions: true, captionStyle: true });
  });

  it("字幕的位置：直的影片放高一點，不會被 App 的按鈕蓋住；橫的、正方形照 Editkin 的預設", () => {
    const marginOf = (width: number, height: number) => buildView(createPhoneProject([{ name: "a.mov", duration: 5, width, height }], { name: "字幕", now: NOW }).doc).captionStyle!.marginV;
    expect(marginOf(1080, 1920)).toBe(384);
    expect(marginOf(1920, 1080)).toBe(72);
    expect(marginOf(1080, 1080)).toBe(72);
  });

  it("50 支長度不整齊的影片：相鄰片段剛好接上，不會因浮點誤差被判定重疊", () => {
    const media = Array.from({ length: 50 }, (_, index) => ({ name: `clip${index}.mov`, duration: 1.1 + index * 0.0137, width: 1920, height: 1080 }));
    const project = createPhoneProject(media, { name: "很多段", now: NOW });
    const clips = buildView(project.doc).tracks[0]!.clips;
    expect(validateEditable(project.doc).filter((issue) => issue.level === "error")).toEqual([]);
    for (let index = 1; index < clips.length; index += 1) {
      const previous = clips[index - 1]!;
      const current = clips[index]!;
      expect(Math.abs(current.start - previous.end)).toBeLessThan(1e-9);
      // 位置一律是「整數格 ÷ fps」，和 Editkin 的 alignTime 算法一致。
      expect(current.start * 30).toBeCloseTo(Math.round(current.start * 30), 9);
    }
  });

  it("擋下不合理的輸入，訊息說得出是哪一支", () => {
    expect(() => createPhoneProject([], { name: "空的" })).toThrow("至少要選一支影片");
    expect(() => createPhoneProject([portrait], { name: "   " })).toThrow("專案名稱不能是空的");
    expect(() => createPhoneProject([portrait, { name: "短.mov", duration: 0.01, width: null, height: null }], { name: "x" })).toThrow("第 2 支影片（短.mov）太短");
    expect(() => createPhoneProject([{ name: "壞.mov", duration: Number.NaN, width: null, height: null }], { name: "x" })).toThrow("壞.mov");
  });

  it("每次建立的 id 都不同（預設用亂數），同一台手機上的專案不會互相蓋掉", () => {
    const a = createPhoneProject([portrait], { name: "a" }).doc;
    const b = createPhoneProject([portrait], { name: "a" }).doc;
    expect(a.id).not.toBe(b.id);
  });
});

describe("phoneCanvas／usableFrames／defaultPhoneProjectName", () => {
  it("畫布跟第一支影片的方向", () => {
    expect(phoneCanvas(1080, 1920)).toEqual({ width: 1080, height: 1920 });
    expect(phoneCanvas(3840, 2160)).toEqual({ width: 1920, height: 1080 });
    expect(phoneCanvas(1440, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(phoneCanvas(1080, 1080)).toEqual({ width: 1080, height: 1080 });
    expect(phoneCanvas(1080, 1090)).toEqual({ width: 1080, height: 1080 });
    expect(phoneCanvas(null, null)).toEqual({ width: 1920, height: 1080 });
    expect(phoneCanvas(0, 1080)).toEqual({ width: 1920, height: 1080 });
  });

  it("格數無條件捨去，壞值當 0", () => {
    expect(usableFrames(2)).toBe(60);
    expect(usableFrames(2.0333)).toBe(60);
    expect(usableFrames(61 / 30)).toBe(61);
    expect(usableFrames(1 / 30)).toBe(1);
    expect(usableFrames(0.02)).toBe(0);
    expect(usableFrames(0)).toBe(0);
    expect(usableFrames(-1)).toBe(0);
    expect(usableFrames(Number.NaN)).toBe(0);
    expect(usableFrames(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("預設名稱用本地時間", () => {
    expect(defaultPhoneProjectName(new Date(2026, 11, 5, 9, 7))).toBe("手機剪輯 12/5 09:07");
  });
});

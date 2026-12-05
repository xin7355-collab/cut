import { describe, expect, it } from "vitest";
import { detectFormatting, parseEditkinText, relayFileName, serializeEditkin, type ParsedEditkin } from "./format";
import { fixtureText } from "./testing";

const FIXTURES = ["penghu-trip.editkin.json", "vertical-23976.editkin.json", "advanced.editkin.json", "newer-schema.editkin.json"];

function parsed(text: string): ParsedEditkin {
  const result = parseEditkinText(text);
  if (!result.ok) throw new Error(result.message);
  return result;
}

describe("parseEditkinText", () => {
  it.each(FIXTURES)("%s 原樣解析再輸出，逐位元組相同", (name) => {
    const text = fixtureText(name);
    const result = parsed(text);
    expect(result.roundTripExact).toBe(true);
    expect(serializeEditkin(result.doc, result.formatting)).toBe(text);
  });

  it("辨識 schema 狀態：8 已知、9 新版", () => {
    expect(parsed(fixtureText("penghu-trip.editkin.json")).schemaStatus).toBe("known");
    const newer = parsed(fixtureText("newer-schema.editkin.json"));
    expect(newer.schemaStatus).toBe("newer");
    expect(newer.warnings.join()).toContain("schemaVersion 9");
  });

  it("舊版 schema 與沒有版本號", () => {
    expect(parsed(JSON.stringify({ schemaVersion: 3, tracks: [], assets: [], fps: 30 })).schemaStatus).toBe("legacy");
    expect(parsed(JSON.stringify({ tracks: [], assets: [], fps: 30 })).schemaStatus).toBe("unknown");
    expect(parsed(JSON.stringify({ schemaVersion: 8.5, tracks: [], assets: [], fps: 30 })).schemaStatus).toBe("unknown");
  });

  it("不是 JSON、不是物件、不是 Editkin 都給可行動的中文訊息", () => {
    const notJson = parseEditkinText("RIFF....");
    expect(notJson.ok).toBe(false);
    if (!notJson.ok) {
      expect(notJson.code).toBe("NOT_JSON");
      expect(notJson.message).toContain(".editkin.json");
    }
    const array = parseEditkinText("[]");
    expect(array.ok || array.code).toBe("NOT_OBJECT");
    const other = parseEditkinText(JSON.stringify({ name: "x" }));
    expect(other.ok).toBe(false);
    if (!other.ok) {
      expect(other.code).toBe("NOT_EDITKIN");
      expect(other.message).toContain("tracks");
    }
  });

  it("超過上限在解析前就拒絕", () => {
    const result = parseEditkinText("x".repeat(101), 100);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("TOO_LARGE");
    // 中文每字 3 位元組：40 個字 = 120 位元組 > 100
    const wide = parseEditkinText("中".repeat(40), 100);
    expect(wide.ok || wide.code).toBe("TOO_LARGE");
  });

  it("保留原檔排版：4 空白、CRLF、BOM、無結尾換行", () => {
    const doc = { schemaVersion: 8, tracks: [], assets: [], fps: 30, name: "a\nb" };
    const variants = [
      JSON.stringify(doc, null, 4),
      `${JSON.stringify(doc, null, 2).replace(/\n/g, "\r\n")}\r\n`,
      `\ufeff${JSON.stringify(doc, null, "\t")}\n`,
      JSON.stringify(doc),
    ];
    for (const text of variants) {
      const result = parsed(text);
      expect(result.roundTripExact).toBe(true);
      expect(serializeEditkin(result.doc, result.formatting)).toBe(text);
    }
    expect(detectFormatting(variants[0]!).indent).toBe(4);
    expect(detectFormatting(variants[1]!).eol).toBe("\r\n");
    expect(detectFormatting(variants[2]!).bom).toBe(true);
    expect(detectFormatting(variants[3]!).indent).toBe(0);
  });

  it("排版不同時指出第一個不同的行", () => {
    const text = '{\n  "schemaVersion": 8,\n  "fps": 30.0,\n  "tracks": [],\n  "assets": []\n}\n';
    const result = parsed(text);
    expect(result.roundTripExact).toBe(false);
    expect(result.roundTripDifference?.line).toBe(3);
    expect(result.roundTripDifference?.original).toContain("30.0");
  });
});

describe("relayFileName", () => {
  it("沿用 Editkin 副檔名、不蓋原檔、去除不合法字元", () => {
    const name = relayFileName('澎湖/旅遊:"紀錄"', new Date(2026, 11, 5, 9, 7));
    expect(name).toBe("澎湖-旅遊--紀錄-（接力 20261205-0907）.editkin.json");
    expect(relayFileName("   ", new Date(2026, 0, 1, 0, 0))).toBe("未命名影片（接力 20260101-0000）.editkin.json");
  });
});

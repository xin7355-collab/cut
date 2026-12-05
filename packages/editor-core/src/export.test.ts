import { describe, expect, it } from "vitest";
import { parseEditkinText } from "@cut/project-adapter";
import { fixtureText } from "@cut/project-adapter/testing";
import { prepareExport } from "./export";

function parsed() {
  const result = parseEditkinText(fixtureText("penghu-trip.editkin.json"));
  if (!result.ok) throw new Error(result.message);
  return result;
}

describe("prepareExport", () => {
  it("revision 加一、updatedAt 更新，欄位順序與其他內容不變", () => {
    const { doc, formatting } = parsed();
    const { doc: next, text } = prepareExport(doc, formatting, new Date("2026-12-05T10:00:00.000Z"));
    expect(next.revision).toBe(4);
    expect(next.updatedAt).toBe("2026-12-05T10:00:00.000Z");
    expect(Object.keys(next)).toEqual(Object.keys(doc));
    const reparsed = parseEditkinText(text);
    if (!reparsed.ok) throw new Error(reparsed.message);
    expect({ ...reparsed.doc, revision: 3, updatedAt: doc.updatedAt }).toEqual(doc);
    expect(reparsed.roundTripExact).toBe(true);
  });

  it("手機時鐘比原檔時間慢時，updatedAt 仍往前走 1 毫秒", () => {
    const { doc, formatting } = parsed();
    const { doc: next } = prepareExport(doc, formatting, new Date("2020-01-01T00:00:00.000Z"));
    expect(next.updatedAt).toBe("2026-12-04T09:30:00.001Z");
  });

  it("沒有 revision 的舊檔不會被硬加欄位", () => {
    const { doc, formatting } = parsed();
    const { revision: _drop, ...legacy } = doc;
    const { doc: next } = prepareExport(legacy, formatting, new Date("2026-12-05T10:00:00.000Z"));
    expect("revision" in next).toBe(false);
  });
});

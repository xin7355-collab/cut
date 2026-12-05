import { describe, expect, it } from "vitest";
import { parseEditkinText, serializeEditkin } from "@cut/project-adapter";
import { fixtureText } from "@cut/project-adapter/testing";
import {
  applyToSession, exportSession, hasChanges, markExported, MAX_REPLAY, needsExport, needsReview, openSession, redoSession, resetSession, restoreSession,
  snapshot, undoSession, type Session,
} from "./session";

const TEXT = fixtureText("penghu-trip.editkin.json");

function open(text = TEXT): Session {
  const session = openSession("澎湖.editkin.json", text, "key-1", 1);
  if (!("history" in session)) throw new Error(session.message);
  return session;
}

function edited(): Session {
  let session = open();
  session = applyToSession(session, { type: "split_clip", clipId: "clip-boat", at: 7, newClipId: "clip-new" }, 10);
  session = applyToSession(session, { type: "update_caption", captionId: "caption-2", patch: { text: "坐船出海" } }, 20);
  return session;
}

describe("工作階段", () => {
  it("復原、重做與修改紀錄保持一致", () => {
    let session = edited();
    expect(session.log.map((entry) => entry.label)).toEqual(["分割片段", "修改字幕"]);
    session = undoSession(session);
    expect(session.log).toHaveLength(1);
    expect(session.redo.map((entry) => entry.label)).toEqual(["修改字幕"]);
    session = redoSession(session);
    expect(session.log).toHaveLength(2);
    expect(session.redo).toHaveLength(0);
    expect(undoSession(open())).toEqual(open());
  });

  it("還原到原始檔可以再復原回來", () => {
    const changed = edited();
    const reset = resetSession(changed);
    expect(hasChanges(reset)).toBe(false);
    expect(reset.history.present).toBe(reset.original.doc);
    expect(hasChanges(undoSession(reset))).toBe(true);
    expect(resetSession(open())).toEqual(open());
  });

  it("重新開啟：重播紀錄後完全一致，復原與重做都能用", () => {
    const session = undoSession(edited());
    const restored = restoreSession({ key: "key-1", fileName: "澎湖.editkin.json", createdAt: 1 }, TEXT, snapshot(session));
    if (!("history" in restored)) throw new Error(restored.message);
    expect(restored.historyRestored).toBe(true);
    expect(serializeEditkin(restored.history.present)).toBe(snapshot(session).currentText);
    expect(restored.history.past).toHaveLength(1);
    const redone = redoSession(restored);
    expect(redone.log.at(-1)?.label).toBe("修改字幕");
    expect(serializeEditkin(redone.history.present)).toBe(snapshot(redoSession(session)).currentText);
  });

  it("紀錄重播不出同樣結果時（例如程式改版），保留目前內容、放棄復原紀錄", () => {
    const session = edited();
    const state = snapshot(session);
    const tampered = { ...state, log: state.log.slice(0, 1) };
    const restored = restoreSession({ key: "key-1", fileName: "a", createdAt: 1 }, TEXT, tampered);
    if (!("history" in restored)) throw new Error(restored.message);
    expect(restored.historyRestored).toBe(false);
    expect(restored.history.past).toHaveLength(0);
    expect(serializeEditkin(restored.history.present)).toBe(state.currentText);
  });

  it(`紀錄超過 ${MAX_REPLAY} 步時不重播，直接載入目前內容`, () => {
    const session = edited();
    const state = snapshot(session);
    const long = { ...state, log: Array.from({ length: MAX_REPLAY + 1 }, () => state.log[0]!) };
    const restored = restoreSession({ key: "k", fileName: "a", createdAt: 1 }, TEXT, long);
    if (!("history" in restored)) throw new Error(restored.message);
    expect(restored.historyRestored).toBe(false);
    expect(serializeEditkin(restored.history.present)).toBe(state.currentText);
  });

  it("匯出：新檔名、revision 加一、只改到動過的地方", () => {
    const { fileName, text } = exportSession(edited(), new Date(2026, 11, 5, 9, 7));
    expect(fileName).toBe("澎湖旅遊紀錄（接力 20261205-0907）.editkin.json");
    const parsed = parseEditkinText(text);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.doc.revision).toBe(4);
    const original = JSON.parse(TEXT) as Record<string, unknown>;
    for (const key of ["assets", "captionStyle", "colorManagement", "director", "compositions"]) expect(parsed.doc[key]).toEqual(original[key]);
  });

  it("存出提醒：存出後不提醒，再改才提醒；重新開啟後也記得", () => {
    let session = edited();
    expect(needsExport(session)).toBe(true);
    session = markExported(session, session.history.present, "a（接力）.editkin.json");
    expect(needsExport(session)).toBe(false);
    const meta = { key: "k", fileName: "a", createdAt: 1 };
    const restored = restoreSession(meta, TEXT, snapshot(session));
    if (!("history" in restored)) throw new Error(restored.message);
    expect(needsExport(restored)).toBe(false);
    expect(restored.exported?.fileName).toBe("a（接力）.editkin.json");

    const undone = undoSession(session);
    expect(needsExport(undone)).toBe(true);
    expect(needsExport(redoSession(undone)), "復原再重做回到存出時的內容").toBe(false);
    const again = restoreSession(meta, TEXT, snapshot(undone));
    if (!("history" in again)) throw new Error(again.message);
    expect(needsExport(again)).toBe(true);
    expect(needsExport(resetSession(session)), "還原到原始檔就沒有東西要存").toBe(false);
  });

  it("需要先看相容性說明的情況", () => {
    expect(needsReview(open())).toBe(false);
    expect(needsReview(open(fixtureText("newer-schema.editkin.json")))).toBe(true);
    // CRLF 會被記住並照樣寫回，不算排版不同；冒號後少空白才是 Editkin 不會寫出的排版。
    expect(needsReview(open(TEXT.replace(/\n/g, "\r\n")))).toBe(false);
    expect(needsReview(open(TEXT.replace('"revision": 3', '"revision":3')))).toBe(true);
  });
});

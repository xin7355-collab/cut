import { describe, expect, it } from "vitest";
import { BLACK_BACKDROP, buildView, createPhoneProject, parseEditkinText, serializeEditkin, type JsonObject } from "@cut/project-adapter";
import { fixtureText } from "@cut/project-adapter/testing";
import {
  applyToSession, exportSession, hasChanges, markExported, MAX_REPLAY, needsExport, needsReview, openSession, redoSession, resetSession, restoreSession,
  replaceDocument, sessionText, shortHistory, snapshot, undoSession, type Session,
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

  it("回到存過的版本：一筆可以復原的動作；重新開啟後復原紀錄還在（那個版本刪掉了也一樣）", () => {
    const short = edited();
    const saved = sessionText(short);
    const longer = applyToSession(short, { type: "update_caption", captionId: "caption-2", patch: { text: "又改了" } }, 30);
    const back = replaceDocument(longer, { label: "回到版本「短版」", text: saved, kind: "restore" }, 40);
    if (!("history" in back)) throw new Error(back.message);
    expect(sessionText(back)).toBe(saved);
    expect(back.log.at(-1)).toMatchObject({ label: "回到版本「短版」", command: null });
    expect(sessionText(undoSession(back))).toBe(sessionText(longer));

    const restored = restoreSession({ key: "key-1", fileName: "a", createdAt: 1 }, TEXT, snapshot(back));
    if (!("history" in restored)) throw new Error(restored.message);
    expect(restored.historyRestored).toBe(true);
    expect(sessionText(restored)).toBe(saved);
    expect(sessionText(undoSession(restored))).toBe(sessionText(longer));
  });

  it("回到和現在一樣的版本：不多一筆紀錄；內容壞掉：回傳錯誤、現在的內容不動", () => {
    const session = edited();
    expect(replaceDocument(session, { label: "一樣", text: sessionText(session) })).toBe(session);
    expect(replaceDocument(session, { label: "壞掉", text: "{" })).toMatchObject({ ok: false });
  });

  it("一鍵剪之前的樣子：連剪好幾次、剪完又修過都找得到；換回以前的版本之後就不算了", () => {
    const full = edited();
    const shorter = (session: Session, name: string, styleSong?: string) => {
      const doc = applyToSession(session, { type: "update_caption", captionId: "caption-2", patch: { text: name } }).history.present;
      const next = replaceDocument(session, { label: `一鍵短影音：${name}`, text: serializeEditkin(doc, session.original.formatting), kind: "short", ...(styleSong ? { styleSong } : {}) });
      if (!("history" in next)) throw new Error(next.message);
      return next;
    };
    const base = full.history.present;
    expect(shortHistory(full)).toBeNull();
    const first = shorter(full, "第一版");
    expect(shortHistory(first)).toEqual({ before: base, takes: [first.history.present], styleSong: null });
    // 配樂是照風格挑的哪一首，看最近剪的那一版。
    const second = shorter(first, "第二版", "happy-adventure");
    const tuned = applyToSession(second, { type: "update_caption", captionId: "caption-2", patch: { text: "自己改的" } });
    // 剪好之後自己改的不算進那一版：要記的是那一次挑了哪些畫面。
    expect(shortHistory(tuned)).toEqual({ before: base, takes: [first.history.present, second.history.present], styleSong: "happy-adventure" });
    expect(shortHistory(undoSession(undoSession(tuned)))!.styleSong).toBeNull();
    // 重新開啟之後也找得到。
    const restored = restoreSession({ key: "key-1", fileName: "a", createdAt: 1 }, TEXT, snapshot(tuned));
    if (!("history" in restored)) throw new Error(restored.message);
    const found = shortHistory(restored)!;
    expect(found.styleSong).toBe("happy-adventure");
    expect(serializeEditkin(found.before, full.original.formatting)).toBe(sessionText(full));
    expect(found.takes.map((doc) => serializeEditkin(doc, full.original.formatting))).toEqual([first, second].map(sessionText));

    const back = replaceDocument(tuned, { label: "回到版本「完整版」", text: sessionText(full), kind: "restore" });
    if (!("history" in back)) throw new Error(back.message);
    expect(shortHistory(back)).toBeNull();
    expect(shortHistory(resetSession(tuned))).toBeNull();
    // 復原回到剪之前：也不算剪過。
    expect(shortHistory(undoSession(first))).toBeNull();
  });

  it("剪之前的樣子已經超過一百步、復原不回去了：當成沒有", () => {
    let session = replaceDocument(edited(), { label: "一鍵短影音", text: TEXT, kind: "short" }) as Session;
    for (let index = 0; index < 101; index += 1) session = applyToSession(session, { type: "update_caption", captionId: "caption-2", patch: { text: `第 ${index} 次` } });
    expect(shortHistory(session)).toBeNull();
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

describe("手機上做的專案：空的地方沒選過放什麼，就放模糊的同一個畫面", () => {
  const { text: MADE } = createPhoneProject([{ name: "wide.mov", duration: 4, width: 1920, height: 1080 }], { name: "旅行", newId: () => "one", now: new Date("2026-12-20T00:00:00Z") });
  const META = { key: "key-1", fileName: "旅行.editkin.json", createdAt: 1, origin: "phone" as const };
  const made = (): Session => {
    const session = openSession(META.fileName, MADE, META.key, META.createdAt, "phone");
    if (!("history" in session)) throw new Error(session.message);
    return session;
  };
  const edges = (session: Session) => buildView(session.history.present).backdrop;
  const steps = ({ history: { past, present, future } }: Session) => [...past.map((step) => step.doc), present, ...future.map((step) => step.doc)].map((doc) => buildView(doc).backdrop);
  /** 尾巴剪掉幾秒。 */
  const trim = (session: Session, seconds = 1) => applyToSession(session, { type: "trim_clip_end", clipId: "clip-one", seconds }, 10);
  const back = (state: ReturnType<typeof snapshot>, meta: Omit<typeof META, "origin"> & { origin?: "phone" | "file" } = META): Session => {
    const restored = restoreSession(meta, MADE, state);
    if (!("history" in restored)) throw new Error(restored.message);
    return restored;
  };
  /** 0.20.0 存在手機裡的樣子：內容裡沒有這個設定。 */
  const asBefore = (text: string): string => {
    const parsed = parseEditkinText(text);
    if (!parsed.ok) throw new Error(parsed.message);
    const { cut: _, ...rest } = parsed.doc;
    return serializeEditkin(rest, parsed.formatting);
  };

  it("新做的：不算修改過、不用復原；電腦存的檔案不動（黑的，和 Editkin 一樣）", () => {
    expect([edges(made()), hasChanges(made()), made().log.length]).toEqual(["blur", false, 0]);
    expect([edges(open()), sessionText(open())]).toEqual([null, TEXT]);
    expect(edges(resetSession(trim(made())))).toBe("blur");
  });

  it("以前做到一半的：打開就是模糊的，每一步復原、重做都在，復原回去也不會變回黑的", () => {
    const now = undoSession(trim(trim(made())));
    const state = snapshot(now);
    const old = { ...state, currentText: asBefore(state.currentText) };
    expect(old.currentText).not.toBe(state.currentText);
    const restored = back(old);
    expect(restored.historyRestored).toBe(true);
    expect(steps(restored)).toEqual(["blur", "blur", "blur"]);
    expect(sessionText(restored)).toBe(state.currentText);
    // 存回去的已經有這個設定：下次打開一樣接得起來。
    expect(back(snapshot(restored)).historyRestored).toBe(true);
    // 一步都沒改過的也是。
    const untouched = back({ currentText: MADE, log: [], redo: [] });
    expect([edges(untouched), hasChanges(untouched), untouched.historyRestored]).toEqual(["blur", false, true]);
    // 同一份檔案當成電腦專案打開：照檔案裡寫的。
    expect(edges(back({ currentText: MADE, log: [], redo: [] }, { ...META, origin: "file" }))).toBeNull();
  });

  it("以前選過模糊又改回黑色的：打開不會丟掉復原紀錄", () => {
    const choose = (session: Session, backdrop: "blur" | null) => applyToSession(session, { type: "set_project_own", patch: { backdrop } }, 10);
    const state = snapshot(choose(choose(made(), "blur"), null));
    const restored = back({ ...state, currentText: asBefore(state.currentText) });
    expect([restored.historyRestored, edges(restored), restored.history.past.length]).toEqual([true, "blur", 2]);
  });

  it("自己選了黑色：之後怎麼改、重新打開都是黑的；復原就回到模糊", () => {
    const black = trim(applyToSession(made(), { type: "set_project_own", patch: { backdrop: BLACK_BACKDROP } }, 10));
    const restored = back(snapshot(black));
    expect([restored.historyRestored, steps(restored)]).toEqual([true, ["blur", null, null]]);
    expect(edges(undoSession(undoSession(restored)))).toBe("blur");
  });

  it("回到以前存的版本：也是模糊的；和現在只差這個設定的，不多一筆紀錄", () => {
    const short = trim(made());
    const saved = asBefore(sessionText(short));
    expect(replaceDocument(short, { label: "回到版本「短版」", text: saved })).toBe(short);
    const restored = replaceDocument(trim(short), { label: "回到版本「短版」", text: saved, kind: "restore" }, 40);
    if (!("history" in restored)) throw new Error(restored.message);
    expect(sessionText(restored)).toBe(sessionText(short));
    const again = back(snapshot(restored));
    expect([again.historyRestored, steps(again)]).toEqual([true, ["blur", "blur", "blur", "blur"]]);
  });

  it("修改紀錄接不起來、只留得住目前內容的：一樣補上", () => {
    const state = snapshot(trim(trim(made())));
    const restored = back({ ...state, currentText: asBefore(state.currentText), log: state.log.slice(0, 1) });
    expect([restored.historyRestored, edges(restored)]).toEqual([false, "blur"]);
    expect((restored.history.present as JsonObject & { cut: JsonObject }).cut).toEqual({ backdrop: "blur" });
  });
});

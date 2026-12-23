import { describe, expect, it } from "vitest";
import { asObjects, BACKGROUND_MUSIC_ROLE, buildView, createPhoneProject, NARRATION_ROLE, type JsonObject } from "@cut/project-adapter";
import { applyEdit, type EditCommand } from "@cut/editor-core";
import { MAX_PART_CHARS, parsePlanReply } from "@cut/director-protocol";
import {
  LOCAL_REASONS, aiVerdicts, fillerReason, isRetake, localVerdicts, mergeVerdicts, normalize, planDirectorCuts, planParts, similarity, transcriptOf,
  type Line,
} from "./director";
import { SKIP_TEXT } from "./silence";
import { edit, soundCommands } from "./testing";

function phoneProject(durations: number[]): { doc: JsonObject; clipIds: string[] } {
  let counter = 0;
  const { doc } = createPhoneProject(
    durations.map((duration, index) => ({ name: `${index}.mov`, duration, width: 1080, height: 1920 })),
    { name: "測試", now: new Date("2026-12-06T00:00:00Z"), newId: () => `n${++counter}` },
  );
  return { doc, clipIds: asObjects(asObjects(doc.tracks)[0]!.clips).map((clip) => clip.id as string) };
}

/** 加字幕：[id, 開始, 結束, 文字]。 */
function withCaptions(doc: JsonObject, captions: Array<[string, number, number, string]>): JsonObject {
  return captions.reduce(
    (current, [id, start, end, text]) => applyEdit(current, { type: "add_caption", caption: { id, start, duration: end - start, text } }).doc,
    doc,
  );
}

function line(id: string, start: number, end: number, text: string): Line {
  return { id, start, end, text };
}

function captionsOf(doc: JsonObject): Array<[string, number, number]> {
  return asObjects(doc.captions).map((caption) => [caption.id as string, Number((caption.start as number).toFixed(3)), Number(((caption.start as number) + (caption.duration as number)).toFixed(3))]);
}

describe("本機規則：語助詞與重講", () => {
  it("normalize：全形轉半形、去標點與空白、英文轉小寫", () => {
    expect(normalize("ＯＫ，好！ 我們…走吧😀")).toBe("ok好我們走吧");
  });

  it("整句只有語助詞才建議剪；「這個」「好」「對」不算（可能在指東西、在回答）", () => {
    expect(fillerReason("嗯……")).toBe(LOCAL_REASONS.filler);
    expect(fillerReason("那個那個，呃")).toBe(LOCAL_REASONS.filler);
    expect(fillerReason("然後")).toBe(LOCAL_REASONS.filler);
    expect(fillerReason("……？")).toBe(LOCAL_REASONS.empty);
    expect(fillerReason("這個")).toBeNull();
    expect(fillerReason("好")).toBeNull();
    expect(fillerReason("嗯好")).toBeNull();
  });

  it("similarity：兩字組合的重疊比例", () => {
    expect(similarity("我們明天去台北", "我們今天去台北")).toBeCloseTo(4 / 6, 6);
    expect(similarity("abc", "abc")).toBe(1);
    expect(similarity("a", "b")).toBe(0);
  });

  it("重講：講到一半重來、整句改一個字再講一次；列舉、不同句子、隔太久都不算", () => {
    expect(isRetake("我們今天", "我們今天要去澎湖", 0.5)).toBe(true);
    expect(isRetake("我們明天去台北玩", "我們今天去台北玩", 0.5)).toBe(true);
    // 六成像要緊接著（2 秒內）才算；七成以上隔 8 秒內都算。
    expect(isRetake("我們明天去台北", "我們今天去台北", 1.5)).toBe(true);
    expect(isRetake("我們明天去台北", "我們今天去台北", 3)).toBe(false);
    expect(isRetake("這是第一個重點", "這是第二個重點", 0.5)).toBe(false);
    expect(isRetake("今天天氣很好", "我們去吃飯吧", 0.5)).toBe(false);
    expect(isRetake("我們今天", "我們今天要去澎湖", 9)).toBe(false);
    expect(isRetake("好", "好的我們開始", 0.5)).toBe(false);
  });

  it("localVerdicts：重講跳過中間的語助詞比對；留下最後講對的那次", () => {
    const lines = [
      line("a", 0.5, 1.2, "我們今天"),
      line("b", 1.4, 1.6, "嗯"),
      line("c", 2, 4, "我們今天要去澎湖"),
      line("d", 5, 7, "第一站是馬公"),
    ];
    const verdicts = localVerdicts(lines);
    expect([...verdicts]).toEqual([
      ["a", { reason: LOCAL_REASONS.retake, source: "local" }],
      ["b", { reason: LOCAL_REASONS.filler, source: "local" }],
    ]);
  });

  it("mergeVerdicts：同一句兩邊都建議剪時用前面那份的原因", () => {
    const ai = new Map([["a", { reason: "離題", source: "ai" as const }]]);
    const local = new Map([["a", { reason: LOCAL_REASONS.retake, source: "local" as const }], ["b", { reason: LOCAL_REASONS.filler, source: "local" as const }]]);
    expect([...mergeVerdicts(ai, local)]).toEqual([["a", { reason: "離題", source: "ai" }], ["b", { reason: LOCAL_REASONS.filler, source: "local" }]]);
  });
});

describe("planParts：切成要送給 AI 的幾段", () => {
  it("每段不超過字數上限；目標長度按每段講話的長度分配；編號每段從 1 開始", () => {
    // 30 句、每句 100 字、每句 10 秒：2400 字一段 → 24 句＋6 句。
    const lines = Array.from({ length: 30 }, (_, index) => line(`l${index}`, index * 10, index * 10 + 10, "字".repeat(100)));
    const parts = planParts(lines, "highlights", 60);
    expect(parts.map((part) => part.lines.length)).toEqual([24, 6]);
    expect(parts.every((part) => part.request.lines.reduce((sum, item) => sum + item.t.length, 0) <= MAX_PART_CHARS)).toBe(true);
    expect(parts.map((part) => part.request.target)).toEqual([48, 12]);
    expect(parts.map((part) => part.request.part)).toEqual([{ index: 1, count: 2 }, { index: 2, count: 2 }]);
    expect(parts[1]!.request.lines[0]).toEqual({ n: 1, d: 10, t: "字".repeat(100) });
  });

  it("太長的句子截斷到 120 字；分到的目標太短時至少 5 秒；沒有目標就是 null", () => {
    const lines = [line("a", 0, 100, "長".repeat(300)), line("b", 100, 101, "短")];
    const [part] = planParts(lines, "story", 10);
    expect(part!.request.lines.map((item) => item.t.length)).toEqual([120, 1]);
    expect(part!.request.target).toBe(10);
    expect(planParts([line("a", 0, 100, "長"), ...Array.from({ length: 160 }, (_, index) => line(`b${index}`, 100 + index, 101 + index, "短"))], "short", 6)
      .map((item) => item.request.target)).toEqual([6, 5]);
    expect(planParts(lines, "story", null)[0]!.request.target).toBeNull();
  });

  it("aiVerdicts：AI 回的編號換回字幕 id，沒寫原因時補上預設的", () => {
    const lines = [line("a", 0, 1, "一"), line("b", 1, 2, "二"), line("c", 2, 3, "三")];
    const [part] = planParts(lines, "highlights", null);
    const reply = parsePlanReply('{"summary":"x","remove":[{"from":2,"to":3,"why":""}]}', 3)!;
    expect([...aiVerdicts(part!, reply)]).toEqual([["b", { reason: "AI 建議剪掉", source: "ai" }], ["c", { reason: "AI 建議剪掉", source: "ai" }]]);
  });
});

describe("planDirectorCuts：勾選的句子換算成剪輯指令", () => {
  it("連續要剪的句子合成一段，往前後的停頓多剪、各留 0.25 秒；字幕跟著移，可以一次套用", () => {
    const { doc, clipIds } = phoneProject([10]);
    const edited = withCaptions(doc, [["k1", 1, 2, "開場"], ["r1", 2.5, 3.5, "離題一"], ["r2", 3.6, 5, "離題二"], ["k2", 6, 8, "重點"]]);
    const view = buildView(edited);
    const lines = transcriptOf(view);
    const cut = planDirectorCuts(view, lines, new Set(["r1", "r2"]), "AI 導演剪輯");
    // 前一句 2 秒結束、後一句 6 秒開始：從 2.25 剪到 5.75。
    expect(cut.removedRanges).toEqual([{ start: 2.25, end: 5.75 }]);
    expect(cut.removedSeconds).toBeCloseTo(3.5, 6);
    expect(cut.lines.map((item) => item.id)).toEqual(["r1", "r2"]);
    expect(cut.blocked).toEqual([]);
    expect(cut.command).toEqual({
      type: "batch", label: "AI 導演剪輯", commands: [{ type: "smart_cut_clip", clipId: clipIds[0], keepRanges: [{ start: 0, end: 2.25 }, { start: 5.75, end: 10 }] }],
    });

    const result = applyEdit(edited, cut.command!).doc;
    // 對齊到格（30 fps）：2.25 秒是第 67.5 格，四捨五入到 68 格。
    expect(buildView(result).duration).toBeCloseTo(10 - 3.5, 1);
    const captions = captionsOf(result);
    expect(captions.map(([id]) => id)).toEqual(["k1", "k2"]);
    expect(captions[0]).toEqual(["k1", 1, 2]);
    expect(captions[1]![1]).toBeCloseTo(2.5, 1);
  });

  it("開頭的句子剪掉：前面的空檔也剪、只留 0.25 秒；最後一句剪掉：後面的空檔最多多剪 1 秒", () => {
    const { doc } = phoneProject([10]);
    const edited = withCaptions(doc, [["r1", 0.5, 2, "嗯"], ["k1", 2.2, 4, "大家好"], ["r2", 8, 9.5, "掰掰"]]);
    const view = buildView(edited);
    const cut = planDirectorCuts(view, transcriptOf(view), new Set(["r1", "r2"]), "整理");
    // r1 到下一句只隔 0.2 秒（比 0.25 短）：後面不多剪；r2 前面隔 4 秒：最多往前多剪 1 秒。
    expect(cut.removedRanges).toEqual([{ start: 0.25, end: 2 }, { start: 7, end: 9.75 }]);
  });

  it("沒勾任何一句：沒有指令", () => {
    const { doc } = phoneProject([10]);
    const view = buildView(withCaptions(doc, [["k1", 1, 2, "開場"]]));
    expect(planDirectorCuts(view, transcriptOf(view), new Set(), "x")).toEqual({ lines: [], blocked: [], removedRanges: [], removedSeconds: 0, command: null });
  });

  it("跨兩個片段的句子：兩個片段各剪各的；整個片段都要剪：先刪字幕、再波紋刪除", () => {
    const { doc, clipIds } = phoneProject([4, 7, 3]);
    const [a, b, c] = clipIds as [string, string, string];
    // r1 跨 a、b 交界（3.5～4.5）；r2 從 b 的尾巴講到 c 的結尾（10.9～14），c 整個要剪掉。
    const edited = withCaptions(doc, [["k1", 1, 3, "第一句"], ["r1", 3.5, 4.5, "跨片段"], ["k2", 5, 10, "第二句"], ["r2", 10.9, 14, "結尾閒聊"]]);
    const view = buildView(edited);
    const cut = planDirectorCuts(view, transcriptOf(view), new Set(["r1", "r2"]), "AI 導演剪輯");
    expect(cut.removedRanges).toEqual([{ start: 3.25, end: 4.75 }, { start: 10.25, end: 14 }]);
    const commands = cut.command!.type === "batch" ? cut.command!.commands : [];
    expect(commands).toEqual<EditCommand[]>([
      { type: "smart_cut_clip", clipId: a, keepRanges: [{ start: 0, end: 3.25 }] },
      { type: "smart_cut_clip", clipId: b, keepRanges: [{ start: 0.75, end: 6.25 }] },
      { type: "delete_caption", captionId: "r2" },
      { type: "ripple_delete_clip", clipId: c },
    ]);
    const result = applyEdit(edited, cut.command!).doc;
    expect(asObjects(asObjects(result.tracks)[0]!.clips)).toHaveLength(2);
    expect(buildView(result).duration).toBeCloseTo(14 - 1.5 - 3.75, 1);
    expect(captionsOf(result).map(([id]) => id)).toEqual(["k1", "k2"]);
    // k2 原本 5～10 秒：前面剪掉 1.5 秒 → 3.5～8.5。
    expect(captionsOf(result)[1]![1]).toBeCloseTo(3.5, 1);
  });

  it("疊了背景音樂照樣剪，音樂縮到新的片尾；聲音軌鎖定時不能剪：列出原因、沒有指令", () => {
    const { doc } = phoneProject([10]);
    const scored = edit(doc, ...soundCommands(doc, "music", 0, 10, { role: BACKGROUND_MUSIC_ROLE }));
    const withMusic = (locked: boolean) => withCaptions({
      ...scored,
      tracks: asObjects(scored.tracks).map((track) => (track.id === "audio-main" ? { ...track, locked } : track)),
    }, [["k1", 1, 2, "開場"], ["r1", 3, 4, "離題"]]);
    const open = buildView(withMusic(false));
    const cut = planDirectorCuts(open, transcriptOf(open), new Set(["r1"]), "x");
    expect(cut.blocked).toEqual([]);
    const after = buildView(applyEdit(withMusic(false), cut.command!).doc);
    const [main, audio] = after.tracks;
    expect([audio!.clips[0]!.start, audio!.clips[0]!.end]).toEqual([0, main!.clips.at(-1)!.end]);

    const locked = buildView(withMusic(true));
    const refused = planDirectorCuts(locked, transcriptOf(locked), new Set(["r1"]), "x");
    expect(refused.command).toBeNull();
    expect(refused.blocked).toEqual([{ line: line("r1", 3, 4, "離題"), reason: SKIP_TEXT.overlap }]);
  });

  it("旁白講的句子：畫面和旁白的那一段一起剪掉，前後接起來；照片、靜音的片段一樣剪得動", () => {
    const { doc } = phoneProject([10]);
    const asset = asObjects(doc.assets)[0]!;
    const photo: JsonObject = { ...doc, assets: [{ ...asset, kind: "image" }] };
    const spoken = edit(photo, ...soundCommands(photo, "voice", 1, 8, { role: NARRATION_ROLE }));
    const edited = withCaptions(spoken, [["k1", 1, 3, "第一句"], ["r1", 4, 5, "講錯了"], ["k2", 6, 9, "第二句"]]);
    const view = buildView(edited);
    let counter = 0;
    const cut = planDirectorCuts(view, transcriptOf(view), new Set(["r1"]), "x", () => `n${++counter}`);
    expect(cut.blocked).toEqual([]);
    // 前後的停頓各留 0.25 秒：剪掉 3.25～5.75 秒。
    expect(cut.removedRanges).toEqual([{ start: 3.25, end: 5.75 }]);
    const after = buildView(applyEdit(edited, cut.command!).doc);
    const sound = after.tracks.find((track) => track.id === "audio-main")!.clips;
    expect(sound.map((clip) => [clip.id, clip.start, clip.end, clip.sourceStart].map((value) => (typeof value === "number" ? Number(value.toFixed(2)) : value)))).toEqual([
      ["voice", 1, 3.27, 0], ["clip-n1", 3.27, 6.5, 4.77],
    ]);
    expect(captionsOf(applyEdit(edited, cut.command!).doc).map(([id]) => id)).toEqual(["k1", "k2"]);
  });

  it("有轉場的片段：照自動剪空白的做法拿掉轉場、剪、再放回去（離場轉場回到最後一小段）", () => {
    const { doc, clipIds } = phoneProject([10, 5]);
    const [a] = clipIds as [string, string];
    const withTransition = applyEdit(doc, { type: "set_clip_creative", clipId: a, patch: { transitionOut: { presetId: "fade", duration: 0.5 } } }).doc;
    const edited = withCaptions(withTransition, [["k1", 1, 2, "開場"], ["r1", 3, 4, "離題"], ["k2", 6, 7, "重點"]]);
    const view = buildView(edited);
    let counter = 0;
    const cut = planDirectorCuts(view, transcriptOf(view), new Set(["r1"]), "x", () => `s${++counter}`);
    const commands = cut.command!.type === "batch" ? cut.command!.commands : [];
    expect(commands.map((command) => command.type)).toEqual(["set_clip_creative", "smart_cut_clip", "set_clip_creative"]);
    expect(commands[2]).toEqual({ type: "set_clip_creative", clipId: "clip-s1", patch: { transitionOut: { presetId: "fade", duration: 0.5 } } });
    const clips = asObjects(asObjects(applyEdit(edited, cut.command!).doc.tracks)[0]!.clips);
    expect(clips.map((clip) => clip.id)).toEqual([a, "clip-s1", clipIds[1]]);
  });
});

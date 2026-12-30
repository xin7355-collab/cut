import { describe, expect, it } from "vitest";
import { checkScriptRequest, MAX_SCRIPT_ABOUT_CHARS, MAX_SCRIPT_CAPTION_CHARS, MAX_SCRIPT_CAPTIONS, scriptChars } from "@cut/director-protocol";
import type { EditCommand } from "@cut/editor-core";
import { scriptLines } from "./prompter";
import { askScript, isScriptCut, linesRead, lineToStart, readingSeconds, rememberRead, scriptLength, scriptRequest, type ReadLine } from "./script";
import { edit, movie, viewOf } from "./testing";
import { failure, fakeFetch, ok, SETTINGS } from "./testingService";

const say = (...lines: ReadonlyArray<readonly [number, string]>) => lines.map(([start, text], index): EditCommand => ({ type: "add_caption", caption: { id: `line-${index}`, start, duration: 1, text } }));

describe("要唸多久", () => {
  it("一分鐘 220 字，標點不算；比影片長一點點不嚇人，長很多才說會唸不完", () => {
    expect(readingSeconds("字".repeat(220))).toBeCloseTo(60, 6);
    expect(scriptLength("今天很熱，真的。", 10)).toEqual({ text: "約 6 個字，一般速度要唸 0:01.6；影片 0:10.0。", tooLong: false });
    expect(scriptLength("字".repeat(220), 55)!.tooLong).toBe(false);
    expect(scriptLength("字".repeat(220), 40)).toEqual({ text: "約 220 個字，一般速度要唸 1:00.0；影片 0:40.0，會唸不完。", tooLong: true });
    expect([scriptLength("", 10), scriptLength("……\n", 10)]).toEqual([null, null]);
  });
});

describe("請 AI 寫", () => {
  const ask = { about: "全家去澎湖", tone: "warm", amount: "roomy" } as const;

  it("照影片長度和要講多少算秒數；字幕照時間排，服務端一定收", () => {
    const view = viewOf(edit(movie([40, 20]), ...say([5, "第二句"], [1, " 第一句 \n 換行 "])));
    const request = scriptRequest(view, { ...ask, about: "  全家去澎湖 " })!;
    expect(request).toEqual({ v: 1, about: "全家去澎湖", seconds: 36, tone: "warm", lines: ["第一句 換行", "第二句"] });
    expect(checkScriptRequest(request)).toEqual({ ok: true, value: request });
    expect(["full", "brief"].map((amount) => scriptRequest(view, { ...ask, amount: amount as "full" })!.seconds)).toEqual([57, 18]);
  });

  it("影片很短、很長、字幕很多都還在服務收的範圍裡；太長的說得出來", () => {
    expect(scriptRequest(viewOf(movie([3])), ask)!.seconds).toBe(5);
    const long = viewOf(edit(movie([1200]), ...Array.from({ length: 400 }, (_, index) => say([index * 3, "這裡的海水非常清澈適合浮潛"])[0]!).map((command, index) => ({ ...command, caption: { id: `c${index}`, start: index * 3, duration: 1, text: "這裡的海水非常清澈適合浮潛" } }) as EditCommand)));
    const request = scriptRequest(long, { ...ask, about: "字".repeat(MAX_SCRIPT_ABOUT_CHARS + 100) })!;
    expect(request.seconds).toBe(360);
    expect(request.lines.length).toBeLessThanOrEqual(MAX_SCRIPT_CAPTIONS);
    expect(request.lines.join("").length).toBeLessThanOrEqual(MAX_SCRIPT_CAPTION_CHARS);
    expect(checkScriptRequest(request).ok).toBe(true);
    expect([isScriptCut(long, "roomy"), isScriptCut(long, "brief"), isScriptCut(viewOf(movie([300])), "full")]).toEqual([true, false, false]);
  });

  it("沒有字幕、也沒寫在拍什麼：不送（AI 只能亂編）", () => {
    expect(scriptRequest(viewOf(movie([10])), { ...ask, about: "  " })).toBeNull();
  });

  it("送到 /narrate，回來的一句一行；不合格的不給一半", async () => {
    const request = scriptRequest(viewOf(movie([20])), ask)!;
    expect(scriptChars(request.seconds)).toBe(44);
    const service = fakeFetch(() => ok({ lines: ["今天帶你們去看海。", "【畫面：沙灘】海水真的很清。", "小朋友玩到不想回家。"] }));
    expect(await askScript(SETTINGS, request, { fetch: service.fetch })).toEqual({ script: "今天帶你們去看海。\n海水真的很清。\n小朋友玩到不想回家。", used: { day: 1, month: 1 }, limits: { day: 40, month: 400 } });
    expect(service.calls.map(({ url, body }) => [url, body])).toEqual([["https://cut-ai.example.workers.dev/narrate", request]]);
    await expect(askScript(SETTINGS, request, { fetch: fakeFetch(() => ok({ lines: ["太短"] })).fetch })).rejects.toMatchObject({ code: "ai_failed" });
    await expect(askScript(SETTINGS, request, { fetch: fakeFetch(() => failure(404, "not_found", "沒有這個功能")).fetch })).rejects.toMatchObject({ code: "outdated" });
  });
});

describe("從哪一句開始唸", () => {
  const lines = scriptLines("第一句。\n第二句。\n第三句。\n第四句。");
  const read = (...items: Array<[number, number]>): ReadLine[] => items.map(([line, until]) => ({ text: lines[line]!.text, until }));

  it("沒錄過從頭；分幾次錄接得下去；回頭重錄中間，從那一句開始", () => {
    expect(lineToStart(lines, [], 5)).toBe(0);
    const once = read([0, 2], [1, 4.5]);
    expect(lineToStart(lines, once, 4.6)).toBe(2);
    // 停止的時間比唸完早一點點，也算唸完了。
    expect(lineToStart(lines, once, 4.1)).toBe(2);
    expect(lineToStart(lines, once, 3)).toBe(1);
    expect(lineToStart(lines, once, 0)).toBe(0);
  });

  it("停下來的那一句唸了大半才算唸完", () => {
    expect([0, 0.5, 0.7, 1].map((share) => linesRead({ line: 2, share }))).toEqual([2, 2, 3, 3]);
  });

  it("整篇唸完了、或稿子改過：找得到的才算", () => {
    const all = read([0, 2], [1, 4], [2, 6], [3, 8]);
    expect(lineToStart(lines, all, 9)).toBe(0);
    const edited = scriptLines("新的開頭。\n第一句。\n第二句改了。\n第三句。");
    expect(lineToStart(edited, read([0, 2], [1, 4]), 5)).toBe(2);
  });

  it("重錄之後：這一段時間裡舊的不算，其他的留著", () => {
    const first = read([0, 2], [1, 4], [2, 6], [3, 8]);
    // 從第 2 秒重錄第二句，這次唸得慢，蓋到第 7 秒：舊的第三句已經被換掉了。
    const second = rememberRead(first, read([1, 6.5]), 2, 7);
    expect(second).toEqual([...read([0, 2], [3, 8]), ...read([1, 6.5])]);
    expect(lineToStart(lines, second, 7)).toBe(2);
    expect(rememberRead(first, [], 2, 7)).toEqual(read([0, 2], [3, 8]));
  });
});

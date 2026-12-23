import { MAX_PARTS, MAX_TRANSLATE_CHARS, MAX_TRANSLATE_LINES } from "@cut/director-protocol";
import type { CaptionView } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { edit, movie, viewOf } from "./testing";
import { failure, fakeFetch, ok, SETTINGS } from "./testingService";
import { askTranslation, clearTranslations, languageLabel, needsTranslation, translateJob, translationPlan, type Translated } from "./translate";

/** 三句字幕（故意不照時間順序加）；第三句已經有英文翻譯。 */
function talk() {
  return edit(
    movie([10]),
    { type: "add_caption", caption: { id: "b", text: "今天去澎湖", start: 2, duration: 2 } },
    { type: "add_caption", caption: { id: "a", text: " 大家好 ", start: 0, duration: 2 } },
    { type: "add_caption", caption: { id: "c", text: "出發", start: 4, duration: 1 } },
    { type: "update_caption", captionId: "c", patch: { translation: { text: "Let's go", language: "en" } } },
  );
}

const captions = (count: number, text: string) => Array.from({ length: count }, (_, index) => ({ id: `c${index}`, text, start: index, end: index + 1 }) as CaptionView);

describe("translateJob", () => {
  it("照時間排好送，只送編號和文字", () => {
    const { parts, tooLong, left } = translateJob(viewOf(talk()).captions, "en");
    expect(parts.map((part) => part.request)).toEqual([
      { v: 1, to: "en", part: { index: 1, count: 1 }, lines: [{ n: 1, t: "大家好" }, { n: 2, t: "今天去澎湖" }, { n: 3, t: "出發" }] },
    ]);
    expect(parts[0]!.lines.map((line) => line.id)).toEqual(["a", "b", "c"]);
    expect([tooLong, left]).toEqual([0, 0]);
  });

  it("空白的不送；太長的、超過這次上限的算出有幾句，不默默略過", () => {
    expect(translateJob([...captions(1, "  "), ...captions(1, "字".repeat(MAX_TRANSLATE_CHARS + 1))], "en")).toEqual({ parts: [], tooLong: 1, left: 0 });
    const { parts, left } = translateJob(captions(MAX_TRANSLATE_LINES * MAX_PARTS + 7, "好"), "ja");
    expect(parts).toHaveLength(MAX_PARTS);
    expect(parts.at(-1)!.request.part).toEqual({ index: MAX_PARTS, count: MAX_PARTS });
    expect(left).toBe(7);
  });
});

describe("askTranslation", () => {
  it("翻好一段就先給一段：後面的失敗時，前面的還在", async () => {
    const { parts } = translateJob(captions(MAX_TRANSLATE_LINES + 1, "你好"), "en");
    const service = fakeFetch((body) => {
      const { part, lines } = body as { part: { index: number }; lines: Array<{ n: number }> };
      return part.index === 1 ? ok({ lines: lines.map(({ n }) => ({ n, t: `Hello ${n}` })) }) : failure(429, "quota_day", "今天的 AI 次數用完了");
    });
    const got: Translated[] = [];
    const { failures } = await askTranslation(SETTINGS, "en", parts, (lines) => got.push(...lines), { fetch: service.fetch, sleep: async () => undefined });
    expect(service.calls.map((call) => call.url)).toEqual(["https://cut-ai.example.workers.dev/translate", "https://cut-ai.example.workers.dev/translate"]);
    expect(got).toHaveLength(MAX_TRANSLATE_LINES);
    expect(got[1]).toEqual({ id: "c1", source: "你好", text: "Hello 2" });
    expect(failures.map((item) => [item.index, item.message])).toEqual([[2, "今天的 AI 次數用完了"]]);
  });

  it("服務給的翻譯手機再檢查一次：少一句就不收", async () => {
    const { parts } = translateJob(captions(2, "你好"), "en");
    const service = fakeFetch(() => ok({ lines: [{ n: 1, t: "Hello" }] }));
    await expect(askTranslation(SETTINGS, "en", parts, () => undefined, { fetch: service.fetch })).rejects.toMatchObject({ code: "ai_failed", message: "AI 的回覆格式不對，這段沒有翻譯。" });
  });
});

describe("translationPlan", () => {
  const translated: Translated[] = [
    { id: "a", source: "大家好", text: "Hi everyone" },
    { id: "b", source: "今天去澎湖", text: "Off to Penghu" },
  ];

  it("一筆可以復原的修改；翻的時候改過字或刪掉的不套", () => {
    const plan = translationPlan(viewOf(talk()), "en", translated);
    expect(plan).toMatchObject({ applied: 2, changed: 0, command: { type: "batch", label: "翻譯成英文" } });
    const after = viewOf(edit(talk(), plan.command!));
    expect(after.captions.find((caption) => caption.id === "b")!.translation).toEqual({ text: "Off to Penghu", language: "en" });

    const changed = edit(talk(), { type: "update_caption", captionId: "a", patch: { text: "哈囉" } }, { type: "delete_caption", captionId: "b" });
    expect(translationPlan(viewOf(changed), "en", translated)).toEqual({ command: null, applied: 0, changed: 2 });
  });

  it("還沒有這種語言的才算要翻；拿掉全部翻譯", () => {
    const { captions } = viewOf(talk());
    expect(captions.filter((caption) => needsTranslation(caption, "en")).map((caption) => caption.id).sort()).toEqual(["a", "b"]);
    expect(captions.filter((caption) => needsTranslation(caption, "ja"))).toHaveLength(3);
    const cleared = edit(talk(), clearTranslations(viewOf(talk()))!);
    expect(viewOf(cleared).captions.some((caption) => caption.translation)).toBe(false);
    expect(clearTranslations(viewOf(cleared))).toBeNull();
  });

  it("語言代號顯示成中文，不認得的照原樣", () => {
    expect([languageLabel("ja"), languageLabel("fr")]).toEqual(["日文", "fr"]);
  });
});

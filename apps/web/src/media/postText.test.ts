import { describe, expect, it } from "vitest";
import { charCount, checkPostRequest, MAX_ABOUT_CHARS, MAX_POST_CHARS, MAX_POST_LINE_CHARS, MAX_POST_LINES } from "@cut/director-protocol";
import type { EditCommand } from "@cut/editor-core";
import { askPostText, forgetPostDraft, loadPostDraft, postBody, postRequest, sampleLines, savePostDraft } from "./postText";
import { edit, movie, viewOf } from "./testing";
import { failure, fakeFetch, ok, SETTINGS } from "./testingService";

const say = (...lines: ReadonlyArray<readonly [number, string]>) => lines.map(([start, text], index): EditCommand => ({ type: "add_caption", caption: { id: `line-${index}`, start, duration: 1, text } }));
const REPLY = { titles: ["澎湖三天怎麼玩", "帶小孩去澎湖", "澎湖必吃海鮮"], description: "帶兩個小孩去澎湖玩三天，海鮮、沙灘一次滿足。", hashtags: ["#澎湖", "#親子旅遊", "#海鮮"] };

describe("要送什麼", () => {
  it("短的全部送、照時間排；空白的不送", () => {
    const view = viewOf(edit(movie([20]), ...say([5, "第二句"], [1, "  第一句 \n 換行 "], [9, "第三句"])));
    expect(postRequest(view, "  去澎湖  ")).toEqual({ v: 1, about: "去澎湖", lines: ["第一句 換行", "第二句", "第三句"] });
  });

  it("很長的影片平均挑幾句：頭尾都在、照順序、不超過上限，服務端一定收", () => {
    for (const [count, length] of [[1000, 10], [130, 3], [90, 100], [60, 300], [2, 5000]] as const) {
      const texts = Array.from({ length: count }, (_, index) => `${index}`.padEnd(length, "字"));
      const picked = sampleLines(texts);
      expect(picked.length, `${count} 句 × ${length} 字`).toBeLessThanOrEqual(MAX_POST_LINES);
      expect(picked.reduce((sum, line) => sum + charCount(line), 0)).toBeLessThanOrEqual(MAX_POST_CHARS);
      expect(picked.every((line) => charCount(line) <= MAX_POST_LINE_CHARS)).toBe(true);
      const order = picked.map((line) => Number.parseInt(line, 10));
      expect(order).toEqual([...new Set(order)].sort((a, b) => a - b));
      expect([order[0], order.at(-1)]).toEqual([0, count - 1]);
      // 每兩句隔得差不多：不會只挑前面。
      const gaps = order.slice(1).map((value, index) => value - order[index]!);
      expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
      expect(checkPostRequest({ v: 1, about: "", lines: picked })).toMatchObject({ ok: true });
    }
  });

  it("沒有字幕：靠使用者寫的說明；兩個都沒有就不送（AI 只能亂編）", () => {
    const view = viewOf(movie([10]));
    expect(postRequest(view, "")).toBeNull();
    expect(postRequest(view, "字".repeat(500))!.about).toHaveLength(MAX_ABOUT_CHARS);
    expect([sampleLines(["  ", "只有一句", ""]), sampleLines(["", " "])]).toEqual([["只有一句"], []]);
  });
});

describe("草稿", () => {
  const storage = (value: string | null = null) => {
    const kept = { value };
    return { kept, getItem: () => kept.value, setItem: (_key: string, next: string) => void (kept.value = next), removeItem: () => void (kept.value = null) };
  };
  const draft = { about: "去澎湖", titles: ["一", "二", "三"], pick: 2, body: "簡介\n\n#澎湖" };
  const empty = { about: "", titles: [], pick: 0, body: "" };

  it("同一支影片讀得回來；別支的不會拿錯；專案刪掉就一起刪（別支的不刪）", () => {
    const box = storage();
    savePostDraft("a", draft, box);
    expect([loadPostDraft("a", box), loadPostDraft("b", box)]).toEqual([draft, empty]);
    forgetPostDraft("b", box);
    expect(loadPostDraft("a", box)).toEqual(draft);
    forgetPostDraft("a", box);
    expect([box.kept.value, loadPostDraft("a", box)]).toEqual([null, empty]);
  });

  it("壞掉的、存不進去的：當作沒有，不會讓匯出頁打不開", () => {
    for (const value of ["{", "3", '{"project":"a"}', '{"project":"a","titles":"x","pick":9,"body":3,"about":null}']) expect(loadPostDraft("a", storage(value)), value).toEqual(empty);
    expect(loadPostDraft("a", storage('{"project":"a","titles":["一",2,""],"pick":7,"body":"簡介"}'))).toEqual({ about: "", titles: ["一"], pick: 0, body: "簡介" });
    expect(() => savePostDraft("a", draft, { setItem: () => { throw new Error("QuotaExceededError"); } })).not.toThrow();
    expect([loadPostDraft("a", null), forgetPostDraft("a", null)]).toEqual([empty, undefined]);
  });
});

describe("askPostText", () => {
  const request = postRequest(viewOf(movie([10])), "去澎湖")!;

  it("送到 /describe，回來的標題、簡介、Hashtag 和用了幾次都給介面", async () => {
    const service = fakeFetch(() => ok(REPLY));
    const answer = await askPostText(SETTINGS, request, { fetch: service.fetch });
    expect(service.calls.map(({ url, body }) => [url, body])).toEqual([["https://cut-ai.example.workers.dev/describe", request]]);
    expect(answer).toEqual({ ...REPLY, used: { day: 1, month: 1 }, limits: { day: 40, month: 400 } });
    expect(postBody(answer)).toBe("帶兩個小孩去澎湖玩三天，海鮮、沙灘一次滿足。\n\n#澎湖 #親子旅遊 #海鮮");
  });

  it("回覆不合格、服務是舊版：說清楚，不給一半的東西", async () => {
    const short = fakeFetch(() => ok({ ...REPLY, titles: ["只有一個"] }));
    await expect(askPostText(SETTINGS, request, { fetch: short.fetch })).rejects.toMatchObject({ code: "ai_failed" });
    const old = fakeFetch(() => failure(404, "not_found", "沒有這個功能"));
    await expect(askPostText(SETTINGS, request, { fetch: old.fetch })).rejects.toMatchObject({ code: "outdated" });
  });
});

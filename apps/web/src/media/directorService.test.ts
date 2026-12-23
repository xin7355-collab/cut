import { MAX_LINES } from "@cut/director-protocol";
import { describe, expect, it, vi } from "vitest";
import { RETRY_DELAYS_MS, ServiceError } from "./aiService";
import { planParts, type Line } from "./director";
import { askDirector } from "./directorService";
import { failure, fakeFetch, ok, SETTINGS } from "./testingService";

function lines(count: number, prefix = "句子"): Line[] {
  return Array.from({ length: count }, (_, index) => ({ id: `c${index + 1}`, start: index * 2, end: index * 2 + 1.5, text: `${prefix}${index + 1}` }));
}

describe("askDirector", () => {
  // 每段 MAX_LINES 句：3 段。
  const parts = planParts(lines(MAX_LINES * 2 + 5), "highlights", null);

  it("一段一段送（不同時送），每段的編號換回那一段的句子；只送編號、秒數、文字", async () => {
    expect(parts).toHaveLength(3);
    const service = fakeFetch((body) => ok({ summary: `第${(body!.part as { index: number }).index}段`, remove: [{ from: 1, to: 2, why: "離題" }] }));
    const answer = await askDirector(SETTINGS, parts, { fetch: service.fetch });
    expect(service.maxInFlight()).toBe(1);
    expect(service.calls.map((call) => call.body)).toEqual(parts.map((part) => part.request));
    expect(Object.keys((service.calls[0]!.body!.lines as object[])[0]!)).toEqual(["n", "d", "t"]);
    expect([...answer.verdicts.keys()]).toEqual(["c1", "c2", `c${MAX_LINES + 1}`, `c${MAX_LINES + 2}`, `c${MAX_LINES * 2 + 1}`, `c${MAX_LINES * 2 + 2}`]);
    expect(answer.verdicts.get("c1")).toEqual({ reason: "離題", source: "ai" });
    expect(answer.summaries).toEqual(["第1段", "第2段", "第3段"]);
    expect(answer.failures).toEqual([]);
    expect(answer.used).toEqual({ day: 1, month: 1 });
  });

  it("連線斷掉：等 2 秒、4 秒再試同一段（指數退避），進度會說第幾次重試", async () => {
    let attempts = 0;
    const service = fakeFetch(() => {
      attempts += 1;
      if (attempts <= 2) throw new TypeError("Load failed");
      return ok({ summary: "", remove: [] });
    });
    const sleep = vi.fn(async () => undefined);
    const progress: unknown[] = [];
    await askDirector(SETTINGS, parts.slice(0, 1), { fetch: service.fetch, sleep, onProgress: (item) => progress.push(item) });
    expect(sleep.mock.calls).toEqual(RETRY_DELAYS_MS.map((ms) => [ms]));
    expect(progress).toEqual([{ part: 1, parts: 1, retry: 0 }, { part: 1, parts: 1, retry: 1 }, { part: 1, parts: 1, retry: 2 }]);

    const down = fakeFetch(() => { throw new TypeError("Load failed"); });
    await expect(askDirector(SETTINGS, parts.slice(0, 1), { fetch: down.fetch, sleep })).rejects.toMatchObject({ code: "network" });
    expect(down.calls).toHaveLength(1 + RETRY_DELAYS_MS.length);
  });

  it("某一段 AI 回不出合格的建議：跳過那段、說是哪一段，其他段照用；手機這邊也會擋超出範圍的編號", async () => {
    const service = fakeFetch((body) => {
      const index = (body!.part as { index: number }).index;
      if (index === 2) return Response.json({ ok: false, code: "ai_failed", message: "AI 這次沒有回覆可用的結果" });
      if (index === 3) return ok({ summary: "", remove: [{ from: 1, to: 999, why: "亂講" }] });
      return ok({ summary: "", remove: [{ from: 3, to: 3, why: "重複" }] });
    });
    const answer = await askDirector(SETTINGS, parts, { fetch: service.fetch });
    expect([...answer.verdicts.keys()]).toEqual(["c3"]);
    expect(answer.failures.map((item) => [item.index, item.message])).toEqual([
      [2, "AI 這次沒有回覆可用的結果"],
      [3, "AI 的回覆格式不對，這段沒有建議。"],
    ]);
    expect(answer.failures[0]!.start).toBe(parts[1]!.lines[0]!.start);
  });

  it("每一段都失敗：丟錯誤，不交出空的結果", async () => {
    const service = fakeFetch(() => Response.json({ ok: false, code: "ai_failed", message: "AI 這次沒有回覆可用的結果" }));
    await expect(askDirector(SETTINGS, parts, { fetch: service.fetch })).rejects.toBeInstanceOf(ServiceError);
  });

  it("次數用完：第一段就用完直接說；中途用完保留前面的結果，沒送出的段落記成失敗", async () => {
    const quota = "今天的 AI 次數（40 次）用完了，明天（台灣時間 0 點）恢復。";
    const first = fakeFetch(() => failure(429, "quota_day", quota));
    await expect(askDirector(SETTINGS, parts, { fetch: first.fetch, sleep: async () => undefined })).rejects.toMatchObject({ code: "quota_day", message: quota });
    expect(first.calls).toHaveLength(1);

    const later = fakeFetch((body) => ((body!.part as { index: number }).index === 1 ? ok({ summary: "", remove: [{ from: 1, to: 1, why: "寒暄" }] }) : failure(429, "quota_day", quota)));
    const answer = await askDirector(SETTINGS, parts, { fetch: later.fetch, sleep: async () => undefined });
    expect([...answer.verdicts.keys()]).toEqual(["c1"]);
    expect(answer.failures.map((item) => item.index)).toEqual([2, 3]);
    expect(answer.failures[0]!.message).toBe(quota);
    expect(later.calls).toHaveLength(2);
  });

  it("按取消：停在目前這段，不再送下一段", async () => {
    const controller = new AbortController();
    const service = fakeFetch((_body, init) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      controller.abort();
    }));
    await expect(askDirector(SETTINGS, parts, { fetch: service.fetch, signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(service.calls).toHaveLength(1);
  });
});

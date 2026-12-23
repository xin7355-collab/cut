import { describe, expect, it } from "vitest";
import type { FilmFacts } from "@cut/director-protocol";
import { askOrders } from "./ordersService";
import { failure, fakeFetch, ok, SETTINGS } from "./testingService";

const FILM: FilmFacts = { seconds: 42, clips: 3, captions: false, music: true };

describe("askOrders", () => {
  it("只送那句話和影片的長度、段數、有沒有字幕和音樂；同一件事說兩次留最後的", async () => {
    const service = fakeFetch(() => ok({ orders: [{ do: "style", style: "vlog" }, { do: "delete_clip", clip: 2 }, { do: "style", style: "cinema" }], cannot: "不能換演員" }));
    const answer = await askOrders(SETTINGS, "  弄得有感覺一點，中間那段不要  ", FILM, { fetch: service.fetch });
    expect(service.calls.map(({ url, body }) => [url, body])).toEqual([["https://cut-ai.example.workers.dev/orders", { v: 1, text: "弄得有感覺一點，中間那段不要", film: FILM }]]);
    expect(answer).toEqual({ orders: [{ do: "delete_clip", clip: 2 }, { do: "style", style: "cinema" }], cannot: "不能換演員", used: { day: 1, month: 1 }, limits: { day: 40, month: 400 } });
  });

  it("沒有的片段、超出影片的時間：手機這邊再擋一次，不照著剪", async () => {
    const service = fakeFetch(() => ok({ orders: [{ do: "delete_clip", clip: 9 }], cannot: "" }));
    await expect(askOrders(SETTINGS, "刪掉第九段", FILM, { fetch: service.fetch })).rejects.toMatchObject({ code: "ai_failed" });
  });

  it("次數用完：說明照服務給的，不重試", async () => {
    const service = fakeFetch(() => failure(429, "quota_day", "今天的 AI 次數用完了，明天再用。"));
    await expect(askOrders(SETTINGS, "更有活力", FILM, { fetch: service.fetch })).rejects.toThrow("今天的 AI 次數用完了");
    expect(service.calls).toHaveLength(1);
  });
});

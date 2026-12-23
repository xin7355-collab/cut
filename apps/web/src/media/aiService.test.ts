import { describe, expect, it } from "vitest";
import { AI_PASSCODE_KEY, AI_URL_KEY, checkService, groupLines, loadServiceSettings, normalizeServiceUrl, saveServiceSettings } from "./aiService";
import { failure, fakeFetch, SETTINGS } from "./testingService";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe("服務網址與設定", () => {
  it("只收 https 的網站根網址（本機測試可用 http://localhost）", () => {
    expect(normalizeServiceUrl(" https://cut-ai.abc.workers.dev/ ")).toBe("https://cut-ai.abc.workers.dev");
    expect(normalizeServiceUrl("http://localhost:8787")).toBe("http://localhost:8787");
    expect(normalizeServiceUrl("")).toBe("");
    expect(normalizeServiceUrl("http://cut-ai.abc.workers.dev")).toBeNull();
    expect(normalizeServiceUrl("https://evil.example/collect")).toBeNull();
    expect(normalizeServiceUrl("https://cut-ai.abc.workers.dev/?x=1")).toBeNull();
    expect(normalizeServiceUrl("cut-ai.abc.workers.dev")).toBeNull();
  });

  it("自己填的網址優先，沒填用部署時寫進網頁的；看不懂的舊值當沒填", () => {
    expect(loadServiceSettings(memoryStorage(), "https://built.in")).toEqual({ url: "https://built.in", customUrl: "", passcode: "" });
    const storage = memoryStorage({ [AI_URL_KEY]: "https://mine.example", [AI_PASSCODE_KEY]: " pass-with-spaces \n" });
    expect(loadServiceSettings(storage, "https://built.in")).toEqual({ url: "https://mine.example", customUrl: "https://mine.example", passcode: "pass-with-spaces" });
    expect(loadServiceSettings(memoryStorage({ [AI_URL_KEY]: "http://bad.example" }), "").url).toBe("");
    expect(loadServiceSettings(null, "https://built.in").url).toBe("https://built.in");
  });

  it("儲存：清空就刪掉；存不進去（私密瀏覽）回 false", () => {
    const storage = memoryStorage({ [AI_URL_KEY]: "https://old.example" });
    expect(saveServiceSettings({ customUrl: "", passcode: "abcdefghijklm" }, storage)).toBe(true);
    expect([...storage.map.entries()]).toEqual([[AI_PASSCODE_KEY, "abcdefghijklm"]]);
    const broken = { setItem: () => { throw new Error("QuotaExceededError"); }, removeItem: () => undefined };
    expect(saveServiceSettings({ customUrl: "", passcode: "x" }, broken)).toBe(false);
  });
});

describe("checkService", () => {
  it("通關密語放在標頭（不在網址），回報供應商、模型數、次數", async () => {
    const service = fakeFetch(() => Response.json({ ok: true, v: 1, provider: "groq", models: 4, used: { day: 2, month: 9 }, limits: { day: 40, month: 400 } }));
    await expect(checkService(SETTINGS, { fetch: service.fetch })).resolves.toEqual({
      provider: "groq", models: 4, used: { day: 2, month: 9 }, limits: { day: 40, month: 400 }, versionMatches: true,
    });
    const [call] = service.calls;
    expect(call!.url).toBe("https://cut-ai.example.workers.dev/check");
    expect(new Headers(call!.init.headers).get("Authorization")).toBe("Bearer correct-horse-battery");
    expect(call!.url).not.toContain("correct-horse");
  });

  it("錯誤用服務給的中文說明；網址填錯（回網頁）時說要檢查網址；還沒設定就不送", async () => {
    const denied = fakeFetch(() => failure(401, "unauthorized", "通關密語不對：到「AI 服務設定」重新輸入。"));
    await expect(checkService(SETTINGS, { fetch: denied.fetch })).rejects.toMatchObject({ code: "unauthorized", message: expect.stringContaining("通關密語不對") });
    // 網頁會自動更新、服務要重新部署才會：路徑不存在就是服務太舊，不是使用者做錯了什麼。
    const outdated = fakeFetch(() => failure(404, "not_found", "沒有這個路徑"));
    await expect(checkService(SETTINGS, { fetch: outdated.fetch })).rejects.toMatchObject({ code: "outdated", message: expect.stringContaining("Deploy AI service") });
    const html = fakeFetch(() => new Response("<html>Not our service</html>", { status: 200 }));
    await expect(checkService(SETTINGS, { fetch: html.fetch })).rejects.toMatchObject({ code: "bad_response", message: expect.stringContaining("網址") });
    const unused = fakeFetch(() => Response.json({}));
    await expect(checkService({ ...SETTINGS, url: "" }, { fetch: unused.fetch })).rejects.toMatchObject({ code: "not_set" });
    await expect(checkService({ ...SETTINGS, passcode: "" }, { fetch: unused.fetch })).rejects.toMatchObject({ code: "no_passcode" });
    // 中文、彎引號的密語瀏覽器根本送不出去（丟的錯和斷線一樣）：先擋下並說原因，不當成網路問題重試。
    for (const passcode of ["掌鏡的通關密語一二三四五", "it’s-my-passcode-2026"]) {
      await expect(checkService({ ...SETTINGS, passcode }, { fetch: unused.fetch }))
        .rejects.toMatchObject({ code: "bad_passcode", retryable: false, message: expect.stringContaining("只能用英文字母、數字和符號") });
    }
    expect(unused.calls).toHaveLength(0);
    const old = fakeFetch(() => Response.json({ ok: true, v: 0, provider: "groq", models: 1, used: { day: 0, month: 0 }, limits: { day: 1, month: 1 } }));
    expect((await checkService(SETTINGS, { fetch: old.fetch })).versionMatches).toBe(false);
  });
});

describe("groupLines", () => {
  const group = (texts: string[], maxLines: number, maxChars: number) => groupLines(texts, maxLines, maxChars, (text) => text);

  it("照句數、字數的上限切，順序不變；一句就超過上限的自己一段", () => {
    expect(group([], 2, 10)).toEqual([]);
    expect(group(["一", "二", "三"], 2, 10)).toEqual([["一", "二"], ["三"]]);
    expect(group(["一二三", "四五", "六", "七"], 9, 5)).toEqual([["一二三", "四五"], ["六", "七"]]);
    expect(group(["一", "二三四五六七", "八"], 9, 5)).toEqual([["一"], ["二三四五六七"], ["八"]]);
    // emoji 算一個字（和服務端檢查同一個算法）。
    expect(group(["😀😀", "😀"], 9, 3)).toEqual([["😀😀", "😀"]]);
  });
});

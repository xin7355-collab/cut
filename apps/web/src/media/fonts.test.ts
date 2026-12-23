import { describe, expect, it } from "vitest";
import { EDITKIN_DEFAULT_CAPTION_STYLE, type CaptionLook, type CaptionView, type GraphicView } from "@cut/project-adapter";
import { captionDrawStyle, type CaptionDrawStyle } from "./captions";
import {
  BUNDLED_FAMILIES, FONT_SLICES, WEIGHTS, bundledFamily, fontNotes, fontRequests, loadFonts, withoutFamilies,
  type CreateFace, type FontFaceLike, type FontSetLike,
} from "./fonts";

interface FakeFace extends FontFaceLike {
  status: string;
  family: string;
  url: string;
  weight: string;
}

/** 假的 document.fonts：記錄登記、刪除與 load() 的呼叫，load() 的結果由測試決定。 */
class FakeFontSet implements FontSetLike {
  readonly faces = new Set<FakeFace>();
  readonly calls: Array<{ font: string; text: string | undefined }> = [];
  added = 0;
  deleted = 0;
  result: () => Promise<FontFaceLike[]> = async () => [];

  add(face: FontFaceLike) {
    this.faces.add(face as FakeFace);
    this.added += 1;
  }

  delete(face: FontFaceLike) {
    this.deleted += 1;
    return this.faces.delete(face as FakeFace);
  }

  load(font: string, text?: string) {
    this.calls.push({ font, text });
    return this.result();
  }
}

const createFace: CreateFace = (family, url, descriptors) => ({ status: "unloaded", family, url, weight: descriptors.weight, load: async () => undefined }) as FakeFace;

function style(patch: Partial<CaptionDrawStyle> = {}): CaptionDrawStyle {
  return { ...captionDrawStyle({ captionStyle: { ...EDITKIN_DEFAULT_CAPTION_STYLE } })!, ...patch };
}

const title = (text: string, fontFamily = "Noto Sans TC", fontWeight = 700) => ({ text, fontFamily, fontWeight }) as GraphicView;

const caption = (text: string, translation?: string, look: CaptionLook | null = null) => ({ text, translation: translation === undefined ? null : { text: translation }, look }) as CaptionView;

describe("內建字型：打包的檔案", () => {
  it("黑體、明體各兩個字重都有完整 108 片，不含沒切片的整包繁中", () => {
    expect(FONT_SLICES).toHaveLength(108);
    expect(FONT_SLICES.map((slice) => slice.id)).toEqual(expect.arrayContaining(["0", "123", "latin", "latin-ext"]));
    for (const slice of FONT_SLICES) {
      expect(slice.unicodeRange).toMatch(/^U\+[0-9a-f]/i);
      for (const family of BUNDLED_FAMILIES) {
        for (const weight of WEIGHTS) expect(slice.urls[family][weight], `${family} ${weight} 第 ${slice.id} 片`).toMatch(/\.woff2/);
      }
    }
    expect(FONT_SLICES.some((slice) => slice.id.includes("chinese-traditional"))).toBe(false);
  });

  it("字型名稱不分大小寫、可以帶引號；不是內建的回傳 null", () => {
    expect(bundledFamily(' "noto serif tc" ')).toBe("Noto Serif TC");
    expect(bundledFamily("Noto Sans TC")).toBe("Noto Sans TC");
    expect(bundledFamily("Microsoft JhengHei")).toBeNull();
    expect(bundledFamily("")).toBeNull();
  });
});

describe("字幕、字卡會用到的字型與字", () => {
  it("主字幕與翻譯同字型同字重就合併成一組；重複的字只留一個，換行拿掉、空白留著", () => {
    const requests = fontRequests(style({ bold: true }), [caption("你好 你好\n世界", "Hi you"), caption("你好")]);
    expect(requests).toEqual([{ family: "Noto Sans TC", weight: 700, italic: false, text: "你好 世界Hiyou" }]);
  });

  it("翻譯用不同字型或字重時分成兩組；不是粗體就是 400", () => {
    const requests = fontRequests(style({ bold: false, translation: { ...style().translation, fontFamily: "Noto Serif TC", bold: true } }), [caption("早安", "Day")]);
    expect(requests).toEqual([
      { family: "Noto Sans TC", weight: 400, italic: false, text: "早安" },
      { family: "Noto Serif TC", weight: 700, italic: false, text: "Day" },
    ]);
  });

  it("沒有字幕、只有空白，或沒有翻譯時，不會多要一組", () => {
    expect(fontRequests(style(), [])).toEqual([]);
    expect(fontRequests(style(), [caption("   \n ")])).toEqual([]);
    expect(fontRequests(style({ translation: { ...style().translation, fontFamily: "Noto Serif TC" } }), [caption("只有主字幕", "  ")])).toHaveLength(1);
    expect(fontRequests(null, [caption("沒有字幕樣式的專案")])).toEqual([]);
    // 字幕分頁傳的是專案的樣式（沒有翻譯欄位）。
    expect(fontRequests({ fontFamily: "Noto Serif TC", bold: false, italic: true }, [caption("斜體")])).toEqual([{ family: "Noto Serif TC", weight: 400, italic: true, text: "斜體" }]);
  });
});

describe("單句自己的字型", () => {
  it("換了字型、粗細的那幾句分開下載；只換顏色的和其他句一起", () => {
    const captions = [caption("平常"), caption("重點", undefined, { bold: true }), caption("明體", undefined, { fontFamily: "Noto Serif TC" }), caption("紅字", undefined, { color: "#FF0000" })];
    expect(fontRequests(style({ bold: false }), captions)).toEqual([
      { family: "Noto Sans TC", weight: 400, italic: false, text: "平常紅字" },
      { family: "Noto Sans TC", weight: 700, italic: false, text: "重點" },
      { family: "Noto Serif TC", weight: 400, italic: false, text: "明體" },
    ]);
  });
});

describe("字卡的字型", () => {
  it("和字幕同字型同字重的併成一組一起下載；字重 600 以上算粗體", () => {
    expect(fontRequests(style({ bold: true }), [caption("字幕")], [title("標題字")])).toEqual([{ family: "Noto Sans TC", weight: 700, italic: false, text: "標題字幕" }]);
    expect(fontRequests(null, [], [title("細", "Noto Serif TC", 500), title("粗", "Noto Serif TC", 600)])).toEqual([
      { family: "Noto Serif TC", weight: 400, italic: false, text: "細" },
      { family: "Noto Serif TC", weight: 700, italic: false, text: "粗" },
    ]);
  });
});

describe("下載字型", () => {
  it("第一次用到某個字型時才登記它的所有切片（不下載），之後不重複登記；load() 只寫這一個字型名稱", async () => {
    const fonts = new FakeFontSet();
    const report = await loadFonts([{ family: "Noto Serif TC", weight: 700, italic: true, text: "字幕" }], { timeoutMs: 1000, fontSet: fonts, createFace });
    expect(report).toEqual({ failed: [], notBundled: [] });
    expect(fonts.added).toBe(108 * 2);
    expect([...fonts.faces].every((face) => face.family === "Noto Serif TC" && face.status === "unloaded")).toBe(true);
    expect(fonts.calls).toEqual([{ font: 'italic 700 16px "Noto Serif TC"', text: "字幕" }]);
    await loadFonts([{ family: "noto serif tc", weight: 400, italic: false, text: "再一次" }], { timeoutMs: 1000, fontSet: fonts, createFace });
    expect(fonts.added).toBe(108 * 2);
  });

  it("下載失敗、等太久、或回來的字型不是「已載入」都算沒下載成功", async () => {
    const request = [{ family: "Noto Sans TC", weight: 400 as const, italic: false, text: "字" }];
    const rejecting = new FakeFontSet();
    rejecting.result = () => Promise.reject(new DOMException("A network error occurred.", "NetworkError"));
    expect(await loadFonts(request, { timeoutMs: 1000, fontSet: rejecting, createFace })).toEqual({ failed: ["Noto Sans TC"], notBundled: [] });

    const hanging = new FakeFontSet();
    hanging.result = () => new Promise(() => undefined);
    expect((await loadFonts(request, { timeoutMs: 20, fontSet: hanging, createFace })).failed).toEqual(["Noto Sans TC"]);

    const broken = new FakeFontSet();
    broken.result = async () => [{ status: "error", load: async () => undefined }];
    expect((await loadFonts(request, { timeoutMs: 1000, fontSet: broken, createFace })).failed).toEqual(["Noto Sans TC"]);

    // 沒有字型載入功能的瀏覽器：沒辦法保證字型到了，當作沒下載成功（輸出改用系統字型，前後一致）。
    expect((await loadFonts(request, { timeoutMs: 1000, fontSet: null })).failed).toEqual(["Noto Sans TC"]);
  });

  it("按取消就立刻停下來（丟出 AbortError），不等字型", async () => {
    const fonts = new FakeFontSet();
    fonts.result = () => new Promise(() => undefined);
    const controller = new AbortController();
    const pending = loadFonts([{ family: "Noto Sans TC", weight: 400, italic: false, text: "字" }], { timeoutMs: 60_000, signal: controller.signal, fontSet: fonts, createFace });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });

  it("要求重試時，只把同字型、同字重、上次失敗的切片換成新的再下載；預覽（不重試）不動它們", async () => {
    const fonts = new FakeFontSet();
    const request = { family: "Noto Sans TC", weight: 700 as const, italic: false, text: "字" };
    await loadFonts([request], { timeoutMs: 1000, fontSet: fonts, createFace });
    const faces = [...fonts.faces];
    const failed700 = faces.filter((face) => face.weight === "700").slice(0, 3);
    const failed400 = faces.find((face) => face.weight === "400")!;
    for (const face of [...failed700, failed400]) face.status = "error";

    await loadFonts([request], { timeoutMs: 1000, fontSet: fonts, createFace });
    expect(fonts.deleted).toBe(0);

    await loadFonts([request], { timeoutMs: 1000, fontSet: fonts, createFace, retryFailed: true });
    expect(fonts.deleted).toBe(3);
    expect(fonts.faces.size).toBe(108 * 2);
    for (const face of failed700) expect(fonts.faces.has(face)).toBe(false);
    expect(fonts.faces.has(failed400), "400 的失敗切片這次沒用到，不動").toBe(true);
    expect([...fonts.faces].filter((face) => face.status === "error")).toEqual([failed400]);
  });

  it("不是內建的字型不下載，回報「手機上可能沒有」；通用字型與 iPhone 內建的蘋方不用提醒", async () => {
    const fonts = new FakeFontSet();
    const report = await loadFonts([
      { family: "Microsoft JhengHei", weight: 400, italic: false, text: "字" },
      { family: "PingFang TC", weight: 400, italic: false, text: "字" },
      { family: "sans-serif", weight: 700, italic: false, text: "字" },
    ], { timeoutMs: 1000, fontSet: fonts, createFace });
    expect(report).toEqual({ failed: [], notBundled: ["Microsoft JhengHei"] });
    expect(fonts.added).toBe(0);
    expect(fonts.calls).toEqual([]);
  });
});

describe("字型的說明與備援", () => {
  it("說明寫出是哪個字型、可以怎麼做；沒問題時沒有說明", () => {
    expect(fontNotes({ failed: [], notBundled: [] })).toEqual([]);
    const [failed, notBundled] = fontNotes({ failed: ["Noto Serif TC"], notBundled: ["Microsoft JhengHei"] });
    expect(failed).toContain("字型「Noto Serif TC」沒下載成功");
    expect(failed).toContain("連上網路後再輸出一次");
    expect(notBundled).toContain("「Microsoft JhengHei」不是這個網頁內建的字型");
  });

  it("下載失敗的字型整支片都改用系統字型（主字幕與翻譯分開判斷），其他設定不變", () => {
    const original = style({ fontFamily: "Noto Serif TC", translation: { ...style().translation, fontFamily: "Noto Sans TC" } });
    const result = withoutFamilies({ captionStyle: original, captions: [], graphics: [] }, ["Noto Serif TC"]).captionStyle!;
    expect(result.fontFamily).toBe("");
    expect(result.translation.fontFamily).toBe("Noto Sans TC");
    expect({ ...result, fontFamily: original.fontFamily }).toEqual(original);
    expect(withoutFamilies({ captionStyle: style({ fontFamily: ' "noto serif tc"' }), captions: [], graphics: [] }, ["Noto Serif TC"]).captionStyle!.fontFamily).toBe("");
  });

  it("字卡也一樣：只有用到失敗字型的那幾張改用系統字型；沒有字幕樣式的專案不會壞掉；都成功時原封不動", () => {
    const plan = { captionStyle: null, captions: [], graphics: [title("標題", "Noto Serif TC"), title("價格", "Noto Sans TC")], other: 1 };
    const result = withoutFamilies(plan, ["Noto Serif TC"]);
    expect(result.graphics.map((graphic) => graphic.fontFamily)).toEqual(["", "Noto Sans TC"]);
    expect(result).toMatchObject({ captionStyle: null, other: 1 });
    expect(withoutFamilies(plan, [])).toBe(plan);
  });

  it("單句自己選的字型也一樣；沒選字型的那幾句原封不動", () => {
    const captions = [caption("一", undefined, { fontFamily: "Noto Serif TC", bold: true }), caption("二", undefined, { color: "#FF0000" }), caption("三")];
    const result = withoutFamilies({ captionStyle: style(), captions, graphics: [] }, ["Noto Serif TC"]);
    expect(result.captions.map((item) => item.look)).toEqual([{ fontFamily: "", bold: true }, { color: "#FF0000" }, null]);
    expect(result.captions[1]).toBe(captions[1]);
  });
});

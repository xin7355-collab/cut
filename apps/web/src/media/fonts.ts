import unicodeRanges from "@fontsource/noto-sans-tc/unicode.json";
import type { CaptionView, GraphicView } from "@cut/project-adapter";
import { normalizeFamily, type CaptionDrawStyle, type CaptionItem, type TextStyle } from "./captions";

/**
 * 字幕、字卡的內建字型：Google 的 Noto Sans TC（黑體）與 Noto Serif TC（明體），經 Fontsource 打包（OFL-1.1，授權全文附在
 * third-party-licenses.txt）。Editkin 預設用 Noto Sans TC，但 iPhone 沒有這兩套字型：不打包的話，手機會默默改用蘋方，
 * 選「Noto Serif TC」也不會變，換行位置也和電腦上不同。
 *
 * 每套字型依 unicode-range 切成 108 片，用到哪些字才下載哪幾片：一部片幾百個字約幾百 KB，不必下載整套好幾 MB。
 * 四組（黑體／明體 × 一般／粗體）切法完全相同，共用一份 unicode.json。
 *
 * 不用 Fontsource 附的 CSS，改用 FontFace 自己登記，有三個原因：
 * 1. CSS 一個字重就 116 KB（四組近 0.5 MB），放進首頁太重；這裡只在用到字幕時才載入。
 * 2. CSS 會連帶打包 woff 備援檔（多十幾 MB），iOS 16.4 以上的 Safari 都支援 woff2，用不到。
 * 3. CSS 登記的字型下載失敗一次就永遠是「失敗」，要重新整理頁面才會再試——在 iPhone 上重新整理要重選影片。
 *    自己登記的可以換一個新的 FontFace 重試，網路恢復後再按一次輸出就好。
 */
const FILES = import.meta.glob(
  [
    "../../../../node_modules/@fontsource/noto-sans-tc/files/noto-sans-tc-*-{400,700}-normal.woff2",
    "../../../../node_modules/@fontsource/noto-serif-tc/files/noto-serif-tc-*-{400,700}-normal.woff2",
    // 這一個是沒切片的整包繁中（數 MB），CSS 也沒用到它。
    "!**/*-chinese-traditional-*",
  ],
  { query: "?url", import: "default", eager: true },
) as Record<string, string>;

export const BUNDLED_FAMILIES = ["Noto Sans TC", "Noto Serif TC"] as const;
export type BundledFamily = (typeof BUNDLED_FAMILIES)[number];
const SLUGS: Record<BundledFamily, string> = { "Noto Sans TC": "noto-sans-tc", "Noto Serif TC": "noto-serif-tc" };
export const WEIGHTS = [400, 700] as const;
export type Weight = (typeof WEIGHTS)[number];

/** CSS 的通用字型名稱（一定有），以及 iPhone 本來就有的中文字型：用它們不必提醒「手機上可能沒有」。 */
const ALWAYS_AVAILABLE = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "pingfang tc", "pingfang sc", "pingfang hk", "heiti tc", "heiti sc"]);

export interface FontSlice {
  id: string;
  unicodeRange: string;
  urls: Record<BundledFamily, Record<Weight, string>>;
}

/** 檔名 → 網址（Vite 打包後檔名帶雜湊）。用檔名比對，不依賴 glob 傳回的路徑長什麼樣子。 */
function buildSlices(files: Record<string, string>): FontSlice[] {
  const byName = new Map<string, string>();
  for (const [path, url] of Object.entries(files)) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    byName.set(name, url);
  }
  return Object.entries(unicodeRanges as Record<string, string>).map(([key, unicodeRange]) => {
    const id = key.replace(/^\[(\d+)\]$/, "$1");
    const urls = {} as FontSlice["urls"];
    for (const family of BUNDLED_FAMILIES) {
      urls[family] = {} as Record<Weight, string>;
      for (const weight of WEIGHTS) urls[family][weight] = byName.get(`${SLUGS[family]}-${id}-${weight}-normal.woff2`) ?? "";
    }
    return { id, unicodeRange, urls };
  });
}

export const FONT_SLICES: readonly FontSlice[] = buildSlices(FILES);

export function bundledFamily(family: string): BundledFamily | null {
  const wanted = normalizeFamily(family).toLowerCase();
  return BUNDLED_FAMILIES.find((name) => name.toLowerCase() === wanted) ?? null;
}

export interface FontRequest {
  family: string;
  weight: Weight;
  italic: boolean;
  /** 要畫的字（去掉重複）：瀏覽器照這些字挑要下載的切片。 */
  text: string;
}

type FontSource = Pick<TextStyle, "fontFamily" | "bold" | "italic">;

/** 去掉重複的字；空白要留著（空白在拉丁字母那一片，沒下載的話寬度會照別的字型算，換行就不準）。 */
function uniqueChars(texts: Iterable<string>): string {
  const chars = new Set<string>();
  for (const text of texts) for (const char of text) if (char !== "\n" && char !== "\r") chars.add(char);
  return [...chars].join("");
}

type FontGroup = { style: FontSource; texts: string[] };
type CaptionFonts = FontSource & { translation?: FontSource };
/** 一段要用網頁字型畫的字：字卡、並排標的字。 */
export type TitleFonts = Pick<GraphicView, "text" | "fontFamily" | "fontWeight">;

/** 字幕（主字幕照每一句自己的樣式、翻譯一組）與字卡會用到的字型與字；同字型同字重合併成一組。沒有字就不用下載。 */
export function fontRequests(style: CaptionFonts | null, captions: readonly CaptionItem[], titles: readonly TitleFonts[] = []): FontRequest[] {
  const groups: FontGroup[] = titles.map((title) => ({ style: { fontFamily: title.fontFamily, bold: title.fontWeight >= 600, italic: false }, texts: [title.text] }));
  if (style) {
    groups.push({ style, texts: captions.filter((caption) => !caption.look).map((caption) => caption.text) });
    for (const { look, text } of captions) if (look) groups.push({ style: { ...style, ...look }, texts: [text] });
    const translations = captions.map((caption) => caption.translation?.text ?? "").filter((text) => text.trim());
    if (style.translation && translations.length) groups.push({ style: style.translation, texts: translations });
  }
  const merged = new Map<string, FontRequest & { texts: string[] }>();
  for (const group of groups) {
    const family = normalizeFamily(group.style.fontFamily);
    const weight: Weight = group.style.bold ? 700 : 400;
    const key = `${family.toLowerCase()}|${weight}|${group.style.italic}`;
    const entry = merged.get(key) ?? { family, weight, italic: group.style.italic, text: "", texts: [] };
    entry.texts.push(...group.texts);
    merged.set(key, entry);
  }
  return [...merged.values()]
    .map(({ texts, ...request }) => ({ ...request, text: uniqueChars(texts) }))
    .filter((request) => request.family && request.text.trim());
}

/** FontFace 與 document.fonts 裡會用到的部分：測試時可以換成假的。 */
export interface FontFaceLike {
  readonly status: string;
  load(): Promise<unknown>;
}

export interface FontSetLike {
  add(face: FontFaceLike): unknown;
  delete(face: FontFaceLike): boolean;
  load(font: string, text?: string): Promise<FontFaceLike[]>;
}

export type CreateFace = (family: BundledFamily, url: string, descriptors: { weight: string; style: string; display: string; unicodeRange: string }) => FontFaceLike;

const createFontFace: CreateFace = (family, url, descriptors) => {
  const face = new FontFace(family, `url("${url}") format("woff2")`, descriptors as FontFaceDescriptors);
  // 下載失敗時 loaded 會 reject：由 loadFonts 回報，這裡不要變成主控台的「未處理的錯誤」。
  face.loaded.catch(() => undefined);
  return face;
};

/** 每個 document.fonts 各自記住登記過哪些字型（測試用的假字型集也互不干擾）。 */
class FontRegistry {
  private readonly faces = new Map<string, { face: FontFaceLike; family: BundledFamily; weight: Weight; slice: FontSlice }>();
  private readonly registered = new Set<BundledFamily>();

  constructor(private readonly fontSet: FontSetLike, private readonly createFace: CreateFace) {}

  /** 只登記不下載：之後畫面上的字或 load() 用到哪一片，瀏覽器才下載哪一片。 */
  register(family: BundledFamily): void {
    if (this.registered.has(family)) return;
    this.registered.add(family);
    for (const slice of FONT_SLICES) {
      for (const weight of WEIGHTS) {
        const url = slice.urls[family][weight];
        if (!url) continue;
        this.add({ family, weight, slice, face: this.make(family, weight, slice, url) });
      }
    }
  }

  /** 上次下載失敗的切片換成新的 FontFace，下一次 load() 才會真的再下載（同一個 FontFace 失敗後不會重試）。 */
  replaceFailed(family: BundledFamily, weight: Weight): void {
    for (const entry of this.faces.values()) {
      if (entry.family !== family || entry.weight !== weight || entry.face.status !== "error") continue;
      this.fontSet.delete(entry.face);
      this.add({ ...entry, face: this.make(family, weight, entry.slice, entry.slice.urls[family][weight]) });
    }
  }

  private make(family: BundledFamily, weight: Weight, slice: FontSlice, url: string): FontFaceLike {
    return this.createFace(family, url, { weight: String(weight), style: "normal", display: "swap", unicodeRange: slice.unicodeRange });
  }

  private add(entry: { face: FontFaceLike; family: BundledFamily; weight: Weight; slice: FontSlice }): void {
    this.faces.set(`${entry.family}|${entry.weight}|${entry.slice.id}`, entry);
    this.fontSet.add(entry.face);
  }
}

const registries = new WeakMap<FontSetLike, FontRegistry>();

function registryFor(fontSet: FontSetLike, createFace: CreateFace): FontRegistry {
  let registry = registries.get(fontSet);
  if (!registry) {
    registry = new FontRegistry(fontSet, createFace);
    registries.set(fontSet, registry);
  }
  return registry;
}

function abortError(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("已取消", "AbortError");
}

/** 等字型下載，但最多等 timeoutMs；按取消就立刻停（下載本身會在背景繼續，下次直接用快取）。 */
function withTimeout<T>(promise: Promise<T>, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const onAbort = () => {
      cleanup();
      reject(abortError(signal!));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`等字型超過 ${timeoutMs} 毫秒`));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

export interface FontReport {
  /** 內建但沒下載成功（沒網路、太慢）的字型。 */
  failed: string[];
  /** 不是內建、手機上可能沒有的字型。 */
  notBundled: string[];
}

export interface LoadOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  /** 把上次失敗的切片重新下載一次：使用者按「輸出」時才做，預覽不做（免得沒網路時每打一個字就重試一次）。 */
  retryFailed?: boolean;
  /** 預設是 document.fonts；沒有字型載入功能的瀏覽器傳 null。 */
  fontSet?: FontSetLike | null;
  createFace?: CreateFace;
}

/**
 * 下載字幕、字卡要用的字型切片。畫布（canvas）不會自己等網頁字型：字型還沒到就直接用別的字型畫，
 * 所以預覽與輸出都要先等這裡完成，才知道畫出來的是不是使用者選的字型。
 */
export async function loadFonts(requests: readonly FontRequest[], options: LoadOptions): Promise<FontReport> {
  const fontSet = options.fontSet === undefined ? (typeof document === "undefined" ? null : (document.fonts as unknown as FontSetLike)) : options.fontSet;
  const failed = new Set<string>();
  const notBundled = new Set<string>();
  await Promise.all(requests.map(async (request) => {
    const family = bundledFamily(request.family);
    if (!family) {
      if (!ALWAYS_AVAILABLE.has(request.family.toLowerCase())) notBundled.add(request.family);
      return;
    }
    if (!fontSet) {
      failed.add(family);
      return;
    }
    const registry = registryFor(fontSet, options.createFace ?? createFontFace);
    registry.register(family);
    if (options.retryFailed) registry.replaceFailed(family, request.weight);
    try {
      // 只寫這一個字型名稱：寫整串備援字型的話，瀏覽器會把備援的網頁字型也一起下載。
      const faces = await withTimeout(fontSet.load(`${request.italic ? "italic " : ""}${request.weight} 16px "${family}"`, request.text), options.timeoutMs, options.signal);
      if (faces.some((face) => face.status !== "loaded")) failed.add(family);
    } catch (error) {
      if (options.signal?.aborted) throw abortError(options.signal);
      failed.add(family);
    }
  }));
  return { failed: [...failed], notBundled: [...notBundled] };
}

/** 輸出完成畫面上的說明：字型沒下載到、或專案用了手機上可能沒有的字型。 */
export function fontNotes(report: FontReport): string[] {
  const notes: string[] = [];
  const quote = (families: string[]) => families.map((family) => `「${family}」`).join("、");
  if (report.failed.length) {
    notes.push(`字型${quote(report.failed)}沒下載成功（網路太慢或沒有網路），這次先用手機內建的字型輸出，字的樣子和換行會不一樣。連上網路後再輸出一次，就會用到這個字型。`);
  }
  if (report.notBundled.length) {
    notes.push(`字型${quote(report.notBundled)}不是這個網頁內建的字型（內建只有 ${BUNDLED_FAMILIES.join("、")}），這支手機沒有的話會改用系統字型，字寬和換行可能和電腦上不同。`);
  }
  return notes;
}

/** 下載失敗的字型整支片都不用（改用系統字型）：要是輸出到一半才下載完成，後面的畫面會突然換字型。 */
export function withoutFamilies<T extends { captionStyle: CaptionDrawStyle | null; captions: readonly CaptionView[]; graphics: readonly GraphicView[] }>(plan: T, families: readonly string[]): T {
  if (!families.length) return plan;
  const drop = new Set(families.map((family) => family.toLowerCase()));
  const keep = (family: string) => (drop.has((bundledFamily(family) ?? normalizeFamily(family)).toLowerCase()) ? "" : family);
  const style = plan.captionStyle;
  return {
    ...plan,
    captionStyle: style && { ...style, fontFamily: keep(style.fontFamily), translation: { ...style.translation, fontFamily: keep(style.translation.fontFamily) } },
    captions: plan.captions.map((caption) => (caption.look?.fontFamily ? { ...caption, look: { ...caption.look, fontFamily: keep(caption.look.fontFamily) } } : caption)),
    graphics: plan.graphics.map((graphic) => ({ ...graphic, fontFamily: keep(graphic.fontFamily) })),
  };
}

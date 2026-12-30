import {
  charCount, MAX_ABOUT_CHARS, MAX_POST_CHARS, MAX_POST_LINE_CHARS, MAX_POST_LINES, parsePostReply, PROTOCOL_VERSION, truncateChars, type PostReply, type PostRequest,
} from "@cut/director-protocol";
import type { ProjectView } from "@cut/project-adapter";
import { askInParts, type AskOptions, type AskSummary, type ServiceSettings } from "./aiService";

/** 發文用的標題、簡介、Hashtag：請 AI 看字幕寫草稿，使用者改過自己貼上去。 */

/** 字幕太長時平均挑幾句（一定有第一句和最後一句）：只送前面幾分鐘的話，寫出來的標題會漏掉後半支。 */
export function sampleLines(texts: readonly string[], most: { lines: number; chars: number } = { lines: MAX_POST_LINES, chars: MAX_POST_CHARS }): string[] {
  const lines = texts.map((text) => truncateChars(text.replace(/\s+/g, " ").trim(), MAX_POST_LINE_CHARS)).filter(Boolean);
  for (let count = Math.min(lines.length, most.lines); count > 1; count -= 1) {
    const picked = Array.from({ length: count }, (_, index) => lines[Math.round((index * (lines.length - 1)) / (count - 1))]!);
    if (picked.reduce((sum, line) => sum + charCount(line), 0) <= most.chars) return picked;
  }
  return lines.slice(0, 1);
}

/** 影片裡的字幕，照時間順序。 */
export const captionTexts = (view: ProjectView): string[] => [...view.captions].sort((a, b) => a.start - b.start).map(({ text }) => text);

/** 要送給 AI 的東西；沒有字幕、也沒寫在拍什麼是 null（AI 只能亂編）。 */
export function postRequest(view: ProjectView, about: string): PostRequest | null {
  const lines = sampleLines(captionTexts(view));
  const said = truncateChars(about.trim(), MAX_ABOUT_CHARS);
  return lines.length || said ? { v: PROTOCOL_VERSION, about: said, lines } : null;
}

export type PostAnswer = PostReply & Pick<AskSummary, "used" | "limits">;

/** 只送字幕文字和使用者自己寫的說明；問一次用掉一次。 */
export async function askPostText(settings: ServiceSettings, request: PostRequest, options: AskOptions = {}): Promise<PostAnswer> {
  let answer: PostReply | null = null;
  const { used, limits } = await askInParts(settings, {
    path: "/describe",
    result: "標題和簡介",
    read: (reply) => parsePostReply(JSON.stringify(reply)),
    onReply: (_part, reply) => {
      answer = reply;
    },
  }, [{ request, lines: [] }], options);
  return { ...answer!, used, limits };
}

/** 寫好的草稿和使用者打的說明；pick：選了哪個標題。 */
export interface PostDraft {
  about: string;
  titles: readonly string[];
  pick: number;
  body: string;
}

const DRAFT_KEY = "cut.post";
const EMPTY: PostDraft = { about: "", titles: [], pick: 0, body: "" };
const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * 草稿留在這支手機上，只留最近一支影片的：貼標題要切到別的 App，iPhone 常趁這時候把網頁關掉，
 * 回來還要複製簡介，沒留就得重問、再用掉一次。
 */
export function loadPostDraft(project: string, storage: Pick<Storage, "getItem"> | null = globalThis.localStorage ?? null): PostDraft {
  try {
    const saved = JSON.parse(storage?.getItem(DRAFT_KEY) ?? "null") as Record<keyof PostDraft | "project", unknown> | null;
    if (saved?.project !== project) return EMPTY;
    const titles = Array.isArray(saved.titles) ? saved.titles.map(text).filter(Boolean) : [];
    return { about: text(saved.about), titles, pick: titles.length && typeof saved.pick === "number" && titles[saved.pick] ? saved.pick : 0, body: text(saved.body) };
  } catch {
    return EMPTY;
  }
}

export function savePostDraft(project: string, draft: PostDraft, storage: Pick<Storage, "setItem"> | null = globalThis.localStorage ?? null): void {
  try {
    storage?.setItem(DRAFT_KEY, JSON.stringify({ project, ...draft }));
  } catch {
    /* 私密瀏覽或空間滿：畫面上的還在，只是網頁被關掉後要重寫。 */
  }
}

/** 專案刪掉時一起刪。 */
export function forgetPostDraft(project: string, storage: Pick<Storage, "getItem" | "removeItem"> | null = globalThis.localStorage ?? null): void {
  if (loadPostDraft(project, storage) !== EMPTY) storage?.removeItem(DRAFT_KEY);
}

/** 簡介下面空一行接 Hashtag：貼到 IG、TikTok、YouTube 的說明欄都是這樣放。 */
export const postBody = ({ description, hashtags }: Pick<PostReply, "description" | "hashtags">): string => `${description}\n\n${hashtags.join(" ")}`;

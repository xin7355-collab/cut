import {
  MAX_SCRIPT_ABOUT_CHARS, MAX_SCRIPT_CAPTION_CHARS, MAX_SCRIPT_CAPTIONS, MAX_SCRIPT_SECONDS, MIN_SCRIPT_SECONDS, parseScriptReply, PROTOCOL_VERSION, truncateChars,
  type ScriptReply, type ScriptRequest, type Tone,
} from "@cut/director-protocol";
import { formatClock, type ProjectView } from "@cut/project-adapter";
import { askInParts, type AskOptions, type AskSummary, type ServiceSettings } from "./aiService";
import { mainEnd } from "./plan";
import { captionTexts, sampleLines } from "./postText";
import { READING_PACE, unitsOf, type ScriptLine } from "./prompter";

/** 錄旁白要唸的稿子：要唸多久、請 AI 寫、上次錄到哪一句。捲動在 prompter.ts。純計算，Node 可測。 */

/** 照一般速度（一分鐘 220 字）要唸幾秒。 */
export const readingSeconds = (script: string): number => unitsOf(script) / READING_PACE;

/** 稿子下面那一行：幾個字、要唸多久、影片夠不夠長。沒有稿子是 null。 */
export function scriptLength(script: string, film: number): { text: string; tooLong: boolean } | null {
  const units = Math.round(unitsOf(script));
  if (!units) return null;
  const seconds = readingSeconds(script);
  // 每個人唸的速度差很多，差一點點不用嚇人。
  const tooLong = seconds > film * 1.1 + 1;
  return { text: `約 ${units} 個字，一般速度要唸 ${formatClock(seconds)}；影片 ${formatClock(film)}${tooLong ? "，會唸不完" : ""}。`, tooLong };
}

/** 稿子要佔影片多少：旁白從頭講到尾，畫面和音樂就沒有自己說話的時候了。 */
export const TALK_AMOUNTS = { full: { label: "從頭講到尾", share: 0.95 }, roomy: { label: "講講停停", share: 0.6 }, brief: { label: "只講重點", share: 0.3 } } as const;
export type TalkAmount = keyof typeof TALK_AMOUNTS;

/** 使用者要 AI 寫什麼。 */
export interface ScriptAsk {
  about: string;
  tone: Tone;
  amount: TalkAmount;
}

/** 要送給 AI 的東西；沒有字幕、也沒寫在拍什麼是 null（AI 只能亂編）。 */
export function scriptRequest(view: ProjectView, { about, tone, amount }: ScriptAsk): ScriptRequest | null {
  const said = truncateChars(about.trim(), MAX_SCRIPT_ABOUT_CHARS);
  const lines = sampleLines(captionTexts(view), { lines: MAX_SCRIPT_CAPTIONS, chars: MAX_SCRIPT_CAPTION_CHARS });
  if (!said && !lines.length) return null;
  const seconds = Math.round(mainEnd(view) * TALK_AMOUNTS[amount].share);
  return { v: PROTOCOL_VERSION, about: said, seconds: Math.min(MAX_SCRIPT_SECONDS, Math.max(MIN_SCRIPT_SECONDS, seconds)), tone, lines };
}

/** 影片太長，AI 一次寫不完整支。 */
export const isScriptCut = (view: ProjectView, amount: TalkAmount): boolean => mainEnd(view) * TALK_AMOUNTS[amount].share > MAX_SCRIPT_SECONDS;

/** 只送字幕文字和使用者自己寫的說明；問一次用掉一次。回來的是一句一行的稿子。 */
export async function askScript(settings: ServiceSettings, request: ScriptRequest, options: AskOptions = {}): Promise<{ script: string } & Pick<AskSummary, "used" | "limits">> {
  let answer: ScriptReply | null = null;
  const { used, limits } = await askInParts(settings, {
    path: "/narrate",
    result: "旁白稿",
    read: (reply) => parseScriptReply(JSON.stringify(reply), request.seconds),
    onReply: (_part, reply) => {
      answer = reply;
    },
  }, [{ request, lines: [] }], options);
  return { script: answer!.lines.join("\n"), used, limits };
}

/** 唸過的一句：唸完時影片在第幾秒。用文字認，稿子前後改了幾句也找得到。 */
export interface ReadLine {
  text: string;
  until: number;
}

/** 唸到這裡算唸完幾句：停下來的那一句唸了大半就算唸完，下次從下一句開始。 */
export const linesRead = ({ line, share }: { line: number; share: number }): number => line + (share > 0.6 ? 1 : 0);

/** 又錄了一次（影片的 from～to 秒）：這段時間裡舊的旁白已經換掉，以前唸的不算了。 */
export const rememberRead = (before: readonly ReadLine[], read: readonly ReadLine[], from: number, to: number): ReadLine[] =>
  [...before.filter(({ until }) => until <= from || until > to), ...read];

/**
 * 從影片第 at 秒開始錄，該從第幾句唸起：這一秒之前唸完的最後一句，再下一句。
 * 分幾次錄時接得下去；回頭重錄中間那一段，也會從那一句開始。沒錄過、或整篇都唸完了，從第一句開始。
 */
export function lineToStart(lines: readonly ScriptLine[], read: readonly ReadLine[], at: number): number {
  // 停下來的地方和唸完的地方差一點點：放寬半秒，不然會把剛唸完的那一句再唸一次。
  const done = new Set(read.filter(({ until }) => until <= at + 0.5).map(({ text }) => text));
  const next = lines.findLastIndex(({ text }) => done.has(text)) + 1;
  return next < lines.length ? next : 0;
}

import { sourceOffsetAt } from "@cut/project-adapter";
import { normalize, type Line } from "./director";
import type { Phrase, Shot, UsedPart, Worth } from "./shots";

/**
 * 照講的話剪成短影音：一句一句挑，挑到夠長為止。純計算，Node 可測。
 * 做法是最簡單的自動摘要（一再提到的詞多半是主題）加上幾條講話的習慣：開頭說要講什麼、結尾收尾、
 * 「重點是」「沒想到」後面常常是精彩的地方。它不懂意思：要照意思挑，介面上可以改請雲端 AI 挑。
 */

/** 一句話（時間重疊的字幕算同一句）在哪一段、講了什麼。 */
export interface Sentence extends Phrase {
  clipId: string;
  assetId: string;
  /** 這句話的中間是素材的第幾秒：換一版時知道用過沒有。 */
  source: number;
  text: string;
}

/** 到處都有、看不出主題的詞。 */
const COMMON = new Set([
  "我們", "你們", "他們", "大家", "自己", "這個", "那個", "這樣", "那樣", "這些", "那些", "這邊", "那邊", "這裡", "那裡", "一個", "一些", "一下", "一點", "有點",
  "就是", "還是", "但是", "可是", "不是", "或是", "只是", "也是", "都是", "是不", "然後", "因為", "所以", "如果", "而且", "其實", "雖然", "的話", "可以", "可能", "沒有", "什麼",
  "怎麼", "為什", "時候", "現在", "今天", "知道", "覺得", "應該", "真的", "非常", "已經", "開始", "一起", "出來", "起來", "過來", "過去", "的時", "候我", "他的", "我的", "你的", "是我", "了一",
  "剛剛", "剛才", "昨天", "明天", "晚上", "早上", "等一", "等下", "待會", "後來", "之前", "以後", "這次", "那次", "每次", "比較", "一直", "只有", "還有", "看到", "看看", "來看", "不會", "很多",
]);

/** 講這些字的時候，後面常常是重點、是精彩的地方。 */
const CUES = [
  "重點", "最重要", "記得", "一定要", "千萬", "結論", "總結", "簡單說", "秘訣", "祕訣", "訣竅", "技巧", "原因", "為什麼", "第一", "第二", "第三", "注意", "小心",
  "推薦", "好吃", "好喝", "好玩", "便宜", "優惠", "免費", "漂亮", "厲害", "終於", "沒想到", "竟然", "居然", "想不到", "哇", "天啊", "太扯", "超級", "最後",
];
/** 接著上一句講的開頭：上一句沒留的話，單獨聽會怪怪的。 */
const FOLLOWS_ON = ["所以", "因為", "但是", "可是", "而且", "結果", "然後", "不過", "因此", "還有", "他就", "它就"];

/** 隔這麼近（秒）的兩句是連著講的：留一句，另一句也留才完整。 */
const NEARBY = 1.5;

const lengthOf = ({ from, to }: Phrase) => to - from;

/** 相鄰兩個字當一個詞：中文不用斷詞也能算哪些詞一再出現。英文、數字照單字算。 */
function wordsOf(text: string): string[] {
  const words = new Set<string>();
  for (const [run] of normalize(text.replace(/\s+/gu, " ")).matchAll(/[a-z]+|[0-9]+|[^a-z0-9]+/gu)) {
    if (/^[a-z0-9]/.test(run)) {
      if (run.length > 2) words.add(run);
      continue;
    }
    const chars = Array.from(run);
    for (let index = 0; index + 1 < chars.length; index += 1) {
      const pair = chars[index]! + chars[index + 1]!;
      if (!COMMON.has(pair)) words.add(pair);
    }
  }
  return [...words];
}

export interface TalkWish {
  /** 最多幾秒。 */
  target: number;
  /** 第幾版（從 0 算）。 */
  take: number;
  /** 前幾版用過素材的哪裡：盡量挑別句。 */
  used: readonly UsedPart[];
}

/** 挑出要留的句子（照時間排）。全部留都不超過就全部留。 */
export function keySentences(sentences: readonly Sentence[], { target, take, used }: TalkWish): Sentence[] {
  if (sentences.reduce((sum, one) => sum + lengthOf(one), 0) <= target) return [...sentences];
  const words = sentences.map(({ text }) => wordsOf(text));
  const counts = new Map<string, number>();
  for (const list of words) for (const word of list) counts.set(word, (counts.get(word) ?? 0) + 1);
  /** 只出現一次的不算主題；講過的主題再講一次，分量減半。 */
  const weight = new Map([...counts].map(([word, count]) => [word, count > 1 ? Math.log2(count) : 0]));
  const most = Math.max(1, ...weight.values());

  const base = sentences.map((sentence, index) => {
    const plain = normalize(sentence.text);
    const again = used.some(({ assetId, from, to }) => assetId === sentence.assetId && from < sentence.source && sentence.source < to);
    return (index === 0 ? 1.6 : index === sentences.length - 1 ? 1.3 : 1)
      * (CUES.some((cue) => plain.includes(cue)) ? 1.3 : 1)
      // 「對啊」「好」：太短的句子單獨留下來沒有內容。
      * Math.min(1, Array.from(plain).length / 6)
      * (again ? 0.35 : 1)
      * (take ? 0.8 + 0.4 * wobble(take, index) : 1);
  });
  const chosen = new Set<number>();
  const near = (index: number, other: number) => {
    const [a, b] = index < other ? [sentences[index], sentences[other]] : [sentences[other], sentences[index]];
    return a !== undefined && b !== undefined && a.clipId === b.clipId && b.from - a.to < NEARBY;
  };
  const scoreOf = (index: number) => {
    const list = words[index]!;
    const topic = list.length ? list.reduce((sum, word) => sum + weight.get(word)!, 0) / list.length / most : 0;
    const joined = (chosen.has(index - 1) && near(index, index - 1)) || (chosen.has(index + 1) && near(index, index + 1));
    const dangling = !chosen.has(index - 1) && index > 0 && FOLLOWS_ON.some((start) => normalize(sentences[index]!.text).startsWith(start));
    return base[index]! * (0.4 + topic) * (joined ? 1.25 : 1) * (dangling ? 0.7 : 1);
  };
  let left = target;
  for (;;) {
    let [best, score] = [-1, 0];
    sentences.forEach((sentence, index) => {
      if (chosen.has(index) || lengthOf(sentence) > left + 1e-6) return;
      const value = scoreOf(index);
      if (value > score) [best, score] = [index, value];
    });
    if (best < 0) break;
    chosen.add(best);
    left -= lengthOf(sentences[best]!);
    for (const word of words[best]!) weight.set(word, weight.get(word)! / 2);
  }
  return sentences.filter((_sentence, index) => chosen.has(index));
}

/** 固定的亂數（0～1）：同一版每次算出來都一樣。 */
function wobble(take: number, index: number): number {
  const value = Math.sin(take * 127.1 + index * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

export const sentenceShots = (sentences: readonly Sentence[]): Shot[] => sentences.map(({ clipId, from, to }) => ({ clipId, from, to, firm: true }));

/** 把每個片段裡的句子排成一串，文字接起來（一句可能是好幾條時間重疊的字幕）。 */
export function sentencesOf(worths: ReadonlyArray<Pick<Worth, "clip" | "phrases">>, lines: readonly Line[]): Sentence[] {
  const text = new Map(lines.map((line) => [line.id, line.text]));
  return worths.flatMap(({ clip, phrases }) => phrases.map((phrase): Sentence => ({
    ...phrase,
    clipId: clip.id,
    assetId: clip.assetId,
    source: clip.sourceStart + sourceOffsetAt(clip.timing, clip.duration, (phrase.from + phrase.to) / 2),
    text: phrase.ids.map((id) => text.get(id) ?? "").join(" "),
  })));
}

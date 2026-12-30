import { splitWords } from "./captionWords";

/**
 * 重點字：一句字幕裡放大、變色的那幾個詞（存在字幕的 cut.marks，存的是字，不是第幾個字）。
 * 這裡算它在句子的哪裡，還有「點一下加上、再點一下拿掉」；怎麼畫在 captions.ts，自動挑在 keyWords.ts。
 */

/** 字串的第 from～to 個位置。 */
export interface TextSpan {
  from: number;
  to: number;
}

interface Solid extends TextSpan {
  char: string;
  /** 前面緊接著空白或換行。 */
  gap: boolean;
}

function solidsOf(text: string): Solid[] {
  const solids: Solid[] = [];
  let at = 0;
  let gap = true;
  for (const char of text) {
    if (/\S/.test(char)) {
      solids.push({ char, from: at, to: at + char.length, gap });
      gap = false;
    } else gap = true;
    at += char.length;
  }
  return solids;
}

const PART_OF_WORD = /[\p{Script=Latin}\d]/u;

/**
 * 重點字在這句的哪幾段，照先後排；重疊、緊接著的合成一段。
 * 不管空白和換行（自己斷過行也對得上）；「35」不會對到「135」，「in」不會對到「interesting」。
 */
export function markedSpans(text: string, marks: readonly string[]): TextSpan[] {
  if (!marks.length) return [];
  const solids = solidsOf(text);
  const lit = new Set<number>();
  /** 這兩個字之間不能切開：連著的英文、數字。 */
  const joined = (index: number) => {
    const [left, right] = [solids[index - 1], solids[index]];
    return Boolean(left && right && !right.gap && PART_OF_WORD.test(left.char) && PART_OF_WORD.test(right.char));
  };
  for (const mark of marks) {
    const wanted = [...mark].filter((char) => /\S/.test(char));
    if (!wanted.length) continue;
    for (let start = 0; start + wanted.length <= solids.length; start += 1) {
      if (joined(start) || joined(start + wanted.length) || wanted.some((char, index) => solids[start + index]!.char !== char)) continue;
      for (let index = 0; index < wanted.length; index += 1) lit.add(start + index);
    }
  }
  const spans: TextSpan[] = [];
  let previous = -2;
  for (const index of [...lit].sort((a, b) => a - b)) {
    if (index === previous + 1) spans.at(-1)!.to = solids[index]!.to;
    else spans.push({ from: solids[index]!.from, to: solids[index]!.to });
    previous = index;
  }
  return spans;
}

/** 給人點的一格：一個詞，或整段亮著的重點字；標點、空白不能點。 */
export interface Chip extends TextSpan {
  text: string;
  on: boolean;
  tappable: boolean;
}

/** 跟著數字走的符號：「30%」要一起放大。 */
const AFTER_NUMBER = /^[%％℃°]$/;
const BEFORE_NUMBER = /^[$＄]$/;

/** 切成一個一個詞；瀏覽器沒有斷詞功能就一個字一格。 */
export function wordSpans(text: string): Array<TextSpan & { wordy: boolean }> {
  if (typeof Intl.Segmenter !== "function") {
    const solids = solidsOf(text);
    return splitWords(text).map(({ from, to }) => ({ from: solids[from]!.from, to: solids[to - 1]!.to, wordy: true }));
  }
  const words: Array<TextSpan & { wordy: boolean }> = [];
  for (const { segment, index, isWordLike } of new Intl.Segmenter("zh-Hant", { granularity: "word" }).segment(text)) {
    const last = words.at(-1);
    const span = { from: index, to: index + segment.length, wordy: Boolean(isWordLike) };
    if (last && last.to === index && ((AFTER_NUMBER.test(segment) && /\d$/.test(text.slice(last.from, last.to))) || (/^\d/.test(segment) && BEFORE_NUMBER.test(text.slice(last.from, last.to))))) {
      last.to = span.to;
      last.wordy = true;
    } else words.push(span);
  }
  return words;
}

/** 這一句拆成一格一格：亮著的重點字整段一格，其他的一個詞一格。 */
export function chipsOf(text: string, marks: readonly string[]): Chip[] {
  const spans = markedSpans(text, marks);
  const chips: Chip[] = [];
  const plain = (from: number, to: number) => {
    for (const word of wordSpans(text.slice(from, to))) {
      const chip = { from: from + word.from, to: from + word.to };
      chips.push({ ...chip, text: text.slice(chip.from, chip.to), on: false, tappable: word.wordy });
    }
  };
  let at = 0;
  for (const span of spans) {
    plain(at, span.from);
    chips.push({ ...span, text: text.slice(span.from, span.to), on: true, tappable: true });
    at = span.to;
  }
  plain(at, text.length);
  return chips;
}

/** 點了一格：沒亮的加上，亮著的整段拿掉。句子改過、對不到的舊重點字順便清掉。 */
export function toggleMark(text: string, marks: readonly string[], chip: TextSpan & { on: boolean }): string[] {
  const touches = (mark: string) => markedSpans(text, [mark]).some((span) => span.from < chip.to && chip.from < span.to);
  const live = marks.filter((mark) => markedSpans(text, [mark]).length > 0);
  return chip.on ? live.filter((mark) => !touches(mark)) : [...live, text.slice(chip.from, chip.to)];
}

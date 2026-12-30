import { CHARS_PER_MINUTE } from "@cut/director-protocol";
import { splitWords } from "./captionWords";
import { FRAME, type SoundFrame } from "./syllables";

/**
 * 提詞機：錄旁白時稿子自己往上捲，跟著唸的人走。純計算，Node 可測；畫面在 components/Prompter.tsx。
 *
 * 不用語音辨識：瀏覽器內建的可能會把聲音送到別的地方；在手機上自己辨識，又會和錄音、播影片搶記憶體。
 * 數音節就夠用（syllables.ts）：數到幾下就往下走幾個字，停下來就等。會越數越偏，
 * 但停下來的地方多半是標點，所以每停一次就對一次標點，把差的補回來。
 */

/** 稿子的一句。from、to 是從頭算到第幾個字（英文、數字照唸起來多長算）。 */
export interface ScriptLine {
  text: string;
  from: number;
  to: number;
}

/** 一句到哪裡為止：句號、問號、驚嘆號、刪節號（連著的、後面的引號算在一起），或換行。小數點、檔名裡的點不算。 */
const SENTENCE = /[^。！？!?…\n]*(?:[。！？!?…]+[」』”"）)]*|\n|$)/gu;
const CLAUSE = /[^，、；：,;:—]+[，、；：,;:—]*/gu;
/** 有字才要唸；整串標點 splitWords 會當成一個字。 */
const spoken = (text: string) => /[\p{L}\p{N}]/u.test(text);
export const unitsOf = (text: string) => (spoken(text) ? splitWords(text).reduce((sum, { weight }) => sum + weight, 0) : 0);

export function scriptLines(script: string): ScriptLine[] {
  const lines: ScriptLine[] = [];
  let from = 0;
  for (const [raw] of script.matchAll(SENTENCE)) {
    const text = raw.trim();
    const units = unitsOf(text);
    if (!units) continue;
    lines.push({ text, from, to: from + units });
    from += units;
  }
  return lines;
}

/** 可以換氣的地方；full 是一句講完，不是逗號。 */
interface Stop {
  at: number;
  full: boolean;
}

function stopsOf(lines: readonly ScriptLine[]): Stop[] {
  return lines.flatMap(({ text, from, to }) => {
    let at = from;
    const inside = (text.match(CLAUSE) ?? []).map((clause) => ({ at: (at += unitsOf(clause)), full: false }));
    return [...inside.filter((stop) => stop.at > from && stop.at < to - 1e-6), { at: to, full: true }];
  });
}

/** 一秒唸幾個字，停頓也算在內：估整篇要唸多久、量不到麥克風時照這個速度捲。 */
export const READING_PACE = CHARS_PER_MINUTE / 60;

/**
 * 下面這些數字是量真人朗讀的錄音來的（DECISIONS.md「提詞機」）。
 * 代價是「有多不可能」：機率取對數、乘上負 2，加起來最小的就是最像的。
 */
/** 停多久才算停頓：1.35 個音節的時間。慢慢唸的人字和字中間本來就比較久，固定的秒數會把每個字都當成停頓。 */
const PAUSE = 1.35;
/** 一開始當作一秒數到 4 下；講過幾口氣就照這個人的快慢。 */
const TEMPO = { beats: 12, seconds: 3 };
/**
 * 數到一下是幾個字，和每個人差多少（取對數的變異數：多半在 6% 以內）。
 * 不能放寬：以為「這個人一下是 1.5 個字」的話，一口氣就會多走好幾句，而且每次都對得上某個標點，回不來。
 */
const CHARS_PER_BEAT = 1.2;
const PEOPLE_DIFFER = 0.004;
/** 一個字一個字慢慢唸的人，一下就是一個字。比較少見，所以從頭就比另一種多一點代價；一路都對得上才會換成它。 */
const CAREFUL_CHARS_PER_BEAT = 1;
const CAREFUL = 3;
/** 數幾個字會差多少（同上，除以字數）：4 個字差三成、16 個字差一成五。 */
const MISCOUNT = 0.35;
/** 逗號一半的人停、一半不停，所以停或不停代價一樣；句號多半會停。 */
const COMMA = 1.4;
const FULL_STOP = 0.6;
const FULL_STOP_MISSED = 3.5;
/** 在逗號停這麼久（秒）的很少，多半其實是一句講完了。 */
const LONG_PAUSE = 0.6;
const LONG_COMMA = 3;
/** 每個字後面，不是標點卻停下來的機率。 */
const STRAY = 0.01;
/** 字數和聽到的差到這麼多倍（取對數）就不用考慮了。 */
const TOO_FAR = 1.2;
/**
 * 三下以內可能不是在唸稿：等畫面的時候咳嗽、「嗯」、碰到桌子。下數越多越不像。
 * 少了這一條，每一聲都會讓稿子往前偷跑一點，等一個畫面就跑掉半句。
 */
const NOISE_BEATS = 3;
const NOISE = 2;

/** 一種可能：唸到 at，這個人數到一下是幾個字（取對數，和還有多不確定）；cost 越小越像。 */
interface Guess {
  at: number;
  ratio: number;
  doubt: number;
  cost: number;
  /** 剛停在逗號。 */
  comma: boolean;
  /** 一個字一個字慢慢唸的人。 */
  careful: boolean;
}

/** 每一種人同時留幾種可能：第一次停下來可能是第一個逗號，也可能是第二個；多聽幾次就分得出來。 */
const GUESSES = 12;

export class Prompter {
  readonly end: number;
  readonly #stops: Stop[];
  readonly #lines: readonly ScriptLine[];
  #guesses: Guess[];
  /** 這一口氣數到幾下、講了幾秒；之前幾口氣的加在一起，越久以前算得越少。 */
  #beats = 0;
  #seconds = 0;
  #before = TEMPO;
  #quiet = 0;
  #paused = true;

  /** line：從第幾句開始。 */
  constructor(lines: readonly ScriptLine[], line = 0) {
    this.#lines = lines;
    this.#stops = stopsOf(lines);
    this.end = lines.at(-1)?.to ?? 0;
    const start = { at: lines[line]?.from ?? 0, doubt: PEOPLE_DIFFER, comma: false };
    this.#guesses = [
      { ...start, ratio: Math.log(CHARS_PER_BEAT), cost: 0, careful: false },
      { ...start, ratio: Math.log(CAREFUL_CHARS_PER_BEAT), cost: CAREFUL, careful: true },
    ];
  }

  /** 現在唸到第幾個字。 */
  get at(): number {
    const { at, ratio } = this.#guesses[0]!;
    return Math.min(this.end, at + Math.exp(ratio) * this.#beats);
  }

  /** 點了第幾句：從那一句的開頭接著唸。會點，常常就是因為猜錯了，所以兩種人都再給一次機會。 */
  jump(line: number): void {
    const at = this.#lines[line]!.from;
    this.#keep(this.#guesses.map((guess) => ({ ...guess, at, cost: Math.min(guess.cost, CAREFUL) })));
    this.#beats = 0;
    this.#seconds = 0;
    this.#paused = true;
  }

  /** 聽到下一筆（syllables.ts，10 毫秒）。 */
  hear({ talking, beat }: SoundFrame): void {
    if (talking) {
      if (this.#paused) this.#resumed();
      else this.#seconds += this.#quiet;
      this.#seconds += FRAME;
      this.#paused = false;
      this.#quiet = 0;
    } else {
      this.#quiet += FRAME;
      const beatSeconds = (this.#before.seconds + this.#seconds) / (this.#before.beats + this.#beats);
      if (!this.#paused && this.#quiet >= PAUSE * beatSeconds) this.#stopped();
    }
    if (beat) this.#beats += 1;
  }

  /** 量不到麥克風：照一般速度一直往下走。 */
  roll(seconds: number): void {
    this.#guesses = this.#guesses.map((guess) => ({ ...guess, at: guess.at + READING_PACE * seconds }));
  }

  /** 停下來了：每一種可能往後找標點，字數和聽到的越接近越像。 */
  #stopped(): void {
    const [beats, seconds] = [this.#beats, this.#seconds];
    this.#paused = true;
    this.#beats = 0;
    this.#seconds = 0;
    if (!beats) return;
    if (beats > NOISE_BEATS) this.#before = { beats: 0.8 * this.#before.beats + beats, seconds: 0.8 * this.#before.seconds + seconds };
    const next: Guess[] = [];
    for (const guess of this.#guesses) {
      let missed = 0;
      let before = 0;
      for (const { at, full } of this.#stops) {
        const units = at - guess.at;
        if (units <= 1e-6) continue;
        const off = Math.log(units / beats) - guess.ratio;
        if (off > TOO_FAR) break;
        if (off > -TOO_FAR) {
          const spread = guess.doubt + MISCOUNT / units;
          const learn = guess.doubt / spread;
          next.push({ ...guess, at, ratio: guess.ratio + learn * off, doubt: (1 - learn) * guess.doubt, cost: guess.cost + missed + (full ? FULL_STOP : COMMA) + off ** 2 / spread + Math.log(spread), comma: !full });
        }
        if (off < 0) before = missed;
        missed += full ? FULL_STOP_MISSED : COMMA;
      }
      // 不是停在標點：想一下、吞口水。停在哪個字都有可能，所以是「每個字的機率 × 有幾個字」；減掉的是上面省略的常數。
      const units = Math.exp(guess.ratio) * beats;
      next.push({ ...guess, at: Math.min(this.end, guess.at + units), cost: guess.cost + before - 2 * Math.log(STRAY * units) - Math.log(2 * Math.PI), comma: false });
      if (beats <= NOISE_BEATS) next.push({ ...guess, cost: guess.cost + NOISE + beats });
    }
    this.#keep(next);
  }

  #resumed(): void {
    const long = this.#quiet > LONG_PAUSE ? LONG_COMMA : 0;
    this.#keep(this.#guesses.map((guess) => ({ ...guess, cost: guess.cost + (guess.comma ? long : 0) })));
  }

  #keep(guesses: Guess[]): void {
    const kept: Guess[] = [];
    for (const guess of guesses.sort((a, b) => a.cost - b.cost)) {
      const same = kept.filter(({ careful }) => careful === guess.careful);
      if (same.length < GUESSES && !same.some(({ at }) => Math.abs(at - guess.at) < 0.3)) kept.push(guess);
    }
    const least = kept[0]!.cost;
    this.#guesses = kept.map((guess) => ({ ...guess, cost: guess.cost - least }));
  }
}

/** 第幾個字在第幾句、這一句唸了幾成。剛好在兩句中間算下一句：停下來的時候，人要看的是下一句。 */
export function lineAt(lines: readonly ScriptLine[], at: number): { line: number; share: number } {
  const line = Math.max(0, lines.findLastIndex(({ from }) => from <= at + 1e-6));
  const found = lines[line];
  return { line, share: found ? Math.min(1, Math.max(0, (at - found.from) / (found.to - found.from))) : 0 };
}

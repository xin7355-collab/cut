/**
 * 講到哪個字，哪個字變色：把一句字幕拆成一個一個字，估每個字從第幾秒開始唸。
 *
 * 不靠語音辨識給每個字的時間：那要換成更大的模型、辨識時多用上百 MB 記憶體，iPhone 會把網頁關掉。
 * 改成照字數分配，再用聲音的大小聲修正：停頓的時候不往下走，講話的時候才走。聲音是照素材量的（voiceMeter.ts），
 * 所以剪短、搬動、變速之後都不用重新對。
 */

/** 一個字（中日韓一字一個；英文、數字一整串算一個）；from、to 是第幾個字元，空白不算——換行後才對得回去。 */
export interface CaptionWord {
  from: number;
  to: number;
  /** 大約要唸多久：一個中文字是 1。 */
  weight: number;
}

const LATIN = "A-Za-z\\u00C0-\\u024F\\u1E00-\\u1EFF";
const UNITS = new RegExp(`[${LATIN}]+(?:['’\\-][${LATIN}]+)*|\\d+(?:[.,:]\\d+)*|\\S`, "gu");
/** 不用唸的：標點、符號（含表情符號）、疊在前一個字上的記號。 */
const SILENT = /^[\p{P}\p{S}\p{M}\p{Cf}]$/u;
/** 左引號、左括號跟著後面的字。 */
const OPENING = /^[\p{Ps}\p{Pi}]$/u;
const SYLLABLE = /[aeiouy\u00E0-\u024F\u1E00-\u1EFF]+/gi;
/** 英文一個音節比中文一個字短一點。 */
const SYLLABLE_WEIGHT = 0.85;

function weightOf(unit: string): number {
  if (/^\d/.test(unit)) return Math.min(8, unit.replace(/\D/g, "").length);
  if (!new RegExp(`^[${LATIN}]`, "u").test(unit)) return 1;
  // AI、NBA 這種縮寫一個字母一個字母唸。
  if (/^[A-Z]{2,5}$/.test(unit)) return unit.length * SYLLABLE_WEIGHT;
  const spoken = unit.length > 3 ? unit.replace(/e$/i, "") : unit;
  return Math.max(1, spoken.match(SYLLABLE)?.length ?? 1) * SYLLABLE_WEIGHT;
}

export function splitWords(text: string): CaptionWord[] {
  const words: CaptionWord[] = [];
  let position = 0;
  let pendingFrom: number | null = null;
  for (const [unit] of text.matchAll(UNITS)) {
    const from = position;
    position += [...unit].length;
    if (SILENT.test(unit)) {
      const last = words.at(-1);
      if (last && pendingFrom === null && !OPENING.test(unit)) last.to = position;
      else pendingFrom ??= from;
      continue;
    }
    words.push({ from: pendingFrom ?? from, to: position, weight: weightOf(unit) });
    pendingFrom = null;
  }
  // 後面沒有字了（或整句都是符號）：跟著最後一個字。
  if (pendingFrom !== null) {
    const last = words.at(-1);
    if (last) last.to = position;
    else words.push({ from: 0, to: position, weight: 1 });
  }
  return words;
}

/** 每隔多久量一次聲音（秒）。 */
export const VOICE_STEP = 0.02;
/** 一次量素材的幾秒（voiceMeter.ts）。放在這裡：要用這個數字的畫面不必為了它載入解聲音的程式。 */
export const VOICE_CHUNK = 10;
/** 音量的刻度：分貝＋100（0＝沒聲音，100＝最大聲）。 */
export type Loudness = (time: number) => number | undefined;

/** 這一句最大聲的地方都不到 -50 分貝：當作沒有人聲，照字數平均。 */
const SILENT_LEVEL = 50;
/** 比這一句大聲的地方小 20 分貝以上，才算停頓。 */
const PAUSE_BELOW = 20;
/** 短於這麼久的不算停頓：ㄅㄆㄉㄊ這類子音本來就會斷一下。 */
const MIN_PAUSE = 0.15;
/** 短於這麼久的聲音不算在講話：彈舌、碰到麥克風。 */
const MIN_TALK = 0.06;

/** 一口氣講的一段：從第幾秒到第幾秒。 */
interface Breath {
  from: number;
  to: number;
}

/** 這一句分成幾口氣講完；沒量到聲音（或沒有人聲）就當成從頭講到尾。 */
function breathsOf(start: number, end: number, loudness: Loudness | undefined): Breath[] {
  const whole = [{ from: start, to: end }];
  if (!loudness) return whole;
  const count = Math.max(1, Math.round((end - start) / VOICE_STEP));
  const step = (end - start) / count;
  const levels = new Float64Array(count);
  for (let index = 0; index < count; index += 1) {
    const level = loudness(start + (index + 0.5) * step);
    if (level === undefined) return whole;
    levels[index] = level;
  }
  const loud = levels.slice().sort()[Math.floor((count - 1) * 0.95)]!;
  if (loud < SILENT_LEVEL) return whole;
  const breaths: Breath[] = [];
  levels.forEach((level, index) => {
    if (level < loud - PAUSE_BELOW) return;
    const from = start + index * step;
    const last = breaths.at(-1);
    if (last && from - last.to < MIN_PAUSE) last.to = from + step;
    else breaths.push({ from, to: from + step });
  });
  const talking = breaths.filter(({ from, to }) => to - from >= MIN_TALK);
  return talking.length ? talking : whole;
}

/**
 * 每個字從第幾秒開始唸（時間軸的秒數）；最後多一個，是最後一個字唸完的時間。
 * 停頓之後一定是從一個新的字開始：先把字分給每一口氣（照講了多久），同一口氣裡再照份量平均。
 */
export function wordStarts(words: readonly CaptionWord[], start: number, end: number, loudness?: Loudness): number[] {
  if (!words.length || end <= start) return [start, Math.max(start, end)];
  const reached = [0];
  for (const word of words) reached.push(reached.at(-1)! + word.weight);
  const total = reached.at(-1)!;
  const breaths = breathsOf(start, end, loudness);
  const talking = breaths.reduce((sum, { from, to }) => sum + to - from, 0);

  const starts: number[] = [];
  let spoken = 0;
  breaths.forEach(({ from, to }, index) => {
    const first = starts.length;
    spoken += to - from;
    let next = words.length;
    if (index < breaths.length - 1) {
      const wanted = (spoken / talking) * total;
      next = first;
      while (next < words.length && Math.abs(reached[next + 1]! - wanted) <= Math.abs(reached[next]! - wanted)) next += 1;
    }
    // 太短、分不到字的那一口氣：上一個字繼續亮著。
    for (let word = first; word < next; word += 1) starts.push(from + ((reached[word]! - reached[first]!) / (reached[next]! - reached[first]!)) * (to - from));
  });
  return [...starts, breaths.at(-1)!.to];
}

/** 提早一點點變色：眼睛看到變色要反應一下，剛好對齊反而覺得慢。 */
const LEAD = 0.04;

/** time 這一刻唸到第幾個字（還沒開口是 -1），以及這個字唸了幾成。 */
export function wordAt(starts: readonly number[], time: number): { index: number; progress: number } {
  const now = time + LEAD;
  const last = starts.length - 2;
  let index = -1;
  while (index < last && starts[index + 1]! <= now + 1e-9) index += 1;
  if (index < 0) return { index, progress: 0 };
  const length = starts[index + 1]! - starts[index]!;
  return { index, progress: length > 0 ? Math.min(1, (now - starts[index]!) / length) : 1 };
}

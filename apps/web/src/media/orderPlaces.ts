import type { FilmFacts } from "@cut/director-protocol";

/** 一句話裡說的時間（「前面三秒」「一分半以後」）和第幾段（「第 2 段」「最後兩段」）→ 數字。純計算，Node 可測。 */

const DIGITS: Readonly<Record<string, number>> = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
export const ANY_NUMBER = "(?:\\d+(?:\\.\\d+)?|[零〇一二兩三四五六七八九十百半]+)";
/** 要拿出那個數字時用這個。（斷句用的規則不能多帶括號：split 會把括號裡的也當成一句。） */
export const NUMBER = `(${ANY_NUMBER})`;

/** 「60」「六十」「兩百」「半」→ 數字；湊不成一個數字的（「六三」）是 NaN。 */
export function numberOf(text: string): number {
  if (/^\d/.test(text)) return Number(text);
  if (text === "半") return 0.5;
  let total = 0;
  let digit = 0;
  for (const char of text) {
    if (char === "十" || char === "百") {
      total += (digit || 1) * (char === "十" ? 10 : 100);
      digit = 0;
    } else digit = digit ? NaN : DIGITS[char] ?? NaN;
  }
  return total + digit;
}

/** 只說「分」時後面要接「半」「幾秒」，或前面是阿拉伯數字：「十分好看」不是十分鐘。 */
const LENGTH = new RegExp(`${NUMBER}分鐘(?:(半)|${NUMBER}秒鐘?)?|${NUMBER}分(?:(半)鐘?|${NUMBER}秒鐘?)|(\\d+)分(?!之)|${NUMBER}(?:秒鐘?|s(?![a-z]))|(\\d+):(\\d\\d)`, "g");
const RATIO = /(?:9|九)[:比](?:16|十六)|(?:16|十六)[:比](?:9|九)|(?:4|四)[:比][35三五]|(?:1|一)[:比](?:1|一)/g;
const TIME = "第?<(\\d+(?:\\.\\d+)?)>";

/** 說個大概的取中間：「五六秒」→ 5.5 秒、「三四十秒」→ 35 秒、「十幾秒」→ 15 秒、「兩分多鐘」→ 2 分半；「一分二十」少說了秒。 */
function roughly(text: string): string {
  const between = (one: string, two: string) => (DIGITS[two] === DIGITS[one]! + 1 ? DIGITS[one]! + 0.5 : null);
  return text
    .replace(/([一二兩三四五六七八])([二三四五六七八九])(十?)(?=[幾多]?(?:秒|分鐘))/g, (said, one: string, two: string, ten: string) => {
      const middle = between(one, two);
      return middle ? String(middle * (ten ? 10 : 1)) : said;
    })
    .replace(new RegExp(`${NUMBER}[幾多]秒`, "g"), (said, number: string) => (numberOf(number) % 10 ? said : `${numberOf(number) + 5}秒`))
    .replace(new RegExp(`${NUMBER}(?:分多鐘?|多分鐘?)`, "g"), "$1分半")
    .replace(new RegExp(`${NUMBER}分([二三四五]?十[一二三四五六七八九]?|[1-5]\\d)(?![\\d秒分段個張支倍%足])`, "g"), "$1分$2秒");
}

/** 把提到的每個時間換成 <秒數>：「前面三秒」→「前面<3>」、「後半段」→「後<一半>」，後面的規則就不用管時間怎麼寫。 */
export function timed(text: string, end: number): string {
  return roughly(text)
    // 「9:16」是比例；前後接著數字、「到」的才是時間（「9:16 到 9:20」）。
    .replace(RATIO, (said, at: number) => (/[\d到至~-]/.test((text[at - 1] ?? "") + (text[at + said.length] ?? "")) ? said : " "))
    .replace(new RegExp(`${NUMBER}(?:到|至|[-~～])${NUMBER}秒`, "g"), "$1秒到$2秒")
    .replace(/([前後])(?:半[段部]|一半)/g, (_, side: string) => `${side}<${end / 2}>`)
    .replace(LENGTH, (said, ...found: (string | undefined)[]) => {
      const [minutes, half, seconds] = found[0] ? found.slice(0, 3) : found[3] ? found.slice(3, 6) : [found[6], undefined, found[7]];
      const total = found[8] ? Number(found[8]) * 60 + Number(found[9]) : (minutes ? numberOf(minutes) * 60 : 0) + (half ? 30 : seconds ? numberOf(seconds) : 0);
      return Number.isFinite(total) ? `<${total}>` : said;
    });
}

export const secondsIn = (times: string) => [...times.matchAll(new RegExp(TIME, "g"))].map(([, seconds]) => Number(seconds));

/** 「開頭前面一點點大概兩秒」「尾巴我在找停止鍵那五秒」：說了在哪裡，中間隔著別的話，「那」後面才是幾秒。 */
const NEAR = "(?:前面|後面|的|那|這|有|一點點?|大概|大約|約|差不多)*(?:[^<前後]{0,14}[那這])?";
const SPAN = new RegExp([
  `${TIME}(?:開始)?留?(?:到|至|[-~～])${TIME}`, `(?:最?前面?|開頭|一開始|片頭)${NEAR}${TIME}`, `(?:最後面?|後面?|結尾|片尾|尾巴)${NEAR}${TIME}`,
  `${TIME}(?:以前|之前)`, `${TIME}(?:的?(?:地方|時候)|那[邊裡])?(?:以後|之後|後面|開始|起)`,
].map((form) => `(?:${form})`).join("|"), "g");

/** 說的是哪幾段時間：前面 3 秒、最後 5 秒、10 秒到 20 秒、一分鐘以後。 */
export function spansIn(times: string, end: number): Array<readonly [number, number]> {
  return [...times.matchAll(SPAN)].map(([, from, to, first, last, before, after]) => {
    if (from) return [Number(from), Number(to)];
    if (first ?? before) return [0, Number(first ?? before)];
    return last ? [end - Number(last), end] : [Number(after), end];
  });
}

/** 說了好幾個地方，中間還隔著別的話：「後半段比較精彩，前半段剪掉」。「前面 3 秒和最後 5 秒」是一起說的。 */
export function apart(times: string): boolean {
  const places = [...times.matchAll(SPAN)];
  return places.some((place, index) => {
    const before = places[index - 1];
    return before !== undefined && !/^(?:的|這|那|段|邊|地方|部分|[、和跟與及]|還有|以及|也|都|再)*$/.test(times.slice(before.index + before[0].length, place.index));
  });
}

export const PIECE = "(?:段|個(?:片段|畫面|鏡頭|影片|場景)?|支|張|片)";
/** 「後面那個垃圾桶」說的不是第幾段：只說「個」時，後面要是句尾或動作。 */
const LOOSE_PIECE = "(?:段|個(?:(?:片段|畫面|鏡頭|影片|場景)|(?=$|[刪剪不拿移放搬換調對互交太快慢也都去跟和與及、]))|支|張|片)";
const AND = "[、和跟及與]";
/** 「第 2 段」「第 2、3 段」「第二跟第四段」「第 2 到第 4 段」。 */
const NTH = `第${NUMBER}(?:${PIECE}?(?:${AND}|到|至)第?${NUMBER})*${PIECE}`;
/** 「最後一段」「前面兩段」「開頭那段」「倒數第二段」「中間那段」。 */
const FROM_END = `(倒數)第?${NUMBER}${PIECE}|(最前面?|前面?|開頭|一開始|最後面?|後面?|中間(?=的?那))的?(?:那?(?!半)${NUMBER}|那一?)${LOOSE_PIECE}`;
const CLIPS = new RegExp(`${FROM_END}|${NTH}`, "g");

/** 說的是第幾段。中間只隔著「跟」「到」的算一起說的；隔著別的話就是分開的兩件事（「第二段調亮第三段刪掉」）。 */
export function clipsIn(text: string, { clips }: FilmFacts): number[][] {
  const groups: number[][] = [];
  let end = -1;
  for (const { 0: said, 1: backwards, 2: nth, 3: side, 4: count, index } of text.matchAll(CLIPS)) {
    // 「第一二段」是第 1 段和第 2 段。
    let numbers = [...said.matchAll(new RegExp(NUMBER, "g"))].flatMap(([number]) => (/^[一二三四五六七八九]{2,}$/.test(number) ? [...number] : [number])).map(numberOf);
    // 只有一段時說「倒數第二段」：留著那個數字，才說得出「現在只有 1 段」。
    if (backwards) numbers = [numberOf(nth!) > clips ? numberOf(nth!) : clips + 1 - numberOf(nth!)];
    else if (side) {
      const many = Math.min(clips, count ? numberOf(count) : 1);
      // 四段的「中間那段」不知道是第二段還是第三段。
      if (side === "中間" && (clips - many) % 2) continue;
      numbers = Array.from({ length: many }, (_, at) => (/後/.test(side) ? clips - many : side === "中間" ? (clips - many) / 2 : 0) + at + 1);
    } else if (/[到至]/.test(said) && numbers.length === 2) numbers = through(numbers[0]!, numbers[1]!);
    const between = text.slice(end, index);
    const group = groups.at(-1);
    if (group && /^[到至]$/.test(between)) group.push(...through(group.at(-1)!, numbers[0]!).slice(1));
    else if (group && new RegExp(`^${AND}?$`).test(between)) group.push(...numbers);
    else groups.push(numbers);
    end = index + said.length;
  }
  return groups.map((numbers) => [...new Set(numbers)]);
}
const through = (from: number, to: number) => (to > from && to - from < 100 ? Array.from({ length: to - from + 1 }, (_, index) => from + index) : [from, to]);

/** 指著說的「這段」「那邊」；「這段影片」說的是整支。 */
export const POINTING = /[這那]一?段(?!影片)|[這那][裡邊]/;
/** 指著哪裡；「在這邊打字」「定在那邊」說的不是影片的某一段；「沒對焦的那段」已經說了是哪一種。 */
export const pointedAt = (text: string) => text.replace(/在[這那][裡邊](?![剪切加放刪停])|的[這那]一?段/g, "").match(POINTING)?.[0] ?? "";

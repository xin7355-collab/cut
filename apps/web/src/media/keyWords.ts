/**
 * 從字幕裡挑出要放大、變色的「重點字」：價錢、數字、「千萬不要」「免費」、最什麼、地名、常講到的東西。
 *
 * 全部用規則，在手機上算：字幕不用送出去，也不用下載模型。寧可少挑也不要挑錯——沒挑到的，逐句點一下就能加；
 * 挑到「不知道」「有時候」這種字放大，看的人會以為有什麼意思。
 */

/** 一句裡的一個候選；from、to 是字串裡的位置，worth 越大越值得放大。 */
interface Found {
  from: number;
  to: number;
  worth: number;
}

const NUMERALS = "一二兩三四五六七八九";
/** 中文數字要從一～九、十、半開始：「千萬不要」「萬一」「百分之」不是數字。 */
const HAN_NUMBER = `(?:[${NUMERALS}十][零〇${NUMERALS}十百千萬億]*(?:點[零${NUMERALS}]+)?|半(?=個?(?:小時|鐘頭|天|年|月|價)))`;
const AMOUNT = `(?:\\d[\\d,]*(?:\\.\\d+)?\\s?[萬億千百]?|${HAN_NUMBER})[多幾]?`;

const MONEY = "塊錢|塊|元|美[金元]|日[圓幣元]|韓[元幣]|台幣|人民幣|港幣|歐元|泰銖";
const SPAN = "個?(?:多|半)?(?:小時|鐘頭)半?|分半?鐘|秒鐘?|天[一二兩三四五六七]夜|天|個(?:多|半)?月|個(?:多)?(?:禮拜|星期)|週(?![年末刊])|年半?(?![級輕紀末底初代坂])[前後]?|歲";
const SIZE = "公里|公尺|公分|公斤|公克|公噸|公頃|毫升|公升|坪|吋|度(?![過假])|瓦";
const PART = "[%％倍折]|成(?![就是會功為了本長人年績立語果分都沒])";
/** 這幾種東西要夠多才算重點：「賣兩百碗」是，「一盤花枝丸」不是。 */
const THINGS = "個人|人份|[人位名次遍趟種件張支隻條碗杯盤份包瓶盒袋箱顆本集頁題關樓間家台輛站組座棟棵罐片粒套道]";
/** 幾個「什麼」才有意思的：三個步驟、兩個重點。 */
const POINTS = "[個大項種](?:小|大)?(?:步驟|技巧|方法|重點|祕訣|秘訣|撇步|原因|理由|關鍵|動作|訣竅|錯誤|習慣|階段|好處|壞處|優點|缺點|觀念|景點)|招|步驟";

const digitOf = (char: string): number => (char === "兩" ? 2 : NUMERALS.replace("兩", "").indexOf(char) + 1);

/** 大約是多少；只用來分夠不夠多。 */
export function valueOf(text: string): number {
  const digits = /^\d[\d,]*(?:\.\d+)?/.exec(text)?.[0];
  let total = 0;
  let section = 0;
  let current = digits ? Number(digits.replaceAll(",", "")) : 0;
  for (const char of text.slice(digits?.length ?? 0)) {
    const unit = { 十: 10, 百: 100, 千: 1000 }[char];
    if (unit) {
      section += (current || 1) * unit;
      current = 0;
    } else if (char === "萬" || char === "億") {
      total = (total + section + current) * (char === "萬" ? 1e4 : 1e8);
      section = 0;
      current = 0;
    } else if (NUMERALS.includes(char)) current = digitOf(char);
    else if (char === "點" || char === "半") break;
  }
  return total + section + current;
}

/** worth：這個數字多值得放大（0＝不用）；value 是大約多少、text 是整個說法、before 是前面的字。 */
const NUMBERS: ReadonlyArray<{ pattern: RegExp; worth: (value: number, text: string, before: string) => number }> = [
  { pattern: new RegExp(`(?:NT)?[$＄]\\s?(${AMOUNT})`, "g"), worth: () => 5 },
  { pattern: new RegExp(`(?:${AMOUNT}[到至~～-])?(${AMOUNT})\\s?(?:${MONEY})`, "g"), worth: (value, text) => (value >= 2 || /錢$/.test(text) ? 4.8 : 0) },
  { pattern: new RegExp(`百分之(百|${AMOUNT})`, "g"), worth: () => 4.6 },
  { pattern: new RegExp(`(${AMOUNT})\\s?(?:${PART})`, "g"), worth: () => 4.6 },
  // 「十分推薦」的十分是「很」。
  { pattern: new RegExp(`(${AMOUNT})(?:顆星|分熟?(?![鐘之享手開別類期店隊公子析給配]))`, "g"), worth: (value, text) => (value >= 2 && text !== "十分" ? 4.4 : 0) },
  { pattern: new RegExp(`(${AMOUNT})月${AMOUNT}[日號]`, "g"), worth: () => 4.2 },
  { pattern: new RegExp(`(?:清晨|早上|上午|中午|下午|傍晚|晚上|半夜|凌晨)(${AMOUNT})點(?:半|多|${AMOUNT}分)?(?!${NUMERALS})`, "g"), worth: () => 3.6 },
  { pattern: new RegExp(`(?:${AMOUNT}[到至~～-])?(${AMOUNT})\\s?(?:${SPAN})`, "g"), worth: spanWorth },
  { pattern: new RegExp(`(${AMOUNT})\\s?(?:${SIZE})`, "g"), worth: (value) => (value >= 2 ? 4.2 : 0) },
  // 6000Pa、256GB；「iPhone 17 Pro」的 17 是型號，整個名字一起挑（PHRASES）。
  { pattern: new RegExp(`(\\d[\\d,]*(?:\\.\\d+)?)\\s?(?!App|app|OK|ok)[A-Za-z]{1,4}(?![A-Za-z])`, "g"), worth: (_value, _text, before) => (/[A-Za-z]\s?$/.test(before) ? 0 : 4.2) },
  { pattern: /(\d[\d,.]*)\s(?:percent|dollars?|people|times|(?:second|minute|hour|day|week|month|year)s?)\b/g, worth: () => 4.2 },
  { pattern: new RegExp(`(${AMOUNT})(?:${POINTS})`, "g"), worth: (value) => (value >= 2 ? 3.8 : 0) },
  { pattern: new RegExp(`(${AMOUNT})(?:${THINGS})`, "g"), worth: (value) => (value >= 10 ? 4 : 0) },
  // 沒有單位的大數字多半是價錢、薪水：「一個晚上一千二」「低消一百五」「總價一千五百八十萬」；2026、電話號碼不是。
  { pattern: new RegExp(`(?:${AMOUNT}[到至~～-])?(${AMOUNT})`, "g"), worth: (value, text) => ((value >= 1000 && !/\d{4}|\d-/.test(text)) || /百[一二三四五六七八九]$/.test(text) ? 4 : 0) },
];

/** 時間：「一天」「這兩天」太平常，「2026 年」是年份。 */
function spanWorth(value: number, text: string, before: string): number {
  if (/歲$/.test(text)) return 4;
  if (/年$/.test(text) && value >= 1900) return 0;
  if (/[天年]$/.test(text) && /[這那]$/.test(before)) return 0;
  return value !== 1 || /[多半鐘秒時]/.test(text) ? 4 : 0;
}

const PHRASES: ReadonlyArray<readonly [RegExp, number]> = [
  [/免費|不用錢|不用花錢|半價|買一送一|破盤|史上最低|大特價/g, 5],
  [/千萬(?:不要|別|不能|不可以|記得|要)|絕對(?:不要|不能|別|不可以|不會)|一定要|必[買吃看去玩學點備逛拍喝]|不要再/g, 4.4],
  [/限時[特優][價惠]|特價|打折|優惠|唯一|獨家|[秘祕][密訣]|關鍵|重點|危險|後悔|限量|第一名|總?冠軍賽?|不可思議|超值|划算|隱藏版|踩雷|地雷|省錢|詐騙|穩賺不賠|入口即化|笑到(?:不行|流淚|肚子痛)/g, 4],
  [/第一次|按讚(?:[、和跟]?(?:訂閱|分享|留言))*|訂閱|沒想到|竟然|居然|終於|小心|注意|推薦|全新|首次|值得|放棄|(?:小)?技巧|[優缺]點|特色/g, 3.2],
];

/** 這些字在詞裡面，多半不是東西的名字：「不知道」「拍出來」「有時候」「一點點」「買東西」。 */
const PLAIN = /東西|地方|時間|事情|朋友|[一不沒有是的了著過來去上下出起到得很就都也還會能要想說看點些個們麼這那哪怎什誰幾時候然而且因為所以但可如果或者被把給讓跟和與從在對向往於由我你妳他她它自己每再又才只最後前先等吧嗎呢啊喔耶哈做弄用完]/;
/** 地名可以有的字：東大門夜市、小琉球。一般的詞有這些字，多半是「大部分」「好幾次」。 */
const PLAIN_TOO = /[好多少大小]/;
const VERY = /^(?:最|超級?|無敵|有夠|爆|非常|特別|太|更)$/;
/** 接在「最、超、太」後面不是在形容：最後、最近、超市、超過、太陽、太魯閣；「最有名」「超有趣」是。 */
const NOT_VERY = /^(?:[後近初終市商過級人車速越跑載陽太平極空魯子監后的是要會想了在讓]|音[波速]|能力|有(?![名趣感效用料力]))/;
/** 「超級多的人」「太甜了」：後面這種字不是形容的一部分。 */
const PARTICLE = /^[的了是嗎吧啊喔呢就都也很在要會有沒不到得把被跟和人]$/;
const HAN = /^\p{Script=Han}+$/u;
const isPlace = (name: string) => PLACES.has(name) || (name.length >= 3 && new RegExp(`(?:${SPOTS})$`).test(name) && !PLAIN.test(name));
/** 一看就是地方的。 */
const SPOTS = "夜市|老街|公園|博物館|美術館|動物園|遊樂園|水族館|步道|瀑布|溫泉|海灘|沙灘|大橋|燈塔|神社|大社|市場|車站|燈會|農場|牧場|水庫";
/** 接在前一個詞後面，合起來是一個地方、一種吃的：士林＋夜市、仙人掌＋冰。 */
const TAIL = new RegExp(`^(?:國家公園|${SPOTS}|[冰麵湯茶丸餅粥])$`);
/** 去哪裡、做什麼、叫什麼：斷詞切不出來的名字（嘉明湖、清水寺、番茄炒蛋）從前面的動詞看。 */
const NAMED: readonly RegExp[] = [
  new RegExp(`(?:[去到來在逛往]|挑戰)(\\p{Script=Han}{2,5}(?:[寺廟宮湖潭島塔社園館街]|${SPOTS}))`, "gu"),
  /(?:[來教][做吃煮逛玩]|挑戰|開箱|介紹|[名就]叫做?|叫做)(\p{Script=Han}{2,6})$/gu,
];
const PLACES = new Set((
  "台北 臺北 新北 基隆 桃園 新竹 苗栗 台中 臺中 彰化 南投 雲林 嘉義 台南 臺南 高雄 屏東 宜蘭 花蓮 台東 臺東 澎湖 金門 馬祖 綠島 蘭嶼 小琉球 墾丁 九份 淡水 平溪 烏來 清境 阿里山 日月潭 合歡山 太魯閣 "
  + "七股 北投 貓空 鹿港 埔里 集集 溪頭 恆春 礁溪 羅東 玉山 日本 東京 大阪 京都 奈良 神戶 名古屋 北海道 札幌 沖繩 福岡 九州 韓國 首爾 釜山 濟州島 泰國 曼谷 清邁 香港 澳門 新加坡 越南 峴港 美國 紐約 法國 巴黎 英國 倫敦 義大利"
).split(" "));

interface Word {
  text: string;
  at: number;
}

let segmenter: Intl.Segmenter | null | undefined;
/** 切成詞；瀏覽器沒有斷詞功能時是空的（數字、「免費」這類照樣挑得到）。 */
function wordsOf(text: string): Word[] {
  segmenter ??= typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh-Hant", { granularity: "word" }) : null;
  return segmenter ? [...segmenter.segment(text)].filter((item) => item.isWordLike).map(({ segment, index }) => ({ text: segment, at: index })) : [];
}

function* numbersIn(text: string): Generator<Found> {
  for (const { pattern, worth } of NUMBERS) {
    for (const match of text.matchAll(pattern)) {
      // 第幾個、第幾天只是順序；數字從中間開始的（135 塊的 35）也不是。
      if (/[第\d.]$|[一二兩三四五六七八九十百千萬億]$/.test(text.slice(0, match.index)) && !/^[$＄百]/.test(match[0])) continue;
      const value = worth(valueOf(match[1]!), match[0], text.slice(0, match.index));
      if (value) yield { from: match.index, to: match.index + match[0].length, worth: value };
    }
  }
}

/** iPhone 17 Pro、Switch 2：整個型號一起。整句英文的不算（「You need 3 minutes」）。 */
const MODEL = /[A-Za-z][A-Za-z+-]*\s?\d+[A-Za-z]*(?:\s(?:Pro|Max|Plus|Ultra|[Mm]ini|Air|SE))*/g;

function* phrasesIn(text: string): Generator<Found> {
  if (/\p{Script=Han}/u.test(text)) for (const match of text.matchAll(MODEL)) yield { from: match.index, to: match.index + match[0].length, worth: 3.6 };
  for (const match of text.matchAll(/[「『《“"]([^」』》”"]{1,12})[」』》”"]/g)) yield { from: match.index + 1, to: match.index + 1 + match[1]!.length, worth: 5 };
  for (const [pattern, worth] of PHRASES) for (const match of text.matchAll(pattern)) yield { from: match.index, to: match.index + match[0].length, worth };
  for (const pattern of NAMED) {
    for (const match of text.matchAll(pattern)) {
      const to = match.index + match[0].length;
      if (!PLAIN.test(match[1]!)) yield { from: to - match[1]!.length, to, worth: 3.3 };
    }
  }
}

/** 最好吃、超大塊、非常推薦：形容的字只有一個、後面還黏著一個的，一起放大。 */
function* praiseIn(words: readonly Word[]): Generator<Found> {
  for (const [index, word] of words.entries()) {
    const next = words[index + 1];
    // 「最好先訂位」的最好是建議；「最好吃」「最好的一天」才是在形容。
    if (word.text === "最好" && next && !/^[的吃喝看聽用玩]/.test(next.text)) continue;
    if (VERY.test(word.text) && next && next.at === word.at + word.text.length && !NOT_VERY.test(next.text)) {
      const after = words[index + 2];
      const whole = next.text.length === 1 && after?.at === next.at + 1 && /^\p{Script=Han}$/u.test(after.text) && !PARTICLE.test(after.text) ? after : next;
      yield { from: word.at, to: whole.at + whole.text.length, worth: word.text === "更" ? 2.8 : 3.6 };
    } else if (/^[最超太]\p{Script=Han}{1,3}$/u.test(word.text) && !NOT_VERY.test(word.text.slice(1))) {
      yield { from: word.at, to: word.at + word.text.length, worth: 3.6 };
    }
  }
}

/** 地名、東西的名字（三個字以上的詞）；整支影片講到越多次的越值得。 */
function* namesIn(words: readonly Word[], times: ReadonlyMap<string, number>): Generator<Found & { name: string }> {
  for (const [index, word] of words.entries()) {
    const before = words[index - 1];
    const joined = TAIL.test(word.text) && before && before.at + before.text.length === word.at && HAN.test(before.text) && before.text.length >= 2 && !PLAIN.test(before.text);
    const from = joined ? before.at : word.at;
    const name = joined ? before.text + word.text : word.text;
    const found = { from, to: word.at + word.text.length, name };
    if (joined || isPlace(name)) yield { ...found, worth: 3.4 };
    else if (name.length >= 3 && HAN.test(name) && !PLAIN.test(name) && !PLAIN_TOO.test(name)) yield { ...found, worth: 2.8 + Math.min(0.4, times.get(name)! * 0.1) };
  }
}

/** 同一個名字放大兩次就夠了：每次講到都放大，反而沒有重點。 */
const NAME_LIMIT = 2;
/** 值得到這個程度才放大；一句裡的第二個要更值得。 */
const WORTH = 2.7;
const SECOND_WORTH = 3.5;
/** 這麼長的句子才挑第二個。 */
const LONG = 12;

/** 每一句挑出來的重點字，照出現的先後；沒有值得放大的就是空的。 */
export function pickKeyWords(texts: readonly string[]): string[][] {
  const lines = texts.map(wordsOf);
  const times = new Map<string, number>();
  for (const line of lines) for (const word of new Set(line.map(({ text }) => text))) times.set(word, (times.get(word) ?? 0) + 1);
  const told = new Map<string, number>();
  return texts.map((text, index) => {
    const found: Array<Found & { name?: string }> = [...numbersIn(text), ...phrasesIn(text), ...praiseIn(lines[index]!), ...namesIn(lines[index]!, times)];
    const kept: typeof found = [];
    const room = text.length > LONG ? 2 : 1;
    for (const item of found.sort((a, b) => b.worth - a.worth || (b.to - b.from) - (a.to - a.from) || a.from - b.from)) {
      if (kept.length >= room || item.worth < (kept.length ? SECOND_WORTH : WORTH)) break;
      if (item.name && (told.get(item.name) ?? 0) >= NAME_LIMIT) continue;
      if (kept.some((other) => item.from < other.to && other.from < item.to)) continue;
      kept.push(item);
      if (item.name) told.set(item.name, (told.get(item.name) ?? 0) + 1);
    }
    return kept.sort((a, b) => a.from - b.from).map(({ from, to }) => text.slice(from, to));
  });
}

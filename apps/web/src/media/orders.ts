import {
  BAD_SHOTS, CAPTION_PLACES, CAPTION_SIZES, MAX_ORDERS, MOSAIC_LOOKS, MUSIC_CHANGES, ORDER_COLORS, ORDER_FILTERS, ORDER_FORMATS, ORDER_MOODS, ORDER_STYLES, ORDER_TRANSITIONS, SOUND_CHANGES, VOICE_CHANGES, ZOOM_MOVES,
  type FilmFacts, type Order,
} from "@cut/director-protocol";
import { ASKING, BARE, BEGGING, breaksIn, CLOSED, DOES, HAS_TOPIC, isTalk, mayCut, OPENS_TOPIC, simplify, thanked, tidy, WISHING, type Break } from "./orderBreaks";
import { missedIn } from "./orderMissed";
import { ANY_NUMBER, clipsIn, PIECE, pointedAt, POINTING, secondsIn, timed } from "./orderPlaces";
import { aboutSong, asksBack, asksWhichClip, BAD, BLURRED, clock, cutsOneEnd, isAnswered, isGuess, isOrder, isPace, isPart, isVague, JOINT, KEY_WORD, ordersOf, PART_OF_FILM, PERSON, pointsAt, THING, understand, type Clause, type Found } from "./orderRules";
import { rateLabel } from "./speed";

/**
 * 打字（或用鍵盤的麥克風講）想怎麼改 → 要做哪幾件事。常見的說法在手機上就聽得懂，不用上網；
 * 聽不懂的原句留著告訴使用者，不亂猜。這裡把一段話切成一小句一小句；一小句怎麼聽懂在 orderRules.ts，怎麼做在 orderRun.ts。
 */

export interface Heard {
  orders: Order[];
  /** 聽懂了，但這裡做不了或少了東西：說去哪裡做、要補什麼。 */
  hints: string[];
  /** 聽不懂、或只聽懂一部分的（原本的字）。 */
  unknown: string[];
  /** 聽起來只是在說明、沒有要改什麼的（「這是我們去澎湖拍的」）：和「沒照做」分開講，不會像出錯。 */
  talk: string[];
}

/** 給使用者照抄、再改成自己要的：每一種能做的事都有一句。 */
export const ORDER_EXAMPLES = [
  "幫我剪成 60 秒", "把不好看的畫面刪掉", "把沒講話的空白剪掉", "幫我做成電影風格", "做成直式，把小朋友放在畫面中間", "前面加上標題「澎湖三天兩夜」", "最後加上「謝謝觀看」",
  "字幕放大一點，往上移", "字幕的重點放大、變紅色", "音樂換成輕快的", "音樂小聲一點", "聲音變低沉", "換畫面的地方加溶解轉場", "前面 5 秒剪掉", "第 3 段刪掉", "第 2 段快一點", "畫面不要那麼晃", "太暗了，調亮一點", "照拍攝時間排", "直的照片兩兩並排", "不滿意，換一版",
] as const;

/** 改的是哪個東西；一樣的話後面說的算數。比哪一種切法好時會一直問，記下來才不會每次重算。 */
const things = new WeakMap<Order, string>();
function thingOf(order: Order): string {
  const known = things.get(order);
  if (known) return known;
  const thing = order.do === "cut" || order.do === "delete_clip" || order.do === "move_clip" ? JSON.stringify(order) : `${order.do} ${"clip" in order ? order.clip : ""}`;
  things.set(order, thing);
  return thing;
}

/** 改同一個東西的只留最後說的，照說的先後排。「糊的剪掉，晃的也剪掉」不是改口：合成一件。 */
export function lastSaid(said: readonly Order[]): Order[] {
  // 「音樂拿掉，換一首輕快的」「換一首，算了，不要音樂」：後面說的才算。
  const song = said.findLastIndex((order) => order.do === "song"), silent = said.findLastIndex((order) => order.do === "music" && order.change === "remove");
  const orders = song < 0 || silent < 0 ? said : said.filter((order) => (song > silent ? order.do !== "music" || order.change !== "remove" : order.do !== "song"));
  const last = new Map(orders.map((order, index) => [thingOf(order), index]));
  const bad = orders.filter((order) => order.do === "remove_bad");
  const kinds = bad.every((order) => order.kinds) && new Set(bad.flatMap((order) => order.kinds!));
  // 「要歡樂的音樂，幫我換一首」：後面那句沒說感覺，要的還是歡樂的。
  const mood = orders.findLast((order) => order.do === "song" && order.mood);
  // 「重點字變紅色，大一點」：同一件事說了兩樣，合成一件；「重點字拿掉」之前說的都不算。
  const words = orders.filter((order) => order.do === "key_words");
  const dressed = Object.assign({}, ...words.slice(words.findLastIndex((order) => !order.on) + 1)) as Partial<Order>;
  return orders.filter((order, index) => last.get(thingOf(order)) === index).map((order) => (order.do === "song" && mood ? mood : order.do === "key_words" ? { ...order, ...dressed } as Order
    : order.do !== "remove_bad" || bad.length < 2 ? order : { do: "remove_bad", ...(kinds && kinds.size < 3 ? { kinds: [...kinds] } : {}) }));
}

const SLOW_ALONE = "節奏要慢一點：連長度一起說，例如「剪成 60 秒，節奏慢一點」。";

/** 整段話聽到的整理好：猜的讓給明確說的，改同一個東西的只留最後說的，一樣的說明只留一次。worth：聽懂多少，拿來比哪一種切法好。 */
function settle(found: readonly Found[]): { orders: Order[]; hints: string[]; worth: number } {
  const firm = found.filter(isOrder);
  const told = new Set(firm.map(thingOf));
  // 「他講話超小聲，把第四段他的聲音調大」：說了是哪一段，就不用猜整支。
  // 「換一首，不要這麼吵」：沒說感覺的那句不算說過，合起來才是要換安靜一點的。
  const said = (order: Order) => (order.do === "song" && order.mood ? firm.some((other) => other.do === "song" && other.mood) : told.has(thingOf(order))) || (order.do === "shorten" && firm.some((other) => other.do === "again")) || (ON_ONE_CLIP.includes(order.do) && firm.some((other) => other.do === order.do));
  // 節奏（多久換一個畫面）由剪輯風格決定，要重新剪才看得出來。
  const recut = found.flatMap(ordersOf).some((order) => order.do === "shorten" || order.do === "again");
  const all = found.map((item): Found => (!isPace(item) ? item : recut ? { guess: [{ do: "style", style: "cinema" }] } : SLOW_ALONE));
  const only = all.filter((item) => ordersOf(item).length).length === 1;
  const kept = all.filter((item) => !(isGuess(item) && (item.guess.some(said) || (item.yields === "any" ? !only : firm.some((order) => item.yields?.includes(order.do))))));
  const orders = lastSaid(kept.flatMap(ordersOf));
  const heard = kept.filter((item) => typeof item === "string");
  const hints = heard.filter((hint, index) => !heard.includes(hint, index + 1) && !isAnswered(hint, orders));
  return {
    orders, hints,
    // 一句抱怨算一件，不管猜了幾個動作；說明不如做得到的事。
    worth: lastSaid(kept.filter(isOrder)).length + kept.filter((item) => isGuess(item) && !item.also).length * 0.9 + hints.length * 0.75,
  };
}

const sameOrder = (one: Order, other: Order) => JSON.stringify(one) === JSON.stringify(other);
/** 畫面上看得到的選項名字：有人會照樣打出來，還加上「」。 */
const OPTIONS = new Set<string>([ORDER_FILTERS, ORDER_TRANSITIONS, ORDER_STYLES, ORDER_COLORS].flatMap((table) => Object.values(table)));

/** 自己一句、沒說是什麼：說的是上一句。 */
const NEVER_MIND = /^(?:還是)?(?:不[要用]了?(?:好了|啦|吧)?|算了|取消(?:好了|吧)?)$/;
/** 「第二段刪掉，等等那是我媽，留著」：剛說要刪的不刪了。 */
const KEEP_IT = /^(?:還是|那就?|先|就)*留(?:著|下來)(?:好了|就好|吧|啦)*$/;
const REMOVING: ReadonlyArray<Order["do"]> = ["delete_clip", "cut", "remove_bad", "remove_silence", "remove_captions"];
/** 說錯了，前一句不算。「不是」「等一下」後面要馬上重說才算。 */
const MISTAKE = `不對(?![焦勁])|[啊欸]不是(?=[啦喔，,\\s]*(?:是|第?${ANY_NUMBER}[秒分段倍個]))|喔?不是(?=[啦喔，,\\s]+(?:是|第?${ANY_NUMBER}[秒分段倍個]))|不是啦|我是說|說錯了?|算了|等(?:一下|等)(?=.{0,3}${ANY_NUMBER}[秒分段倍個]|[，,\\s]*(?:先|還是)?不[要用])`;
/** 「是一分鐘喔，不是三十秒」：要的是前面那個，後面那個不能當成改口。 */
const NOT_THIS = new RegExp(`(^|[^啊欸])不是(?:第?${ANY_NUMBER}(?:分鐘?半?|秒鐘?|倍|${PIECE}))(?=是|[，,。；;！!？?\\s]|$)`, "g");
const TOOK_BACK = /^(?:不對|[喔啊欸]?不是啦?|我是說|說錯了?|算了|等(?:一下|等))$/;
/** 「第二段刪掉，等一下，不要刪，放最後面就好」：收回的是上一句，接著說的還是那一段。 */
const NOT_THAT = /^\s*(?:先|還是)?不[要用](?:[刪剪]掉?|拿掉|移|換|改|動)?(?:了|好了|啦|吧)*[，,\s]*/;
const SEPARATOR = new RegExp([
  "[，,。．；;！!？?、\\n（）()]+|…+|\\.{2,}|[～~](?!\\s*\\d)", "(?:^|[\\s：:])\\d+[.、](?=\\s*[^\\d\\s])", "[：:](?!\\s*\\d)", MISTAKE,
  "還是|但是|可是|不過(?![分是])|然後|接著|再來(?!一)|還有(?!人|沒有|點)|並且|而且|另外|同時|以及|所以", "順便(?=[把幫加放換套用讓將字音畫第最前後])", "再(?=[把幫加放換套剪刪調拿配補](?!一[次版個支遍]))",
].join("|"));
/** 「把……」還沒說要怎樣：和下一段接起來看。 */
const UNFINISHED = /^[把將]/;
const ONLY_THING = new RegExp(`^(?:${THING})$`);
const FIRST_THING = new RegExp(THING);
/** 只說了對象，要做什麼在後面：「太暗、模糊的刪掉」「第 2、3 段不要」「第二段，快一點」「字幕、音樂都不要」。 */
const LISTED = new RegExp(`^[把將]?(?:第?${ANY_NUMBER}${PIECE}?|[^、]{0,4}(?:${BAD}|重複)[^、不]{0,3}的|沒對[到準]?焦|${THING})$`);
const listed = (raw: string) => simplify(raw).split("、").every((item) => LISTED.test(item));
/** 「標題：澎湖三天」「第二段：黑白」冒號前後是同一件事；「客人要求：」只是開場白。 */
const LABEL = /(?:標題|片[頭尾]|開頭|結尾|結語|最後|前面|字|字幕|音樂|聲音|比例|尺寸|風格|濾鏡|轉場|速度|長度|顏色|色調)(?:上面?)?(?:就|要|請)?(?:是|寫著?|為|叫做?|用|打|[改換]成|要)?$/;
/** 「換一個」：前面在說音樂、轉場就是換那個，沒有就是換一版。 */
const ANOTHER_ONE = /^換(?:一?[個條]|別的)(?:看看|好了|吧)*$/;
const MARK = /[\ue000-\uf8ff]/g;

/** 一件事講不到這麼長；也讓很長的一句話不用算太久。 */
const LONGEST_PART = 40;
const OTHERS = /^[把將]?(?:其[他它]|剩下)的?(?:幾?段)?/;
/** 講錯了只重說數字：「留最後三十秒，等一下，四十秒好了」換掉的是上一句的三十秒。 */
const VALUES = [`${ANY_NUMBER}(?:分鐘?(?:半|${ANY_NUMBER}秒)?|秒鐘?)`, `${ANY_NUMBER}倍`, `第?${ANY_NUMBER}${PIECE}(?!字)`];
/** 正在說要放哪一首。「換一首，溫馨一點的」「這首太嗨了，換慢一點的」：接著說的感覺是音樂的，不是影片的。 */
const NEXT_SONG = "換一首音樂";
/** 「重點字放大，變紅色」：變紅色的是重點字，不是整句字幕。 */
const THESE_WORDS = "重點字";
/** 「這首是去年用的，太慢了」：說的是現在這首，不是影片。 */
const THIS_SONG = "這首音樂";
/** 說到這些，下一句沒再說一次主題時還是在講它。「那個字有夠小」說的是字幕，「畫面切過去好硬」說的是轉場。 */
const subjectIn = (raw: string) => (/[擋遮][到住]/.test(raw) ? null : KEY_WORD.test(raw) ? THESE_WORDS
  : /[這那][首條]/.test(raw) ? THIS_SONG : raw.match(/字幕|標題|音樂|聲音|轉場|濾鏡|節奏/)?.[0] ?? (JOINT.test(raw) ? "轉場" : /(?:^|[^名數打文幾])字(?!卡|體)/.test(raw) ? "字幕" : raw.match(PERSON)?.[0] ?? null));
const ABOUT_FILM = /[做剪弄拍套]|風|版|影片|畫面|整[支個體]/;
/** 剛說完是哪一段（「第五段是下雪的合歡山，色調冷一點」），接著說的這些還是那一段的。 */
const OF_CLIP = /^(?:畫面|[顏配]色|色調|聲音|原音|濾鏡|速度)/;

/** 沒標點接著說的還是那一段：「第二段先不要刪，放到最後面」。 */
const ON_THE_LIST: ReadonlyArray<Order["do"]> = ["move_clip", "delete_clip"];

/** 上一句說到哪裡：主題（字幕、音樂…）和第幾段。stuck：那一段怎麼了、還沒說要怎麼辦（「第二段太暗」）。 */
interface Carry {
  subject: string;
  clip: string;
  stuck: boolean;
}
/** 一種切法聽到的。 */
interface Path {
  found: Found[];
  unknown: string[];
  /** 切成幾段；其中幾段聽懂了、但不用做什麼（「字幕不要動」）；提到了、卻沒有哪件事在做的有幾樣。 */
  parts: number;
  quiet: number;
  missed: number;
  carry: Carry;
  /** 聽懂的每一段，和說那一段之前講到哪裡。 */
  heard: ReadonlyArray<{ raw: string; found: readonly Found[]; carry: Carry }>;
}
/** 一句聽到的。open：沒聽懂、或只是在抱怨，下一句可能會補上（「最後 8 秒我在關手機，拿掉」「黑到看不見，那種拿掉」）。 */
interface Said extends Pick<Path, "found" | "unknown"> {
  raw: string;
  open: boolean;
  /** 說這句之前講到哪裡。 */
  before: Carry;
}
/** 只對某一段做也做得到的。 */
const ON_ONE_CLIP: ReadonlyArray<Order["do"]> = ["speed", "filter", "sound", "voice"];
/** 只能整支做，但剛說完那一段的毛病，說的就是那一段。 */
const ON_THAT_CLIP: ReadonlyArray<Order["do"]> = ["brighten", "steady"];
/** 「拍得很暗，幫我處理一下」：前面聽懂了，這句沒有多說什麼。 */
const FIX_IT = /^(?:處理|調整?|修|救|弄|改|排|對準|想辦法)(?:一下|看看|一[調修弄改]|一點|好)*$/;
/** 「我講錯話的地方在一分十秒那邊，幫我剪掉」：前面只能回一句說明，這句說的還是那件事。 */
const CUT_IT = /^(?:[剪刪拿去關]掉|不要)[了吧啦]*$/;
/** 「字幕刪掉，啊，不對，不要刪」中間的「啊」不是一句話。 */
const SIGH = /^[啊阿喔哦噢嗯呃欸唉哎蛤齁]+$/;
/** 「小聲一點，不要蓋過我講話的聲音」：前面那句沒說是什麼，說的是音樂。 */
const DROWNING = /[蓋壓][過住].*(?:[講說唸念]|聲)/;
const onlyTold = (found: readonly Found[]) => found.length > 0 && found.every((item) => typeof item === "string");

/** 使用者說的話 → 要做哪幾件事。film 用來算「最後一段」「最後 5 秒」，並擋掉不存在的時間。 */
export function hear(sentence: string, film: FilmFacts): Heard {
  const quotes: string[] = [];
  const marked = tidy(sentence.replace(/[「『“"]([^」』”"]*)[」』”"]/g, (_, inside: string, at: number) => {
    // 「用「甩鏡」」是選項的名字，不是標題要寫的字。
    if (OPTIONS.has(inside.trim()) && !/[加寫打放題字]|開頭|最後|前面/.test(sentence.slice(Math.max(0, at - 6), at))) return inside;
    return String.fromCharCode(0xe000 + quotes.push(inside.trim()) - 1);
  }))
    // 「最後再加上…」「不用再配樂」「我晚點再放」的「再」不是在講下一件事；「顏色不對」不是在改口。
    .replace(/(最後|結尾|片尾|開頭|前面|[要用會必想能別]|需要|晚點|待會)再(?=[把幫加放換套用剪刪調拿配補寫打](?!一[次版個支遍]))/g, "$1").replace(NOT_THIS, "$1").replace(/([色調線面音覺序例奏])(有點|好像|都)?不太?對/g, "$1怪怪的");
  const quoteAt = (mark: string) => quotes[mark.charCodeAt(0) - 0xe000] ?? "";
  const plain = (raw: string) => raw.replace(MARK, (mark) => `「${quoteAt(mark)}」`).trim().replace(/、$/, "");
  const clauseOf = (raw: string): Clause => {
    const mark = raw.match(MARK)?.[0];
    return { text: simplify(raw), raw: thanked(raw).replace(/title|片名/i, "標題"), quoted: mark ? quoteAt(mark) || null : null, film };
  };
  const listen = (raw: string): Found[] | null => (simplify(raw) ? understand(clauseOf(raw)) : []);

  /** 聽一小句；聽不懂就接在上一句的主題後面再聽一次：「字幕放大、改黃色」的「改黃色」說的還是字幕。 */
  const read = (raw: string, { subject, clip, stuck }: Carry): Found[] | null => {
    // 「第三段不要動，其他的改黑白」：其他的是第三段以外的。
    const others = clip && listen(raw.replace(OTHERS, `除了${clip}`));
    if (others && OTHERS.test(raw)) return others;
    // 「標題寫「小寶滿月」，字體大一點」：說的是標題的字；「不對，是六個字」不是要再寫一個標題。
    const title = subject === "標題" ? listen(subject + raw) : null;
    const aboutTitle = title?.some(isOrder) ? null : title;
    if (aboutTitle && /^字(?!幕)/.test(simplify(raw))) return aboutTitle;
    // 「音樂換成輕快的，節奏快一點」：說的是那首歌，不是要把影片剪短。
    if (subject === NEXT_SONG && /^節奏/.test(simplify(raw))) return listen(subject + raw);
    let found = listen(raw);
    let text = raw;
    // 「音樂太大聲，小聲一點」說的還是音樂，不是影片的聲音；「節奏太快，慢一點」說的還是節奏，不是整支放慢。
    const still = (order: Order) => !("clip" in order) && (order.do === "sound" ? order.change !== "mute" && subject.includes("音樂")
      : (order.do === "speed" && (subject === "節奏" || subject === THIS_SONG)) || (subject === NEXT_SONG && ["speed", "style", "filter", "again"].includes(order.do) && !ABOUT_FILM.test(raw)));
    const same = !HAS_TOPIC.test(raw) && found?.length === 1 && found.flatMap(ordersOf).some(still);
    // 「段落中間，要那種慢慢暗掉的」：說的是轉場，不是畫面太暗。
    const joint = subject === "轉場" && Boolean(found?.length) && found!.every(isGuess);
    // 聽得懂但做不了的，也看看是不是在說上一句的主題：「轉場不要太花，用淡出淡入」。
    if (same || joint || !found || (found.length && !found.some((item) => ordersOf(item).length))) {
      const told = subject === "標題" ? aboutTitle : subject ? listen(subject + raw) : null;
      if (!found && !told && clip && !HAS_TOPIC.test(raw.replace(/最?[前後]面?/g, ""))) {
        const there = listen(clip + raw);
        if (there?.some((item) => ordersOf(item).some((order) => ON_THE_LIST.includes(order.do)))) return there;
      }
      if (told?.some(asksBack) || (!found && !told)) return null;
      // 「音樂不要了，我只要留我自己…」：接上「音樂」才變成要放自己的歌的，不算聽懂。
      if (!found && subject !== NEXT_SONG && told!.length > 0 && told!.every((item) => typeof item === "string" && aboutSong(item)) && !/[換改選挑找加放配用首歌唱]/.test(raw)) return null;
      // 「換一首」後面隨便接什麼都還聽得出「換一首」：有多說感覺、大小聲、哪個歌手的才算聽懂。
      if (!found && subject === NEXT_SONG && !ANOTHER_ONE.test(simplify(raw)) && !told!.some((item) => (typeof item === "string" ? !DOES.test(raw) : ordersOf(item).some((order) => order.do !== "song" || order.mood)))) return null;
      if (!found || told?.some((item) => isPace(item) || ordersOf(item).length)) [found, text] = [told!, subject + raw];
      if (same) return found;
    }
    if (!clip || (HAS_TOPIC.test(raw) && !(stuck && OF_CLIP.test(simplify(raw))))) return found;
    // 「第二段快一點，那邊靜音」「第二段太暗，調亮一點」「第一段太長了，短一點」：說的還是那一段，不能整支都改。
    const timing = secondsIn(timed(simplify(raw), film.seconds)).length > 0;
    const aboutClip = (order: Order) => (ON_ONE_CLIP.includes(order.do) && !("clip" in order)) || (stuck && (ON_THAT_CLIP.includes(order.do) || (order.do === "shorten" && !timing)));
    const whole = found.length > 0 && found.every((item) => ordersOf(item).length > 0 && ordersOf(item).every(aboutClip));
    return (found.some(asksWhichClip) ? listen(text.replace(POINTING, clip)) : whole ? listen(clip + text) : null) ?? found;
  };

  /** 聽懂的這一小句裡，拿掉也不影響結果的那一截：說的是別件事，要講出來，不能默默跳過。 */
  const ignored = (raw: string, found: readonly Found[], carry: Carry): string | null => {
    const orders = found.flatMap(ordersOf);
    // 標題、片尾要寫的字裡面什麼都可能有。
    if (!orders.length || orders.some((order) => "text" in order)) return null;
    const same = (part: string) => {
      const heard = read(part, carry)?.flatMap(ordersOf) ?? [];
      return heard.length === orders.length && heard.every((order, index) => sameOrder(order, orders[index]!));
    };
    let longest = "";
    for (const end of breaksIn(raw).slice(0, -1)) {
      const [left, right] = [raw.slice(0, end.at), raw.slice(end.at)];
      if (!mayCut(left, end)) continue;
      for (const [rest, other] of [[left, right], [right, left]] as const) {
        if (simplify(rest).length > Math.max(longest.length, 5) && WISHING.test(rest) && listen(rest) === null && same(other)) longest = rest;
      }
    }
    return longest || null;
  };

  const carryOn = ({ subject, clip }: Omit<Carry, "stuck">, raw: string, found: readonly Found[] | null): Carry => {
    const clips = clipsIn(simplify(raw), film).at(-1);
    const orders = found?.flatMap(ordersOf) ?? [];
    const gone = orders.some((order) => !ON_ONE_CLIP.includes(order.do));
    return {
      subject: found?.some(aboutSong) ? NEXT_SONG : orders.some((order) => order.do === "key_words") ? THESE_WORDS : subjectIn(raw) ?? (subject === NEXT_SONG ? "音樂" : subject),
      clip: gone ? "" : clips ? `第${clips.join("、")}段` : HAS_TOPIC.test(raw) ? "" : clip || pointedAt(raw),
      // 「第三段不要動，畫面調亮」：聽懂了、不用做什麼，後面說的就是整支。
      stuck: !orders.length && found?.length !== 0,
    };
  };

  /** 這種切法聽懂多少。沒聽懂、但聽得出來是另一件事的也算一點，才不會被吞掉；漏掉的扣一點。跳過閒聊的那一種，跳過的越少越好。 */
  const worth = ({ found, unknown, quiet, missed }: Path, skipping: boolean) => settle(found).worth + unknown.length * (skipping ? -0.05 : 0.1) + quiet * 0.25 - missed * 0.9;

  /** 接著聽下一段；這樣切不通是 null。skipping：聽不懂的也可以跳過。 */
  const step = (before: Path, part: string, end: Break, closed: boolean, skipping: boolean): Path | null => {
    const whole = !before.parts && end.kind === "end";
    // 「防手震跟｜調亮」：「跟」不屬於前面那一件事。
    const raw = end.kind === "end" ? part : part.replace(/[跟和及與]$/, "");
    if (!whole && !mayCut(raw, end)) return null;
    // 「臉被切掉了，幫我對準一點」：前面說過怎麼了，這一段沒有多說什麼。
    const found = before.found.length && FIX_IT.test(simplify(raw)) ? [] : read(raw, before.carry) ?? (onlyTold(before.found) && CUT_IT.test(simplify(raw)) ? [] : null);
    const sure = found && (whole || (!found.some(asksBack) && !BARE.test(simplify(raw)) && simplify(raw) !== ""));
    if (!sure) {
      // 聽不懂，但聽得出來是另一件事：留著告訴使用者，不要因為旁邊那句聽懂了就不提。
      const another = raw.trim().length > 3 && (BEGGING.test(raw) || (DOES.test(raw) && (ASKING.test(raw) || (closed && OPENS_TOPIC.test(raw)))));
      if (whole || !(another || (skipping && raw.trim().length > 5)) || end.kind === "degree" || (end.kind === "action" && !(skipping && end.next.startsWith("幫")))) return null;
    }
    const missed = sure ? missedIn(simplify(raw), found, film.seconds) : 0;
    return {
      found: sure ? [...before.found, ...found] : before.found, unknown: sure && !missed ? before.unknown : [...before.unknown, plain(raw)],
      parts: before.parts + 1, quiet: before.quiet + (found?.length === 0 ? 1 : 0), missed: before.missed + missed, carry: carryOn(before.carry, raw, found),
      heard: sure && !missed ? [...before.heard, { raw, found, carry: before.carry }] : before.heard,
    };
  };

  /** 沒有標點的一段話切成一件一件：每一段自己都聽得懂才切，聽懂最多的那一種切法贏；一樣多就少切一點。都切不通，才跳過夾在中間的閒聊再切一次。 */
  const unravel = (raw: string, carry: Carry, skipping = false): Path | null => {
    const breaks = breaksIn(raw);
    const at = [0, ...breaks.map((point) => point.at)];
    const best: (Path | null)[] = [{ found: [], unknown: [], parts: 0, quiet: 0, missed: 0, carry, heard: [] }];
    for (let to = 1; to < at.length; to += 1) {
      let winner: Path | null = null;
      for (let from = 0; from < to; from += 1) {
        const before = best[from];
        if (!before || (at[to]! - at[from]! > LONGEST_PART && (from > 0 || to < at.length - 1))) continue;
        const path = step(before, raw.slice(at[from], at[to]), breaks[to - 1]!, CLOSED.test(raw.slice(0, at[from])), skipping);
        const better = path && winner ? worth(path, skipping) - worth(winner, skipping) || winner.parts - path.parts : 1;
        if (path && better > 0) winner = path;
      }
      best[to] = winner;
    }
    const last = best.at(-1)!;
    if (skipping) return last?.found.some(isOrder) ? last : null;
    return last ?? (raw.length > 12 ? unravel(raw, carry, true) : null);
  };

  const said: Said[] = [];
  let carry: Carry = { subject: "", clip: "", stuck: false };
  let waiting = "";
  let mistaken = false;
  // 分隔的字也留著：奇數格是分隔。
  const pieces = marked.split(new RegExp(`(${SEPARATOR.source})`));
  for (let index = 0; index < pieces.length; index += 2) {
    let raw = waiting + pieces[index]!;
    const separator = pieces[index + 1];
    const tookBack = TOOK_BACK.test(separator ?? "");
    const colon = /[：:]/.test(separator ?? "");
    waiting = "";
    if (colon && (LABEL.test(simplify(raw)) || listed(raw))) {
      waiting = `${raw}：`;
      continue;
    }
    // 「字幕改黃色，不要了」「加轉場，算了」：上一句不算；「那些晃的畫面，不要了」：兩句是同一件事。中間的抱怨（「好花」）不算一句。
    const at = said.findLastIndex((item) => item.found.length > 0 || !item.open || DOES.test(item.raw));
    const before = said[at];
    if (before?.found.length && KEEP_IT.test(simplify(raw)) && before.found.every((item) => isOrder(item) && REMOVING.includes(item.do))) {
      said.splice(at, 1);
      continue;
    }
    if (before?.found.some(isOrder) && (NEVER_MIND.test(simplify(raw)) || (separator === undefined && !simplify(raw) && /^(?:算了|不對)$/.test(pieces[index - 1] ?? "")))) {
      said.splice(at);
      const both = listen(before.raw + raw) ?? [];
      if (both.some(isOrder) && !both.every((item) => before.found.some((other) => JSON.stringify(item) === JSON.stringify(other)))) said.push({ ...before, raw: before.raw + raw, found: both });
      mistaken = false;
      continue;
    }
    const [back = ""] = mistaken ? raw.match(NOT_THAT) ?? [] : [];
    // 「重點字變紅色，算了，不要重點字」「放大，算了，不要字幕」：「不要」說的是那樣東西，不是剛才那件事。
    if (back && before?.found.some(isOrder) && !ONLY_THING.test(simplify(raw.slice(back.length)))) {
      said.splice(at);
      const clips = clipsIn(simplify(before.raw), film).at(-1);
      raw = raw.slice(back.length);
      // 「音樂拿掉，不對，不要拿掉，小聲一點就好」：做的事收回了，說的還是音樂。
      carry = { ...before.before, subject: subjectIn(before.raw) ?? before.before.subject, clip: clips ? `第${clips.join("、")}段` : before.before.clip };
      mistaken = false;
    }
    // 「留最後三十秒，等一下，四十秒好了」：把上一句的數字換掉再聽一次。
    const wrongOne = mistaken ? said.at(-1) : undefined;
    for (const value of wrongOne ? VALUES : []) {
      const [, right, rest = ""] = raw.match(new RegExp(`^\\s*(?:是|改|應該是)?(${value})(?:好了|就好|啦|吧)*(.*)$`)) ?? [];
      const old = new RegExp(value, "g");
      // 「不對，第四段刪掉」自己就說完了，不用換。
      if (!right || wrongOne!.raw.match(old)?.length !== 1 || DOES.test(rest.slice(0, 3))) continue;
      said.pop();
      raw = `${wrongOne!.raw.replace(old, right)} ${rest}`;
      carry = wrongOne!.before;
      mistaken = false;
      break;
    }
    if (simplify(raw) && !SIGH.test(simplify(raw))) {
      const half = separator !== undefined && listed(raw);
      if (half) waiting = tookBack ? "" : `${raw}、`;
      else {
        if (DROWNING.test(raw) && said.at(-1)?.found.flatMap(ordersOf).some((order) => order.do === "sound") && !HAS_TOPIC.test(said.at(-1)!.raw)) said.pop();
        const last = said.at(-1);
        // 「音樂太吵，唉，麻煩改一下」：前面說過怎麼了，這句沒有多說什麼。
        if (FIX_IT.test(simplify(raw)) && said.some((item) => item.found.length)) continue;
        const open = last?.open ? last : null;
        /** 上一句還沒說完：接在一起再聽一次。 */
        const together = () => {
          const both = open && unravel(open.raw + raw, open.before);
          return both && !both.unknown.length && settle(both.found).orders.length ? both : null;
        };
        // 「不要字幕，還有音樂」：後面只說了東西，做的事和上一句一樣。
        const echo = last && ONLY_THING.test(simplify(raw)) && FIRST_THING.test(last.raw) ? last.raw.replace(FIRST_THING, simplify(raw)) : null;
        // 「第三段反過來，慢一點」：上一句說了是哪裡，這一句說要怎樣。
        const joined = open && (!HAS_TOPIC.test(raw) || OF_CLIP.test(simplify(raw))) && (clipsIn(simplify(open.raw), film).length || /秒|分/.test(open.raw) || cutsOneEnd(simplify(open.raw + raw), film.seconds)) ? together() : null;
        const alone = joined ? null : unravel(echo ?? raw, carry);
        const path = joined ?? alone ?? together();
        if (path) {
          if (!alone) said.pop();
          const { found } = path;
          const unknown = [...path.unknown, ...path.heard.flatMap((part) => ignored(part.raw, part.found, part.carry) ?? []).map(plain)];
          const kinds = found.flatMap(ordersOf).map((order) => order.do);
          const wrong = mistaken && !unknown.length && (kinds.length || !found.length) ? said.pop() : undefined;
          // 「第三段刪掉，不對，第四段刪掉」：前一句同一種的不算；「剪成一分鐘，算了，不用剪」：前一句整個不算。
          if (wrong && kinds.length && !wrong.open) said.push({ ...wrong, found: wrong.found.filter((item) => !ordersOf(item).some((order) => kinds.includes(order.do))) });
          if (wrong) mistaken = false;
          // 「前十秒都在晃，那邊剪掉」：說了是哪裡、怎麼了，下一句才說要怎麼辦。
          said.push({ raw: echo ?? raw, found, unknown, open: found.length > 0 && found.every((item) => isGuess(item) || item === PART_OF_FILM || item === BLURRED || isPart(item) || asksWhichClip(item)), before: carry });
          carry = path.carry;
        } else if (separator !== undefined && UNFINISHED.test(simplify(raw))) waiting = tookBack ? "" : `${raw}、`;
        // 「我要放在群組所以壓在一分鐘內」「客人要求：」：前面是原因、開場白，不用做什麼。
        else if (separator !== "所以" && !colon) {
          const pointing = pointsAt(clauseOf(raw));
          const found: Found[] = ANOTHER_ONE.test(simplify(raw)) ? [{ do: "again" }] : pointing && (!asksWhichClip(pointing) || DOES.test(raw)) ? [pointing] : [];
          said.push({ raw, found, unknown: found.length ? [] : [plain(raw)], open: !found.some(isOrder), before: carry });
          carry = carryOn(carry, raw, null);
        }
      }
    }
    mistaken ||= tookBack;
  }

  const { orders, hints } = settle(said.flatMap((item) => item.found));
  const extra = orders.length - MAX_ORDERS;
  // 「字幕放大，字幕要有動畫」：後面那句說的是別件事，不能因為前面回答了就不提；「字幕的部分，放大」不用提。
  const unknown = said.flatMap(({ raw, found, unknown }) => (found.some((item) => isVague(item) && isAnswered(item, orders)) && simplify(raw).length > 5 ? [...unknown, plain(raw)] : unknown));
  return {
    orders: orders.slice(0, MAX_ORDERS),
    hints: [...hints, ...(extra > 0 ? [`一次最多做 ${MAX_ORDERS} 件，後面 ${extra} 件沒有列進來：這些做完再說一次。`] : [])],
    unknown: unknown.filter((text) => !isTalk(text)), talk: unknown.filter(isTalk),
  };
}

const nameOf = (table: Readonly<Record<string, string>>, key: string) => table[key]!;
const whose = (clip: number | undefined) => (clip ? `第 ${clip} 段` : "整支");

/** 給使用者確認的說明。 */
export function orderText(order: Order): string {
  switch (order.do) {
    case "shorten": return `挑精彩的，剪成 ${order.seconds >= 60 && order.seconds % 60 === 0 ? `${order.seconds / 60} 分鐘` : `${order.seconds} 秒`}`;
    case "again": return "重新挑畫面，換一版短影音";
    case "cut": return `剪掉 ${clock(order.from)} 到 ${clock(order.to)}`;
    case "delete_clip": return `刪掉第 ${order.clip} 段`;
    case "move_clip": return `第 ${order.clip} 段移到第 ${order.to} 個`;
    case "sort_by_time": return "照拍攝時間排順序";
    case "remove_bad": return order.kinds ? `剪掉${order.kinds.map((kind) => BAD_SHOTS[kind]).join("、")}的畫面` : `剪掉拍壞的畫面（${Object.values(BAD_SHOTS).join("、")}）`;
    case "remove_silence": return "剪掉沒講話的空白";
    case "style": return `套用「${nameOf(ORDER_STYLES, order.style)}」風格`;
    case "format": return `畫面改成 ${order.format} ${nameOf(ORDER_FORMATS, order.format)}`;
    case "follow": return "畫面對著人";
    case "filter": return order.filter === "none" ? `拿掉${whose(order.clip)}的濾鏡` : `${whose(order.clip)}用「${nameOf(ORDER_FILTERS, order.filter)}」濾鏡`;
    case "transitions": return order.transition === "none" ? "拿掉全部轉場" : `每個換畫面的地方放「${nameOf(ORDER_TRANSITIONS, order.transition)}」轉場`;
    case "speed": return `${whose(order.clip)}改成 ${rateLabel(order.rate)}`;
    case "steady": return "防手震";
    case "brighten": return "自動調亮度、顏色";
    case "slow_zoom": return order.move === "none" ? "鏡頭不要慢慢動" : `${order.photos ? "每張照片" : "每一段鏡頭"}${nameOf(ZOOM_MOVES, order.move)}`;
    case "side_by_side": return order.clip ? `第 ${order.clip} 段和後面那段並排` : "連著的照片兩兩並排";
    case "hide_faces": return `${{ all: "每一張臉都遮起來", others: "最大的那張臉不遮，其他的臉都遮起來", none: "臉都不要遮" }[order.who]}${order.look ? `（${nameOf(MOSAIC_LOOKS, order.look)}）` : ""}`;
    case "title": return `開頭加標題「${order.text}」`;
    case "ending": return `最後加上「${order.text}」`;
    case "caption_size": return `字幕${nameOf(CAPTION_SIZES, order.change)}`;
    case "caption_place": return `字幕${nameOf(CAPTION_PLACES, order.place)}`;
    case "caption_color": return `字幕改成${nameOf(ORDER_COLORS, order.color)}`;
    case "word_by_word": return order.on ? "字幕講到哪個字就變色" : "關掉字幕逐字變色";
    case "key_words": {
      if (!order.on) return "字幕的重點字拿掉，變回和旁邊一樣";
      const color = order.color ? `、變${nameOf(ORDER_COLORS, order.color)}` : order.size ? "" : "、變色";
      return `字幕的重點字${order.size ? `再${nameOf(CAPTION_SIZES, order.size)}一點` : "放大"}${color}`;
    }
    case "remove_captions": return "刪掉全部字幕";
    case "music": return `背景音樂${nameOf(MUSIC_CHANGES, order.change)}`;
    case "song": return `背景音樂：放一首內建的${order.mood ? `（${nameOf(ORDER_MOODS, order.mood)}）` : ""}`;
    case "sound": return `${order.clip ? `第 ${order.clip} 段` : "影片"}原本的聲音${nameOf(SOUND_CHANGES, order.change)}`;
    case "voice": return order.voice === "none" ? `${whose(order.clip)}的聲音變回原本的` : `${whose(order.clip)}的聲音變成「${nameOf(VOICE_CHANGES, order.voice)}」`;
  }
}

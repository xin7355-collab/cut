import {
  CAPTION_PLACES, CAPTION_SIZES, MAX_ORDERS, MUSIC_CHANGES, ORDER_COLORS, ORDER_FILTERS, ORDER_FORMATS, ORDER_STYLES, ORDER_TRANSITIONS, SOUND_CHANGES, ZOOM_MOVES,
  type FilmFacts, type Order,
} from "@cut/director-protocol";
import { asksBack, BAD, clipsIn, clock, isVague, NUMBER, PERSON, PIECE, POINTING, pointsAt, shorterThan, THING, understand, type Clause, type Found } from "./orderRules";
import { rateLabel } from "./speed";

/**
 * 打字（或用鍵盤的麥克風講）想怎麼改 → 要做哪幾件事。常見的說法在手機上就聽得懂，不用上網；
 * 聽不懂的原句留著告訴使用者，不亂猜。一小句怎麼聽懂在 orderRules.ts，怎麼做在 orderRun.ts。
 */

export interface Heard {
  orders: Order[];
  /** 聽懂了，但這裡做不了或少了東西：說去哪裡做、要補什麼。 */
  hints: string[];
  /** 聽不懂的部分（原本的字）。 */
  unknown: string[];
}

/** 給使用者照抄、再改成自己要的：每一種能做的事都有一句。 */
export const ORDER_EXAMPLES = [
  "幫我剪成 60 秒", "把不好看的畫面刪掉", "把沒講話的空白剪掉", "幫我做成電影風格", "做成直式，把小朋友放在畫面中間", "前面加上標題「澎湖三天兩夜」", "最後加上「謝謝觀看」",
  "字幕放大一點，往上移", "音樂小聲一點", "換畫面的地方加溶解轉場", "前面 5 秒剪掉", "第 3 段刪掉", "第 2 段快一點", "畫面不要那麼晃", "太暗了，調亮一點", "照拍攝時間排", "不滿意，換一版",
] as const;

/** 兩件事改的是同一個東西：後面說的算數。 */
function sameThing(a: Order, b: Order): boolean {
  if (a.do !== b.do || a.do === "cut" || a.do === "delete_clip" || a.do === "move_clip") return JSON.stringify(a) === JSON.stringify(b);
  return ("clip" in a ? a.clip : null) === ("clip" in b ? b.clip : null);
}

/** 改同一個東西的只留最後說的，照說的先後排。 */
export const lastSaid = (orders: readonly Order[]): Order[] => orders.filter((order, index) => !orders.slice(index + 1).some((later) => sameThing(order, later)));

/** 節奏（多久換一個畫面）由剪輯風格決定，要重新剪才看得出來。 */
function withPace(orders: readonly Order[], pace: "fast" | "slow", film: FilmFacts): Found[] {
  const has = (...kinds: Order["do"][]) => orders.some((order) => kinds.includes(order.do));
  if (pace === "slow" && !has("shorten", "again")) return ["節奏要慢一點：連長度一起說，例如「剪成 60 秒，節奏慢一點」。"];
  return [
    ...(has("shorten", "again") ? [] : [{ do: "shorten", seconds: shorterThan(film.seconds, 0.8) } as const]),
    ...(has("style") ? [] : [{ do: "style", style: pace === "fast" ? "viral" : "cinema" } as const]),
  ];
}

const isOrder = (item: Found): item is Order => typeof item !== "string" && !("pace" in item);
const isPace = (item: Found): item is { pace: "fast" | "slow" } => typeof item !== "string" && "pace" in item;
const lastOf = <Item>(items: readonly Item[]): Item[] => items.filter((item, index) => !items.includes(item, index + 1));

/** 聽到的整理好：改同一個東西的只留最後說的，一樣的說明只留一次。 */
function tidy(found: readonly Found[]) {
  return { orders: lastSaid(found.filter(isOrder)), hints: lastOf(found.filter((item) => typeof item === "string")), pace: found.findLast(isPace)?.pace ?? null };
}

const SEPARATOR = /[，,。．；;！!？?、\n]+|不對(?![焦勁])|我是說|(?:然後|接著|再來(?!一)|還有|並且|而且|順便|另外|同時|以及)|再(?=[把幫加放換套剪刪調拿](?!一次|一版))/;
/** 開場的客氣話和語助詞：「嗯那個幫我」。後面接別的字會變成別的意思的不拿掉（「好看」「那段」「嗯嗯啊啊的」）。 */
const POLITE = /^(?:嗯+(?![嗯啊的])|[呃欸喂]+|那個|就是|所以|那(?![一段個些裡邊種])|好(?![看笑聽玩吃像多大小])|ok|請(?!用)|麻煩你?|拜託|可以|可不可以|能不能|能|幫我?|我覺得|我想要?|我要|想要|希望|直接|也|都|就|要|先|的話)+/i;
/** 句尾的客氣話。片尾要寫的字常常就是「謝謝」，那種不拿掉。 */
const THANKS = /([^加放寫打上是說題字:：\s])\s*(?:謝謝你?們?|感謝你?|拜託|麻煩了?|好嗎|好不好|可以嗎|可不可以|行嗎)+\s*$/;
const thanked = (raw: string) => (/最後|結尾|片尾|結束/.test(raw) ? raw : raw.replace(THANKS, "$1"));
/** 「把……」還沒說要怎樣：和下一段接起來看。 */
const UNFINISHED = /^[把將]/;
const ONLY_THING = new RegExp(`^(?:${THING})$`);
const FIRST_THING = new RegExp(THING);
/** 後面接著「、」時只是在列舉，動作在最後面：「太暗、模糊的刪掉」「第 2、3 段不要」「字幕、音樂都不要」。 */
const LISTED = new RegExp(`^[把將]?(?:第?${NUMBER}${PIECE}?|[^、]{0,4}(?:${BAD}|重複)的?|${THING})$`);
const MARK = /[\ue000-\uf8ff]/g;

const simplify = (raw: string) => thanked(raw).normalize("NFKC").replace(/\s+/g, "").replace(POLITE, "");

/** 用講的常常沒有標點，在這些字前面試著斷句。TOPIC：開始講另一樣東西。ACTION：開始講另一個動作。DEGREE：前一件講完了才算（「太暗了｜亮一點」）。 */
const TOPIC = `(?:背景)?音樂|配樂|bgm|字幕|原本的聲音|聲音|原音|人聲|講話|畫面|顏色|配色|色調|濾鏡|轉場|節奏|速度|標題|整[支部個]|全部|影片|照片|每[一張]?[段張個]|倒數第\\s*${NUMBER}|第\\s*${NUMBER}\\s*${PIECE}|最[前後]面?|[前後]面|[前後](?=\\s*${NUMBER}\\s*[秒分段個])|開頭|結尾|片[頭尾]|一開始`;
const ACTION = "把|將|幫我?|請|加上?|剪[成掉]?|刪掉?|做成|[改換變調弄][成掉]?|放|用|套用?|[照按]|不要|不用|去掉|拿掉|跟著|對準|防手?震?|重新|挑|選|留|只|翻譯|降|縮短|慢慢";
const DEGREE = "亮|暗|暖|冷|鮮|快|慢(?!慢)|[大小]聲|[大小]一?點|放大|縮小|短|長|高|低|往[上下]|太";
/** 空格也可能是停頓；數字旁邊的不算（「剪成 60 秒」）。 */
const STARTS = { gap: /\s+/y, topic: new RegExp(TOPIC, "iy"), degree: new RegExp(DEGREE, "y"), action: new RegExp(ACTION, "y") } as const;
const HAS_TOPIC = new RegExp(TOPIC, "i");
const OPENS_TOPIC = new RegExp(`^\\s*(?:${TOPIC})`, "i");
/** 只有主題、或只有動作，還沒講完（「防手震」「縮短」自己就是一件事）。 */
const BARE = new RegExp(`^(?!防手震|縮短)(?:${TOPIC}|${ACTION})$`, "i");
/** 講到這些字，前一件事多半講完了。 */
const CLOSED = /(?:一點點?|一些|一次|一版|掉|了|秒鐘?|分鐘?|倍)\s*$/;
const DOING = /剪|刪|去掉|拿掉|不要|加|做|[調換改弄變移]|放|套|用|挑|留/;
const NOT_WANTED = new RegExp(`(?:${THING}|標題)[也都就全部]*不要$`);
/** 還沒說完的字尾。 */
const DANGLING = /(?:[把將在到被給讓]|不要|沒有?|太|很|更|最|也|都|要|有點)$/;
/** 開頭就聽得出來是在要求什麼。 */
const ASKING = /^\s*(?:幫|請|麻煩|把|將|我(?:想|要)|可以|能不能)/;
/** 一件事講不到這麼長；也讓很長的一句話不用算太久。 */
const LONGEST_PART = 40;

interface Break {
  at: number;
  kind: keyof typeof STARTS | "end";
  /** 後面接的幾個字。 */
  next: string;
  /** 前面緊接著一個還沒說完的動作：「加上｜字幕」「把｜音樂」。 */
  open: boolean;
}

/** 可以試著切開的地方，最後一個是句尾。 */
function breaksIn(raw: string): Break[] {
  const breaks: Break[] = [];
  let open = false;
  for (let at = 0; at < raw.length;) {
    let said = "";
    for (const kind of ["gap", "topic", "degree", "action"] as const) {
      const start = STARTS[kind];
      start.lastIndex = at;
      said = start.exec(raw)?.[0] ?? "";
      if (!said) continue;
      if (at && (kind !== "gap" || !/\d/.test(raw[at - 1]! + (raw[at + said.length] ?? "")))) breaks.push({ at, kind, next: raw.slice(at, at + 5), open });
      // 「刪掉」「防手震」前面說過對象了，後面可以是下一件事。
      if (kind !== "gap") open = kind === "action" && !/[掉震]$|^縮短$/.test(said);
      break;
    }
    if (!said) open = false;
    at += said.length || 1;
  }
  return [...breaks, { at: raw.length, kind: "end", next: "", open: false }];
}

/** 正在說標題、片尾要寫什麼：裡面可能有任何字（「第一次剪影片」），聽到這幾樣才算寫完了。 */
const WRITING = /標題|字卡|寫|(?:開頭|片頭|最後|結尾|片尾).*(?:加|放|打)上?/;
const AFTER_WORDS = /^(?:最後|結尾|片尾|字幕|(?:背景)?音樂|配樂|bgm|轉場|濾鏡|整支|剪成|做成|把(?:第|字幕|音樂|聲音|畫面|影片|前面|最後))/i;

/** 這裡切得開嗎：前面那一段要是講完的話。 */
function mayCut(left: string, { kind, next, open }: Break): boolean {
  if (kind === "end") return true;
  if (WRITING.test(left) && !AFTER_WORDS.test(next)) return false;
  // 「字幕不要｜音樂也不要」切得開；「字幕不要｜放太大」是「不要放」。
  if (NOT_WANTED.test(left)) return kind !== "action" && kind !== "degree";
  if (open || BARE.test(simplify(left)) || DANGLING.test(left)) return false;
  // 「太暗的｜畫面」「精彩的地方｜剪成…」：只是在形容，還沒說要做什麼。
  if (/的(?:地方|畫面|片段|部分|鏡頭|時候|東西|人)?$/.test(left) && !DOING.test(left)) return false;
  return kind !== "degree" || CLOSED.test(left);
}

/** 說到這些，下一句沒再說一次主題時還是在講它。 */
const SUBJECT = new RegExp(`字幕|音樂|聲音|(?:${PERSON})`);

/** 上一句說到哪裡：主題（字幕、音樂…）和第幾段。 */
interface Carry {
  subject: string;
  clip: string;
}
interface Path {
  found: Found[];
  unknown: string[];
  /** 切成幾段、其中幾段沒把握。 */
  parts: number;
  doubts: number;
  carry: Carry;
}
/** 只對某一段做也做得到、或會讓人以為只改那一段的。 */
const ON_ONE_CLIP: ReadonlyArray<Order["do"]> = ["speed", "filter", "sound", "brighten"];

/** 使用者說的話 → 要做哪幾件事。film 用來算「最後一段」「最後 5 秒」，並擋掉不存在的時間。 */
export function hear(sentence: string, film: FilmFacts): Heard {
  const quotes: string[] = [];
  const marked = sentence.replace(/[「『“"]([^」』”"]*)[」』”"]/g, (_, inside: string) => String.fromCharCode(0xe000 + quotes.push(inside.trim()) - 1))
    // 「最後再加上…」的「再」不是在講下一件事。
    .replace(/(最後|結尾|片尾|開頭|前面)再(?=[加放寫])/g, "$1");
  const quoteAt = (mark: string) => quotes[mark.charCodeAt(0) - 0xe000] ?? "";
  const plain = (raw: string) => raw.replace(MARK, (mark) => `「${quoteAt(mark)}」`).trim();
  const clauseOf = (raw: string): Clause => {
    const mark = raw.match(MARK)?.[0];
    return { text: simplify(raw), raw: thanked(raw), quoted: mark ? quoteAt(mark) || null : null, film };
  };
  const listen = (raw: string): Found[] | null => (simplify(raw) ? understand(clauseOf(raw)) : []);

  /** 聽一小句；聽不懂就接在上一句的主題後面再聽一次：「字幕放大、改黃色」的「改黃色」說的還是字幕。 */
  const read = (raw: string, { subject, clip }: Carry): Found[] | null => {
    const found = listen(raw);
    if (!found) {
      const guess = subject ? listen(subject + raw) : null;
      return guess?.some(isVague) ? null : guess;
    }
    // 「第二段太暗，調亮一點」：要調亮的還是第二段，不能把整支都調亮。
    const still = clip && found.every((item) => isOrder(item) && ON_ONE_CLIP.includes(item.do) && !("clip" in item)) && !HAS_TOPIC.test(raw);
    return (still ? listen(clip + raw) : null) ?? found;
  };

  const carryOn = ({ subject, clip }: Carry, raw: string, found: readonly Found[]): Carry => {
    const clips = clipsIn(simplify(raw), film).at(-1);
    const gone = found.some((item) => isOrder(item) && !ON_ONE_CLIP.includes(item.do));
    return {
      subject: raw.match(SUBJECT)?.[0] ?? subject,
      clip: gone ? "" : clips ? `第${clips.join("、")}段` : raw.match(POINTING)?.[0] ?? (HAS_TOPIC.test(raw) ? "" : clip),
    };
  };

  const worth = ({ found, unknown, doubts }: Path) => {
    const { orders, hints, pace } = tidy(found);
    return orders.length + hints.length + (pace ? 1 : 0) + unknown.length - doubts / 2;
  };

  /** 接著聽下一段；這樣切不通是 null。 */
  const step = (before: Path, part: string, end: Break, closed: boolean): Path | null => {
    const whole = !before.parts && end.kind === "end";
    // 「防手震跟｜調亮」：「跟」不屬於前面那一件事。
    const raw = end.kind === "end" ? part : part.replace(/[跟和及與]$/, "");
    if (!whole && !mayCut(raw, end)) return null;
    const found = read(raw, before.carry);
    const sure = found && (whole || (found.length > 0 && !found.some(asksBack) && !BARE.test(simplify(raw))));
    if (!sure) {
      // 聽不懂，但聽得出來是另一件事：留著告訴使用者，不要因為旁邊那句聽懂了就不提。
      const another = raw.trim().length > 3 && (ASKING.test(raw) || (closed && OPENS_TOPIC.test(raw)));
      if (whole || !another || end.kind === "action" || end.kind === "degree") return null;
    }
    return {
      found: [...before.found, ...(found ?? [])], unknown: found ? before.unknown : [...before.unknown, plain(raw)],
      parts: before.parts + 1, doubts: before.doubts + (sure ? 0 : 1), carry: carryOn(before.carry, raw, found ?? []),
    };
  };

  /** 沒有標點的一段話切成一件一件：每一段自己都聽得懂才切，聽懂的事最多的那一種切法贏；一樣多就少切一點。 */
  const unravel = (raw: string, carry: Carry): Path | null => {
    const breaks = breaksIn(raw);
    const at = [0, ...breaks.map((point) => point.at)];
    const best: (Path | null)[] = [{ found: [], unknown: [], parts: 0, doubts: 0, carry }];
    for (let to = 1; to < at.length; to += 1) {
      let winner: Path | null = null;
      for (let from = 0; from < to; from += 1) {
        const before = best[from];
        if (!before || (at[to]! - at[from]! > LONGEST_PART && (from > 0 || to < at.length - 1))) continue;
        const path = step(before, raw.slice(at[from], at[to]), breaks[to - 1]!, CLOSED.test(raw.slice(0, at[from])));
        const better = path && winner ? worth(path) - worth(winner) || winner.parts - path.parts : 1;
        if (path && better > 0) winner = path;
      }
      best[to] = winner;
    }
    return best.at(-1)!;
  };

  const found: Found[] = [];
  const unknown: string[] = [];
  let carry: Carry = { subject: "", clip: "" };
  let waiting = "";
  let previous = "";
  // 分隔的字也留著：奇數格是分隔。
  const pieces = marked.split(new RegExp(`(${SEPARATOR.source})`));
  for (let index = 0; index < pieces.length; index += 2) {
    const raw = waiting + pieces[index]!;
    const separator = pieces[index + 1];
    if (!simplify(raw)) continue;
    waiting = "";
    if (separator === "、" && simplify(raw).split("、").every((item) => LISTED.test(item))) {
      waiting = `${raw}、`;
      continue;
    }
    // 「不要字幕，還有音樂」：後面只說了東西，做的事和上一句一樣。
    const echo = ONLY_THING.test(simplify(raw)) && FIRST_THING.test(previous) ? previous.replace(FIRST_THING, simplify(raw)) : null;
    const path = unravel(echo ?? raw, carry);
    if (path) {
      found.push(...path.found);
      unknown.push(...path.unknown);
      ({ carry } = path);
      previous = echo ?? raw;
      continue;
    }
    const pointing = pointsAt(clauseOf(raw));
    if (pointing) found.push(pointing);
    else if (separator !== undefined && UNFINISHED.test(simplify(raw))) waiting = raw + separator;
    else unknown.push(plain(raw));
  }

  const { orders, pace } = tidy(found);
  const all = tidy([...found, ...(pace ? withPace(orders, pace, film) : [])]);
  const extra = all.orders.length - MAX_ORDERS;
  return {
    orders: all.orders.slice(0, MAX_ORDERS),
    hints: [...all.hints, ...(extra > 0 ? [`一次最多做 ${MAX_ORDERS} 件，後面 ${extra} 件沒有列進來：這些做完再說一次。`] : [])],
    unknown,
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
    case "remove_bad": return "剪掉拍壞的畫面（太暗、晃得厲害、模糊）";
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
    case "title": return `開頭加標題「${order.text}」`;
    case "ending": return `最後加上「${order.text}」`;
    case "caption_size": return `字幕${nameOf(CAPTION_SIZES, order.change)}`;
    case "caption_place": return `字幕${nameOf(CAPTION_PLACES, order.place)}`;
    case "caption_color": return `字幕改成${nameOf(ORDER_COLORS, order.color)}`;
    case "word_by_word": return order.on ? "字幕講到哪個字就變色" : "關掉字幕逐字變色";
    case "remove_captions": return "刪掉全部字幕";
    case "music": return `背景音樂${nameOf(MUSIC_CHANGES, order.change)}`;
    case "sound": return `${order.clip ? `第 ${order.clip} 段` : "影片"}原本的聲音${nameOf(SOUND_CHANGES, order.change)}`;
  }
}

import { ANY_NUMBER, PIECE } from "./orderPlaces";
import { THING } from "./orderRules";

/** 一段話可以從哪裡切開。用講的常常沒有標點，要從用字看出一件事講完了沒。純計算，Node 可測。 */

/** 開場的客氣話和語助詞：「嗯那個幫我」。後面接別的字會變成別的意思的不拿掉（「好看」「那段」「嗯嗯啊啊的」）。 */
const POLITE = /^(?:嗯+(?![嗯啊的])|[呃欸喂齁]+|那個|就是|那(?![一段個些裡邊種])|好(?![看笑聽玩吃像多大小久悶慢快暗亮晃糊吵長短冷暖黑黃醜爛難無棒])|ok|請問|請(?!用)|麻煩[你您]?|拜託|不好意思|我跟你說|可以|可不可以|[能可]否|能不能|能(?!看)|有沒有辦法|有辦法|你(?=(?:就|直接|來)*幫)|幫我?|我覺得|我?想要|我想(?=[把讓剪加改用換弄做放調])|我要|要不要|希望|直接|也|都|就|要|先|的話)+/i;
/** 句尾的客氣話。片尾要寫的字常常就是「謝謝」，那種不拿掉。 */
const THANKS = /([^加放寫打上是說題字:：\s])\s*(?:謝謝[你您]?們?|感謝[你您]?|拜託|麻煩了?|好嗎|好不好|可以嗎|可不可以|行嗎)+\s*$/;
export const thanked = (raw: string) => (/最後|結尾|片尾|結束/.test(raw) ? raw : raw.replace(THANKS, "$1"));
/** 聽寫常把這些寫成同音字，和「頭一個」「片尾～」這類別的寫法：切開之前先換掉，後面每一條規則就不用各認一次。 */
const MISHEARD: ReadonlyArray<readonly [RegExp, string]> = [
  [/自幕|字[木目募]/g, "字幕"], [/[專傳]場(?=[也都要不用拿去刪改換加放])/g, "轉場"], [/[綠慮率]鏡/g, "濾鏡"], [/對[掉條吊]/g, "對調"], [/[慢漫]動[作做]/g, "慢動作"], [/靜因|淨音/g, "靜音"], [/音[月悅]|因樂/g, "音樂"], [/騙(?=[頭尾])/g, "片"],
  [/標[體提]/g, "標題"], [/防[守首]震/g, "防手震"], [/([要成用])值的/g, "$1直的"], [/[值植]式/g, "直式"], [/[恆衡]([式的])/g, "橫$1"], [/[檢減撿](?=[掉短成])/g, "剪"], [/([剪刪拿砍關])調(?=[了吧啦，,。\s]|$)/g, "$1掉"],
  [/([大小快慢亮暗高低長短])[依意]點/g, "$1一點"], [/(第\s*(?:\d+|[一二兩三四五六七八九十]+)\s*)[斷端]/g, "$1段"], [/([\d一二兩三四五六七八九十半]\s*[分秒])[中終鍾種](?![意肯])/g, "$1鐘"],
  // 「鏡頭三秒」說的不是最前面三秒。
  [/(^|[^鏡片開])頭前?(?=[一二兩三四五六七八九十\d]+\s*(?:秒|分|段|個|張|支))/g, "$1最前面"],
  // 「(1)…(2)…」「①…②…」是一條一條列的；「4:5、柔和」的「5、」不是。
  [/[（(]\s*\d{1,2}\s*[)）]|[①-⑳]/g, "\n"], [/(\d)[:：](\d{1,2})(?=、)/g, "$1比$2"],
  [/(片頭|開頭|片尾|結尾|標題)\s*[～~—]+/g, "$1："], [/開場(?=.{0,4}[加放寫打](?!的))/g, "開頭"], [/自己另外/g, "自己"],
];
export const tidy = (sentence: string) => MISHEARD.reduce((text, [heard, meant]) => text.replace(heard, meant), sentence);
/** 講話夾的英文、別的叫法、問句 → 規則認得的說法。 */
const SAME_WORDS: ReadonlyArray<readonly [RegExp, string]> = [
  // 「要不要改黃色」是在問，不是不要。
  [/([要能可會是用])不\1/g, "$1"],
  [/no(?=bgm|music)/gi, "不要"], [/pls|please/gi, ""], [/skip掉?/gi, "跳過"], [/相片/g, "照片"], [/細聲/g, "小聲"], [/大粒/g, "大一點"], [/打橫的?/g, "橫的"],
  [/filter/gi, "濾鏡"], [/vintage|retro/gi, "復古"], [/transition/gi, "轉場"], [/music/gi, "音樂"], [/slow-?motion/gi, "慢動作"], [/zoom-?in/gi, "推近"], [/zoom-?out/gi, "拉遠"], [/mute/gi, "靜音"],
  [/glitch/gi, "故障"], [/fade-?(?:in|out)?/gi, "淡化"], [/subtitles?|captions?/gi, "字幕"], [/title|片名|大標(?!題)/gi, "標題"], [/ending/gi, "結尾"], [/cut(?!e)/gi, "剪"], [/speed/gi, "速度"], [/style/gi, "風格"],
];
export const simplify = (raw: string) => SAME_WORDS.reduce((text, [word, same]) => text.replace(word, same), thanked(raw).normalize("NFKC").replace(/\s+/g, "")).replace(POLITE, "");

/** 用講的常常沒有標點，在這些字前面試著斷句。TOPIC：開始講另一樣東西。ACTION：開始講另一個動作。DEGREE：前一件講完了才算（「太暗了｜亮一點」）。 */
const TOPIC = `${ANY_NUMBER}(?:分鐘?半?|秒鐘?)(?:就好|就行|就夠|以?內|左右|剛剛?好)|(?:背景)?音樂|配樂|bgm|music|(?:重點|關鍵|重要)的?(?:那?[幾些]個?)?(?:文?字|詞)|重點(?=都?要?(?:標|放大|變[大色]))|字幕|字(?=[要會太再也都可放用改換大小有好很])|(?:原本|現場|[講說]話|影片|環境|背景|海浪)的?聲音|聲音|(?:原|人|現場|環境|背景|[講說]話|[風雨車笑掌歌]|海浪|鞭炮|狗叫|喇叭)[聲音]|現場|講話|旁白|畫面|顏色|配色|色調|濾鏡|filter|段[跟和與]段|換(?:段|畫面|鏡頭|景)(?=的?(?:時候|地方))|[轉過換]場|transition|節奏|速度|長度|時間(?!軸|順序|先後|排)|標題|片名|title|封面|整[支部個]|全部|其[他它]|剩[下的]|影片|照片|每[一張]?[段張個]|倒數第\\s*${ANY_NUMBER}|第\\s*${ANY_NUMBER}\\s*${PIECE}|最[前後]面?|[前後]面|[前後](?=\\s*${ANY_NUMBER}\\s*[秒分段個])|中間(?=[有的沒])|開頭|結尾|片[頭尾]|一開始|因為|這樣`;
const ACTION = "把|將|幫我?|請|加上?|配(?=[個一點上些首]|.{1,8}(?:音樂|歌))|剪[成掉]?|刪掉?|做成|對[調換]|[互交]換|(?:[改換調弄]|變(?!色))[成掉]?|放(?!的)|用|套用?|[照按]|不要|不用|去掉|拿掉|跟著|對準|防手?震?|重新|挑|選|留|只|翻譯|降|縮短|濃縮|抓|控制|從|慢慢|再[剪做來]一[版次支]|我(?=(?:等一?下|待會|晚點|之後|會|要)*(?:自己|等一?下|待會|晚點|之後))";
const DEGREE = `亮|暗|暖|冷|鮮|快|慢(?!慢)|黑白|彩色|[大小]聲(?!音)|[大小]一?點|放大|縮小|短|長|高|低|往[上下]|太|晃|手?抖|手震|模?糊|沒(?=[講說人有在])|空白|停頓|人(?=要|在|不)|[他她牠]|${ANY_NUMBER}(?=秒|分[鐘半\\d一二三四五])|\\d+:\\d\\d`;
/** 空格也可能是停頓；數字旁邊的不算（「剪成 60 秒」）。 */
const STARTS = { gap: /\s+/y, topic: new RegExp(TOPIC, "iy"), degree: new RegExp(DEGREE, "y"), action: new RegExp(ACTION, "y") } as const;
export const HAS_TOPIC = new RegExp(TOPIC, "i");
export const OPENS_TOPIC = new RegExp(`^\\s*(?:${TOPIC})`, "i");
/** 只有主題、或只有動作，還沒講完（「防手震」「縮短」「再剪一版」自己就是一件事）。 */
export const BARE = new RegExp(`^(?!防手震|縮短|再|${ANY_NUMBER})(?:${TOPIC}|${ACTION})$`, "i");
/** 講到這些字，前一件事多半講完了。 */
const DONE_WORDS = "[照按依][^，。\\s]{1,8}排|一點點?|一些|一次|一版|一下|了|秒鐘?|分鐘?|倍|就好|就行|就夠|可以|以?內|[進出過上下起回][去來]|[啊啦喔哦吧嗎呢耶囉齁]";
export const CLOSED = new RegExp(`(?:${DONE_WORDS}|掉)\\s*$`);
/** 「可以調大一點嗎第五段｜不用動」：最後那個主題是下一件事的開頭。 */
const OPENS_NEXT = new RegExp(`(?:${DONE_WORDS})\\s*(?:${TOPIC})$`, "i");
const DOING = "剪|刪|去掉|拿掉|不要|加|做|[調換改弄移搬轉]|變(?!色)|[推拉][近遠]|放|套|用|挑|留|切|丟|關|開(?![頭始心會車])|打|翻|配|存|傳|遮|修|貼|抓|濃縮|對[著準]";
export const DOES = new RegExp(DOING);
const NOT_WANTED = new RegExp(`(?:${THING}|標題|[秒鐘段]|[那這][個些])[也都就全部]*不要$`);
/** 「本來想說換成橫的」「大家都問我是請誰剪的」：後面說的不是要求，不能切開來聽。 */
const NOT_ASKING = /^.{0,4}(?:本來|原本)(?:還|是|有)?(?:想|說|打算)|^大家都/;
/** 「開頭太長｜剪掉 5 秒」「最後那邊都在晃｜剪掉十秒」：後面說的還是前面那一截。 */
const AN_END = /[前後]面|開頭|一開始|片[頭尾]|最後|結尾|尾巴|中間/;
/** 「剪掉｜十秒」切開會變成「剪成十秒」；「刪掉｜三十秒以內」「剪掉｜十五秒到十九秒」才是兩件事。 */
const CUTTING = /[剪刪砍切拿去]掉?(?:大概|大約|約|個)*\s*$/;
const HOW_LONG = new RegExp(`^${ANY_NUMBER}[秒分](?!.*以內|鐘?(?:[到至~～-]|[以之][前後]|開始))`);
const CUT_SOME = new RegExp(`^(?:幫我?)?(?:[剪刪砍切拿]掉?(?:大概|大約|約|個)*${ANY_NUMBER}[秒分]|[剪縮]短|剪掉?一[點些])`);
/** 還沒說完的字尾，和「把這支｜影片…」「把」後面還沒說要做什麼的。 */
const DANGLING = new RegExp(`(?:[把將在到被給讓成剩約就]|成可以|不要|沒有?|[較要]有|太|很|更|最|也|都|要|有點|[這那]個|[我你他她它也都才還不己製]會)$|[把將](?:(?!${DOING}).)*$`);
/** 「把它剪掉」「小聲一點不要蓋過我講話」說的是前面那句的東西，不能和前面分開。 */
const BACKWARD = /^(?:[把將][它牠他她這那]|不[要會能]?[蓋壓][過住到])/;
/** 「換成輕｜音樂」：是一個詞。 */
const KIND_OF_MUSIC = /(?:輕|純|古典|流行|電子|搖滾|爵士|鋼琴|背景)$/;
/** 聽得出來是在要求什麼（「像韓劇那樣浪漫一點」）；「要給廟裡的人看」只是在說原因，「換畫面的地方」只是在說哪裡。 */
export const WISHING = new RegExp(`^(?!.*的(?:地方|畫面|片段|部分|鏡頭|時候)$).*(?:${DOING}|想要|希望|一點|像)`);
/** 沒有動作、也沒在嫌什麼：只是在說明（「這是我們去澎湖拍的」「家長會要放的」）。 */
export const isTalk = (raw: string) => /^(?!.*(?:想|希望)).*[用拍看放]的$/.test(raw.trim())
  || !new RegExp(`${DOING}|${TOPIC}|${THING}|想要|希望|幫|給我|一下|一[點些]|太|更|別|不[夠好對行]|[很好]?像|好嗎|可以|能不能|怎麼|\\d`, "i").test(raw);
/** 正在說標題、片尾要寫什麼：裡面可能有任何字（「第一次剪影片」），聽到這幾樣才算寫完了。 */
const WRITING = /標題|片名|title|字卡|寫|(?:開頭|片頭|最後|結尾|片尾).*(?:(?:加|放|打)上?|[改換]成)/i;
const AFTER_WORDS = /^(?:最後|結尾|片尾|字幕|(?:背景)?音樂|配樂|bgm|轉場|濾鏡|整[支個部]|剪成|做成|畫面(?:要|也|不|調|亮|暗|暖|太|大)|時間(?:不要|大概)|把(?:第|字幕|音樂|聲音|畫面|影片|前面|最後))/i;
/** 開頭就聽得出來是在要求什麼；「我要放在群組」不一定，後面要有動作。 */
export const BEGGING = /^\s*(?:請|麻煩)?幫(?:我|忙)?./;
export const ASKING = /^\s*(?:請|麻煩|把|將|我(?:想|要)|可以|能不能)/;

export interface Break {
  at: number;
  kind: keyof typeof STARTS | "end";
  /** 後面接的幾個字。 */
  next: string;
  /** 前面緊接著一個還沒說完的動作：「加上｜字幕」「把｜音樂」。 */
  open: boolean;
}

/** 可以試著切開的地方，最後一個是句尾。 */
export function breaksIn(raw: string): Break[] {
  const breaks: Break[] = [];
  let open = false;
  let refusing = false;
  for (let at = 0; at < raw.length;) {
    let said = "";
    for (const kind of ["gap", "topic", "degree", "action"] as const) {
      const start = STARTS[kind];
      start.lastIndex = at;
      said = start.exec(raw)?.[0] ?? "";
      if (!said) continue;
      if (at && (kind !== "gap" || !/\d/.test(raw[at - 1]! + (raw[at + said.length] ?? "")))) breaks.push({ at, kind, next: raw.slice(at, at + 10), open });
      // 「刪掉」「防手震」「不要剪」前面說過對象了，後面可以是下一件事。
      if (kind !== "gap") {
        // 「重剪」自己就說完了。
        open = kind === "action" && !/[掉震]$|^縮短$|^(?:對[調換]|[互交]換)$/.test(said) && !refusing && !(said === "剪" && raw[at - 1] === "重");
        refusing = /^不[要用]$/.test(said);
      }
      break;
    }
    if (!said) open = refusing = false;
    at += said.length || 1;
  }
  return [...breaks, { at: raw.length, kind: "end", next: "", open: false }];
}

/** 這裡切得開嗎：前面那一段要是講完的話。 */
export function mayCut(left: string, { kind, next, open }: Break): boolean {
  if (kind === "end") return true;
  if (BACKWARD.test(next) || NOT_ASKING.test(left) || (WRITING.test(left) && !AFTER_WORDS.test(next)) || (next.startsWith("音樂") && KIND_OF_MUSIC.test(left))) return false;
  // 「字幕不要｜音樂也不要」切得開；「字幕不要｜放太大」是「不要放」。
  if (NOT_WANTED.test(left)) return kind !== "action" && kind !== "degree";
  if (open || BARE.test(simplify(left)) || DANGLING.test(left) || OPENS_NEXT.test(left)) return false;
  // 「太暗的｜畫面」「精彩的地方｜剪成…」：只是在形容，還沒說要做什麼。
  if (/的(?:地方|畫面|片段|部分|鏡頭|時候|東西|人)?$/.test(left) && !DOES.test(left)) return false;
  if ((AN_END.test(left) && !DOES.test(left) && CUT_SOME.test(next)) || (CUTTING.test(left) && HOW_LONG.test(next))) return false;
  // 「從第 10 秒開始｜放音樂」：說的是音樂從哪裡開始，不是前面 10 秒不要。
  if (/(?:開始|起)\s*$/.test(left) && /^(?:才|再|就)?[放加配播]/.test(next)) return false;
  // 「字幕那個變色的功能｜幫我關掉」。
  if (kind === "action" && /的(?:功能|效果|特效)$/.test(left) && !DOES.test(left)) return false;
  return kind !== "degree" || CLOSED.test(left);
}

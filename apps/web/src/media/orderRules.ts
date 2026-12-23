import {
  CAPTION_PLACES, MAX_ORDER_TEXT, ORDER_COLORS, ORDER_FILTERS, ORDER_FORMATS, ORDER_RATE, ORDER_SECONDS, ORDER_STYLES, ORDER_TRANSITIONS, truncateChars, type FilmFacts, type Order,
} from "@cut/director-protocol";
import { formatClock } from "@cut/project-adapter";

/** 聽懂一小句（多半是一件事）的規則。一整段話怎麼切成一小句一小句在 orders.ts。純計算，Node 可測。 */

const DIGITS: Readonly<Record<string, number>> = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
export const NUMBER = "(\\d+(?:\\.\\d+)?|[零〇一二兩三四五六七八九十百半]+)";

/** 「60」「六十」「兩百」「半」→ 數字。 */
function numberOf(text: string): number {
  if (/^\d/.test(text)) return Number(text);
  if (text === "半") return 0.5;
  let total = 0;
  let digit = 0;
  for (const char of text) {
    if (char === "十" || char === "百") {
      total += (digit || 1) * (char === "十" ? 10 : 100);
      digit = 0;
    } else digit = DIGITS[char] ?? NaN;
  }
  return total + digit;
}

/** 只說「分」時後面要接「半」「幾秒」，或前面是阿拉伯數字：「十分好看」不是十分鐘。 */
const LENGTH = new RegExp(`${NUMBER}分鐘(?:(半)|${NUMBER}秒鐘?)?|${NUMBER}分(?:(半)鐘?|${NUMBER}秒鐘?)|(\\d+)分(?!之)|${NUMBER}(?:秒鐘?|s(?![a-z]))|(\\d+):(\\d\\d)`, "g");
const TIME = "第?<(\\d+(?:\\.\\d+)?)>";

/** 把提到的每個時間換成 <秒數>：「前面三秒」→「前面<3>」、「後半段」→「最後<一半>」，後面的規則就不用管時間怎麼寫。 */
function timed(text: string, end: number): string {
  const spelled = text.replace(new RegExp(`${NUMBER}(?:到|至|[-~～])${NUMBER}秒`, "g"), "$1秒到$2秒").replace(/([前後])半[段部]/g, (_, side: string) => `${side}<${end / 2}>`);
  return spelled.replace(LENGTH, (said, ...found: (string | undefined)[]) => {
    const [minutes, half, seconds] = found[0] ? found.slice(0, 3) : found[3] ? found.slice(3, 6) : [found[6], undefined, found[7]];
    const total = found[8] ? Number(found[8]) * 60 + Number(found[9]) : (minutes ? numberOf(minutes) * 60 : 0) + (half ? 30 : seconds ? numberOf(seconds) : 0);
    return Number.isFinite(total) ? `<${total}>` : said;
  });
}

const secondsIn = (times: string) => [...times.matchAll(new RegExp(TIME, "g"))].map(([, seconds]) => Number(seconds));

const SPAN = new RegExp([
  `${TIME}(?:開始)?(?:到|至|[-~～])${TIME}`, `(?:最?前面?|開頭|一開始|片頭)的?那?${TIME}`, `(?:最後面?|後面?|結尾|片尾|尾巴)的?那?${TIME}`,
  `${TIME}(?:以前|之前)`, `${TIME}(?:以後|之後|後面|開始|起)`,
].map((form) => `(?:${form})`).join("|"), "g");

/** 說的是哪幾段時間：前面 3 秒、最後 5 秒、10 秒到 20 秒、一分鐘以後。 */
function spansIn(times: string, end: number): Array<readonly [number, number]> {
  return [...times.matchAll(SPAN)].map(([, from, to, first, last, before, after]) => {
    if (from) return [Number(from), Number(to)];
    if (first ?? before) return [0, Number(first ?? before)];
    return last ? [end - Number(last), end] : [Number(after), end];
  });
}

export const PIECE = "(?:段|個(?:片段|畫面|鏡頭|影片|場景)?|支|張|片)";
const AND = "[、和跟及與]";
/** 「第 2 段」「第 2、3 段」「第二跟第四段」「第 2 到第 4 段」。 */
const NTH = `第${NUMBER}(?:${PIECE}?(?:${AND}|到|至)第?${NUMBER})*${PIECE}`;
/** 「最後一段」「前面兩段」「開頭那段」「倒數第二段」。 */
const FROM_END = `(倒數)第?${NUMBER}${PIECE}|(最前面?|前面?|開頭|一開始|最後面?|後面?)的?(?:那?(?!半)${NUMBER}|那一?)${PIECE}`;
const CLIPS = new RegExp(`${FROM_END}|${NTH}`, "g");

/** 說的是第幾段。中間只隔著「跟」「到」的算一起說的；隔著別的話就是分開的兩件事（「第二段調亮第三段刪掉」）。 */
export function clipsIn(text: string, { clips }: FilmFacts): number[][] {
  const groups: number[][] = [];
  let end = -1;
  for (const { 0: said, 1: backwards, 2: nth, 3: side, 4: count, index } of text.matchAll(CLIPS)) {
    // 「第一二段」是第 1 段和第 2 段。
    let numbers = [...said.matchAll(new RegExp(NUMBER, "g"))].flatMap(([number]) => (/^[一二三四五六七八九]{2,}$/.test(number) ? [...number] : [number])).map(numberOf);
    if (backwards) numbers = [clips + 1 - numberOf(nth!)];
    else if (side) {
      const many = Math.min(clips, count ? numberOf(count) : 1);
      numbers = Array.from({ length: many }, (_, at) => (/後/.test(side) ? clips - many : 0) + at + 1);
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

/** 「轉場不要太花」不是不要轉場。 */
const REMOVE = /刪|剪[掉去]|[拿去砍切丟關]掉|移除|去除|不[要用](?!太|那麼|這麼)|取消/;
/** 真的要剪掉畫面的說法：「不要超過一分鐘」不算。 */
const CUT = /刪|剪[掉去]?|[拿去砍切丟]掉|移除|去除/;
const KEEP = /只(?:要|留|保留|剩)|留下|保留/;

/** 「太小聲」是要大聲一點，「太大聲」是要小聲一點：先看抱怨，再看「大聲」「小聲」；「聽不到」可能是在說另一個聲音，最後才看。 */
function volumeWish(text: string): "louder" | "softer" | null {
  if (/太小|太弱|[很好超](?:小聲|弱)/.test(text)) return "louder";
  if (/太大|太吵|[很好超](?:大聲|吵)|[蓋壓][過住]/.test(text)) return "softer";
  if (/小聲|[調變轉關]小|小一?點|低一?點|[調變轉]低|降低/.test(text)) return "softer";
  return /大聲|[調變轉開]大|大一?點|高一?點|[調變轉]高|提高|聽不[到見清]/.test(text) ? "louder" : null;
}

type Names<Id extends string> = ReadonlyArray<readonly [Id, RegExp]>;
const named = <Id extends string>(names: Names<Id>, text: string): Id | null => names.find(([, pattern]) => pattern.test(text))?.[0] ?? null;

const FILTERS: Names<keyof typeof ORDER_FILTERS> = [
  ["mono", /黑白|灰階/], ["vintage", /復古|懷舊|老照片|底片/], ["vivid", /鮮[豔艷明]/], ["warm", /暖/], ["cool", /冷(?!場)/], ["punchy", /對比/], ["soft", /柔/], ["bright", /明亮/],
];
const TRANSITIONS: Names<keyof typeof ORDER_TRANSITIONS> = [
  ["cut.blink", /閃黑/], ["prism_flash_cut", /閃[白光]/], ["luma_fade", /淡[出入]|黑畫面/], ["cut.dissolve", /溶解|淡化|疊化/], ["chromatic_whip_cut", /甩/], ["cut.circle", /圓/],
  ["cut.wipe_left", /擦/], ["cut.glitch", /故障/], ["cut.blur", /模糊/], ["cut.spin", /旋轉|轉圈/], ["cut.zoom_out", /拉遠/], ["lens_blur_cut", /推近|放大|拉近/], ["cut.push_left", /推|滑/],
];
const COLORS: Names<keyof typeof ORDER_COLORS> = [
  ["pink", /粉紅|粉色/], ["white", /白/], ["yellow", /黃/], ["orange", /[橘橙]/], ["red", /紅/], ["purple", /紫/], ["blue", /藍/], ["green", /綠/], ["black", /黑/],
];
const FORMATS: Names<keyof typeof ORDER_FORMATS> = [
  ["9:16", /直式|直的|豎|9[:比]16|九比十六|tiktok|抖音|小紅書|reels?|shorts|限時動態|限動/i],
  ["16:9", /橫式|橫的|橫向|16[:比]9|十六比九|youtube|yt|電視|電腦看/i],
  ["4:5", /4[:比]5|四比五|(?:ig|instagram|fb|臉書)的?(?:貼文|版)/i],
  ["1:1", /方形|方的|1[:比]1|一比一/],
  ["4:3", /4[:比]3|四比三/],
];
/** 名字很少有別的意思的：提到就算。 */
const STYLES: Names<keyof typeof ORDER_STYLES> = [
  ["cinema", /電影|紀錄片|大片/], ["vlog", /vlog/i], ["viral", /網紅/], ["funny", /搞笑|好笑|綜藝|有趣|活潑/], ["sport", /熱血/], ["news", /新聞/],
];
/** 也可能只是在說影片內容的：要講「風格」或「做成」才算。 */
const STYLE_TOPICS: Names<keyof typeof ORDER_STYLES> = [
  ["ad", /廣告|商品|業配/], ["food", /美食|餐廳|料理/], ["family", /親子|家庭|回憶/], ["sport", /運動|健身/], ["daily", /生活|日常/], ["cinema", /旅[遊行]|風景/],
];
const PLACES: Names<keyof typeof CAPTION_PLACES> = [
  ["higher", /往上|高一?點/], ["lower", /往下|低一?點/], ["top", /上[面方]|頂端/], ["bottom", /下[面方]|底部/], ["middle", /中[間央]/], ["higher", /擋/],
];

/** 拍壞的說法。 */
export const BAD = "糊|沒對焦|失焦|晃|手震|抖(?!音)|暗|黑掉|不好[看的]|難看|爛|沒用";
/** 畫面跟著人的程式也認得貓、狗。 */
export const PERSON = "小朋友|小孩|孩子|寶寶|寶貝|主角|女兒|兒子|媽|爸|阿公|阿嬤|老婆|老公|朋友|臉|人|貓|狗|寵物|毛小孩";
/** 沒說幾秒時，剪成大家常用的長度。 */
const USUAL_SECONDS = [180, 90, 60, 30, 15];
export const shorterThan = (seconds: number, share: number) => USUAL_SECONDS.find((usual) => usual <= seconds * share) ?? Math.max(ORDER_SECONDS.min, Math.round(seconds * share));

const spell = (names: Readonly<Record<string, string>>) => Object.values(names).join("、");
/** 0:10、1:30.5：整數秒不用寫小數。 */
export const clock = (seconds: number) => formatClock(seconds).replace(/\.0$/, "");

/** 聽得懂、但不是在這裡做的：說去哪裡。 */
const ELSEWHERE: Names<string> = [
  ["回到上一步：按最上面的「復原」，可以一直按到最開始的樣子。", /^(?:復原|還原|恢復原|回到?上一步|上一步|取消剛[才剛]|不要剛[才剛])/],
  ["修改會自動存在這支手機上。要變成影片檔，到「匯出」輸出。", /存起來|儲存|存檔/],
  ["剪好之後，到「匯出」輸出影片、存到相簿。", /輸出|匯出|相簿|下載|分享/],
  ["寫標題、簡介、Hashtag：到「匯出」的「發文的標題、簡介」。", /[想取].{0,3}標題|標題.{0,2}[想取]|簡介|文案|hashtag|標籤/i],
  ["翻譯字幕：到「字幕」的「翻譯」。", /翻譯|翻成|雙語|中英|[英日韓泰越法德西外][文語]?字幕/],
  ["加字幕：到「字幕」的「自動字幕」，手機會把講的話打成字。", /^上?(?:中文)?字幕$|(?:加|產生|生成|做|打|配|弄)[上入個出]*(?:中文)?字幕$|自動字幕/],
  ["去掉雜音：到「匯出」，「聲音處理」選「拉平音量＋人聲降噪」。", /降噪|雜音|噪音/],
  ["旁白：到「聲音」的「錄旁白」錄；點時間軸上的旁白可以調大小聲、刪除。", /旁白|配音/],
  ["音效：到「聲音」的「音效」加；點時間軸上的音效可以調大小聲、刪除。", /音效/],
  ["換畫面對準音樂的拍子：到「聲音」的「卡點」。", /卡點|對[著準到]?拍|跟[著上](?:音樂|節奏|拍子)|節奏.*音樂/],
  ["去背、換背景：點那一段影片，到「去背」。", /去背|綠幕|換掉?背景(?!音)|背景(?!音).{0,2}[換改變]/],
  ["黑邊換成模糊背景：到「整支」的「畫面比例」。", /黑邊|模糊背景|背景(?!音).{0,2}模糊/],
  ["貼圖、Logo 浮水印、子母畫面：到「疊加」。", /貼圖|浮水印|logo|子母畫面|畫中畫/i],
  ["選封面：到「整支」的「封面照片」。", /封面|縮圖/],
  ["倒轉、定格：點那一段，到「速度」。", /倒[轉帶著播]|定格/],
  ["剪掉語助詞、講錯重講的句子：用下面的「AI 剪輯導演」，選「本機整理」就不用上網。", /語助詞|嗯.*[剪刪去拿]|[剪刪去拿].*嗯|口頭禪|贅[詞字]|[講說]錯|重講/],
  ["每一段多長：點那一段，到「剪接」剪短。用「一鍵剪成短影音」的話，多久換一個畫面由剪輯風格決定。", /每[一1]?(?:段|個|張|格).*秒/],
  ["分割：把播放頭移到要切的地方，點那一段，按「在播放頭分割」。", /分割|切開|切成|[剪分]成.{1,3}段/],
  ["要哪一種特效？可以說「加上轉場」「用復古濾鏡」「照片慢慢推近」。", /^(?:加|用|放|來)?[一些點個上入]*特效/],
];
const OTHER_TITLE = "改標題：點畫面上的標題，就能改字、大小、顏色、位置，或刪掉。";
const OTHER_CAPTION = "字幕的字型、粗體、底色、外框：到「字幕」的「樣式」。";
const OTHER_MUSIC = "換音樂：到「聲音」的「背景音樂」選手機裡的音樂檔。";
/** 只提到字幕、音樂，沒說要怎樣。接在前一句的主題後面才變成這樣的不算聽懂：「字幕放大，幫我訂便當」。 */
const VAGUE = {
  caption: "字幕要怎麼改？可以說「放大一點」「往上移」「改黃色」「刪掉」；字型、粗體到「字幕」的「樣式」。",
  music: "音樂要怎麼改？可以說「大聲一點」「小聲一點」「拿掉」；要換一首，到「聲音」的「背景音樂」。",
} as const;
const CONTENT = "手機看不懂畫面裡在演什麼、是誰，只能挑清楚、有動作、有聲音的；一定要留的畫面請自己剪。";
const WHICH_TITLE = "標題要寫什麼？例如：開頭加標題「澎湖三天兩夜」。";
const WHICH_ENDING = "最後要寫什麼字？例如：最後加上「謝謝觀看」。";
const WHICH_FILTER = `要哪一種濾鏡？有${spell(ORDER_FILTERS)}。`;
const WHICH_STYLE = `要哪一種風格？有${spell(ORDER_STYLES)}。`;
const WHICH_CLIP = "「這段」是哪一段？說「第 2 段」就好，或點那一段、用下面的工具改。";
const PART_OF_FILM = "只改其中幾秒：把播放頭移過去，先「在播放頭分割」，再點那一段改。";

export interface Clause {
  /** 拿來比對的：空白去掉、全形數字轉半形，「」裡的字換成一個記號。 */
  text: string;
  /** 原本的字（標題要照使用者打的）。 */
  raw: string;
  quoted: string | null;
  film: FilmFacts;
}

/** 聽懂的一件事：要做的動作、一句說明，或節奏快慢（等整句聽完才知道怎麼做）。 */
export type Found = Order | string | { pace: "fast" | "slow" };

/** 提到了、但沒說要怎樣，等於還沒聽懂。 */
export const isVague = (item: Found) => item === VAGUE.caption || item === VAGUE.music;
/** 聽懂要做什麼、少了內容：一句話切成兩半時，切錯的那一半常常長這樣。 */
export const asksBack = (item: Found) => isVague(item) || [WHICH_TITLE, WHICH_ENDING, WHICH_FILTER, WHICH_STYLE].some((question) => question === item);

/** 規則用到的：這句話，加上先整理好的時間和第幾段。 */
interface Heard extends Clause {
  /** 時間換成 <秒數> 的句子。 */
  times: string;
  /** 說的是第幾段；沒有指定是空的。 */
  clips: number[];
}
/** 一條規則：聽懂了回傳那幾件事（客氣話是空的）；不是在講這個是 null。 */
type Rule = (heard: Heard) => Found[] | null;

/** 說了哪幾段就一段一件事；沒說就是整支。 */
const eachClip = (clips: readonly number[], order: Extract<Order, { clip?: number }>): Order[] => (clips.length ? clips.map((clip) => ({ ...order, clip })) : [order]);

/** 挑畫面時不算內容的字：剩下的就是使用者指定要留什麼。 */
const PLAIN_PICK = /<[\d.]+>|[找挑選留只要很超剪成的把著]|出來?|下來?|保|有|最|十分|非常|比較|精彩|精華|重點|好看|清楚|畫面|部分|片段|地方|鏡頭|影片|就好|一些|幾段|自動|短影音|短片|直式|橫式/g;

/** 標題、片尾要寫的字：「」裡的，或「標題／字／加上」後面的。 */
function wordsIn({ raw, quoted }: Clause): string {
  if (quoted) return quoted;
  const said = raw.trim().replace(/(?:這?[一二兩三四五六七八九十幾\d]+個大?字|的?字樣|的(?:大?字|標題)|就好|就可以了|吧|喔|哦|啦)$/, "");
  const after = said.match(/(?:標題|文字|字卡|大字|字幕|字)(?:上面?)?[\s:：]*(?:是|寫著|寫上|寫|為|叫做|叫|用|打上|打)?[\s:：]*(.+)$/)
    ?? said.match(/(?:加上|加入|加個|加|放上|放個|放|寫上|寫著|寫|打上|打|顯示|出現)(?:一[個行張句]|個)?[\s:：]*(.+)$/);
  const words = (after?.[1] ?? "").trim();
  return /^(?:個|一個|一行|上)?(?:標題|文字|字卡|字幕|字|大字)?$/.test(words) ? "" : words;
}

const RULES: readonly Rule[] = [
  ({ text }) => (/^(?:謝謝你?們?|感謝你?|拜託|就這樣|好嗎|好不好|可以嗎|謝啦|ok)$/i.test(text) ? [] : null),
  // 有「」的是在講標題要寫什麼：「標題「怎麼分享」」不是在講分享。
  ({ text, quoted }) => {
    const hint = quoted ? null : named(ELSEWHERE, text);
    return hint ? [hint] : null;
  },

  ({ text }) => {
    // 「不要蓋過講話的聲音」：蓋過別人的是音樂。
    const drowning = /[蓋壓][過住].*(?:[講說]|聲)/.test(text);
    if (!drowning && !/音樂|配樂|bgm|伴奏|(?:^|[^唱])歌(?![詞手])/i.test(text)) return null;
    const change = volumeWish(text) ?? (REMOVE.test(text) ? "remove" : null);
    return change ? [{ do: "music", change }] : [/換|改|選|挑|找|加|放|配|首/.test(text) ? OTHER_MUSIC : VAGUE.music];
  },
  ({ text }) => {
    if (!/轉場|過場|換場|故障/.test(text)) return null;
    return [{ do: "transitions", transition: named(TRANSITIONS, text) ?? (REMOVE.test(text) ? "none" : "cut.dissolve") }];
  },

  // 時間範圍要在「剪成幾秒」前面：「前面 3 秒剪掉」不是剪成 3 秒。
  ({ text, times, film: { seconds: end } }) => {
    const [first] = secondsIn(times);
    if (first === undefined) return null;
    const cutting = REMOVE.test(text);
    if (!cutting && !KEEP.test(text) && !/從.*(?:開始|起)/.test(text)) return null;
    const spans = spansIn(times, end).map(([from, to]) => [Math.max(0, from), Math.min(end, to)] as const);
    if (!spans.length) {
      // 「剪掉 10 秒」沒說是哪裡：比現在短 10 秒。
      const rest = Math.round(end - first);
      return CUT.test(text) && /掉|刪|移除|去除/.test(text) && rest >= ORDER_SECONDS.min && rest <= ORDER_SECONDS.max ? [{ do: "shorten", seconds: rest }] : null;
    }
    if (spans.some(([from, to]) => from >= to)) return [`影片只有 ${clock(end)}，沒有你說的那一段。`];
    const cuts = cutting ? spans : [...spans.map(([from]) => from), end].map((to, index) => [index ? spans[index - 1]![1] : 0, to] as const).filter(([from, to]) => to > from);
    if (cuts.some(([from, to]) => to - from >= end)) return ["整支都剪掉就沒有影片了。"];
    return cuts.map(([from, to]) => ({ do: "cut", from, to }));
  },

  // 片頭、片尾的字：要在字幕前面（「最後加一行字」不是在講字幕）。
  (heard) => {
    const { text, raw, quoted, film } = heard;
    const writing = quoted || /標題:|(?:標題|字卡|大字)(?:要|就|上面)?(?:是|寫|為|叫|用|打)/.test(text);
    if (!writing && /標題|字卡/.test(text) && /放大|縮小|[大小]一?點|太[大小長]|[改換變].*(?:色|字型|位置)|往[上下左右]|移|拿掉|刪|不要|[粗斜]體/.test(text)) return [OTHER_TITLE];
    const words = wordsIn(heard);
    const opening = /開頭|前面|片頭|一開始/.test(text);
    const ending = !opening && (/最後|結尾|片尾|結束/.test(text) || /謝謝|感謝|下次見|再見|掰/.test(words));
    if (!/標題/.test(text) && !(opening || ending)) return null;
    if (!writing && (!/加|放|寫|打|顯示|出現|標題/.test(text) || REMOVE.test(text))) return null;
    // 「第二段加標題」這裡做不到；標題寫「我的第一支影片」不是在說第 1 段。
    if (/字幕.*(?:大|小|色|上面|下面)/.test(text) || (!quoted && clipsIn(raw.replace(words, "").replace(/\s/g, ""), film).length)) return null;
    if (!words) return [ending ? WHICH_ENDING : WHICH_TITLE];
    return [{ do: ending ? "ending" : "title", text: truncateChars(words, MAX_ORDER_TEXT) }];
  },

  ({ text }) => {
    if (!/字/.test(text)) return null;
    if (/逐字|一個字一個字|跟著[唸念講說]|[唸念講說]到.*變色|卡拉ok|ktv/i.test(text)) return [{ do: "word_by_word", on: !REMOVE.test(text) }];
    const found: Found[] = [];
    if (/太小|看不[到見清]/.test(text)) found.push({ do: "caption_size", change: "bigger" });
    else if (/太大|小一?點|縮小|[變調改]小/.test(text)) found.push({ do: "caption_size", change: "smaller" });
    else if (/大一?點|放大|加大|[變調改]大|大字/.test(text)) found.push({ do: "caption_size", change: "bigger" });
    const place = named(PLACES, text);
    if (place) found.push({ do: "caption_place", place });
    // 「白色字黑色底」：底色是另一回事，不能當成字的顏色。
    const inks = text.replace(/[白黃橘橙紅粉紫藍綠黑]+色?的?底色?/g, "");
    const color = !/底色/.test(inks) && /色|[白黃橘橙紅粉紫藍綠黑][字的]/.test(inks) ? named(COLORS, inks) : null;
    if (color) found.push({ do: "caption_color", color });
    if (inks !== text || /底色|外框|描邊|[粗斜]體|加粗|陰影|字型|換.*字體/.test(text)) found.push(OTHER_CAPTION);
    if (!found.length && REMOVE.test(text)) found.push({ do: "remove_captions" });
    if (!found.length && /字幕/.test(text)) found.push(VAGUE.caption);
    return found.length ? found : null;
  },

  ({ text, clips }) => {
    if (/沒有?聲音的|空白|停頓/.test(text)) return null;
    const wish = volumeWish(text);
    const change = wish ?? (/靜音/.test(text) || REMOVE.test(text) ? "mute" : null);
    if (!change || !(/聲音|原音|人聲|現場聲|音量|靜音/.test(text) || (wish && /[講說]話|聽不.*[講說]|[講說].*聽不/.test(text)))) return null;
    return eachClip(clips, { do: "sound", change });
  },

  ({ text, clips }) => {
    const filter = named(FILTERS, text);
    const wanted = /濾鏡|色調/.test(text);
    if (!wanted && !(filter && /色|黑白|復古|懷舊|底片|老照片|鮮|畫面|一?點$/.test(text))) return null;
    if (!filter && !REMOVE.test(text) && !/原色/.test(text)) return [WHICH_FILTER];
    return eachClip(clips, { do: "filter", filter: filter ?? "none" });
  },

  ({ text }) => {
    if (/無聊|沉悶|節奏.*(?:快|緊|太慢)/.test(text) && !/太快/.test(text)) return [{ pace: "fast" }];
    return /節奏.*(?:慢|太快)/.test(text) ? [{ pace: "slow" }] : null;
  },
  ({ text, clips }) => {
    const times = text.match(new RegExp(`${NUMBER}(?:倍|x(?![a-z]))`, "i"));
    const slower = /慢/.test(text) && !/太慢/.test(text);
    const rate = times ? (slower && numberOf(times[1]!) > 1 ? 1 / numberOf(times[1]!) : numberOf(times[1]!))
      : /原速|正常速度/.test(text) ? 1
        : /慢動作/.test(text) ? 0.5
          : /快轉/.test(text) ? 2
            : /放慢|慢一?點|變慢|減速|太快/.test(text) ? 0.75
              : /加快|加速|快一?點|變快|太慢/.test(text) ? 1.25 : null;
    if (rate === null) return null;
    if (rate < ORDER_RATE.min || rate > ORDER_RATE.max) return [`速度只能調 ${ORDER_RATE.min}～${ORDER_RATE.max} 倍。`];
    return eachClip(clips, { do: "speed", rate });
  },

  ({ text, times, clips, film }) => {
    const [clip, other] = clips;
    if (clip === undefined) return null;
    if (/對調|交換|互換/.test(text)) {
      const [from, to] = other === undefined ? clipsIn(text, film).flat() : [clip, other];
      return from !== undefined && to !== undefined ? [{ do: "move_clip", clip: from, to }, { do: "move_clip", clip: to, to: from }] : null;
    }
    const moving = text.match(/(?:移|搬|換|放|排|調)(?:到|去|在)(.*)$/)?.[1];
    if (moving !== undefined) {
      const [target] = moving.matchAll(new RegExp(`第?${NUMBER}(?:${PIECE})?的?([前後]面?)?`, "g"));
      if (/最前|開頭|^前面$/.test(moving)) return [{ do: "move_clip", clip, to: 1 }];
      if (/最後|結尾|^後面$/.test(moving)) return [{ do: "move_clip", clip, to: film.clips }];
      if (!target) return null;
      const place = numberOf(target[1]!);
      const side = target[2]?.[0];
      return [{ do: "move_clip", clip, to: side === "前" && clip < place ? place - 1 : side === "後" && clip > place ? place + 1 : place }];
    }
    // 「第二段的前 3 秒剪掉」不是整段刪掉。
    return REMOVE.test(text) && !secondsIn(times).length ? clips.map((number) => ({ do: "delete_clip", clip: number })) : null;
  },

  ({ text }) => (/空白|停頓|冷場|安靜|沒有?人?[講說]話|沒有?聲音/.test(text) && (REMOVE.test(text) || /剪|縮|跳過/.test(text)) ? [{ do: "remove_silence" }] : null),
  // 「不要那麼晃」是要穩一點，不是把晃的剪掉；「不要晃的」才是。
  ({ text }) => ((/拍壞|廢片|ng|重複|多餘/i.test(text) || new RegExp(BAD).test(text)) && (CUT.test(text) || /不要(?!.*(?:晃|抖|手震)(?!.*的))/.test(text)) ? [{ do: "remove_bad" }] : null),
  ({ text }) => (/手震|防抖|穩|晃|抖(?!音)/.test(text) ? [{ do: "steady" }] : null),
  ({ text }) => (/[調弄變]暗|(?:^|[^有])暗一?點/.test(text) ? ["調暗：點那一段影片，到「濾鏡」的「微調」拉「亮度」。"] : null),
  ({ text }) => (/暗|太亮|亮一?點|[調弄變]亮|亮度|曝光|偏[黃藍]|色.*自然/.test(text) ? [{ do: "brighten" }] : null),
  ({ text }) => {
    const move = /推近|拉近|靠近|放大/.test(text) ? "in" : /拉遠|退後|縮小/.test(text) ? "out" : /照片.*動/.test(text) ? "in" : null;
    if (!move || !/慢|鏡頭|照片|每[一張段]/.test(text)) return null;
    return [{ do: "slow_zoom", move: REMOVE.test(text) ? "none" : move, ...(/照片/.test(text) ? { photos: true } : {}) }];
  },
  ({ text }) => (new RegExp(`(?:${PERSON}|[我他她]).*(?:中間|中央|置中|邊邊|旁邊|角落|[裁切]掉|[裁切]到|出去|跑出)|(?:跟著|對準|對著|鎖定).*(?:${PERSON}|[我他她])|自動置中`).test(text) ? [{ do: "follow" }] : null),
  ({ text }) => (/(?:照|按|依|用).*(?:時間|先後|日期)|(?:時間|先後)(?:順序)?排/.test(text) ? [{ do: "sort_by_time" }] : null),
  ({ text }) => (/換一?個?(?:版|剪法|版本)|再(?:剪|來|給我)一[次版]|重新?剪|重來|不滿意|不喜歡|(?:剛[剛才]|[這那][個版次]).*(?:不好|不行|怪)/.test(text) ? [{ do: "again" }] : null),

  // 一句話裡可能同時說長度、比例、風格：「做成 30 秒的直式 Vlog」。
  ({ text, times, film }) => {
    const found: Found[] = [];
    // 「留下有小孩的畫面」「有海的地方要留著」：說了內容，手機挑不出來。
    const picking = /[留找挑選].*(?:畫面|鏡頭|片段|地方|部分|精彩|重點|好看)|(?:畫面|鏡頭|片段|地方|部分|精彩|重點|好看).*留/.test(text);
    const content = picking && times.replace(PLAIN_PICK, "") !== "";
    const [seconds] = secondsIn(times);
    if (seconds !== undefined) {
      // 「前面 5 秒」沒說要怎樣：不是剪成 5 秒。
      if (spansIn(times, film.seconds).length && !/[成到為]/.test(text)) return null;
      if (seconds < ORDER_SECONDS.min || seconds > ORDER_SECONDS.max) return [`長度要在 ${ORDER_SECONDS.min} 秒到 ${ORDER_SECONDS.max / 60} 分鐘之間。`];
      found.push({ do: "shorten", seconds });
    } else if (/剪短|縮短|變短|短一?點|太長/.test(text)) found.push({ do: "shorten", seconds: shorterThan(film.seconds, 0.8) });
    else if (/太短|長一?點|加長|變長/.test(text)) found.push({ do: "shorten", seconds: USUAL_SECONDS.findLast((usual) => usual >= film.seconds * 1.2) ?? Math.min(ORDER_SECONDS.max, Math.round(film.seconds * 1.5)) });
    else if (/精華|短影音|短片|自動剪|^剪(?:一下|片|影片|好)?$/.test(text) || (picking && /精彩|重點|好看/.test(text))) found.push({ do: "shorten", seconds: shorterThan(film.seconds, 0.5) });
    if (found.length && content) found.push(CONTENT);
    const format = named(FORMATS, text);
    if (format) found.push({ do: "format", format });
    const asked = /風格|風(?!景)|感|版|樣子|那種|[做剪弄變改]成|套/.test(text);
    const style = named(STYLES, text) ?? (asked ? named(STYLE_TOPICS, text) : null);
    if (style) found.push({ do: "style", style });
    if (found.length) return found;
    if (/風格/.test(text)) return [WHICH_STYLE];
    if (/精彩|好看|吸引人|漂亮|厲害/.test(text)) return [{ do: "remove_bad" }, { do: "style", style: "viral" }];
    if (/專業|質感|高級/.test(text)) return [{ do: "remove_bad" }, { do: "style", style: "cinema" }];
    return picking ? [CONTENT] : null;
  },
];

/** 「字幕跟音樂都不要」：同一個動作做在兩樣東西上，當成兩句各聽一次。 */
export const THING = "字幕|(?:背景)?音樂|配樂|聲音|原音|人聲|轉場|濾鏡|空白的?|停頓|(?:太|拍|模)?(?:暗|晃|糊|壞|重複)的?";
const PAIR = new RegExp(`(${THING})(?:${AND}|還有|以及)(${THING})`);

/** 一小句 → 聽懂的事；聽不懂是 null。 */
export function understand(clause: Clause): Found[] | null {
  const { text, quoted, film } = clause;
  const pair = quoted ? null : text.match(PAIR);
  if (pair) {
    const each = [pair[1]!, pair[2]!].map((thing) => understand({ ...clause, text: text.replace(pair[0], thing) }));
    if (each.every((found) => found?.length && !found.some(isVague))) return each.flatMap((found) => found!);
  }

  const groups = quoted ? [] : clipsIn(text, film);
  const heard: Heard = { ...clause, times: timed(text, film.seconds), clips: groups[0] ?? [] };
  let found: Found[] | null = null;
  for (const rule of RULES) if ((found = rule(heard))) break;
  if (!found) return null;

  const is = (test: (order: Order) => boolean) => found!.some((item) => typeof item !== "string" && !("pace" in item) && test(item));
  // 說了兩段，但不是在說把誰移到誰那裡：是兩件事，要切開來聽。
  if (groups.length > 1 && !is((order) => order.do === "move_clip")) return null;
  const whole = is((order) => !("clip" in order)) || found.some((item) => typeof item !== "string" && "pace" in item);
  if (!whole) return found;
  // 只講某一段、某幾秒，但這件事只能整支做：照做會改到別的地方，寧可不做。
  if (is((order) => order.do === "title" || order.do === "ending")) return found;
  const pointing = pointsAt(clause);
  if (pointing) return [pointing];
  return spansIn(heard.times, film.seconds).length && !is((order) => order.do === "cut" || order.do === "shorten") ? [PART_OF_FILM] : found;
}

/** 指著說的；「這段影片」說的是整支。 */
export const POINTING = /[這那]一?段(?!影片)|[這那][裡邊]/;

/** 只講某一段：說在哪裡改；沒有指定哪一段是 null。 */
export function pointsAt({ text, quoted, film }: Clause): string | null {
  if (quoted) return null;
  const clips = clipsIn(text, film).flat();
  if (clips.length) return `只改第 ${clips.join("、")} 段：點那一段，用下面的工具改。`;
  return POINTING.test(text) ? WHICH_CLIP : null;
}

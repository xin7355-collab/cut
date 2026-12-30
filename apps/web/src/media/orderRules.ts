import {
  BAD_SHOTS, CAPTION_PLACES, FACES_TO_HIDE, MAX_ORDER_TEXT, MAX_ORDERS, ORDER_COLORS, ORDER_FILTERS, ORDER_FORMATS, ORDER_MOODS, ORDER_RATE, ORDER_SECONDS, ORDER_STYLES, ORDER_TRANSITIONS, truncateChars,
  type FilmFacts, type Order, type VOICE_CHANGES,
} from "@cut/director-protocol";
import { formatClock } from "@cut/project-adapter";
import { apart, clipsIn, NUMBER, numberOf, PIECE, pointedAt, secondsIn, spansIn, timed } from "./orderPlaces";

/** 聽懂一小句（多半是一件事）的規則。一整段話怎麼切成一小句一小句在 orders.ts。純計算，Node 可測。 */

/** 「轉場不要太花」不是不要轉場。 */
const REMOVE = /刪|剪[掉去]|[拿去砍切丟關消弄]掉|移除|去除|剔除|跳過|略過|清[掉一除理]|不(?:想要|[要用必](?!太|那麼|這麼|再|動|改|變))|不需要?|別留|免了|取消|通通丟|全丟/;
const NOT = "(?:(?:^|[^要能可好])不(?:[要用必想准能]|可以)|(?:^|[^特分區個])別(?![人的]))";
/** 「字幕不要搶戲」「音樂不要斷掉」不是不要它：「不要」後面沒有別的動作，或後面接著那樣東西，才是。 */
const RID = /刪|剪掉|[拿去砍切丟關消弄]掉|移除|去除|剔除|清[掉除]|不需要|免了|取消|通通丟|全丟/;
const unwanted = (text: string, thing: string) => RID.test(text)
  || new RegExp(`(?:${thing}).{0,6}不(?:想?要|[用必])(?:了|有|出現|[啦吧喔啊]|就好|$)|不(?:想?要|[用必])(?:再|有|加|放|上|打|出現|顯示|這些|那些|任何|那種)*(?:${thing})`, "i").test(text);
/** 「音樂我自己後製會再加」「配樂等我剪完再自己找」「我晚點再放」：使用者之後自己做。 */
const LATER = "(?:等一?下|等等|待會兒?|晚點|之後|事後|回頭|到時候?|後製|剪[完好])", SOON = `(?:${LATER}|[會再來去要就])*`;
const MYSELF = new RegExp(`^[^剪刪加改換放拿調弄]{0,8}我(?:${SOON}自己${SOON}|會?${LATER}${SOON})[加弄做改剪放選挑找打來用處配錄唱想上]`);
/** 在說為什麼，不是在說要改什麼：「看起來比較專業」「當作回憶」。 */
const REASON = /^(?:因為|我?只是|不然|否則|免得|以免|省得|我?懶得|我?沒空)|^(?:為什麼|為何|幹[嘛麼]|何必)(?:一定|還)*要?(?:換|改|拿|刪|剪|關|加|放)[掉了啊呢]*$|^(?:這樣|看起來|感覺|才會?|會|就)*比較(?!.*一?[點些]$)|^這樣(?!.*[剪刪放調換改加移])|^(?:要|想)?(?:[當留]作?|做個?)(?:個|一個|是)?(?:回憶|紀念|禮物|參考)$|^我?先?[想看]一?下|^.{0,4}(?:本來|原本)(?:還|是|有)?(?:想|說|打算)(?!.*(?:現在|後來|改成))|^大家都|^(?:你|怎麼)?[剪刪留](?:掉|下來?)?的(?:都|全)?(?:是|很)|不[要用必]加什麼(?:效果|特效|東西|花樣)?$|^(?:才|就)?不[會要]再?[擋遮蓋][到住]|^(?!.*太).{0,8}(?:比較|很|最|超|蠻|滿)(?:精彩|好看|重要|有趣|漂亮)$|不知道怎麼|不會弄/;
/** 「第三段不要刪」「別把聲音關掉」「不用改」：說的是別碰它，聽反了會刪掉使用者要留的。「能不能刪掉」是在問、「特別」不是「別」。 */
const HANDS_OFF = new RegExp(`${NOT}(?:再|先|[給幫]我|亂|隨便|整[個支]|[把將].{1,8}?)*(?:刪|剪(?=[掉去太了好短]|$)|[拿關切]掉|去掉|移除|靜音|丟|砍|縮短|加速|快轉|[改調換碰管]|變(?!色)|轉[成向])|捨不得|先不[要用]|維持|照舊|[照保]持?原[本來樣]?|段(?:都|就|先)*不動$|不變$|^(?:背景|原本的?|現場的?|人)?(?:字幕|音樂|聲音?|原音|配樂|轉場|濾鏡|標題|畫面|顏色|速度)(?:先|都|要|還是|就)*(?:留[著下住]?|保留)就?好?$|^留[著下]?(?:原本|原來|現場|原)的?(?:聲音|音)(?:就好|就行|就可以)?$`);
/** 「畫面不要動來動去」是要穩一點；「不要把人切掉」是要人在畫面裡。 */
const DO_NOT_MOVE = new RegExp(`${NOT}(?:再|[給幫]我|亂|隨便)*動(?!來)`);
const CROPPED = /[頭臉腳人他她牠我].*[裁切]/;
/** 真的要剪掉畫面的說法：「不要超過一分鐘」不算。 */
const CUT = /刪|剪[掉去]?|[拿去砍切丟]掉|移除|去除|剔除|跳過|略過|清[掉一除理]|丟/;
const KEEP = /只(?:要|留|保留|剩)|留|就好|就夠/;
const ONLY = /只(?:要|留|保留|剩)/;
/** 「太」「好」「有夠」「一樣」：在抱怨，不是在說要變成這樣。 */
const VERY = "(?:太|[很好超]|有夠|有點|一樣|[這那]麼)";
const very = (what: string) => new RegExp(`${VERY}(?:${what})`);

const TOO_QUIET = very("小聲?|弱"), TOO_LOUD = very("大聲?|吵|刺耳");
/** 「太小聲」是要大聲一點，「太大聲」是要小聲一點：先看抱怨，再看「大聲」「小聲」；「聽不到」可能是在說另一個聲音，最後才看。 */
function volumeWish(text: string): "louder" | "softer" | null {
  if (TOO_QUIET.test(text) || /小聲?到/.test(text)) return "louder";
  if (TOO_LOUD.test(text) || /大聲?到|吵|搶戲|爆掉|爆音|[蓋壓][過住]/.test(text)) return "softer";
  if (/小聲|輕聲|[調變轉關弄要]小|小一?[點些]|[低輕]一?[點些]|[調變轉]低|降低/.test(text)) return "softer";
  return /大聲|[調變轉開弄要]大|[聲音量].{0,3}放大|大一?[點些]|高一?[點些]|[調變轉]高|提高|催|聽不[到見清]|[講說聲].*清楚/.test(text) ? "louder" : null;
}

type Names<Id extends string> = ReadonlyArray<readonly [Id, RegExp]>;
const named = <Id extends string>(names: Names<Id>, text: string): Id | null => names.find(([, pattern]) => pattern.test(text))?.[0] ?? null;

/** 講到就是在說濾鏡的。 */
const FILTERS: Names<keyof typeof ORDER_FILTERS> = [
  ["mono", /黑白|灰階/], ["vintage", /復古|懷舊|老照片|老電影|底片|舊舊|[泛昏]黃/], ["vivid", /鮮[豔艷明]|繽紛|飽和|色.{0,3}濃/], ["punchy", /[高強大加增提].{0,3}對比|(?:顏色|畫面)的?對比|對比(?:度|[強高大拉調再更要]|一點)/], ["warm", /暖色/], ["cool", /冷色/], ["bright", /日系|日本雜誌|小清新|通透/],
];
/** 還要講到顏色、畫面，或「…一點」才算。 */
const LOOKS: Names<keyof typeof ORDER_FILTERS> = [["warm", /(?:^|[^溫])暖|溫暖.*(?:色|濾鏡)|(?:色|濾鏡).*溫暖/], ["cool", /冷(?!場)/], ["soft", /柔|夢幻/], ["bright", /明亮|清新/]];
const TRANSITIONS: Names<keyof typeof ORDER_TRANSITIONS> = [
  ["cut.blink", /閃黑/], ["cut.glitch", /故障|雜訊|干擾|(?:訊號|電視|螢幕).{0,3}(?:壞|差|不良|斷)/], ["prism_flash_cut", /閃/], ["luma_fade", /淡[出入進]|淡化對淡化|黑畫面|[變轉]黑|黑一下|暗[掉下去]|亮起/], ["cut.dissolve", /溶解|淡化|淡[掉過]|疊|融/], ["chromatic_whip_cut", /甩/], ["cut.circle", /圓|圈圈?.{0,3}[打展張放]開/],
  ["cut.wipe_left", /擦/], ["cut.blur", /模糊|糊一下|糊掉/], ["cut.spin", /旋轉|轉一?圈/], ["cut.zoom_out", /拉遠/], ["lens_blur_cut", /推近|放大|拉近|衝進/], ["cut.push_left", /推|滑/],
];
/** 沒說「轉場」、但講的是兩段之間怎麼接。 */
export const JOINT = /[轉過]場|換場(?!休息|地)|故障|每換一[個次]|不[要會]直接跳|(?:每一?[段張]|每個(?:畫面|片段|鏡頭)|段[跟和與]段|畫面[跟和與]畫面|片段|段落|照片|兩段).{0,2}(?:中間|之間|接)|換(?:段|畫面|鏡頭|景)的?(?:時候|地方)|[切跳疊]過[去來]|接的地方|接縫|銜接|一段接一段/;
const COLORS: Names<keyof typeof ORDER_COLORS> = [
  ["pink", /粉紅|粉色/], ["white", /白/], ["yellow", /黃/], ["orange", /[橘橙]/], ["red", /紅/], ["purple", /紫/], ["blue", /藍/], ["green", /綠/], ["black", /黑/],
];
const INK = "[白黃橘橙紅粉紫藍綠黑]+";
/** 說要改成什麼顏色；「白色的跟背景糊在一起」「黃色看不清楚」是在抱怨現在的顏色。「白色的看不到換黑的」要的是「換」後面那個。 */
const TO_INK = new RegExp(`(?:[改換變用要弄調設]|成).{0,4}?${INK}`);
/** 「不要白色」不是要白色。 */
const REFUSED_INK = new RegExp(`不(?:[要想是用]|喜歡).{0,2}${INK}色?的?`, "g");
const PLAIN_INK = new RegExp(`^(?:字幕|文字|字|的|顏色|全部|都)*${INK}色?(?:的|字|字幕|就好|好了|(?:比較|更).{1,4})*$|字幕?.{0,2}${INK}色(?!的?(?:[跟和看太很好]|在.{1,8}(?:看|不|糊))|.*(?:醜|糊|怪|不))`);
/** 講得出數字、形狀的比例。 */
const RATIOS: Names<keyof typeof ORDER_FORMATS> = [["9:16", /9[:比]16|九比十六/], ["16:9", /16[:比]9|十六比九/], ["4:5", /4[:比]5|四比五/], ["4:3", /4[:比]3|四比三/], ["1:1", /方形|方的|1[:比]1|一比一/]];
/** 平台、直的橫的：沒說比例時才看。 */
const PLATFORMS: Names<keyof typeof ORDER_FORMATS> = [
  ["9:16", /直式|直的|豎|手機看|tiktok|抖音|小紅書|reels?|shorts|限時動態|限動/i], ["16:9", /橫式|橫的|橫向|youtube(?!r)|yt(?!r)|電視|電腦看/i], ["4:5", /(?:ig|instagram|fb|臉書)的?(?:貼文|版)/i],
];
/** 名字很少有別的意思的：提到就算。 */
const STYLES: Names<keyof typeof ORDER_STYLES> = [
  ["cinema", /電影|紀錄片|大片|預告片|[韓日]劇|偶像劇/], ["vlog", /vlog/i], ["viral", /網紅|youtuber|部落客/i], ["funny", /搞笑|好笑|綜藝|有趣|活潑|幽默|歡樂/], ["sport", /熱血|動感/], ["news", /新聞/],
  ["food", /(?:看|讓人|會).{0,5}(?:肚子)?餓|流口水|食慾|嘴饞/], ["daily", /^(?:自然|簡單|樸[素實])(?:一點)?就好/],
];
/** 「抖音上面那種」說的是風格，不是要直的。 */
const LIKE_PLATFORM = /(?:抖音|tiktok|reels?|shorts|短影音|ig)(?:上面?|裡面?)?的?(那種|那樣)?的?(?:風格?|感覺?)?/i;
/** 也可能只是在說影片內容的：要說「…風格」「…一點」，或「做成…」「當…」才算。 */
const STYLE_TOPICS: ReadonlyArray<readonly [keyof typeof ORDER_STYLES, string]> = [
  ["ad", "廣告|商品|業配|宣傳"], ["food", "美食|餐廳|料理|好吃|美味"], ["family", "親子|家庭|回憶|溫馨|溫暖|感人|感動|感性|甜蜜|想哭|催淚"], ["sport", "運動|健身|刺激"], ["funny", "可愛|俏皮|熱鬧|開心"], ["daily", "生活|日常|過日子|平常"], ["cinema", "旅[遊行]|風景"],
];
const styleTopic = (text: string) => STYLE_TOPICS.find(([, topic]) => new RegExp(`(?:${topic}).{0,5}(?:風|感|版|那種|樣子|一?點|fu)|(?:[做剪弄變改拍][成得]|當|套|像|走|風格[是用要:]).{0,8}(?:${topic})|[做剪弄].{0,4}(?:${topic})的?(?:影片|短片|短影音)`, "i").test(text))?.[0] ?? null;
const PLACES: Names<keyof typeof CAPTION_PLACES> = [
  ["higher", /往上|高一?[點些]|(?:^|[^打寫加放貼])上[來去移]|(?:太|[這那]麼)靠?[下低]/], ["lower", /往下|低一?[點些]|下[來去移]|(?:太|[這那]麼)靠?[上高]/], ["top", /上[面方]|頂端|靠上|最上/], ["bottom", /下[面方]|底部|靠下|最下/], ["middle", /中[間央]|[置正]中/],
];
/** 說了「不要」的那一種：「我不要直式的」不是要直式。 */
const refused = (names: Names<string>) => new RegExp(`不(?:[要想是用]|喜歡)(?:[做剪弄轉變改拍用]成?|[那這][種麼]|太|像|再|一直)*(?:${names.map(([, { source }]) => source).join("|")})[式的]?`, "gi");
const REFUSED_FORMAT = refused([...RATIOS, ...PLATFORMS]), REFUSED_STYLE = refused(STYLES), REFUSED_TRANSITION = refused(TRANSITIONS), REFUSED_FILTER = refused(FILTERS);
/** 「在正中間會擋到臉」是在抱怨現在的位置；「不要擋到臉」是在說為什麼。 */
const IN_THE_WAY = /在.*[擋遮蓋][到住]/;
/** 「很像電視上播的」「電視廣告」「大家都用手機看」不是在說要橫的、直的。 */
const NOT_SHAPE = /像.{0,3}電視|電視(?:劇|廣告|新聞|台|節目)|(?:大家|現在的?人|別人).{0,4}手機看/g;
/** 說要放在哪裡；「下面要留給商品價格」是在說原因。 */
const WANTS_PLACE = /[放移擺改換搬挪往到在靠].{0,4}(?:[上下][面方]|中[間央]|頂端|底部)|靠[上下]|[置正]中|(?:[上下][面方]|中[間央]|頂端|底部|最[上下])(?:就好|好了|一?點|吧|[最比更]較?.{1,3})?$/;

const INSTRUMENT = "(?:鋼琴|吉他|[大小]提琴|弦樂|古箏|二胡|笛子|口琴|薩克斯風?|烏克麗麗)";
/** 說的是音樂。「我們去音樂節拍的」「在唱歌」「女兒彈鋼琴」不是在講配樂；「換成安靜的鋼琴」是。 */
const MUSIC = new RegExp([
  "音樂(?!節(?!奏)|課|教室|老師|廳|祭|家|盒|會(?:$|[的上裡場表演拍時結]))|配樂|bgm|伴奏|lo-?fi|爵士|古典樂|嘻哈|饒舌|搖滾|mp3|[音錄]音?檔",
  "(?:^|[^唱副主])歌(?![詞手])|[這那]首|[換加放選挑找配].{0,2}一?首|[舞樂名]曲|進行曲|曲[子風]|沒有?人唱|有人唱的|[有沒]歌詞",
  `${INSTRUMENT}(?:獨奏|演奏)?(?:曲|音?樂|配樂|版)|(?:[換改]成?|[放配加來選挑找]|想?要)(?:(?![彈拉吹學練]).){0,8}${INSTRUMENT}[聲音]?的?(?:就好|[吧啦喔嗎]|$)`,
  // 「背景音」多半是在說雜音；嫌它不搭、要換掉，說的就是音樂。
  "背景[聲音](?=.*(?:換|不.{0,2}[搭合]|難聽|[很好太]怪))",
].join("|"), "i");
/** 想要哪種感覺的音樂。 */
const MOODS: Names<keyof typeof ORDER_MOODS> = [
  ["japanese", /日式|日系|日本|和風/], ["epic", /氣勢|磅礴|壯[闊觀]|史詩|交響|澎湃|震撼|霸氣|大[器氣]|雄壯|隆重|電影|古典|弦樂/], ["tense", /懸疑|緊張|神秘|科[技幻]|恐怖|詭異|驚悚|未來感/], ["dreamy", /夢幻|空靈|飄/],
  ["happy", /[輕清歡]快|開心|快樂|歡樂|活[潑力]|俏皮|可愛|搞笑|好笑|有趣|熱鬧|喜氣|愉[快悅]|陽光|電玩|遊戲/], ["energetic", /動感|嗨|high|熱血|節奏感|舞曲|電音|搖滾|帶勁|激昂|刺激|快歌/i],
  ["tender", /抒情|感[性人動]|浪漫|悲傷|傷感|哀傷|憂傷|[沉沈]重|難過|催淚|深情|鋼琴|婚禮|愛情/], ["warm", /溫[馨暖]|幸福|懷舊|回憶|生日/], ["relaxed", /輕鬆|悠閒|放鬆|舒[服緩壓]|慵懶|[安平]靜|輕音樂|溫柔|[輕柔]柔|柔和|療癒|清新|lo-?fi|咖啡|慢歌/i],
];
/** 快慢、吵不吵：別句說了要哪種感覺就照那個（「換輕快的，不要太吵」）。 */
const TEMPOS: typeof MOODS = [["energetic", /快一?[點些]|[很更較]快|節奏.{0,3}[快強重]/], ["relaxed", /慢一?[點些]|[很更較]慢|不(?:要.{0,3})?吵/]];
const REFUSED_MOOD = refused(MOODS), TOO_MOOD = new RegExp(`(?:太|有夠|過於|[這那]麼)(?:${MOODS.map(([, { source }]) => source).join("|")})的?`, "gi");
/** 嫌現在的音樂太怎樣：換成相反的感覺。 */
const OPPOSITE: Readonly<Partial<Record<keyof typeof ORDER_MOODS, keyof typeof ORDER_MOODS>>> = {
  happy: "relaxed", energetic: "relaxed", epic: "relaxed", tense: "relaxed", dreamy: "happy", tender: "happy", warm: "happy", relaxed: "happy",
};
/** 內建的沒有：指定的歌、有人唱的，和自己的音樂檔。 */
const OWN_SONG = /[〈〉《》]|生日(?:快樂)?歌|[聖耶]誕|[新過]年|兒歌|童[謠歌]|[國校]歌|主題曲|片[頭尾]曲|進行曲|[中英日韓台粵]文?歌|歌詞|唱|流行|嘻哈|饒舌|爵士|中國風|那首.*歌|的那首$|我自己|自己的|我的|手機裡|上傳|匯入|檔案|相簿|spotify|apple|youtube|抖音/i;
/** 「加個適合的背景音樂」：說的都是「要有音樂」，沒有指定什麼。剩下別的字，就是指定了什麼（「鄧麗君」）。 */
const PLAIN_MUSIC = /(?:聽起來|聽了|感覺|因為|好像|像).*$|音樂|配樂|bgm|伴奏|歌曲?|曲子|純|背景(?:聲|音(?!樂))?|自動|隨[便機]|幫忙?|麻煩|可以|影片|畫面|內建|預設|免費|(?:沒有?|不會|無|免)?(?:版權|侵權)(?:問題)?的?|商用|好聽|適合|合適|正式|別的|其[他它]|另外|現在|目前|太|新的?|一[下些點個首條]|看看|怎麼|比較|不會|無聊|單調|從頭到尾|整支|[這那們首條個別不換改加放配選挑找來用上點些把將你妳我給請能要想有沒很更最好的了嗎吧啦喔啊呢耶掉成再也還都就先隨讓看是跟到去]/gi;
const WANTS_MUSIC = /換|改|選|挑|找|加|放|配|首|來|用|隨便|可以|要有|想要|有沒有/;
/** 嫌現在的音樂不好，沒說要換成怎樣。 */
const DULL_MUSIC = /不太?(?:喜歡|好聽|搭|適合|合)|難聽|很?醜|老[氣派土]|[很好有]點?[老怪](?![師婆公人])|俗氣?|無聊|單調|普通|平淡|廉價|很?[膩爛遜]|沒有?(?:感覺|特色|味道|氣氛)/;
/** 「這樣看起來有點單調你幫我配一個適合的」：前面是原因，要的是「幫我」後面那一截。 */
const REQUEST = /^.+(?:幫(?:我|忙)|麻煩|請|不如|乾脆)(.+)$/;
/** 「現場本來就有樂團」「現場有人唱歌」：在說明為什麼不用配樂。 */
const LIVE_MUSIC = /(?:現場|本來|原本|已經|裡面).{0,6}有(?!.*(?:[換改選挑找配幫要想吵]|聲)).{0,6}(?:音樂|歌|樂[團隊])/;
/** 「這首歌是我女兒唱的」是在說明；「這首太慢了…我這個是賣衣服的」不是。 */
const TELLING = /^(?:因為|其實|啊)?[這那](?:[首條]歌?|個?(?:背景)?音樂|個?配樂|個?歌)(?:就|其實|本來|原本|也|都)*是(?!.*[不太怪要想換]).+$|哪有|哪裡有|誰會|(?:為什麼|為何|幹[嘛麼]|何必)(?:一定|還)*要?[換改拿刪關]/;
/** 沒有人唱的不要：內建的都沒有人唱。 */
const WANTS_VOCALS = /(?:怎麼|為什麼|為何).{0,3}沒有?(?:人唱|歌詞)|(?:^|[^不])(?:要|換成?|放|來|找)有(?:人唱|歌詞)/;
/** 說的是音樂的哪一截：整首都改會改到別的地方。「前面那首」說的是哪一首。 */
const SONG_PART = /開頭|一開始|片[頭尾]|結尾|[前後中][面段](?!那[首個])|中間/;

/** 拍壞的說法。 */
export const BAD = "糊|沒對[到準]?焦|失焦|晃|亂甩|手震|抖(?!音)|暗|黑[掉到]|[黑全太]黑|烏漆|不好[看的]|不能看|難看|爛|沒用";
/** 只說了哪一種，就只剪那一種：「晃的剪掉，太暗的調亮」不能把暗的也剪了。 */
const BAD_KINDS: Names<keyof typeof BAD_SHOTS> = [["blurry", /糊|焦/], ["shaky", /晃|亂甩|手震|抖(?!音)/], ["dark", /暗|黑/]];
/** 畫面跟著人的程式也認得貓、狗。 */
export const PERSON = "小朋友|小孩|孩子|寶寶|寶貝|主角|女兒|兒子|媽|爸|阿公|阿嬤|老婆|老公|朋友|臉|人|貓|狗|寵物|毛小孩";
/** 沒說幾秒時，剪成大家常用的長度。 */
const USUAL_SECONDS = [180, 90, 60, 30, 15];
const shorterThan = (seconds: number, share: number) => USUAL_SECONDS.find((usual) => usual <= seconds * share) ?? Math.max(ORDER_SECONDS.min, Math.round(seconds * share));

const spell = (names: Readonly<Record<string, string>>) => Object.values(names).join("、");
/** 0:10、1:30.5：整數秒不用寫小數。 */
export const clock = (seconds: number) => formatClock(seconds).replace(/\.0$/, "");

/** 聽得懂、但不是在這裡做的：說去哪裡。 */
const ELSEWHERE: Names<string> = [
  ["回到上一步：按最上面的「復原」，可以一直按到最開始的樣子。", /(?:恢復|還原)(?:成|到|回)?(?:原[狀樣本來]|最[早初原])|^(?:復原|還原|恢復原|上一步|取消剛[才剛]|不要剛[才剛])|回到?(?:上|前)一[步版次個]|剛[才剛]那個(?:不算|不要|取消)|(?:剛[才剛]|[上前]一|前面|之前|原[來本])的?那?[個版次首].*比較好|換回|(?:音樂|配樂).*(?:還原|恢復|[之以]前一樣)|(?:為什麼|幹[嘛麼]|怎麼(?=.*了$))(?:[你會又]|突然)*把.+[刪剪拿關換改]/],
  ["先看哪些拍壞了再決定剪不剪：到「自動」的「找出拍壞的畫面」。", /(?:檢查|看看?|找).{0,8}(?:拍壞|拍不好|模糊|晃|重複)(?!.*[剪刪拿去])/],
  ["黑畫面、太小聲、字幕被按鈕擋住、同一張照片停太久：到「匯出」的「輸出前先檢查」，找得到、按一下就修好。", /^(?!.*(?:轉場|過場|淡[入出])).*(?:檢查(?!.{0,8}(?:拍壞|拍不好|模糊|晃|重複|錯字))|有沒有(?:什麼|哪裡|哪邊|其他)?(?:的?問題|怪怪的)|[有的]黑畫面|黑畫面.{0,6}(?:[去拿刪剪修補]掉?|不要|不見)|(?:字幕?|標題|字卡).{0,8}(?:按鈕|app).{0,4}[擋遮蓋])/i],
  ["修改會自動存在這支手機上。要變成影片檔，到「匯出」輸出。", /存起來|儲存|存檔/],
  ["剪好之後，到「匯出」輸出影片、存到相簿，再從相簿傳出去。", /輸出|匯出|相簿|下載|分享|上傳(?:[到至]|.{0,2}(?:youtube|yt|fb|臉書|雲端|粉專))(?!.*(?:尺寸|比例|[直橫]))|存到|[傳寄發]給|(?:傳|發|貼|po)(?:到|去|上)?我(?:的|們)?|(?:傳|發|丟|貼|po)[到去上]{1,2}.{0,3}(?:脆|threads|line|臉書|fb|ig|粉專|群組)/i],
  ["把畫面裡的人、東西整個修掉：這裡做不到。遮起來可以：說「路人的臉打馬賽克」，別的東西到「整支」的「馬賽克」框起來；或把那一段放大、移開。", /(?:^|[^a-z])p掉|^(?!.*[段秒聲音字]).*[修弄]掉|[弄變]不見|(?:去掉|移除).{0,4}(?:路人|垃圾|東西)/i],
  ["寫標題、簡介、Hashtag：到「匯出」的「發文的標題、簡介」。", /[想取](?:(?![加放寫打用改要在上]).){0,8}標題|標題(?:[你妳]|請|可以|[能可]不[能可]以?|麻煩|順便)*(?:幫我|幫忙|替我)?[想取]|簡介|文案|hashtag|標籤/i],
  ["改字幕的字、出現的時間：到「字幕」的「逐句」點那一句。", /錯別?字|字.{0,2}[打寫]錯|字幕.*(?:打錯|寫錯|半拍|對不[上到準]|不同步|太早|太晚|延遲|提早)/],
  ["翻譯字幕：到「字幕」的「翻譯」。", /翻譯|翻成|雙語|中英|[英日韓泰越法德西外][文語]?字幕|[改換變弄][成做]?.{0,3}(?:英|日|韓|泰|越|印尼|法|德|西班牙|外)[文語]/],
  ["有人講話時，輸出的影片會自動把背景音樂調小聲。", /[講說]話.*(?:時|的地方|就).*音樂|音樂.*[講說]話.*(?:時|的地方|就)/],
  ["只關掉其中幾句的聲音：先把那一小段前後「在播放頭分割」，再點那一小段關掉聲音。", /(?:髒話|粗話|罵人|名字|電話|[這那]句).{0,8}(?:[消靜]音|[消弄蓋]掉|嗶)|嗶掉/],
  ["讓字躲在人後面：到「疊加」的「標題字卡」選「大字躲在人後面」；已經加好的字卡，點它、到「位置」勾「躲在人後面」。", /(?:標題|文?字|字卡).{0,8}(?:躲|藏|放|擺|排|移)[在到]?(?:人|主角|我)(?:物|像)?的?(?:後面|背後|後方|後頭)/],
  ["倒數的數字：到「疊加」的「標題字卡」，一個數字放一張。", /倒數(?!第|[一二兩三四五六七八九十\d]+[段個支張秒分])/],
  ["一次剪一版：剪完說「換一版」，會再挑一次畫面；喜歡的先到「整支」的「版本」存起來，才好比較。", /[兩二三四五六七八九幾\d]個?(?:不同|不一樣)?的?(?:版本|剪法)|各(?:給|做|剪|來)(?:我)?[一1]/],
  ["開頭、結尾的淡入淡出：到「匯出」選「從黑畫面淡入、淡出到黑」；背景音樂的頭尾本來就會自動淡入淡出。", /^(?!.*(?:轉場|過場|每|之間|段)).*(?:開頭|一開始|片頭|結尾|片尾|最後|音樂|聲音).*(?:淡[入出]|漸[強弱]|黑畫面|[慢漸][慢漸](?:變?(?:小聲|安靜)|[出進]來))/],
  ["淡入淡出有兩種。每個換畫面的地方：說「加淡出淡入轉場」；只在開頭、結尾：到「匯出」選「從黑畫面淡入、淡出到黑」。", /^(?:加|用|要|來)?[上入一個點]*淡[入出]淡?[入出]?(?:的?效果)?$/],
  ["照片停多久：點那張照片，到「剪接」調長短。", /照片.*(?:停|顯示).*[久秒]/],
  ["加影片、照片：到「加入」，可以加在最後面或播放頭那裡；加好之後到「順序」搬動。", /(?:加|插入?|放)[進上入]?(?:[一二兩三幾\d]*[張支個段])?(?:新的|別的)?(?:照片|相片|影片)|(?:照片|相片)[放插加][到在進]|接起來|合併/],
  ["日期、地點、價格這類文字：到「疊加」的「標題字卡、價格、聯絡資訊、文字浮水印」。", /加[上個入]?(?:日期|地點|時間|地址|電話|價格|店名|聯絡)/],
  ["加字幕：到「字幕」的「自動字幕」，手機會把講的話打成字。", /^上?(?:中文)?字幕$|^(?:要|也要|記得)?(?:有|上|加)字幕?$|(?:加|產生|生成|做|打|配|弄)[上入個出]*(?:中文)?字幕$|(?:講|說|語|部分|地方).*[加上打配]{1,2}(?:中文)?字幕|自動(?:上|加|產生)?字幕|字幕.{0,4}自動(?!.*變)|(?:話|聲音).{0,3}(?:變|打|轉)[成出](?:字幕|文字|字)/],
  ["去掉雜音：到「匯出」，「聲音處理」選「拉平音量＋人聲降噪」。", /降噪|[雜噪]音|底噪|[去拿消關剪弄]掉.{0,3}(?:[風車]聲|[冷電][氣流扇]聲?|喇叭聲)|(?:[風車]聲|[冷電][氣流扇]聲?|喇叭聲).{0,4}(?:[去拿消關剪弄]掉|不要|[很好太]大|[很好太]吵)/],
  ["聲音錄下來就混在一起了，沒辦法只留其中一種。整個關掉：說「影片的聲音關掉」；去掉人講話以外的雜音：到「匯出」的「聲音處理」選「人聲降噪」；要別的聲音，到「聲音」的「音效」另外加。", /^其[他它]的?聲音.*(?:不要|[關拿去消]掉)|(?:只(?:要|想)?留[著下]?|留[著下]?(?=.+就[好行夠可]))(?:.{1,6}[叫聲鳴](?!音)|(?!.*(?:原本|原來|現場|影片)).{1,8}的聲音)/],
  ["聲音忽大忽小：到「匯出」，「聲音處理」選「拉平音量」。", /忽大忽小|大小不一|音量.*(?:一致|一樣|平均)|拉平/],
  ["歪了、要轉正：點那一段，到「畫面」轉角度。", /^(?!.*(?:轉場|過場|換場|之間|[人臉])).*(?:歪|轉正|翻轉|旋轉|上下顛倒|橫過來|轉[\d一二兩三四五六七八九十百]+度)/],
  ["旁白稿、提詞機：到「聲音」的「錄旁白、提詞機」，自己打稿子或請 AI 寫；錄的時候稿子會跟著你唸的速度往上捲。", /提詞|(?:旁白|配音|講)稿|稿子|[寫打唸念讀看照背].{0,2}稿/],
  ["旁白：到「聲音」的「錄旁白、提詞機」錄；點時間軸上的旁白可以調大小聲、刪除。", /旁白|配音(?!樂)/],
  ["音效：到「聲音」的「音效」加；點時間軸上的音效可以調大小聲、刪除。", /音效|笑聲|掌聲|歡呼聲/],
  ["換畫面對準音樂的拍子：到「聲音」的「卡點」。", /卡點|對[著準到]?拍|跟[著上](?:音樂|節奏|拍子)|節奏(?!感).*音樂|音樂.{0,6}(?:跟得?上|配合|對[上準]).{0,4}(?:畫面|影片)|(?:音樂|節奏|拍子).{0,6}(?:畫面|影片).{0,4}(?:對不|沒對|跟不)/],
  ["去背、換背景：點那一段影片，到「去背」。", /去背|綠幕|換掉?背景(?!音)|背景(?!音).{0,2}[換改變]/],
  ["黑邊換成模糊的背景、黑色或別的顏色：到「整支」的「畫面比例」選「空的地方放什麼」。", /黑邊|模糊背景|背景(?!音).{0,2}模糊/],
  ["填滿畫面、完整顯示：點那一段，到「畫面」選。", /填滿|滿版|完整顯示/],
  ["貼圖、Logo 浮水印、子母畫面：到「疊加」。", /貼[圖紙]|愛心|表情符號|emoji|浮水印|logo|子母畫面|畫中畫|加.{0,4}(?:墨鏡|眼鏡|帽子|鬍子|皇冠|耳朵|箭頭|對話框)|[畫圈加].{0,3}(?:圈圈|圈起來|箭頭|紅框)/i],
  ["選封面：到「整支」的「封面照片」。", /封面|縮圖/],
  ["倒轉、定格：點那一段，到「速度」。", /倒[轉帶著播放]|倒過來|反轉|反過來播|定格|停[住格]|凍結/],
  ["剪掉語助詞、講錯重講的句子：用下面的「AI 剪輯導演」，選「本機整理」就不用上網。", /語助詞|^(?!.*(?:前面|開頭|一開始|最後|後面|結尾|中間|第.{1,3}段)).*廢話|嗯.*[剪刪去拿]|[剪刪去拿].*嗯|口頭禪|贅[詞字]|[講說]錯|重講/],
  ["每一段多長：點那一段，到「剪接」剪短。用「一鍵剪成短影音」的話，多久換一個畫面由剪輯風格決定。", /每[一1]?(?:段|個|張|格).*(?:秒|[縮剪]短|[長短]一)|秒.{0,3}[換切]一?[個次張]/],
  ["分割：把播放頭移到要切的地方，點那一段，按「在播放頭分割」。", /分割|切開|切成|[剪分]成.{1,3}段/],
  ["要哪一種特效？可以說「加上轉場」「用復古濾鏡」「照片慢慢推近」。", /^(?:加|用|放|來)?[一些點個上入]*特效|^(?!.*(?:轉場|濾鏡|[之中]間|換)).*(?:加|用|放|來|[^不]要).{0,8}特效/],
];
/** 遮起來。「人拍模糊的刪掉」「臉糊掉了」說的是拍壞了，不是要遮。 */
const HIDE = /馬賽克|打碼|碼(?:一下|掉|起來)|遮(?:一下|起來|住|掉|$)|遮(?!到).{0,3}臉|不[要用必]再?遮(?!到)|(?:臉|人|牌).{0,4}(?:模糊[掉化處]|[打弄]模?糊|塗[黑滿掉])|[把將].{0,6}(?:臉|人|牌)模糊$|(?:模糊[掉化處]?|塗[黑滿])(?!.{0,2}的).{0,3}(?:臉|人)|蓋住.{0,4}(?:路人|臉|東西)/;
/** 說的是人的聲音。「可愛的音樂」「電話聲好吵」不是要變聲：一定要說到人的聲音，還要說「變成」「像」這種話。 */
const VOICE = "(?:聲音?|嗓[音子]|音調|[講說]話|口氣|人聲|旁白|配音)";
const VOICE_KINDS: Names<Exclude<keyof typeof VOICE_CHANGES, "none">> = [
  ["robot", /機器人|機械[音聲]?|電子音/], ["phone", /電話|話筒|對講機|收音機/], ["cute", /可愛|娃娃音|卡通|花栗鼠|童音|尖|細/], ["deep", /低沉|低音|渾厚|磁性|粗/],
];
const VOICE_LIKE = `(?:${VOICE_KINDS.map(([, { source }]) => source).join("|")})`;
const TURN = "[變改換弄調轉用像套加配]", LIKE = "(?:[成得為做作像是很更]|比較|一?[個點種]|[那這]種|在|從|講|說)*";
/** 「聲音變低沉」「旁白用機器人的」「聲音低沉一點」；「我的聲音很低沉」只是在說它現在怎樣。 */
const TO_VOICE = new RegExp(`${VOICE}(?:.{0,4}(?:${TURN}|聽起來|處理成)${LIKE}|要?${LIKE.replace("很", "")}(?=${VOICE_LIKE}(?:一?[點些]|$)))${VOICE_LIKE}(?!.*[剪刪留])`);
/** 「變成機器人的聲音」「像講電話那樣的聲音」；只說「機器人的聲音」也是，電話不是（可能是錄到鈴聲）。 */
const OF_VOICE = new RegExp(`(?:${TURN}|想?要)${LIKE}${VOICE_LIKE}(?:一?[點些]|的|那[種樣]|一樣|般)*(?:[講說]話)?的?${VOICE}|^(?!.*(?:電話|話筒))${VOICE_LIKE}(?:一?點|的|那種)*${VOICE}$|^(?:機器人|娃娃音|童音|花栗鼠|[機電][械子]音)$`);
/** 「音調高一點」說的是聲音的高低；「聲音高一點」「聲音調高」是要大聲。 */
const PITCH = /(?:(?:^|[^聲])音調|嗓[音子]).{0,5}?([高低])/;
const VOICE_CHANGE = /變聲|變音(?!樂|效)/;
/** 「不要讓人認出我的聲音」「聲音打碼」「聲音變好笑一點」：要變，沒說變成哪一種（或沒有那一種）。 */
const SOME_VOICE = new RegExp(`(?:認不?得?出|聽不?得?出).{0,8}(?:聲|是我|是誰|本人)|聲音?(?!.*臉).{0,8}(?:認不?得?出|聽不出|打碼|馬賽克|遮|[改變換]掉)|${VOICE}.{0,4}${TURN}${LIKE}(?:好笑|搞笑|有趣|滑稽|特別|奇怪|怪|不一樣|不同|酷|恐怖|可怕|惡魔|魔音|怪獸|鬼|外星人|別的|另|$)|[換變]${LIKE}(?:別的|另外?一?種|不同的?)?${VOICE}$|(?:好笑|搞笑|滑稽|奇怪|恐怖|惡魔|怪獸|外星人)的?${VOICE}$`);
/** 變回來。「恢復原本的聲音」也可能是關掉過：變聲、音量都沒動過的話，orderRun.ts 會說。 */
const VOICE_BACK = new RegExp(`${VOICE}.{0,6}(?:[變改換調]回|還原|恢復|復原)|(?:[變改換調]回|還原|恢復).{0,6}${VOICE}`);
/** 換成別人的聲音做不到。 */
const SOMEONE_ELSE = "(?:[男女]|小孩|小朋友|老人|阿[公嬤伯姨]|別人|明星|名人|主播)";
const SOMEONES_VOICE = new RegExp(`(?:${TURN}|想?要)成?.{0,4}${SOMEONE_ELSE}[生人的]*${VOICE}|${VOICE}.{0,4}${TURN}成?${SOMEONE_ELSE}`);
const WHICH_VOICE = "變聲有四種：低沉、可愛、電話、機器人。說「聲音變低沉」「第 2 段聲音變機器人」就可以；要先聽聽看，到「聲音」的「變聲」選。";
const NOT_SOMEONE = "沒辦法變成別人的聲音，只能變得不一樣：要低一點說「聲音變低沉」，要高一點說「聲音變可愛」。";
const VOICE_SPAN = "只變其中幾秒：把播放頭移過去，先「在播放頭分割」，再點那一段，「剪接」最下面有「變聲」。";

/** 不要遮了。聽錯的話臉會露出來：說的一定要是馬賽克，同一句裡剛好有「刪掉」「不要」不算（「不要聲音遮臉」「臉遮起來不要露出來」）。 */
const UNCOVER = "(?:馬賽克|打碼|遮臉|遮的).{0,4}(?:[拿去關刪移]掉|取消|移除|解除|不[想需]?[要用必][了啦吧]*$)|(?:不[想需]?[要用必]|沒有?要|(?:^|[^特分區個])別|取消|[拿去關刪]掉|移除|解除)(?:[再有加打給幫把的那這些上都]|全部|所有|任何|人?臉)*(?:馬賽克|打碼|遮(?![到住]))";
const UNCOVERS = new RegExp(UNCOVER);
/** 「字幕遮住臉了」說的是字幕擋到別的東西；「不要把臉遮住」也不是要遮。 */
const TEXT_COVERS = /(?:字幕?|標題|字卡|貼圖|按鈕).{0,8}[擋遮蓋][到住]|不[要會能可].{0,5}[擋遮蓋][到住]/;
/** 手機自己只找得到臉，這些要使用者框起來。 */
const NOT_A_FACE = /牌|地址|住址|電話|號碼|身分證|帳號|價[格錢]|logo|商標|螢幕|字|東西|背景/i;
const OTHERS_ARE = "路人|旁[邊人]|[別其][他它]?的?人|其[他它]|(?:後面|背景|陌生|閒雜|不認識|多餘|入鏡|不[想需]?要的).{0,2}[人臉]|以外|之外";
const OTHER_PEOPLE = new RegExp(`除了|${OTHERS_ARE}`);
/** 「路人的馬賽克拿掉」「路人不用遮」：不能聽成要遮路人。 */
const OTHERS_SHOWN = new RegExp(`(?:${OTHERS_ARE}).{0,3}(?:${UNCOVER})`);
/** 指定是誰：手機認不出來。「除了我女兒以外」不算，留最大的那張臉就好。 */
const SOMEONE = new RegExp(`我(?!們|想|要)|[他她你](?!們)|客人|學生|老師|男生|女生|(?:${PERSON.replace("|臉|人", "")})`);
const MOSAIC = "遮車牌、門牌、地址這些：到「整支」的「馬賽克」按「遮別的東西」，把它框起來，就會跟著它走。";
const WHOSE_FACE = "只遮其中幾張臉：手機認不出誰是誰。到「整支」的「馬賽克」按「把臉找出來，都遮起來」，不用遮的點一下。";
const MOSAIC_LOOK = "馬賽克要多大、換一種遮法：到「整支」的「馬賽克」調「遮多大」「臉怎麼遮」。";
const HIDE_WHAT = "要遮什麼？可以說「把臉遮起來」「路人的臉打馬賽克」；車牌、門牌這些，到「整支」的「馬賽克」框起來。";
/** 兩個畫面排在一起。「對比強一點」說的是顏色；「大家排在一起拍照」是在說內容。 */
const SIDE = /並[排列]|併排|兩兩|拼貼|拼[在成到](?:一起|同?一[張個])|分割畫面|(?:前後|左右|(?:之前|以前).{0,3}(?:之後|後來|現在))的?.{0,2}(?:對[比照]|比較)/;
const COMPARE = "之前、之後對比：點「之前」的那一段，到「並排」從手機選「之後」的照片或影片，再把「標上文字」換成「之前、之後」。";
const SIDE_APART = "並排的要拆開：點那一段，到「並排」按「拆開，變回一段一段」。";
const SIDE_NEXT = "只有緊接著的兩段可以並排：先說「第 5 段移到第 3 個」，再說「第 2 段和第 3 段並排」。";
const NO_SOUND = "要關掉聲音，說「影片的聲音關掉」；是聽不到聲音的話，先看 iPhone 有沒有開靜音。";
const OTHER_TITLE = "改標題：點畫面上的標題，就能改字、大小、顏色、位置，或刪掉。";
const OTHER_CAPTION = "字幕的字型、粗體、底色、外框：到「字幕」的「樣式」。";
const KEY = "(?:重點|關鍵|重要)";
/** 字幕裡的重點字：「重點字」「關鍵字」「重要的那幾個字」。 */
export const KEY_WORD = new RegExp(`${KEY}的?(?:那?[幾些]個?)?(?:文?字|詞)`);
const AMOUNT = "(?:價[錢格]|金額|數字)";
/** 沒說到「字」，但說要標出來、強調。「剪重點」「把重點畫面放大」說的是畫面；「重點是字幕要大」也不是；「標上價錢」是要加字。 */
const STAND_OUT = "(?:強調|明顯|顯眼|[凸突][顯出]|跳出)";
const KEY_SHOWN = new RegExp(`${KEY}(?![是在就]).{0,6}(?:標(?![題籤準])|${STAND_OUT})|${AMOUNT}.{0,4}${STAND_OUT}|(?:標[示註記]?|強調|[凸突]顯)出?來?.{0,3}${KEY}|(?:強調|[凸突]顯)(?:一下|出來)?.{0,3}${AMOUNT}|字幕.{0,4}[有加]${KEY}$`);
const DRESSED = `(?:放大|[變改弄]大|大一?[點些號]|大大的|變色|顏色|${INK}色)`;
/** 「字幕裡重要的地方放大」「價錢用紅色」。 */
const KEY_DRESSED = new RegExp(`(?:字幕.{0,6}${KEY}|${KEY}(?![是在就]).{1,6}字幕?|${AMOUNT})(?![是在就]).{0,6}${DRESSED}|^[把將]?(?:每一?個|所有的?|全部的?)?${KEY}(?:都|要|再|用|[變改弄標換]成?|(?:不同|不一樣|別|其[他它]|另[一外]種)的?)*${DRESSED}`);
/** 指定是哪幾個字：「把「免費」放大」「把免費兩個字變紅色」。 */
const THOSE_WORDS = new RegExp(`^(?:[把將讓]|字幕裡?的?)*[\ue000-\uf8ff].{0,8}${DRESSED}|[兩二三四五六幾\d]個字(?:都|要|全部)*(?:用|變成?|改成?)?${DRESSED}`);
const WHICH_WORDS = "要放大哪幾個字可以自己選：到「字幕」的「逐句」點那一句，再點那個詞；再點一下就拿掉。";
const WHICH_KEY_COLOR = `重點字要什麼顏色？有${spell(ORDER_COLORS)}。說「重點字變紅色」就可以。`;
const KEY_LOOKS = "重點字可以改大小和顏色：到「字幕」的「樣式」調。字型、外框和旁邊的字一樣，也不能畫線、加動畫；要全部拿掉，說「重點字拿掉」。";
const NOT_ONLY_AMOUNTS = "除了價錢、數字，「免費」「一定要」、地名這類的字也會一起放大；不要的，到「字幕」的「逐句」點一下就拿掉。";
const OTHER_MUSIC = `要放指定的歌、自己的音樂：到「聲音」的「背景音樂」按「＋ 選音樂檔」。內建的都沒有人唱，有${spell(ORDER_MOODS)}：說「音樂換成輕快的」就可以。`;
export const MUSIC_SPAN = "音樂是從開頭一路放到最後，大小聲也是整首一起。要從中間開始、中途換一首：把播放頭移過去，到「聲音」的「背景音樂」加，從「播放頭」開始；要提早停：點時間軸上綠色的那一條，取消「比影片短就從頭再放」，再剪短。";
const MUSIC_STOPS = "音樂放到一半就沒了：點時間軸上綠色的那一條，勾「比影片短就從頭再放，一路接到片尾」。";
const MUSIC_RIGHTS = "內建的配樂是公眾領域（CC0），可以商用、不用寫出處；上傳的平台偶爾會認錯，被標記時可以申訴。自己選的歌要自己確認能不能用。";
/** 字幕講到哪個字就變色。 */
const WORD_BY_WORD = /逐字|變色的(?:功能|效果|那)|一個字?一個|跳顏?色|跟[著上].{0,3}[唸念講說唱]|[唸念講說唱]到.*(?:變|亮)|卡拉ok|ktv/i;
/** 只提到字幕、音樂，沒說要怎樣。接在前一句的主題後面才變成這樣的不算聽懂：「字幕放大，幫我訂便當」。 */
const VAGUE = {
  caption: "字幕要怎麼改？可以說「放大一點」「往上移」「改黃色」「刪掉」；字型、粗體到「字幕」的「樣式」。",
  music: "音樂要怎麼改？可以說「大聲一點」「小聲一點」「拿掉」「換一首」，或說想要的感覺，例如「換成輕快的」。",
} as const;
const CONTENT = "手機看不懂畫面裡在演什麼、是誰，只能挑清楚、有動作、有聲音的；一定要留的畫面請自己剪。";
/** 「爺爺講話的地方不准剪掉」「你把我女兒剪掉了」：要重新挑畫面時才要提醒。 */
const KEEP_SHOT = "一定要留的畫面：手機看不出是誰、在做什麼，挑的時候可能會剪掉。剪完先看一次，不對就按「復原」，自己分割、刪掉不要的。";
const ASKS_TO_KEEP = /^(?!.*(?:第|字幕|音樂|聲音|不[要用]留)).*(?:(?:地方|畫面|部分|片段|鏡頭|時候|那段).{0,4}(?:不[要准能可].{0,2}[剪刪]|別[剪刪]|[要得]留)|(?:不[要准能可]|別).{0,3}[剪刪](?:到|掉)?.{1,10}(?:地方|畫面|部分|片段|鏡頭)$|(?:你|怎麼)[^幫]{0,3}把.+[剪刪]掉了)/;
/** 「前面跑圖的都不要」：要剪的是某個內容。 */
const UNSEEN = "手機看不懂畫面裡在演什麼，找不到你說的那些：說「10 秒到 20 秒剪掉」「第 3 段刪掉」就可以。";
const WHICH_TITLE = "標題要寫什麼？例如：開頭加標題「澎湖三天兩夜」。";
const WHICH_ENDING = "最後要寫什麼字？例如：最後加上「謝謝觀看」。";
const WHICH_FILTER = `要哪一種濾鏡？有${spell(ORDER_FILTERS)}。`;
const WHICH_STYLE = `要哪一種風格？有${spell(ORDER_STYLES)}。`;
const WHICH_FORMAT = `要哪一種比例？有${spell(ORDER_FORMATS)}。`;
const WHICH_TRANSITION = `要哪一種轉場？有${spell(ORDER_TRANSITIONS)}。`;
const WHICH_CLIP = "「這段」是哪一段？說「第 2 段」就好，或點那一段、用下面的工具改。";
const WHICH_COLOR = `字幕要什麼顏色？有${spell(ORDER_COLORS)}。`;
const WHICH_SPAN = "要剪掉幾秒？例如：前面 5 秒剪掉，或 1:20 到 1:45 剪掉。";
const REPEATED = "拍重複的：到「自動」的「找出拍壞的畫面」，會把看起來一樣的列出來，勾不要的再剪。";
const PALER = "顏色淡一點：點那一段影片，到「濾鏡」的「微調」拉「飽和度」。";
export const BLURRED = "拍糊的畫面沒辦法變清楚：可以說「把模糊的刪掉」。";
const CLOSER = "放大、移動畫面：點那一段，到「畫面」調；要慢慢放大，說「每一段慢慢推近」。";
const ONE_LENGTH = "一次剪一種長度：先說一種，剪好存起來，再說另一種。";
export const PART_OF_FILM = "只改其中幾秒：把播放頭移過去，先「在播放頭分割」，再點那一段改。";
const TOO_MANY = `一次最多刪 ${MAX_ORDERS} 段：說「只留 10 秒到 30 秒」比較快，或點不要的那幾段一段一段刪。`;
const TOO_MANY_OTHERS = `一次最多改 ${MAX_ORDERS} 段：先說整支要怎麼改，做完再說那一段要改回什麼樣子。`;

export interface Clause {
  /** 拿來比對的：空白去掉、全形數字轉半形，「」裡的字換成一個記號。 */
  text: string;
  /** 原本的字（標題要照使用者打的）。 */
  raw: string;
  quoted: string | null;
  film: FilmFacts;
}

/**
 * 從抱怨、形容猜的（「太慢了」「專業一點」）：同一句話有更明確的說法，就照那個。
 * yields：說了這種事也讓。「有點單調，每一段慢慢放大」要的只是後面那件（any），「對比強一點，現在灰灰的」也是。
 */
interface Guess {
  guess: readonly Order[];
  yields?: ReadonlyArray<Order["do"]> | "any";
  /** 同一句抱怨的第二個猜測：比哪一種切法好時不重複算。 */
  also?: true;
}
/** 聽懂的一件事：要做的動作、猜的、一句說明，或「節奏慢一點」（要不要連長度一起問，等整句聽完才知道）。 */
export type Found = Order | Guess | string | { pace: "slow" };

export const isGuess = (item: Found): item is Guess => typeof item !== "string" && "guess" in item;
export const isPace = (item: Found): item is { pace: "slow" } => typeof item !== "string" && "pace" in item;
export const isOrder = (item: Found): item is Order => typeof item !== "string" && "do" in item;
export const ordersOf = (item: Found): readonly Order[] => (isOrder(item) ? [item] : isGuess(item) ? item.guess : []);

/** 聽懂要做什麼、少了內容，和說了哪些事就算回答了。 */
const ASKS_BACK: ReadonlyMap<Found, ReadonlyArray<Order["do"]>> = new Map<Found, ReadonlyArray<Order["do"]>>([
  [VAGUE.caption, ["caption_size", "caption_place", "caption_color", "word_by_word", "key_words", "remove_captions"]], [VAGUE.music, ["music", "song"]], [WHICH_TITLE, ["title"]], [WHICH_ENDING, ["ending"]],
  [WHICH_FILTER, ["filter"]], [WHICH_STYLE, ["style"]], [WHICH_FORMAT, ["format"]], [WHICH_TRANSITION, ["transitions"]], [WHICH_COLOR, ["caption_color"]], [WHICH_KEY_COLOR, ["key_words"]], [WHICH_SPAN, ["cut"]],
]);
/** 「轉場不要太花」「不要直式的」「字幕不要白色」自己就說完了。 */
const COMPLETE: readonly Found[] = [WHICH_FORMAT, WHICH_TRANSITION, WHICH_COLOR, WHICH_KEY_COLOR];
/** 一句話切成兩半時，切錯的那一半常常長這樣。 */
export const asksBack = (item: Found) => ASKS_BACK.has(item) && !COMPLETE.includes(item);
/** 別句已經說了：「不要直的，要橫的」不用再問要哪一種比例。沒有要重新挑畫面，也不用提醒會剪到什麼。 */
export const isAnswered = (item: Found, orders: readonly Order[]) =>
  item === KEEP_SHOT ? !orders.some((order) => order.do === "shorten" || order.do === "again") : orders.some((order) => ASKS_BACK.get(item)?.includes(order.do));
/** 只提到字幕、音樂：回答的那一句說的可能是別件事。 */
export const isVague = (item: Found) => item === VAGUE.caption || item === VAGUE.music;
/** 「這段」不知道是哪一段。 */
export const asksWhichClip = (item: Found) => item === WHICH_CLIP;
/** 在說要放哪一首音樂：接著說的「開心一點」「慢一點的」還是音樂，不是影片。 */
export const aboutSong = (item: Found) => item === OTHER_MUSIC || ordersOf(item).some((order) => order.do === "song");

/** 規則用到的：這句話，加上先整理好的時間和第幾段。 */
interface Heard extends Clause {
  /** 時間換成 <秒數> 的句子。 */
  times: string;
  /** 說的是第幾段；沒有指定是空的。「除了第一段以外」是其他每一段。 */
  clips: number[];
}
/** 一條規則：聽懂了回傳那幾件事（不用做什麼的是空的）；不是在講這個是 null。 */
type Rule = (heard: Heard) => Found[] | null;

/** 說了哪幾段就一段一件事；沒說就是整支。 */
const eachClip = (clips: readonly number[], order: Extract<Order, { clip?: number }>): Order[] => (clips.length ? clips.map((clip) => ({ ...order, clip })) : [order]);

/** 挑畫面時不算內容的字：剩下的就是使用者指定要留什麼。 */
const PLAIN_PICK = /<[\d.]+>|內|左右|[找挑選留只要很超剪成的把著得幫我都]|出來?|下來?|保|有|最|十分|非常|比較|精彩|精華|重點|好看|清楚|能看|畫面|部分|片段|地方|鏡頭|影片|就好|一些|幾段|自動|短影音|短片|直式|橫式/g;

/** 「加快」「加大」「加強」不是在加東西。 */
const ADD = "加(?![快速大長強粗亮濃深])";
/** 「片頭：歡迎光臨」「片尾 謝謝大家來玩」：後面直接就是要寫的字。 */
const LABELLED = /^\s*(?:片頭|開頭|標題|片尾|結尾|結語)(?:文?字)?(\s*[:：]\s*|\s+)(.{2,})$/;
/** 標題、片尾要寫的字：「」裡的，或「標題／字／加上」後面的。 */
function wordsIn({ raw, quoted }: Clause): string {
  if (quoted) return quoted;
  const said = raw.trim().replace(/[啊喔哦啦吧嗎呢耶]+$/, "").replace(/放在?(?:最?前面|開頭|中間|上面|下面|最後)$/, "")
    .replace(/(?:這?[一二兩三四五六七八九十幾\d]+個大?字|的?字樣|的(?:大?字|標題)|就好|就可以了|好了)$/, "");
  const label = said.match(LABELLED)?.[2];
  if (label && !/^(?:加|放|寫|打|[改換用]|要|是|就|顯示)/.test(label)) return label;
  const after = said.match(/(?:標題|文字|字卡|大字|字幕|字)(?:上面?)?[\s:：]*(?:就|要|請|先|可以|幫我|給我|麻煩)*(?:是|寫著|寫上|寫|為|叫做|叫|用|打上|打|改成|換成|改為)?[\s:：]*(.+)$/)
    ?? said.match(new RegExp(`(?:加上|加入|加個|${ADD}|放上|放個|放|寫上|寫著|寫|打上|打|顯示|出現)(?:一[個行張句]|個)?[\\s:：]*(.+)$`))
    ?? said.match(/(?:最後|結尾|片尾|開頭|片頭|前面|一開始)想?要?有(.+)$/);
  const words = (after?.[1] ?? "").trim();
  return /^(?:個|一個|一行|上)?(?:片[頭尾]|開頭|結尾)?(?:標題|文字|字卡|字幕|字|大字)?$/.test(words) ? "" : words;
}

/** 「片頭放店名」：說了要放什麼，還沒說要寫哪幾個字。 */
const NOT_SAID_YET = /^(?:我們?|我家|公司|活動|影片)*的?(?:店名|名[字稱]|日期|時間|地[點址]|電話|價格|聯絡(?:方式|資訊))$/;

/** 說的是頭、尾那一截，不是整支。 */
const PART = /^(?:最?前面?|開頭|一開始|片頭|最?後面?|結尾|片尾|尾巴|中間)/;
/** 「後面剪掉十秒」「開頭太長，剪五秒」：先說在哪一頭，再說剪幾秒。 */
const ONE_END = /(?:(最?前面|最前|開頭|一開始|片頭)|最?後面|最後|結尾|片尾|尾巴).*[剪刪砍切去拿]掉?(?:大概|大約|約|個)*<([\d.]+)>/;
/** 「開頭那邊我在講廢話，剪掉 8 秒」：兩句要接起來聽。 */
export const cutsOneEnd = (text: string, seconds: number) => ONE_END.test(timed(text, seconds));
/** 只說了是哪一頭，還沒說要剪幾秒：下一句可能會補上。 */
export const isPart = (found: Found) => found === WHICH_SPAN;

/** 字幕要放哪裡；「在正中間會擋到臉」是在抱怨，不是要放中間。 */
function placeSaid(text: string): keyof typeof CAPTION_PLACES | null {
  const place = named(PLACES, text);
  return place && (place === "higher" || place === "lower" || (WANTS_PLACE.test(text) && !IN_THE_WAY.test(text))) ? place : null;
}

/** 音樂要放哪一種、換哪一首（大小聲、拿掉已經先看過了）。 */
function songIn({ text, times, quoted, film }: Heard): Found[] {
  const song = (mood?: keyof typeof ORDER_MOODS | null): Order => ({ do: "song", ...(mood ? { mood } : {}) });
  // 「這音樂好難聽，拿掉」：後面說了要拿掉就拿掉。
  const guess = (mood?: keyof typeof ORDER_MOODS | null): Found => ({ guess: [song(mood)], yields: ["music"] });
  const changing = /換|改|選|挑|找|加|放|配|(?:^|[^出進])來/.test(text);
  // 「報新聞哪有人在放音樂的」是在反問；「現場就有音樂了，不要再放別的」說的是別加。
  if (TELLING.test(text) || (!changing && /[很滿蠻真]好(?:聽|$|[啊喔啦])|不錯|很棒|(?:^|[^不])喜歡/.test(text)) || /不[要用必想][換改加放配選挑找](?:別的|其[他它]的?)/.test(text)) return [];
  if (/(?:^|[^不])會.{0,3}[侵版]權|[侵版]權.{0,4}[嗎問]/.test(text) && !changing) return [MUSIC_RIGHTS];
  if (/(?:一下|很快|中途|突然|播?到一半).{0,4}[沒停斷]|不[要會能].{0,2}[停斷]|不夠長|接到(?:最後|片尾|結尾)|只[有到放].{0,2}前面/.test(text) && film.music) return [MUSIC_STOPS];
  if (WANTS_VOCALS.test(text)) return [OTHER_MUSIC];
  // 「不要有人唱的」內建的都是；「放「晴天」」要自己有檔案。
  const said = text.replace(/(?:不要|沒有?|不)有?人?(?:聲|唱歌?|歌詞)的?/g, "");
  if (quoted || OWN_SONG.test(said)) return [OTHER_MUSIC];
  const kept = said.replace(REFUSED_MOOD, "").replace(TOO_MOOD, "");
  const mood = named(MOODS, kept);
  if (spansIn(times, film.seconds).length || /<[\d.]+>.{0,4}(?:開始|起|才|再|進)/.test(times) || /從.{0,8}(?:開始|起)|再開始|只(?:要|在|有|放).*(?:開頭|前面|最?後面?|結尾|中間)|(?:開頭|一開始|片[頭尾]|結尾|中間|[後中]段|後面).{0,3}(?:要|有|才|再|放|加|沒|配|換|用|來)|第.{1,3}段|往[前後]|移|剪短|太[長短]|放完|[早晚]一?點|中途|延後|提[早前]/.test(text)) return [...(mood || !film.music ? [song(mood)] : []), MUSIC_SPAN];
  if (mood) return [song(mood)];
  const tempo = named(TEMPOS, kept);
  if (tempo) return [{ guess: [song(tempo)] }];
  if (kept !== said) return [guess(OPPOSITE[named(MOODS, said)!])];
  if (very("快").test(said)) return [guess("relaxed")];
  if (very("慢").test(said) || /想睡|愛睏|催眠|沒精神/.test(said)) return [guess("energetic")];
  if (/哭|喪事|告別式/.test(said)) return [guess("happy")];
  // 「講話聲小一點，讓音樂出來」：前面已經說了怎麼做。
  if (!changing && /出來|明顯|突出/.test(said)) return [{ guess: [{ do: "music", change: "louder" }], yields: ["sound"] }];
  if (/不能沒有|(?:都|要)有|^有音樂$/.test(said) && !changing) return film.music ? [] : [song()];
  if (!changing && DULL_MUSIC.test(said)) return [guess()];
  const isPlain = (words: string) => words.replace(DULL_MUSIC, "").replace(PLAIN_MUSIC, "") === "";
  const plain = isPlain(said), [, asked = ""] = said.match(REQUEST) ?? [];
  if ((plain && (WANTS_MUSIC.test(said) || said !== text)) || (asked && isPlain(asked) && WANTS_MUSIC.test(asked))) return [song()];
  if (plain && !film.music && /沒|呢$/.test(said)) return [guess()];
  return [WANTS_MUSIC.test(said) ? OTHER_MUSIC : VAGUE.music];
}

const RULES: readonly Rule[] = [
  // 變聲要最先聽：「不要變聲」不是別碰它，「旁白變低沉」不是在問旁白怎麼錄。
  ({ text, times, clips, film }) => {
    if (MUSIC.test(text) || /音效|字幕|標題/.test(text) || (HIDE.test(text) && /臉/.test(text))) return null;
    const about = VOICE_CHANGE.test(text);
    const back = VOICE_BACK.test(text) || ((about || (OF_VOICE.test(text) && !/電話|話筒/.test(text))) && (REMOVE.test(text) || /不[要用想].{0,2}變/.test(text)));
    const wanted = about || TO_VOICE.test(text) || OF_VOICE.test(text);
    const [, pitch] = text.match(PITCH) ?? [];
    const kind = back ? "none" : wanted ? named(VOICE_KINDS, text) : pitch ? (pitch === "高" ? "cute" : "deep") : null;
    if (!kind) return SOMEONES_VOICE.test(text) ? [NOT_SOMEONE] : about || SOME_VOICE.test(text) ? [WHICH_VOICE] : null;
    return spansIn(times, film.seconds).length || (!clips.length && SONG_PART.test(text)) ? [VOICE_SPAN] : eachClip(clips, { do: "voice", voice: kind });
  },
  ({ text, times }) => (ASKS_TO_KEEP.test(text) && !secondsIn(times).length && !/[剪縮]成|[剪縮]短/.test(text) ? [KEEP_SHOT] : null),
  // 招呼、客氣話、「改三個地方：」「其他的不要動」：不用做什麼。
  ({ text }) => (/^(?:非常|真的)?(?:謝謝[你您]?們?|感謝[你您]?|感恩|拜託|辛苦了?|抱歉|歹勢|就這樣|好嗎|好不好|可以嗎|行嗎|謝啦|麻煩了?|thanks?|thx|ok|哈囉|嗨|hi|[你您大家]{1,2}好|好了?|了解|收到|知道了?|對啊?|沒[錯事]|(?:我)?按錯了?|蛤|天啊|哎[呀唷]|唉|哈+|q+|xd+|[了啊喔哦啦吧呢耶欸])+$/i.test(text)
    // 「快點快點，我要出門」催的是我們，不是要影片快一點；「我是做電競精華的」是在說自己。
    || /^(?:快點){2,}|^趕快|^我們?(?:家|這邊)?是?(?:做|賣|教|開|拍).{1,10}的$/.test(text)
    || new RegExp(`^(?:[改調]|修改|調整)?(?:以下|下面)?這?${NUMBER}[個件點樣](?:地方|事情?|東西)?$`).test(text)
    || /^(?:其[他它]|剩下|前面|後面|中間)的?(?:都|全部|就|先)*(?:留著?|保留|留下來?)$/.test(text) || /^(?:其[他它](?!的?聲音)|剩下?|別[的人]|旁邊|後面的|前後).*(?:不要|不用|不重要|不管|[剪刪拿丟]掉|接起來|連起來|彩色的?|(?:很好|不錯|沒問題|ok)了?[啊喔啦]?)$/i.test(text) || /^不是(?!.*[太很好])/.test(text)
    // 「直的橫的都可以」沒有要改；「因為我們里長在致詞」「這樣比較有回憶的感覺」是在說原因。
    || (/(?:都可以|都行|沒關係|沒差|無所謂)$/.test(text) && !REMOVE.test(text)) || /^(?:[這現目剛我]|很|超)[^不]{0,6}(?:[很蠻滿挺超]可以|很?滿意|[很蠻滿超](?:好|棒|讚|不錯|喜歡))了?(?:謝謝.*)?$/.test(text) || REASON.test(text)
    // 「我等一下要自己錄旁白」：還是說一下在哪裡錄。
    || (MYSELF.test(text) && !/旁白/.test(text)) || LIVE_MUSIC.test(text)
    || (HANDS_OFF.test(text) && !CROPPED.test(text) && !/原速|正常速度/.test(text)) || (DO_NOT_MOVE.test(text) && !/鏡頭|畫面|照片/.test(text))
    // 「不要太短」「不要太快也不要太慢」「不要太多」：說的是別做過頭。
    || /^不[要用]太多(?:特效|花樣|效果|東西)/.test(text) || /不[要能]太短|不[要能太].*快.*不[要能太].*慢|^不[要用]太(?:多|誇張|過頭?|超過|花俏?|明顯|離譜)了?$/.test(text) ? [] : null),
  // 有「」的是在講標題要寫什麼：「標題「怎麼分享」」不是在講分享；「不要加字幕」不是要加；「一分鐘到一分二十那邊講錯了剪掉」說了是哪裡就剪那裡。
  ({ text, times, quoted, film }) => {
    const hint = (quoted && !/[打寫]錯|錯別?字/.test(text)) || /不[要用必]加.*字幕/.test(text) || (REMOVE.test(text) && (spansIn(times, film.seconds).length || ONE_END.test(times))) ? null : named(ELSEWHERE, text);
    return hint ? [hint] : null;
  },

  // 要在「挑精彩的」和「字幕」前面：「自動挑重點字」不是重新剪片，「重點字拿掉」不是把字幕全部刪掉。
  ({ text, times, clips, film }) => {
    if (/標題|字卡|浮水印/.test(text)) return null;
    const dressed = KEY_SHOWN.test(text) || KEY_DRESSED.test(text);
    if (!KEY_WORD.test(text) && !dressed) return THOSE_WORDS.test(text) ? [WHICH_WORDS] : null;
    const liked = text.replace(REFUSED_INK, "");
    const [ink] = liked.match(TO_INK) ?? (/看不|醜|怪|不[清明]/.test(liked) ? null : liked.match(new RegExp(`${INK}(?=色|的|$)`))) ?? [];
    // 「重點字往上移」：和旁邊的字是同一行，要動就整句一起動。
    const place = placeSaid(text);
    if (place && !ink && !dressed && !new RegExp(DRESSED).test(text)) return null;
    if (clips.length || spansIn(times, film.seconds).length || /第.{1,3}句|[這那]一?句/.test(text)) return [WHICH_WORDS];
    if (/[粗斜]體|字型|[外邊]框|底[線色]|畫.{0,3}線|動畫|閃|抖|彈|不[要用](?:再|一直)*變色|怎麼|在哪|哪[裡邊]/.test(liked)) return [KEY_LOOKS];
    if (!ink && (liked !== text || new RegExp(`${INK}色`).test(liked))) return [WHICH_KEY_COLOR];
    if (REMOVE.test(liked) || /不[要用必想](?:再|把)*(?:標|挑|強調|放大|[這那]些)|[變改]回/.test(liked)) return [{ do: "key_words", on: false }];
    const size = /(?:太|有夠|有點|[這那]麼)大|小一?[點些號]|縮小|[變調改弄要]小/.test(liked) ? "smaller" : /(?:太|很|好|超|有夠|有點|[這那]麼)小|[更再很超]大|大一?[點些號]|不夠|[更再]明顯/.test(liked) ? "bigger" : null;
    return [
      { do: "key_words", on: true, ...(ink ? { color: named(COLORS, ink)! } : {}), ...(size ? { size } : {}) }, ...(place ? [{ do: "caption_place", place } as const] : []),
      ...(KEY_WORD.test(text) || !new RegExp(AMOUNT).test(text) ? [] : [NOT_ONLY_AMOUNTS]),
    ];
  },
  ({ text, clips }) => {
    if (!HIDE.test(text) || TEXT_COVERS.test(text)) return null;
    const look = /塗[黑滿掉]/.test(text) ? "solid" : /模糊|糊/.test(text) ? "blur" : null;
    const hide = (who: keyof typeof FACES_TO_HIDE): Found[] => [{ do: "hide_faces", who, ...(look && who !== "none" ? { look } : {}) }];
    if (/(?:馬賽克|遮的).{0,4}(?:[大小密粗細濃淡]一?[點些]|太[大小密粗細濃淡]|換)/.test(text)) return [MOSAIC_LOOK];
    // 「除了我女兒，其他人都遮起來」「主角不要遮，路人要」：要遮的是別人。
    if (OTHER_PEOPLE.test(text)) return OTHERS_SHOWN.test(text) ? [WHOSE_FACE] : hide("others");
    if (UNCOVERS.test(text)) return SOMEONE.test(text) || clips.length ? [WHOSE_FACE] : hide("none");
    if (SOMEONE.test(text) || clips.length) return [WHOSE_FACE];
    if (NOT_A_FACE.test(text)) return [MOSAIC];
    return /臉|人/.test(text) ? hide("all") : [HIDE_WHAT];
  },
  ({ text, clips }) => {
    if (!SIDE.test(text)) return null;
    if (/不[要用必想]|別(?!的)|拆開|分開/.test(text)) return [SIDE_APART];
    const [first, second] = [...clips].sort((a, b) => a - b);
    if (first === undefined) return [/對[比照]|比較/.test(text) ? COMPARE : { do: "side_by_side" }];
    const next = /(?:後面|下)的?那?一?[段個張]|隔壁/.test(text) || (clips.length === 2 && second === first + 1);
    return [next ? { do: "side_by_side", clip: first } : SIDE_NEXT];
  },

  (heard) => {
    const { text, quoted, film } = heard;
    // 「加標題「我的家」跟音樂」：「」裡的是標題，不是歌名。
    if (quoted && /標題|字卡|寫/.test(text)) return null;
    // 「不要蓋過講話的聲音」「講話都被蓋過去了」：太大聲的是音樂。
    if (/[蓋壓][過住].*(?:[講說]|聲)|(?:[講說]|聲).*被.*[蓋壓]/.test(text)) return [{ do: "music", change: "softer" }];
    // 「原本的聲音關掉，只要音樂」「留音樂就好」：還沒有音樂的話要先放一首，不然整支沒有聲音。
    if (/(?:只(?:要|留|剩)[著下]?|留[著下]?)(?:背景)?(?:音樂|配樂)/.test(text) && /只|就[好行夠可]/.test(text)) return [{ do: "sound", change: "mute" }, ...(film.music ? [] : [{ do: "song" } as const])];
    if (!MUSIC.test(text)) return null;
    // 「留下音樂」「音樂要留著喔」「音樂就好」：本來就在。
    if (/^[把將]?(?:背景)?(?:音樂|配樂)(?:[要都也先還是就]*(?:留|保留)|就(?:[好行夠]|可以)了?$)|^留[著下]?(?:背景)?(?:音樂|配樂)/.test(text)) return film.music ? [] : [{ do: "song" }];
    // 「換一首不要這麼吵的」要的是別首；「大器一點」不是大聲一點。
    const wish = volumeWish(text.replace(/換|一首/.test(text) ? /.{0,2}吵/g : /大[器氣]|小清新/g, ""));
    const change = wish ?? (unwanted(text, "(?:背景)?音樂|配樂|bgm|伴奏|歌|那?首") ? "remove" : null);
    if (!change) return songIn(heard);
    // 「後面我在講話就不要有音樂」「第二段音樂小聲一點」：整首一起改會改到別的地方。
    if (heard.clips.length || spansIn(heard.times, film.seconds).length || SONG_PART.test(text) || (change === "remove" && /最後/.test(text))) return [MUSIC_SPAN];
    // 「現場有樂團，不用配樂」：本來就沒有。
    if (change === "remove" && !film.music && !RID.test(text)) return [];
    // 「這音樂太吵了，換成輕音樂」：說了要換，就不是小聲一點。
    const complaining = wish && /吵|刺耳|搶戲|太|有夠|[這那]麼/.test(text) && !/[大小高低輕]一?[點些]|[調變轉關弄][大小高低]|不[要能可用]/.test(text);
    return complaining ? [{ guess: [{ do: "music", change }], yields: ["song"] }] : [{ do: "music", change }];
  },
  ({ text }) => {
    // 「轉場不要太花字幕放大」：放大的是字幕。
    const [said] = text.split("字幕");
    if (!JOINT.test(said!)) return null;
    // 「每段中間閃那一下，不要了」：說的是現在的不要，不是要閃白；「不要閃的，用溶解」要的是後面那個。
    const dropped = /(?:不要|不用|[拿關刪去]掉|取消|免了)了?[啦吧喔啊]*$/.test(said!);
    // 「接的地方不要那麼硬」「不要跳一下」是要接得順一點，不是不要轉場。
    const smooth = /不[要會](?:再|那麼|這麼|太|覺得|直接)*(?:硬|跳|突兀|突然|明顯|斷)/.test(said!);
    const transition = (dropped ? null : named(TRANSITIONS, said!.replace(REFUSED_TRANSITION, ""))) ?? (!smooth && (REMOVE.test(said!) || /直接/.test(said!)) ? "none" : null);
    if (transition || smooth || /加|放|用|(?:^|[^不])要|有.{0,3}(?:轉場|過場|效果)|來|弄|做|改|順|突然|硬|柔|自然/.test(text)) return [{ do: "transitions", transition: transition ?? "cut.dissolve" }];
    // 「轉場不要太花」「轉場換一種」：沒說要哪一種。只提到、沒說要怎樣的不猜。
    return /不要[太那這]|換|別的|不喜歡|不好看|一點|酷|炫|特別|華麗|^(?:轉場|過場)$/.test(said!) ? [WHICH_TRANSITION] : null;
  },

  // 時間範圍要在「剪成幾秒」前面：「前面 3 秒剪掉」不是剪成 3 秒。
  ({ times, film: { seconds: end } }) => {
    const [first] = secondsIn(times);
    if (first === undefined) return null;
    // 「只留前 30 秒，其他都不要」：不要的是其他的。
    const said = times.replace(/(?:其[他它]|剩下|別的).*$/, "");
    // 「頭尾各剪兩秒」。
    const both = /(?:頭.{0,2}尾|前後).*[各都].*[剪砍切]|[剪砍切].*(?:頭.{0,2}尾|前後).*[各都]/.test(said);
    const told = spansIn(times, end);
    const [, head, length] = both || told.length ? [] : times.match(ONE_END) ?? [];
    // 「2:35 之後就是廢片了」「最後十秒忘記關，都在拍地板」：沒說要剪，意思就是要剪。
    const cutting = both || length !== undefined || (REMOVE.test(said) && !ONLY.test(said)) || /廢片|沒用了?$|沒人[想要會]?看|忘(?:了|記)[按關]|拍到?(?:口袋|地板|地上|天花板|椅子)|手滑/.test(said);
    // 「後半段比較精彩，前半段剪掉」：說了兩個地方，但不是都要剪，要切開來聽。
    if (!both && apart(said)) return null;
    if (!cutting && !KEEP.test(said) && !/從.*(?:開始|起)/.test(said)) return null;
    const spans = (both ? [[0, first], [end - first, end]] as const : length ? [head ? [0, Number(length)] as const : [end - Number(length), end] as const] : told).map(([from, to]) => [Math.max(0, from), Math.min(end, to)] as const);
    if (!spans.length) {
      if (/中間/.test(said)) return [WHICH_SPAN];
      // 「剪掉 10 秒」沒說是哪裡：比現在短 10 秒。
      const rest = Math.round(end - first);
      return /(?:[剪刪砍去拿]掉|減少?)[大概約個]*<|<[\d.]+>都?[剪刪砍去拿]掉/.test(times) && rest >= ORDER_SECONDS.min && rest <= ORDER_SECONDS.max ? [{ do: "shorten", seconds: rest }] : null;
    }
    if (spans.some(([from, to]) => from >= to)) return [`影片只有 ${clock(end)}，沒有你說的那一段。`];
    const cuts = cutting ? spans : [...spans.map(([from]) => from), end].map((to, index) => [index ? spans[index - 1]![1] : 0, to] as const).filter(([from, to]) => to > from);
    if (cuts.reduce((sum, [from, to]) => sum + to - from, 0) >= end) return ["整支都剪掉就沒有影片了。"];
    return cuts.map(([from, to]) => ({ do: "cut", from, to }));
  },

  // 片頭、片尾的字：要在字幕前面（「最後加一行字」不是在講字幕）。
  (heard) => {
    const { text, raw, times, quoted, film } = heard;
    const [, gap, label] = quoted ? [] : raw.match(LABELLED) ?? [];
    // 「開頭 剪掉」「片尾 音樂小聲」後面說的是要做什麼，不是要寫的字；有冒號的就是要寫的字。
    const labelled = label && !CUT.test(label) && !secondsIn(times).length && (/[:：]/.test(gap!) || !understand({ ...heard, text: label.replace(/\s/g, ""), raw: label })?.length);
    // 「上面打一行字寫阿里山看日出」：沒說放哪裡，就放開頭。
    const line = /[打寫加放]上?一?[行句個]?大?字.{0,2}(?:寫|是|:)/.test(text);
    const writing = quoted || labelled || line || /標題:|(?:標題|字卡|大字)(?:要|就|上面)*(?:是|寫|為|叫|用|打)|(?:開頭|片頭|最後|結尾|片尾).{0,3}(?:寫|打上?|顯示)|有.{2,}(?:這?[幾\d一二兩三四五六七八九十]+個大?字|字樣)$/.test(text);
    if (!writing && /標題|字卡/.test(text) && /放大|縮小|[大小]一?點|太[大小長]|[改換變].*(?:色|字型|位置)|往[上下左右]|移|拿掉|刪|不[要用]|[粗斜]體|[擋遮蓋][到住]/.test(text)) return [OTHER_TITLE];
    // 「把片尾那句謝謝拿掉」。
    if (!quoted && /(?:片[頭尾]|開頭|結尾|最後).{0,4}(?:[那這]?[句行]|字).{0,8}(?:[拿刪去]掉|刪|不要)/.test(text)) return [OTHER_TITLE];
    const words = wordsIn(heard);
    const opening = /開頭|前面|片頭|一開始/.test(text);
    const goodbye = /謝謝|感謝|下次見|再見|掰|訂閱|追蹤/.test(words);
    const ending = !opening && (/最後|結尾|片尾|結束/.test(text) || goodbye);
    if (!/標題/.test(text) && !(opening || ending || line)) return null;
    // 「結尾要有感覺一點」不是要寫字；「最後要有謝謝觀看」才是。「先拍的放前面」也不是。
    const placing = /放/.test(text) && !/標題|字|開頭放|片[頭尾]放|結尾放|最後放/.test(text);
    if (!writing && (placing || !(new RegExp(`${ADD}|放|寫|打|顯示|出現|標題|字.*[改換]成|有字$`).test(text) || (goodbye && /有/.test(text))) || REMOVE.test(text))) return null;
    // 「第二段加標題」這裡做不到；標題寫「我的第一支影片」不是在說第 1 段。
    if (/字幕.*(?:大|小|色|上面|下面)/.test(text) || (!quoted && clipsIn(raw.replace(words, "").replace(/\s/g, ""), film).length)) return null;
    if (!words || (!quoted && NOT_SAID_YET.test(words))) return [ending ? WHICH_ENDING : WHICH_TITLE];
    // 「用橘色的字寫上「試吃大會」」：字寫得上去，顏色、大小要自己點標題改。
    const dressed = new RegExp(`${INK}色|字[體型]|[大小]一?點|放大`).test(text.replace(words.replace(/\s/g, ""), ""));
    return [{ do: ending ? "ending" : "title", text: truncateChars(words, MAX_ORDER_TEXT) }, ...(dressed ? [OTHER_TITLE] : [])];
  },

  ({ text }) => {
    // 「把每個人的名字打上去」不是在講字幕。
    if (!/(?:^|[^名數])字/.test(text)) return null;
    if (/不[要用]?(?:再|一直)*變色/.test(text)) return [{ do: "word_by_word", on: false }];
    if (WORD_BY_WORD.test(text)) return [{ do: "word_by_word", on: !REMOVE.test(text) }];
    const found: Found[] = [];
    if (/小小的/.test(text)) found.push({ do: "caption_size", change: "smaller" });
    else if (very("小").test(text)) found.push({ guess: [{ do: "caption_size", change: "bigger" }] });
    // 「跟背景太像了看不清楚，換白色」：後面說了怎麼改就照那個。
    else if (/看不[到見清]/.test(text)) found.push({ guess: [{ do: "caption_size", change: "bigger" }], yields: ["caption_color", "caption_place"] });
    else if (very("大").test(text)) found.push({ guess: [{ do: "caption_size", change: "smaller" }] });
    else if (/小一?[點些號]|縮小|[變調改弄要]小/.test(text)) found.push({ do: "caption_size", change: "smaller" });
    else if (/大一?[點些號]|放大|加大|[變調改弄要]大|大字|大大的/.test(text)) found.push({ do: "caption_size", change: "bigger" });
    else if (/搶戲|搶眼|顯眼/.test(text)) found.push({ guess: [{ do: "caption_size", change: "smaller" }], yields: "any" });
    const place = placeSaid(text);
    const now = named(PLACES, text);
    if (place) found.push({ do: "caption_place", place });
    else if (/擋|[遮蓋][到住]/.test(text)) found.push({ guess: [{ do: "caption_place", place: now === "middle" ? "bottom" : now === "top" ? "lower" : "higher" }] });
    // 「白色字黑色底」：底色是另一回事，不能當成字的顏色。
    const inks = text.replace(new RegExp(`${INK}色?的?[底框邊]色?`, "g"), "");
    const liked = inks.replace(REFUSED_INK, "");
    const [ink] = (/底色/.test(liked) ? null : liked.match(TO_INK) ?? liked.match(PLAIN_INK)) ?? [];
    if (ink) found.push({ do: "caption_color", color: named(COLORS, ink)! });
    else if (liked !== inks) found.push(WHICH_COLOR);
    if (inks !== text || /底色|[外邊]框|描邊|[粗斜]體|粗一?點|加粗|陰影|字型|手寫|換.*字體/.test(text) || (!found.length && /字體/.test(text))) found.push(OTHER_CAPTION);
    // 「字幕那個特效關掉」關的不是字幕。
    if (!found.length && unwanted(text, "字幕?|文字") && !/字幕?.{0,3}(?:的|那個|這個)(?!部分).{2,}(?:關|拿|去|消)掉/.test(text)) found.push({ do: "remove_captions" });
    if (!found.length && /字幕/.test(text)) found.push(VAGUE.caption);
    return found.length ? found : null;
  },

  ({ text, clips }) => {
    if (/沒有?聲音的|空白|停頓/.test(text)) return null;
    if (/^(?:都|完全|整[支個])?(?:沒有?|無)聲音?$/.test(text)) return [NO_SOUND];
    // 「風聲吵死了，現場聲音關掉」：說了要關掉，就不是小聲一點。
    const wish = /(?:聲音?|原音|現場音?)(?:都|也|全部|先)*(?:[關拿消去]掉|靜音)/.test(text) ? null : volumeWish(text);
    // 「現場本來就有樂團，不用配樂」不要的不是現場的聲音。
    const change = wish ?? (/[靜消]音/.test(text) || unwanted(text, "(?:原本|原來|影片|現場)?的?(?:聲音?|原音)|現場音?|收音|音量") ? "mute" : null);
    if (!change || !(/聲|原音|現場|收音|音量|[靜消]音/.test(text) || (wish && /[講說]話|聽不.*[講說]|[講說].*聽不/.test(text)))) return null;
    const sounds = eachClip(clips, { do: "sound", change });
    // 「他講話超小聲」只是抱怨：後面說了是哪一段，就只調那一段。
    return wish && (TOO_QUIET.test(text) || TOO_LOUD.test(text)) ? [{ guess: sounds }] : sounds;
  },

  ({ text, clips }) => {
    // 「太冷了」是要暖一點。
    const opposite = very("冷(?!場)").test(text) ? "warm" : very("暖").test(text) ? "cool" : null;
    if (opposite && /色|畫面|感覺|整[體支個]/.test(text) && !/冷色|暖色/.test(text)) return [{ guess: eachClip(clips, { do: "filter", filter: opposite }) }];
    if (very("(?:鮮[豔艷]|飽和|濃)").test(text) && /色|畫面|鮮|飽和/.test(text)) return [PALER];
    // 「不要彩色的，改成黑白」「不要黑白，用復古的」：要的是後面那種。
    const kept = text.replace(REFUSED_FILTER, "");
    const strong = /不要彩色/.test(text) ? "mono" : named(FILTERS, kept);
    const filter = strong ?? named(LOOKS, kept);
    const wanted = /濾鏡|色調/.test(text);
    // 「1:1、明亮的、一分鐘」：自己一句，說的就是整支的感覺。
    const alone = /^.{1,2}[的感風]$/.test(text);
    if (!wanted && !strong && kept === text && !(filter && (alone || /色|畫面|一?點$/.test(text))) && !/原本的?顏色|原色/.test(text)) return null;
    // 「不要黑白」「不喜歡黑白的」「濾鏡拿掉」。
    const none = strong === null || kept === text ? !/不要彩色/.test(text) && (REMOVE.test(text) || /原色|原本的?顏色|不喜歡/.test(text)) : false;
    if (!filter && !none) return [WHICH_FILTER];
    return eachClip(clips, { do: "filter", filter: none ? "none" : filter! });
  },

  ({ text, clips, film }) => {
    // 「第五段很無聊拿掉」說的是那一段。
    if (clips.length) return null;
    // 沒說長度就剪短一點；說了長度、風格就照說的。
    const shorter: Order = { do: "shorten", seconds: shorterThan(film.seconds, 0.8) };
    const lively: Order = { do: "style", style: "viral" };
    if (/節奏感|節奏.*(?:快|緊|太慢)|快節奏|[切剪換](?:得|畫面|鏡頭)?(?:快|緊|太慢)/.test(text) && !/太快|慢一?[點些]/.test(text)) return [{ guess: [shorter] }, { guess: [lively], also: true }];
    if (/節奏.*(?:慢|太快)|[切剪換](?:得|畫面|鏡頭)?(?:慢|太快)/.test(text)) return [{ pace: "slow" }];
    return /無聊|沉悶|[很好超太]悶|單調/.test(text) ? [{ guess: [shorter, lively], yields: "any" }] : null;
  },
  ({ text, clips }) => {
    // 「兒子跑太快」「時間過得好快」說的不是影片。
    const said = text.replace(new RegExp(`[跑走騎開飛游跳衝滑過長]得?${VERY}[快慢]`, "g"), "");
    // 「一點五倍」；「快一點兩倍」的「一點」不是數字。「速度調到 0.5」「速度 80%」沒說倍。
    const spelled = said.replace(/零點([一二三四五六七八九])(?=五?倍)/g, (_, tenth: string) => `0.${numberOf(tenth)}`).replace(/(^|[^快慢])([零一二兩三])點([一二三四五六七八九])(?=五?倍)/g, (_, before: string, whole: string, tenth: string) => `${before}${numberOf(whole)}.${numberOf(tenth)}`);
    const times = spelled.match(new RegExp(`${NUMBER}(?:倍|x(?![a-z]))`, "i"));
    const [, dial, percent] = said.match(/速度?[^\d]{0,4}(\d+(?:\.\d+)?)(%?)$/) ?? [];
    const slower = /慢/.test(said) && !/太慢/.test(said);
    const told = times ? numberOf(times[1]!) : dial ? Number(dial) / (percent ? 100 : 1) : null;
    const rate = told !== null ? (slower && told >= 1 ? 1 / Math.max(told, 2) : /快一倍/.test(said) ? 2 : told)
      : /原速|正常速度|(?:速度|變速).*(?:恢復|還原|取消|正常)|恢復.*速度/.test(said) ? 1
        : /慢動作|慢.{0,2}一半|半速/.test(said) ? 0.5
          : /快轉/.test(said) ? 2 : null;
    if (rate !== null) {
      if (!(rate >= ORDER_RATE.min && rate <= ORDER_RATE.max)) return [`速度只能調 ${ORDER_RATE.min}～${ORDER_RATE.max} 倍。`];
      return eachClip(clips, { do: "speed", rate });
    }
    if (very("快").test(said)) return [{ guess: eachClip(clips, { do: "speed", rate: 0.75 }) }];
    if (very("慢").test(said) || /速度.*(?:睡|拖)/.test(said)) return [{ guess: eachClip(clips, { do: "speed", rate: 1.25 }) }];
    if (/放慢|慢一?點|慢一些|變慢|減速/.test(said)) return eachClip(clips, { do: "speed", rate: 0.75 });
    return /加快|加速|(?:^|[^輕])快一?點|快一些|變快/.test(said) ? eachClip(clips, { do: "speed", rate: 1.25 }) : null;
  },

  ({ text, times, clips, film }) => {
    if (/對[調換]|交換|互換|順序.{0,3}[換調反倒]|[換調]過來|[換調](?:一下|個)?位置|位置.{0,2}[換調]/.test(text) || new RegExp(`^${NUMBER}[跟和與、]${NUMBER}[換調]`).test(text)) {
      // 「二跟三的順序放反了」沒說「第」「段」。說了三段的不知道是哪兩段，要切開來聽。
      const said = clipsIn(text, film).flat();
      const [from, to, more] = said.length ? said : (text.match(new RegExp(`^${NUMBER}[跟和與、]${NUMBER}(?!${PIECE})`)) ?? []).slice(1).map(numberOf);
      return from !== undefined && to !== undefined && more === undefined ? [{ do: "move_clip", clip: from, to }, { do: "move_clip", clip: to, to: from }] : null;
    }
    if (!clips.length) return null;
    // 「從第三段開始」：前面的不要。
    if (/從第.*(?:開始|起)/.test(text) && !REMOVE.test(text) && clips.length === 1 && clips[0]! > 1) return clips[0]! - 1 > MAX_ORDERS ? [TOO_MANY] : Array.from({ length: clips[0]! - 1 }, (_, index) => ({ do: "delete_clip", clip: index + 1 }));
    const [, moved = "", moving] = text.match(/^(.*?)(?:移|搬|換|放|排|調|拉|挪)(?:[到去在成]|(?=第|最[前後]|[前後]面|開頭|結尾))(.*?)(?:來|去)?(?:就好|才對|比較好|好了|[吧啦喔])*$/) ?? [];
    if (moving !== undefined) {
      const clip = clipsIn(moved, film)[0]?.[0];
      // 「放在第二段後面」：沒說是把什麼放過去。
      if (clip === undefined) return null;
      const [target] = moving.matchAll(new RegExp(`第?${NUMBER}(?:${PIECE})?的?([前後]面?)?`, "g"));
      if (/最前|開頭|^前面$/.test(moving)) return [{ do: "move_clip", clip, to: 1 }];
      if (/最後|結尾|^後面$/.test(moving)) return [{ do: "move_clip", clip, to: film.clips }];
      if (!target) return null;
      const place = numberOf(target[1]!);
      const side = target[2]?.[0];
      return [{ do: "move_clip", clip, to: side === "前" && clip < place ? place - 1 : side === "後" && clip > place ? place + 1 : place }];
    }
    // 「第二段的前 3 秒剪掉」「開頭那段太長，剪掉一半」不是整段刪掉。
    if (secondsIn(times).length || /[剪刪砍]掉?(?:一半|一點|一些|一小段|幾秒)/.test(text)) return null;
    // 「第二段以後的都刪掉」說的是後面那幾段。
    const [, beyond] = text.match(new RegExp(`${PIECE}(?:的|之|以)?(後面?|前面?|開始)`)) ?? [];
    if (beyond && REMOVE.test(text) && !ONLY.test(text)) {
      const edge = clips.at(-1)!;
      const gone = Array.from({ length: film.clips }, (_, index) => index + 1).filter((clip) => (/開始/.test(beyond) ? clip >= edge : /後/.test(beyond) ? clip > edge : clip < clips[0]!));
      return gone.length > MAX_ORDERS ? [TOO_MANY] : gone.length === film.clips || !gone.length ? null : gone.map((clip) => ({ do: "delete_clip", clip }));
    }
    const others = Array.from({ length: film.clips }, (_, index) => index + 1).filter((number) => !clips.includes(number));
    const removing = REMOVE.test(text) || /怎麼會在|不小心[選放加拍]|[選放加]錯/.test(text);
    // 「第二段跟第四段很像，留一段就好」不是只留這兩段。
    const only = ONLY.test(text) || (/留[下著]?(?:第|最|倒數|[前後]面?[一二兩三\d]).*(?:就好|就行|就夠)/.test(text) && !removing);
    const unwanted = only && !/黑白|色|濾鏡|聲/.test(text) ? others : removing ? clips : [];
    if (unwanted.length > MAX_ORDERS) return [TOO_MANY];
    // 「第三段要留著」：本來就在，不用做什麼。
    return unwanted.length ? unwanted.map((number) => ({ do: "delete_clip", clip: number })) : /要?留[著下]?$|保留$/.test(text) ? [] : null;
  },

  ({ text }) => (/[講說]話的(?:地方|部分|畫面|片段)?(?:都|就|要|才)*留|[隔停頓][很好太這那]麼?久|[想等][很好太]久.*[剪刪拿去]掉/.test(text)
    || /(?:空白|停頓|冷場|空檔)(?:的地方)?[很好太有]點?[多長久]|沒有?(?:人|在)*[講說]話.{0,4}(?:[很好太]|有夠)(?:拖|無聊|多|久|長)/.test(text)
    || (/空白|停頓|冷場|空檔|安靜|沒有?(?:人|在)*[講說]話|沒有?聲音/.test(text) && (REMOVE.test(text) || /剪|縮|跳過/.test(text))) ? [{ do: "remove_silence" }] : null),
  // 「不要那麼晃」「不要太暗」是要改好一點，不是剪掉；「不要晃的」「太暗的不要」才是。
  ({ text }) => (/再(?:生|做|弄|試)一?[次版個支](?:給我|看看|吧|啦)*$|換一?個?(?:版|剪法|版本)|再(?:剪|來|給我|換)?一[次版個支](?!字)|重新?剪|重來|不太?(?:滿意|喜歡)|不一樣的|(?:別|其他|不同)的?(?:版本|剪法)|(?:剛[剛才]|[這那][個版次]).*(?:不好|不行|怪)|上一版.*(?:差不多|一樣)/.test(text) ? [{ do: "again" }] : null),
  ({ text }) => {
    const waste = /拍壞|廢片|ng|多餘|不要的|失誤/i.test(text);
    const bad = new RegExp(BAD).test(text);
    // 「晃到頭暈那種就不要留了」「好幾個地方都糊成一團，那些不要」。
    const cutting = (waste || bad) && (CUT.test(text) || /不[要用]留|別留/.test(text) || (/不要/.test(text) && (waste || new RegExp(`(?:${BAD}).{0,3}的|(?:${BAD}).{0,8}[那這][些種]`).test(text))));
    const kinds = waste || /不好|不能看|難看|爛|沒用/.test(text) ? [] : BAD_KINDS.filter(([, said]) => said.test(text)).map(([kind]) => kind);
    const twice = /重複|(?:一樣|同樣|一模一樣|很像|差不多)的?(?:畫面|鏡頭|片段|東西).*(?:[兩二三四五幾好多]次|[刪剪拿去丟]|留|不要)|拍了?.{0,2}[兩二三四五幾多]次|留.{0,3}最好的?那?一?次/.test(text);
    const found: Found[] = cutting || (!twice && /[留剩].{0,3}(?:能看|清楚|拍得?好|最好)的/.test(text)) ? [{ do: "remove_bad", ...(cutting && kinds.length ? { kinds } : {}) }] : [];
    if (twice) found.push(REPEATED);
    return found.length ? found : null;
  },
  ({ text }) => (/手震|防抖|穩|晃|抖(?!音)|[動跳]來[動跳]去|畫面.{0,4}(?:坐船|頭暈|會暈)/.test(text) ? [{ do: "steady" }] : null),
  ({ text }) => (/[調弄變]暗|(?:^|[^有])暗一?點/.test(text) ? ["調暗：點那一段影片，到「濾鏡」的「微調」拉「亮度」。"] : null),
  // 「黑到什麼都看不見」可能是要剪掉：後面說「那種拿掉」就不是要調亮。
  ({ text }) => {
    if (/亮一?點|(?:^|[^閃])亮亮|[調弄變]得?亮|亮度|曝光|校[正色]/.test(text)) return [{ do: "brighten" }];
    if (/灰灰|霧霧|髒髒|([藍黃紅綠])\1|修.{0,4}顏色|顏色.{0,4}修|(?:[偏太好很]|[那這]麼)[黃藍紅綠灰]|色.*(?:自然|怪|跑掉|差|不一樣|統一)/.test(text)) return [{ guess: [{ do: "brighten" }], yields: ["filter"] }];
    return /暗|黑到|[太好很]黑|黑黑|太亮|逆光|背光|過曝/.test(text) ? [{ guess: [{ do: "brighten" }] }] : null;
  },
  ({ text }) => {
    // 「照片不要死死的定在那邊」是要它動。
    const still = /死死|定[在住格]|靜止|不動|死板|呆板/.test(text);
    const move = /推[近進]|拉近|靠近|往前[靠推]|放大/.test(text) ? "in" : /拉遠|退後|後退|往後退|縮小/.test(text) ? "out" : /照片.*動/.test(text) || (still && /照片|畫面|鏡頭/.test(text)) ? "in" : null;
    if (!move) return null;
    const none = !still && (REMOVE.test(text) || DO_NOT_MOVE.test(text));
    // 「畫面太呆板了，有沒有慢慢推近的效果」：後面說了就照後面的。
    if (still && very("死板|呆板").test(text)) return [{ guess: [{ do: "slow_zoom", move: "in" }], yields: "any" }];
    if (!none && !/慢|鏡頭|照片|每[一張段]/.test(text)) return /畫面|影片|[推拉]近/.test(text) ? [CLOSER] : null;
    return [{ do: "slow_zoom", move: none ? "none" : move, ...(/照片/.test(text) ? { photos: true } : {}) }];
  },
  ({ text }) => (!/[顏變]色/.test(text) && new RegExp(`(?:${PERSON}|[我他她牠]).*(?:中間|中央|置中|邊邊|在旁邊|歪|角落|[裁切]掉|[裁切]到|出去|跑[出到])|(?:跟著|跟隨|追著|跟拍|對準|對著|鎖定).*(?:${PERSON}|[我他她牠])|[裁切]到.{0,2}[頭臉腳人]|自動置中`).test(text) ? [{ do: "follow" }] : null),
  ({ text }) => (/(?:照|按|依|用).*(?:時間|先後|日期)|[照按依]順序|[先早]上?拍的?.*[前先]|(?:時間|先後)(?:順序)?排|先拍的?.*後拍|順序.*(?:亂|怪|錯)/.test(text) ? [{ do: "sort_by_time" }] : null),

  // 一句話裡可能同時說長度、比例、風格：「做成 30 秒的直式 Vlog」。
  ({ text, times, clips, film }) => {
    const found: Found[] = [];
    // 「留下有小孩的畫面」「有海的地方要留著」：說了內容，手機挑不出來。
    const picking = /[留找挑選].*(?:畫面|鏡頭|片段|地方|部分|精彩|重點|好看)|剪[出成]?最?(?:精彩|重點|好看)|(?:畫面|鏡頭|片段|地方|部分|精彩|重點|好看).*(?:留|[挑選找]出)|只要(?:有|.+的(?:畫面|鏡頭|片段|地方|部分))/.test(text);
    const content = picking && times.replace(PLAIN_PICK, "") !== "";
    // 「三分多鐘誰看得完，濃縮成三四十秒」：要的是「成」後面那個。
    const [, goal] = times.match(/(?:[成到為剩]|壓在|控制在|抓)[^<\d]{0,4}<([\d.]+)>/) ?? [];
    const seconds = goal ? Number(goal) : secondsIn(times)[0];
    // 「前面剪成五秒」：說的是前面那一截，不是整支只剩五秒。「最後剪成一分鐘」的「最後」多半是「然後」。
    if (goal && PART.test(text) && !/^最後/.test(text)) return [WHICH_SPAN];
    if (seconds !== undefined) {
      // 「第一段開頭有兩秒是黑的，剪掉」：說的是那一段。
      if (clips.length && REMOVE.test(text)) return null;
      // 「中間那五秒不要」不是剪成五秒。
      if (!goal && /<[\d.]+>(?:都|也|就|全部)*(?:不要|[剪刪拿砍去切丟]掉)/.test(times)) return [WHICH_SPAN];
      // 「前面 5 秒」「25 秒到 32 秒有人走過去」沒說要怎樣：不是剪成那麼長。
      if (spansIn(times, film.seconds).length && !/(?:[剪縮變做][短成到為]{1,2}|壓在|抓)[^<]{0,4}</.test(times)) return null;
      // 「十五秒的跟三十秒的各一支」。
      if (!goal && new Set(secondsIn(times)).size > 1) return [ONE_LENGTH];
      // 「最後留白三秒」不是在說整支要多長。
      if (seconds < ORDER_SECONDS.min && !goal && !/[剪縮]|長度|以內|內$/.test(text)) return null;
      if (seconds < ORDER_SECONDS.min || seconds > ORDER_SECONDS.max) return [`長度要在 ${ORDER_SECONDS.min} 秒到 ${ORDER_SECONDS.max / 60} 分鐘之間。`];
      found.push({ do: "shorten", seconds });
    } else if (/一半|[減砍剪]半/.test(text) && !/[頭臉]/.test(text)) found.push({ do: "shorten", seconds: Math.max(ORDER_SECONDS.min, Math.min(ORDER_SECONDS.max, Math.round(film.seconds / 2))) });
    // 「前面太長了」「後面剪短一點」：說的是那一截，不能猜成整支重剪。
    else if (PART.test(text) && (very("[長久]").test(text) || /剪短|縮短|短一?點|剪(?:掉)?一[點些]/.test(text))) return [WHICH_SPAN];
    else if (/剪短|縮短|變短|短一?點|精簡/.test(text)) found.push({ do: "shorten", seconds: shorterThan(film.seconds, 0.8) });
    else if (very("長").test(text)) found.push({ guess: [{ do: "shorten", seconds: shorterThan(film.seconds, 0.8) }] });
    else if (/太短|長一?點|加長|變長/.test(text)) found.push({ do: "shorten", seconds: USUAL_SECONDS.findLast((usual) => usual >= film.seconds * 1.2) ?? Math.min(ORDER_SECONDS.max, Math.round(film.seconds * 1.5)) });
    else if (/精華|短影音|短片|自動剪|^剪輯?(?:一下|一剪|片|影片|好)?$|^全自動|^隨便|剪一剪|^(?:你|幫我)*決定|看著辦|^(?:你|全部|都)*(?:弄|處理|搞)[好定](?:就好|就行|它)?$/.test(text) || (picking && /精彩|重點|好看/.test(text))) found.push({ guess: [{ do: "shorten", seconds: shorterThan(film.seconds, 0.5) }] });
    if (found.length && content) found.push(CONTENT);
    const accepted = text.replace(NOT_SHAPE, "").replace(REFUSED_FORMAT, "");
    const [like = "", those] = accepted.match(LIKE_PLATFORM) ?? [];
    const looks = Boolean(those) || /[風感]/.test(like);
    const wanted = looks ? accepted.replace(like, "") : accepted;
    const format = named(RATIOS, wanted) ?? named(PLATFORMS, wanted);
    if (format) found.push({ do: "format", format });
    const liked = text.replace(REFUSED_STYLE, "");
    // 「抖音那種直的」說的是形狀。
    const style = picking ? null : named(STYLES, liked) ?? styleTopic(liked) ?? (looks && (!format || /[風感]/.test(like)) ? "viral" : null);
    if (style) found.push({ do: "style", style });
    if (found.length) return found;
    if (accepted !== text.replace(NOT_SHAPE, "") || /[改換調].{0,3}(?:尺寸|比例)|(?:尺寸|比例).{0,3}[改換調]/.test(text)) return [WHICH_FORMAT];
    if (/風格|.風$/.test(text) || liked !== text) return [WHICH_STYLE];
    if (/(?:更|[做弄剪變改]得?).*(?:精彩|好看|吸引人|漂亮|厲害)|(?:精彩|好看|吸引人|漂亮|厲害)一?點/.test(text)) return [{ do: "remove_bad" }, { guess: [{ do: "style", style: "viral" }] }];
    if (/專業|質感|高級|精緻/.test(text)) return [{ do: "remove_bad" }, { guess: [{ do: "style", style: "cinema" }] }];
    if (picking) return [CONTENT];
    if (/糊/.test(text) && !/背景|字|在一起/.test(text)) return [BLURRED];
    if (/.{2,}(?:那[一]?[幕段個]|的(?:畫面|片段|鏡頭|部分)).{0,2}[放移搬].{0,3}(?:最?[前後]面|開頭)/.test(text)) return [UNSEEN];
    if (/.{2,}的(?:地方|畫面|部分|片段|鏡頭|那段|人)?(?:通通|全部|全|都|就|也)*(?:不要|[剪刪拿去丟]掉)了?$/.test(text) && !new RegExp(`${THING}|${BAD}`).test(text)) return [UNSEEN];
    return /前面|開頭|一開始|後面|最後|結尾|中間/.test(text) && REMOVE.test(text) && !pointedAt(text) ? [WHICH_SPAN] : null;
  },
];

/** 「字幕跟音樂都不要」：同一個動作做在兩樣東西上，當成兩句各聽一次。 */
export const THING = "重點字|字幕|(?:背景)?音樂|配樂|聲音|原音|人聲|轉場|濾鏡|空白的?|停頓|(?:太|拍|模)?(?:暗|晃|糊|壞|重複)的?";
const PAIR = new RegExp(`(${THING})(?:[、和跟及與]|還有|以及)(${THING})`);

/** 一小句 → 聽懂的事；聽不懂是 null。 */
export function understand(clause: Clause): Found[] | null {
  const { text, quoted, film } = clause;
  const pair = quoted ? null : text.match(PAIR);
  if (pair) {
    const each = [pair[1]!, pair[2]!].map((thing) => understand({ ...clause, text: text.replace(pair[0], thing) }));
    if (each.every((found) => found?.length && !found.some(asksBack))) return each.flatMap((found) => found!);
  }

  const groups = quoted ? [] : clipsIn(text, film);
  const except = groups.length > 0 && /除了/.test(text);
  const clips = except ? Array.from({ length: film.clips }, (_, index) => index + 1).filter((clip) => !groups[0]!.includes(clip)) : groups[0] ?? [];
  const heard: Heard = { ...clause, times: timed(text, film.seconds), clips };
  let found: Found[] | null = null;
  for (const rule of RULES) if ((found = rule(heard))) break;
  if (!found) return null;

  const orders = found.flatMap(ordersOf);
  // 說了兩段，但不是在說把誰移到誰那裡：是兩件事，要切開來聽。
  if (groups.length > 1 && !orders.some((order) => order.do === "move_clip")) return null;
  // 只做其中 12 段會讓人以為全部都改了。
  if (except && clips.length > MAX_ORDERS && orders.some((order) => "clip" in order)) return [TOO_MANY_OTHERS];
  if (orders.some((order) => order.do === "title" || order.do === "ending") || (!found.some(isPace) && orders.every((order) => "clip" in order))) return found;
  // 音樂不分段：說的是哪一截，已經回答要怎麼做了。
  if (found.includes(MUSIC_SPAN)) return found;
  // 只講某一段、某幾秒，但這件事只能整支做：照做會改到別的地方，寧可不做。
  if (except) return null;
  const timing = spansIn(heard.times, film.seconds).length > 0 || ONE_END.test(heard.times) || /開頭|一開始|片[頭尾]|結尾/.test(text);
  const pointing = pointsAt(clause);
  if (pointing && !(timing && asksWhichClip(pointing))) return [pointing];
  return timing && !orders.some((order) => order.do === "cut" || order.do === "shorten") ? [PART_OF_FILM] : found;
}

/** 只講某一段：說在哪裡改；沒有指定哪一段是 null。 */
export function pointsAt({ text, quoted, film }: Clause): string | null {
  if (quoted) return null;
  const clips = clipsIn(text, film).flat();
  if (clips.length) return `只改第 ${clips.join("、")} 段：點那一段，用下面的工具改。`;
  return pointedAt(text) ? WHICH_CLIP : null;
}

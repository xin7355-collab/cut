import type { Order } from "@cut/director-protocol";
import { secondsIn, spansIn, timed } from "./orderPlaces";
import { MUSIC_SPAN, ordersOf, type Found } from "./orderRules";

/**
 * 有沒有話沒聽到：句子裡提到的東西（幾秒、幾倍、聲音、顏色…）都要有一件事在做它。
 * 規則不可能認得每一種說法，漏掉的要說出來，不能讓使用者以為全部都做了；切句子時也拿來比哪一種切法漏得少。純計算，Node 可測。
 */

const does = (...kinds: Order["do"][]) => (order: Order) => kinds.includes(order.do);
const removes = (order: Order) =>
  ["cut", "delete_clip", "remove_bad", "remove_silence", "remove_captions", "shorten"].includes(order.do) || ("change" in order && (order.change === "remove" || order.change === "mute"))
  || ("transition" in order && order.transition === "none") || ("filter" in order && order.filter === "none") || ("move" in order && order.move === "none") || ("on" in order && !order.on) || ("who" in order && order.who === "none")
  || ("voice" in order && order.voice === "none");

const MENTIONS: ReadonlyArray<readonly [RegExp, (order: Order) => boolean]> = [
  [/音樂|配樂|bgm|伴奏/i, does("music", "song", "sound")],
  [/聲(?!的?音樂)|音量|收音|原音|靜音/, does("sound", "music", "remove_silence", "voice")],
  [/變聲|低沉|機器人/, does("voice")],
  [/字幕|字(?=[要小大太放往在用改變會跳])|[白黃橘橙紅粉紫藍綠黑]色的?字|大大的字/, does("caption_size", "caption_place", "caption_color", "word_by_word", "key_words", "remove_captions", "title", "ending")],
  [/標題/, does("title", "ending")],
  [/轉場|過場/, does("transitions")],
  [/濾鏡|[顏配]色|色調|黑白|復古|鮮[豔艷]/, does("filter", "brighten", "caption_color", "word_by_word", "key_words")],
  [/倍/, does("speed", "caption_size")],
  // 「音樂輕快一點」說的不是影片快慢。
  [/[快慢]一?點|加速|放慢|快轉|慢動作/, does("speed", "style", "shorten", "slow_zoom", "song")],
  [/亮一?點|調亮|太暗/, does("brighten", "filter", "remove_bad")],
  [/手震|防抖|[太很好]晃|穩/, does("steady", "remove_bad")],
  [/直式|橫式|[直橫]的(?!照片|相片)|比例|正方形/, does("format")],
  [/風格/, does("style")],
  [/(?:拍攝|先後|日期).{0,3}(?:順序|排)|排(?:一下|順序|好)|照順序/, does("sort_by_time", "move_clip", "side_by_side")],
  [/推近|拉遠|推進/, does("slow_zoom", "transitions")],
  [/並排|兩兩/, does("side_by_side")],
  [/馬賽克|打碼|遮(?:起來|掉)|^(?!.*(?:字幕?|標題|字卡|貼圖).{0,8}遮住).*遮住/, does("hide_faces")],
  // 「不要讓人切掉」說的是畫面有沒有裁到人。
  [/刪|[剪拿去丟砍切]掉/, (order) => removes(order) || order.do === "follow"],
];

/** 提到了、卻沒有任何一件事在做它的有幾樣。有說明的（「這裡做不到」）算講到了，除非裡面還說了要剪掉哪幾秒。text 是比對用的句子。 */
export function missedIn(text: string, found: readonly Found[], seconds: number): number {
  const orders = found.flatMap(ordersOf);
  if (found.some((item) => typeof item === "string")) {
    // 「最後十秒音樂拿掉」：已經說了音樂不分段。
    if (orders.length || found.includes(MUSIC_SPAN)) return 0;
    // 「整體亮一點，暖一點，音樂輕快一點」整句只回了一句音樂的說明：別的事也要說沒做到。
    if (MENTIONS.filter(([mention]) => mention.test(text)).length > 2) return 1;
    return !/段/.test(text) && spansIn(timed(text, seconds), seconds).length > 0 && /[剪刪拿去丟砍切]掉/.test(text) ? 1 : 0;
  }
  if (!orders.length) return 0;
  // 標題、片尾的字裡面什麼都可能有；「換成溫柔的鋼琴聲」「背景聲不搭，換一首」說的是音樂，不是影片原本的聲音。
  const said = orders.reduce((left, order) => ("text" in order ? left.replace(order.text.replace(/\s/g, ""), "") : order.do === "song" ? left.replace(/(?:琴|笛|鼓|吉他|歌|背景)聲/g, "") : left), text);
  const timing = secondsIn(timed(said, seconds)).length > 0 && !orders.some(does("shorten", "cut"));
  return MENTIONS.filter(([mention, covers]) => mention.test(said) && !orders.some(covers)).length + (timing ? 1 : 0);
}

import { ORDER_FILTERS, ORDER_FORMATS, ORDER_STYLES, ORDER_TRANSITIONS, type FilmFacts, type Order } from "@cut/director-protocol";
import { describe, expect, it } from "vitest";
import { FILTER_PRESETS } from "./color";
import { EDIT_STYLES } from "./editStyles";
import { hear, lastSaid, ORDER_EXAMPLES, orderText } from "./orders";
import { CANVAS_FORMATS } from "./placement";
import { TRANSITION_CHOICES } from "./transitions";

const FILM: FilmFacts = { seconds: 200, clips: 5, captions: true, music: true };
const heard = (sentence: string, film: Partial<FilmFacts> = {}) => hear(sentence, { ...FILM, ...film });

/** 全部聽懂、沒有說明，做的事就是這些。 */
function expectOrders(sentence: string, orders: Order[], film: Partial<FilmFacts> = {}) {
  expect(heard(sentence, film), sentence).toEqual({ orders, hints: [], unknown: [] });
}

describe("和掌鏡現有的選項一致", () => {
  it("風格、濾鏡、比例都有；轉場只列每一類的代表", () => {
    expect(Object.keys(ORDER_STYLES)).toEqual(EDIT_STYLES.map(({ id }) => id));
    expect(Object.keys(ORDER_FILTERS)).toEqual(["none", ...FILTER_PRESETS.map(({ id }) => id)]);
    expect(Object.keys(ORDER_FORMATS).sort()).toEqual(CANVAS_FORMATS.map(({ id }) => id).sort());
    const transitions: string[] = TRANSITION_CHOICES.map(({ id }) => id);
    for (const id of Object.keys(ORDER_TRANSITIONS)) if (id !== "none") expect(transitions).toContain(id);
  });
});

describe("附件裡的例句", () => {
  it("每一句都聽得懂", () => {
    expectOrders("幫我剪成 60 秒", [{ do: "shorten", seconds: 60 }]);
    expectOrders("把不好看的畫面刪掉", [{ do: "remove_bad" }]);
    expectOrders("幫我做成電影風格", [{ do: "style", style: "cinema" }]);
    expectOrders("字幕放大一點", [{ do: "caption_size", change: "bigger" }]);
    expectOrders("把小朋友放在畫面中間", [{ do: "follow" }]);
    expectOrders("最後加上謝謝觀看", [{ do: "ending", text: "謝謝觀看" }]);
    expectOrders("幫我把影片做得更精彩", [{ do: "remove_bad" }, { do: "style", style: "viral" }]);
    expectOrders("做成 YouTube 版本", [{ do: "format", format: "16:9" }]);
  });

  it("介面上給人照抄的例子也都聽得懂；接在一起說一樣", () => {
    for (const text of ORDER_EXAMPLES) expect({ text, ...heard(text) }).toMatchObject({ orders: expect.arrayContaining([expect.anything()]) as unknown, hints: [], unknown: [] });
    const [first, second] = [heard(ORDER_EXAMPLES[0]), heard(ORDER_EXAMPLES[7])];
    expect(heard(`${ORDER_EXAMPLES[0]}，${ORDER_EXAMPLES[7]}`)).toEqual({ orders: [...first.orders, ...second.orders], hints: [], unknown: [] });
  });

  it("少東西或這裡做不了的，說要怎麼辦", () => {
    expect(heard("音樂換成輕快的")).toEqual({ orders: [], hints: [expect.stringContaining("背景音樂") as string], unknown: [] });
    expect(heard("前面加上標題")).toEqual({ orders: [], hints: [expect.stringContaining("標題要寫什麼") as string], unknown: [] });
  });
});

describe("長度、比例、風格", () => {
  it("一句話可以同時說好幾件；數字、時間的各種寫法", () => {
    expectOrders("做成 30 秒的直式 Vlog", [{ do: "shorten", seconds: 30 }, { do: "format", format: "9:16" }, { do: "style", style: "vlog" }]);
    expectOrders("剪成一分半的 Reels", [{ do: "shorten", seconds: 90 }, { do: "format", format: "9:16" }]);
    for (const [text, seconds] of [["六十秒", 60], ["1分30秒", 90], ["一分鐘", 60], ["兩分鐘", 120], ["半分鐘", 30], ["1:30", 90], ["四十五秒", 45], ["１５秒", 15], ["90s", 90], ["一百二十秒", 120]] as const) {
      expectOrders(`縮短到${text}以內`, [{ do: "shorten", seconds }]);
    }
    expect(heard("剪成 3 秒").hints[0]).toContain("5 秒到 10 分鐘");
  });

  it("沒說幾秒：剪成比現在短的常用長度", () => {
    expectOrders("剪短一點", [{ do: "shorten", seconds: 90 }]);
    expectOrders("影片太長了", [{ do: "shorten", seconds: 30 }], { seconds: 50 });
    expectOrders("只留精彩的部分", [{ do: "shorten", seconds: 90 }]);
    expectOrders("剪短一點", [{ do: "shorten", seconds: 8 }], { seconds: 10 });
  });

  it("平台、形狀、風格", () => {
    for (const [text, format] of [["改成直式", "9:16"], ["我要上傳抖音", "9:16"], ["做成 YouTube Shorts", "9:16"], ["橫的", "16:9"], ["變成正方形", "1:1"], ["IG 貼文用的", "4:5"], ["四比三", "4:3"], ["發限時動態", "9:16"]] as const) {
      expectOrders(text, [{ do: "format", format }]);
    }
    for (const [text, style] of [["有電影感", "cinema"], ["做成廣告", "ad"], ["美食風格", "food"], ["親子回憶的感覺", "family"], ["搞笑一點", "funny"], ["新聞風", "news"], ["生活紀錄風", "daily"], ["熱血一點", "sport"], ["旅遊風", "cinema"]] as const) {
      expectOrders(text, [{ do: "style", style }]);
    }
    expect(heard("換個風格").hints[0]).toContain("電影感、Vlog");
    expectOrders("換一版", [{ do: "again" }]);
    expectOrders("這個不滿意", [{ do: "again" }]);
  });
});

describe("剪哪裡", () => {
  it("剪掉一段時間、只留一段時間", () => {
    expectOrders("前面 3 秒剪掉", [{ do: "cut", from: 0, to: 3 }]);
    expectOrders("最後五秒不要", [{ do: "cut", from: 195, to: 200 }]);
    expectOrders("把 0:10 到 0:20 刪掉", [{ do: "cut", from: 10, to: 20 }]);
    expectOrders("1分鐘以後都不要", [{ do: "cut", from: 60, to: 200 }]);
    expectOrders("只留 10 秒到 70 秒", [{ do: "cut", from: 0, to: 10 }, { do: "cut", from: 70, to: 200 }]);
    expectOrders("只要前面 60 秒", [{ do: "cut", from: 60, to: 200 }]);
    expect(heard("把 5 分鐘到 6 分鐘剪掉").hints[0]).toContain("3:20");
    expect(heard("前面 300 秒剪掉").hints[0]).toContain("沒有影片");
  });

  it("第幾段：刪掉、搬位置（插在前面、後面要算對）", () => {
    expectOrders("刪掉第 2 段", [{ do: "delete_clip", clip: 2 }]);
    expectOrders("最後一段不要", [{ do: "delete_clip", clip: 5 }]);
    expectOrders("開頭那段拿掉", [{ do: "delete_clip", clip: 1 }]);
    expectOrders("第三段移到最前面", [{ do: "move_clip", clip: 3, to: 1 }]);
    expectOrders("第一個片段放到最後", [{ do: "move_clip", clip: 1, to: 5 }]);
    expectOrders("把第 4 段放到第 2 段前面", [{ do: "move_clip", clip: 4, to: 2 }]);
    expectOrders("把第 2 段放到第 4 段前面", [{ do: "move_clip", clip: 2, to: 3 }]);
    expectOrders("把第 5 段移到第 2 段後面", [{ do: "move_clip", clip: 5, to: 3 }]);
    expectOrders("第二段移到第四個", [{ do: "move_clip", clip: 2, to: 4 }]);
    const both: Order[] = [{ do: "delete_clip", clip: 2 }, { do: "delete_clip", clip: 3 }];
    for (const text of ["第 2、3 段不要", "刪掉第二段和第三段", "把第二跟第三段刪掉", "第 2 段、第 3 段拿掉"]) expectOrders(text, both);
    expectOrders("第 2 到第 4 段刪掉", [...both, { do: "delete_clip", clip: 4 }]);
  });

  it("拍壞的、空白、順序", () => {
    expectOrders("把太暗、模糊的刪掉", [{ do: "remove_bad" }]);
    expectOrders("拍壞的地方剪掉", [{ do: "remove_bad" }]);
    expectOrders("重複的畫面拿掉", [{ do: "remove_bad" }]);
    expectOrders("沒講話的地方剪掉", [{ do: "remove_silence" }]);
    expectOrders("去掉停頓", [{ do: "remove_silence" }]);
    expectOrders("照拍攝時間排好", [{ do: "sort_by_time" }]);
    expect(heard("把嗯嗯啊啊的剪掉").hints[0]).toContain("AI 剪輯導演");
  });
});

describe("畫面和聲音", () => {
  it("濾鏡、轉場、速度，可以只改一段", () => {
    expectOrders("改成黑白的", [{ do: "filter", filter: "mono" }]);
    expectOrders("第二段用暖色濾鏡", [{ do: "filter", filter: "warm", clip: 2 }]);
    expectOrders("不要濾鏡", [{ do: "filter", filter: "none" }]);
    expect(heard("加個濾鏡").hints[0]).toContain("黑白");
    expectOrders("轉場用溶解", [{ do: "transitions", transition: "cut.dissolve" }]);
    expectOrders("加上轉場", [{ do: "transitions", transition: "cut.dissolve" }]);
    expectOrders("轉場都拿掉", [{ do: "transitions", transition: "none" }]);
    expectOrders("速度快一點", [{ do: "speed", rate: 1.25 }]);
    expectOrders("第三段 2 倍速", [{ do: "speed", rate: 2, clip: 3 }]);
    expectOrders("放慢兩倍", [{ do: "speed", rate: 0.5 }]);
    expectOrders("最後一段慢動作", [{ do: "speed", rate: 0.5, clip: 5 }]);
    expectOrders("恢復正常速度", [{ do: "speed", rate: 1 }]);
    expect(heard("10 倍速").hints[0]).toContain("0.25～4");
  });

  it("手震、亮度、慢慢推近、對著人", () => {
    expectOrders("畫面太晃了", [{ do: "steady" }]);
    expectOrders("不要那麼晃", [{ do: "steady" }]);
    expectOrders("畫面有點暗，調亮一點", [{ do: "brighten" }]);
    expectOrders("畫面有暗一點", [{ do: "brighten" }]);
    for (const darker of ["畫面暗一點", "調暗"]) expect(heard(darker), darker).toEqual({ orders: [], hints: [expect.stringContaining("調暗：") as unknown], unknown: [] });
    expectOrders("照片慢慢拉近", [{ do: "slow_zoom", move: "in", photos: true }]);
    expectOrders("鏡頭慢慢拉遠", [{ do: "slow_zoom", move: "out" }]);
    expectOrders("鏡頭跟著我走", [{ do: "follow" }]);
  });

  it("音樂和原本的聲音分開；「太小聲」是要大聲一點", () => {
    expectOrders("音樂小聲一點", [{ do: "music", change: "softer" }]);
    expectOrders("音樂太大聲了", [{ do: "music", change: "softer" }]);
    expectOrders("配樂拿掉", [{ do: "music", change: "remove" }]);
    expectOrders("聲音太小了", [{ do: "sound", change: "louder" }]);
    expectOrders("原本的聲音關掉", [{ do: "sound", change: "mute" }]);
    expectOrders("音樂小一點，聲音大一點", [{ do: "music", change: "softer" }, { do: "sound", change: "louder" }]);
  });
});

describe("字", () => {
  it("字幕的大小、位置、顏色；沒再說一次「字幕」也知道還在講字幕", () => {
    expectOrders("字幕太小了看不到", [{ do: "caption_size", change: "bigger" }]);
    expectOrders("字小一點", [{ do: "caption_size", change: "smaller" }]);
    expectOrders("字幕放到上面", [{ do: "caption_place", place: "top" }]);
    expectOrders("字幕往上一點，改成黃色", [{ do: "caption_place", place: "higher" }, { do: "caption_color", color: "yellow" }]);
    expectOrders("字幕大一點、粉紅色、放中間", [{ do: "caption_size", change: "bigger" }, { do: "caption_color", color: "pink" }, { do: "caption_place", place: "middle" }]);
    expectOrders("字幕逐字變色", [{ do: "word_by_word", on: true }]);
    expectOrders("字幕不要逐字變色", [{ do: "word_by_word", on: false }]);
    expectOrders("字幕全部刪掉", [{ do: "remove_captions" }]);
    expect(heard("幫我加上字幕").hints[0]).toContain("自動字幕");
  });

  it("標題和片尾：「」裡的字、後面接著的字都可以，標點不會切斷", () => {
    expectOrders("開頭加標題「澎湖，三天兩夜！」", [{ do: "title", text: "澎湖，三天兩夜！" }]);
    expectOrders("前面加上標題 Penghu Trip", [{ do: "title", text: "Penghu Trip" }]);
    expectOrders("標題寫我們的夏天", [{ do: "title", text: "我們的夏天" }]);
    expectOrders("結尾放「下次見」", [{ do: "ending", text: "下次見" }]);
    expectOrders("片尾加上感謝收看的字樣", [{ do: "ending", text: "感謝收看" }]);
    expectOrders("開頭寫『出發』兩個字", [{ do: "title", text: "出發" }]);
    expect(heard("最後加一行字").hints[0]).toContain("謝謝觀看");
    expectOrders(`標題「${"長".repeat(60)}」`, [{ do: "title", text: "長".repeat(40) }]);
  });
});

describe("一次說好幾件、聽不懂的", () => {
  it("照順序列出來；重複的只做一次、改的是同一個東西時後面說的算數", () => {
    expectOrders("幫我剪成 60 秒，然後做成電影風格，再加上標題「夏天」，最後加上謝謝觀看。", [
      { do: "shorten", seconds: 60 }, { do: "style", style: "cinema" }, { do: "title", text: "夏天" }, { do: "ending", text: "謝謝觀看" },
    ]);
    expectOrders("改直式，剪成 30 秒，還是 60 秒好了", [{ do: "format", format: "9:16" }, { do: "shorten", seconds: 60 }]);
    expectOrders("第一段用黑白濾鏡，第二段用暖色濾鏡", [{ do: "filter", filter: "mono", clip: 1 }, { do: "filter", filter: "warm", clip: 2 }]);
    expectOrders("刪掉第 1 段，刪掉第 3 段", [{ do: "delete_clip", clip: 1 }, { do: "delete_clip", clip: 3 }]);
  });

  it("聽不懂的原句留著，聽得懂的照做", () => {
    expect(heard("剪成 60 秒，然後把「小狗」換成貓")).toEqual({ orders: [{ do: "shorten", seconds: 60 }], hints: [], unknown: ["把「小狗」換成貓"] });
    expect(heard("今天天氣真好")).toEqual({ orders: [], hints: [], unknown: ["今天天氣真好"] });
    expect(heard("  ，。 ")).toEqual({ orders: [], hints: [], unknown: [] });
  });
});

describe("一次說太多件", () => {
  it("只列前 12 件，並說還有幾件沒列；剛好 12 件不用說", () => {
    const clips = (count: number) => heard(Array.from({ length: count }, (_, index) => `第 ${index + 1} 段刪掉`).join("，"), { clips: 20 });
    expect(clips(12)).toMatchObject({ orders: { length: 12 }, hints: [] });
    expect(clips(14)).toMatchObject({ orders: { length: 12 }, hints: ["一次最多做 12 件，後面 2 件沒有列進來：這些做完再說一次。"] });
  });
});

describe("容易聽錯的", () => {
  it("只講某一段：不會改到整支", () => {
    for (const text of ["第二段剪短一點", "第 2 段改成 5 秒", "第二段太暗了", "第二段放大", "第二段的前 3 秒剪掉"]) {
      expect(heard(text), text).toEqual({ orders: [], hints: ["只改第 2 段：點那一段，用下面的工具改。"], unknown: [] });
    }
    expectOrders("第三段聲音關掉", [{ do: "sound", change: "mute", clip: 3 }]);
    expectOrders("第一段跟第三段對調", [{ do: "move_clip", clip: 1, to: 3 }, { do: "move_clip", clip: 3, to: 1 }]);
  });

  it("時間：從哪裡開始、剪掉幾秒、不要超過幾秒是三回事", () => {
    expectOrders("從第 10 秒開始", [{ do: "cut", from: 0, to: 10 }]);
    expectOrders("從 0:30 開始到 1:00 結束", [{ do: "cut", from: 0, to: 30 }, { do: "cut", from: 60, to: 200 }]);
    expectOrders("剪掉 20 秒", [{ do: "shorten", seconds: 180 }]);
    expectOrders("不要超過一分鐘", [{ do: "shorten", seconds: 60 }]);
    expectOrders("3到5秒剪掉", [{ do: "cut", from: 3, to: 5 }]);
    expectOrders("把十分精彩的部分留下來", [{ do: "shorten", seconds: 90 }]);
    expect(heard("每張照片 3 秒").hints[0]).toContain("剪接");
  });

  it("改標題的樣子不是把標題寫成「放大一點」；標題裡的字不會被當成指令", () => {
    for (const text of ["標題放大一點", "標題改成紅色", "標題拿掉"]) expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining("點畫面上的標題") as string], unknown: [] });
    expectOrders("標題寫不要錯過", [{ do: "title", text: "不要錯過" }]);
    expectOrders("標題「音樂好大聲，怎麼分享」", [{ do: "title", text: "音樂好大聲，怎麼分享" }]);
    expectOrders("開頭加上澎湖三天兩夜的標題", [{ do: "title", text: "澎湖三天兩夜" }]);
  });

  it("別的地方才有的功能說在哪裡；同一句裡做得到的照做", () => {
    for (const [text, place] of [
      ["換背景音樂", "背景音樂"], ["把背景換成海邊", "去背"], ["英文字幕", "翻譯"], ["復原", "復原"], ["存起來", "匯出"], ["旁白大聲一點", "旁白"], ["剪成五段", "分割"], ["幫我想一個標題", "發文的標題"],
      ["節奏跟著音樂", "卡點"], ["留下有小孩的畫面", "看不懂畫面"], ["去掉雜音", "人聲降噪"], ["最後定格", "速度"],
    ] as const) expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining(place) as string], unknown: [] });
    expect(heard("字幕換成白色字黑色底")).toEqual({ orders: [{ do: "caption_color", color: "white" }], hints: [expect.stringContaining("底色") as string], unknown: [] });
    expect(heard("找玩水的精彩畫面")).toEqual({ orders: [{ do: "shorten", seconds: 90 }], hints: [expect.stringContaining("看不懂畫面") as string], unknown: [] });
    expectOrders("幫我自動剪", [{ do: "shorten", seconds: 90 }]);
  });

  it("聲音和音樂一起說；說話的人用別的詞接下去", () => {
    expectOrders("聲音跟音樂都小一點", [{ do: "sound", change: "softer" }, { do: "music", change: "softer" }]);
    expectOrders("講話太小聲了", [{ do: "sound", change: "louder" }]);
    expectOrders("小孩一直在畫面邊邊，放中間", [{ do: "follow" }]);
    expectOrders("字幕擋到臉了，往下移", [{ do: "caption_place", place: "lower" }]);
  });

  it("前一句在講字幕、音樂，下一句完全是別的事：老實說聽不懂，不要硬接成在講字幕", () => {
    expect(heard("字幕放大一點，幫我訂便當")).toEqual({ orders: [{ do: "caption_size", change: "bigger" }], hints: [], unknown: ["幫我訂便當"] });
    expect(heard("音樂小聲一點，跳舞給我看")).toEqual({ orders: [{ do: "music", change: "softer" }], hints: [], unknown: ["跳舞給我看"] });
    // 真的在講同一件事的還是接得起來。
    expect(heard("字幕放大、加粗")).toEqual({ orders: [{ do: "caption_size", change: "bigger" }], hints: [expect.stringContaining("粗體") as string], unknown: [] });
    expect(heard("音樂小聲一點，換一首")).toEqual({ orders: [{ do: "music", change: "softer" }], hints: [expect.stringContaining("背景音樂") as string], unknown: [] });
    // 只提到、沒說要怎樣：說可以怎麼說。
    for (const text of ["字幕怪怪的", "音樂怪怪的"]) expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining("要怎麼改") as string], unknown: [] });
  });

  it("節奏快慢由風格決定：沒說長度就剪短一點，說了就照說的", () => {
    expectOrders("太無聊了，節奏快一點", [{ do: "shorten", seconds: 90 }, { do: "style", style: "viral" }]);
    expectOrders("節奏快一點，剪成 30 秒", [{ do: "shorten", seconds: 30 }, { do: "style", style: "viral" }]);
    expectOrders("剪成 60 秒，節奏太快了", [{ do: "shorten", seconds: 60 }, { do: "style", style: "cinema" }]);
    expect(heard("節奏慢一點").hints[0]).toContain("連長度一起說");
  });
});

describe("沒有標點的一長串（用講的常常這樣）", () => {
  const shorter = (seconds: number): Order => ({ do: "shorten", seconds });
  const cut = (from: number, to: number): Order => ({ do: "cut", from, to });
  const bigger: Order = { do: "caption_size", change: "bigger" };
  const softer: Order = { do: "music", change: "softer" };
  const warm: Order = { do: "filter", filter: "warm" };
  const portrait: Order = { do: "format", format: "9:16" };

  it("一件一件都聽到，不會只做第一件", () => {
    const sentences: Array<[string, Order[]]> = [
      ["幫我把前面三秒剪掉然後字幕放大顏色暖一點", [cut(0, 3), bigger, warm]],
      ["前面三秒剪掉字幕放大音樂小聲一點", [cut(0, 3), bigger, softer]],
      ["剪成六十秒做成直式字幕大一點", [shorter(60), portrait, bigger]],
      ["剪成一分鐘音樂大聲一點畫面調亮一點", [shorter(60), { do: "music", change: "louder" }, { do: "brighten" }]],
      ["做成三十秒的直式vlog音樂小聲一點", [shorter(30), portrait, { do: "style", style: "vlog" }, softer]],
      ["把空白剪掉字幕放大", [{ do: "remove_silence" }, bigger]],
      ["畫面調亮一點不要晃", [{ do: "brighten" }, { do: "steady" }]],
      ["防手震跟調亮", [{ do: "steady" }, { do: "brighten" }]],
      ["字幕改黃色放大一點往上一點", [bigger, { do: "caption_place", place: "higher" }, { do: "caption_color", color: "yellow" }]],
      ["開頭加標題澎湖三天兩夜最後加上謝謝觀看", [{ do: "title", text: "澎湖三天兩夜" }, { do: "ending", text: "謝謝觀看" }]],
      ["開頭加標題第一次剪影片字幕放大", [{ do: "title", text: "第一次剪影片" }, bigger]],
      ["重新剪一次短一點", [{ do: "again" }, shorter(90)]],
      ["剪成 60 秒 字幕放大", [shorter(60), bigger]],
      ["好我想要把它剪成三十秒左右的直式影片然後配色弄得暖一點字幕要大一點謝謝", [shorter(30), portrait, warm, bigger]],
    ];
    for (const [sentence, orders] of sentences) expectOrders(sentence, orders);
  });

  it("講了兩段：各做各的，不會兩段都做一樣的事", () => {
    const sentences: Array<[string, Order[]]> = [
      ["把第三段刪掉第二段快一點", [{ do: "delete_clip", clip: 3 }, { do: "speed", rate: 1.25, clip: 2 }]],
      ["第一段慢一點第二段快一點", [{ do: "speed", rate: 0.75, clip: 1 }, { do: "speed", rate: 1.25, clip: 2 }]],
      ["第 2 段刪掉 第 3 段放慢", [{ do: "delete_clip", clip: 2 }, { do: "speed", rate: 0.75, clip: 3 }]],
      ["第一二段刪掉", [{ do: "delete_clip", clip: 1 }, { do: "delete_clip", clip: 2 }]],
      ["第一段跟最後一段刪掉", [{ do: "delete_clip", clip: 1 }, { do: "delete_clip", clip: 5 }]],
      ["倒數第二段刪掉", [{ do: "delete_clip", clip: 4 }]],
      ["第二段到第四段刪掉", [2, 3, 4].map((clip) => ({ do: "delete_clip", clip }))],
    ];
    for (const [sentence, orders] of sentences) expectOrders(sentence, orders);
    expect(heard("第二段調亮一點第三段刪掉")).toEqual({ orders: [{ do: "delete_clip", clip: 3 }], hints: ["只改第 2 段：點那一段，用下面的工具改。"], unknown: [] });
  });

  it("前面幾秒和後面幾秒一起說", () => {
    for (const sentence of ["剪掉前三秒跟後五秒", "前面三秒跟最後五秒剪掉", "剪掉前三秒後面五秒也剪掉", "前 3 秒剪掉 後 5 秒也剪掉"]) expectOrders(sentence, [cut(0, 3), cut(195, 200)]);
    expectOrders("前半段剪掉", [cut(0, 100)]);
  });

  it("兩樣東西一起說：都要做", () => {
    for (const sentence of ["字幕不要音樂也不要", "字幕跟音樂都不要", "字幕、音樂都不要", "不要字幕，還有音樂"]) expectOrders(sentence, [{ do: "remove_captions" }, { do: "music", change: "remove" }]);
    expectOrders("剪掉空白和拍壞的", [{ do: "remove_silence" }, { do: "remove_bad" }]);
  });

  it("一件事不會被切成兩件", () => {
    const sentences: Array<[string, Order[]]> = [
      ["字幕不要放太大", [{ do: "caption_size", change: "smaller" }]],
      ["把不好看的畫面刪掉", [{ do: "remove_bad" }]],
      ["畫面太暗的地方調亮", [{ do: "brighten" }]],
      ["精彩的地方剪成一分鐘", [shorter(60)]],
      ["太小聲的音樂大聲一點", [{ do: "music", change: "louder" }]],
      ["加快影片速度", [{ do: "speed", rate: 1.25 }]],
      ["加轉場不要太花", [{ do: "transitions", transition: "cut.dissolve" }]],
      ["開頭寫我們的第一支影片", [{ do: "title", text: "我們的第一支影片" }]],
      ["音樂小聲一點，不要蓋過講話的聲音", [softer]],
      ["剪掉最後一段", [{ do: "delete_clip", clip: 5 }]],
    ];
    for (const [sentence, orders] of sentences) expectOrders(sentence, orders);
  });

  it("只講某一段、某幾秒：後面沒再說一次的，也不會改到整支", () => {
    for (const text of ["第二段太暗，調亮一點", "第二段太暗調亮一點"]) expect(heard(text), text).toEqual({ orders: [], hints: ["只改第 2 段：點那一段，用下面的工具改。"], unknown: [] });
    expect(heard("這段太暗調亮一點")).toEqual({ orders: [], hints: [expect.stringContaining("是哪一段") as string], unknown: [] });
    expect(heard("前面三秒調亮一點")).toEqual({ orders: [], hints: [expect.stringContaining("在播放頭分割") as string], unknown: [] });
    expectOrders("這段影片剪成一分鐘", [shorter(60)]);
    // 沒說要怎樣：不要猜成「剪成 5 秒」。
    expect(heard("前面五秒")).toEqual({ orders: [], hints: [], unknown: ["前面五秒"] });
  });

  it("說到一半改口：後面的算數；客氣話、語助詞不算", () => {
    for (const text of ["剪成一分鐘不對剪成三十秒", "剪成一分鐘 我是說三十秒", "嗯那個幫我剪成三十秒謝謝"]) expectOrders(text, [shorter(30)]);
    expect(heard("幫我加個濾鏡謝謝").hints[0]).toContain("要哪一種濾鏡");
    expectOrders("最後再加上謝謝觀看", [{ do: "ending", text: "謝謝觀看" }]);
    expectOrders("最後加上謝謝", [{ do: "ending", text: "謝謝" }]);
  });

  it("夾在中間、聽不懂的那一件也會說出來", () => {
    expect(heard("字幕放大幫我訂便當")).toEqual({ orders: [bigger], hints: [], unknown: ["幫我訂便當"] });
    expect(heard("剪成一分鐘有海的地方要留著音樂小聲一點")).toEqual({ orders: [shorter(60), softer], hints: [expect.stringContaining("看不懂畫面") as string], unknown: [] });
  });

  it("很長的一段話也很快", () => {
    const long = "把第三段刪掉第二段快一點字幕放大往上移音樂小聲一點畫面調亮一點不要晃加上轉場剪成一分鐘做成直式配色暖一點".repeat(6).slice(0, 300);
    const start = performance.now();
    expect(heard(long).orders.length).toBeGreaterThan(8);
    // 邊打字邊聽：每按一個鍵都會重新聽一次整段話。
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("orderText", () => {
  it("每一種都有給人看的說明", () => {
    const sentences = [
      "剪成 60 秒，換一版，前面 3 秒剪掉，刪掉第 2 段，第三段移到最前面，照時間排，拍壞的刪掉，空白剪掉，電影感，改直式，跟著人，黑白濾鏡",
      "加上轉場，第二段 2 倍速，防手震，調亮一點，照片慢慢拉近，標題「夏天」，結尾「再見」，字幕大一點，字幕放上面，字幕黃色，字幕逐字變色，字幕刪掉",
      "音樂小聲一點，聲音關掉",
    ];
    const orders = sentences.flatMap((sentence) => {
      const { orders: found, hints, unknown } = heard(sentence);
      expect({ hints, unknown }).toEqual({ hints: [], unknown: [] });
      return found;
    });
    expect(orders.map(orderText)).toEqual([
      "挑精彩的，剪成 1 分鐘", "重新挑畫面，換一版短影音", "剪掉 0:00 到 0:03", "刪掉第 2 段", "第 3 段移到第 1 個", "照拍攝時間排順序",
      "剪掉拍壞的畫面（太暗、晃得厲害、模糊）", "剪掉沒講話的空白", "套用「電影感」風格", "畫面改成 9:16 直式（TikTok、Reels、Shorts、限時動態）", "畫面對著人", "整支用「黑白」濾鏡",
      "每個換畫面的地方放「交叉溶解」轉場", "第 2 段改成 2 倍", "防手震", "自動調亮度、顏色", "每張照片慢慢推近", "開頭加標題「夏天」", "最後加上「再見」", "字幕放大", "字幕放上面", "字幕改成黃色", "字幕講到哪個字就變色", "刪掉全部字幕",
      "背景音樂小聲一點", "影片原本的聲音關掉",
    ]);
  });
});

describe("改同一個東西：後面說的算數", () => {
  it("風格、同一段的濾鏡只留最後說的；剪掉哪裡、刪哪幾段都留著", () => {
    const orders: Order[] = [
      { do: "style", style: "vlog" }, { do: "filter", filter: "warm", clip: 2 }, { do: "delete_clip", clip: 1 }, { do: "delete_clip", clip: 3 }, { do: "filter", filter: "mono", clip: 2 },
      { do: "filter", filter: "cool" }, { do: "style", style: "cinema" }, { do: "delete_clip", clip: 3 },
    ];
    expect(lastSaid(orders)).toEqual([
      { do: "delete_clip", clip: 1 }, { do: "filter", filter: "mono", clip: 2 }, { do: "filter", filter: "cool" }, { do: "style", style: "cinema" }, { do: "delete_clip", clip: 3 },
    ]);
  });
});

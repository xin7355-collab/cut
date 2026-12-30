import { ORDER_FILTERS, ORDER_FORMATS, ORDER_STYLES, ORDER_TRANSITIONS, type FilmFacts, type Order } from "@cut/director-protocol";
import { describe, expect, it } from "vitest";
import { FILTER_PRESETS } from "./color";
import { EDIT_STYLES } from "./editStyles";
import { hear, lastSaid, ORDER_EXAMPLES, orderText } from "./orders";
import { CANVAS_FORMATS } from "./placement";
import { TRANSITION_CHOICES } from "./transitions";

const FILM: FilmFacts = { seconds: 200, clips: 5, captions: true, music: true };
/** 有「只是在說明」的才列 talk：沒寫就是沒有。 */
function heard(sentence: string, film: Partial<FilmFacts> = {}) {
  const { talk, ...rest } = hear(sentence, { ...FILM, ...film });
  return talk.length ? { ...rest, talk } : rest;
}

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
    expect(heard("音樂換成周杰倫的歌")).toEqual({ orders: [], hints: [expect.stringContaining("背景音樂") as string], unknown: [] });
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

  it("說個大概的：取中間；「一分二十」少說了秒", () => {
    for (const [text, seconds] of [["五六秒", 5.5], ["三四十秒", 35], ["十幾秒", 15], ["兩分多鐘", 150], ["一分二十", 80]] as const) expectOrders(`剪成${text}`, [{ do: "shorten", seconds }]);
    expectOrders("太長了，砍半", [{ do: "shorten", seconds: 100 }]);
  });

  it("平台、形狀、風格", () => {
    for (const [text, format] of [["改成直式", "9:16"], ["我要上傳抖音", "9:16"], ["做成 YouTube Shorts", "9:16"], ["橫的", "16:9"], ["變成正方形", "1:1"], ["IG 貼文用的", "4:5"], ["四比三", "4:3"], ["發限時動態", "9:16"]] as const) {
      expectOrders(text, [{ do: "format", format }]);
    }
    for (const [text, style] of [["有電影感", "cinema"], ["做成廣告", "ad"], ["美食風格", "food"], ["親子回憶的感覺", "family"], ["搞笑一點", "funny"], ["可愛一點", "funny"], ["新聞風", "news"], ["生活紀錄風", "daily"], ["熱血一點", "sport"], ["旅遊風", "cinema"],
      // 說的是感覺，不是要換成那個平台的比例。
      ["像抖音那種", "viral"], ["要像電視廣告那樣有質感", "ad"]] as const) {
      expectOrders(text, [{ do: "style", style }]);
    }
    expect(heard("換個風格").hints[0]).toContain("電影感、Vlog");
    for (const text of ["換一版", "這個不滿意", "再試一次"]) expectOrders(text, [{ do: "again" }]);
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

  it("先說在哪一頭、再說剪幾秒：剪那一頭，不是整支重剪成短一點", () => {
    const front = (seconds: number): Order[] => [{ do: "cut", from: 0, to: seconds }];
    const back = (seconds: number): Order[] => [{ do: "cut", from: 200 - seconds, to: 200 }];
    for (const text of ["前面剪掉五秒", "前面剪五秒", "把開頭剪掉 5 秒", "開頭太長，剪掉 5 秒", "開頭太長剪掉 5 秒", "開頭那邊我在講廢話，剪掉 5 秒"]) expectOrders(text, front(5));
    for (const text of ["後面剪掉十秒", "尾巴剪掉 10 秒", "最後剪掉大概十秒", "後面太長了，剪掉 10 秒", "最後那邊都在晃，剪掉十秒"]) expectOrders(text, back(10));
    for (const text of ["頭尾各剪掉 3 秒", "頭跟尾都剪掉三秒", "前面拿掉三秒後面拿掉三秒"]) expectOrders(text, [...front(3), ...back(3)]);
    // 沒說幾秒、或只說剪成幾秒：問要剪掉多少，不能動整支。
    for (const text of ["剪掉開頭", "前面太長了", "後面剪短一點", "前面剪成五秒", "中間剪掉五秒"]) expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining("要剪掉幾秒") as string], unknown: [] });
    expect(heard("第二段前面剪掉三秒").hints).toEqual(["只改第 2 段：點那一段，用下面的工具改。"]);
    expectOrders("最後剪成一分鐘", [{ do: "shorten", seconds: 60 }]);
  });

  it("第幾段：刪掉、搬位置（插在前面、後面要算對）", () => {
    expectOrders("刪掉第 2 段", [{ do: "delete_clip", clip: 2 }]);
    expectOrders("最後一段不要", [{ do: "delete_clip", clip: 5 }]);
    expectOrders("開頭那段拿掉", [{ do: "delete_clip", clip: 1 }]);
    for (const text of ["第三段移到最前面", "第三段拉到最前面"]) expectOrders(text, [{ do: "move_clip", clip: 3, to: 1 }]);
    expectOrders("第一個片段放到最後", [{ do: "move_clip", clip: 1, to: 5 }]);
    expectOrders("4跟5換一下", [{ do: "move_clip", clip: 4, to: 5 }, { do: "move_clip", clip: 5, to: 4 }]);
    expectOrders("把第 4 段放到第 2 段前面", [{ do: "move_clip", clip: 4, to: 2 }]);
    expectOrders("把第 2 段放到第 4 段前面", [{ do: "move_clip", clip: 2, to: 3 }]);
    expectOrders("把第 5 段移到第 2 段後面", [{ do: "move_clip", clip: 5, to: 3 }]);
    expectOrders("第二段移到第四個", [{ do: "move_clip", clip: 2, to: 4 }]);
    const both: Order[] = [{ do: "delete_clip", clip: 2 }, { do: "delete_clip", clip: 3 }];
    for (const text of ["第 2、3 段不要", "刪掉第二段和第三段", "把第二跟第三段刪掉", "第 2 段、第 3 段拿掉"]) expectOrders(text, both);
    expectOrders("第 2 到第 4 段刪掉", [...both, { do: "delete_clip", clip: 4 }]);
  });

  it("拍壞的、空白、順序", () => {
    expectOrders("把太暗、模糊的刪掉", [{ do: "remove_bad", kinds: ["dark", "blurry"] }]);
    expectOrders("拍壞的地方剪掉", [{ do: "remove_bad" }]);
    expectOrders("沒講話的地方剪掉", [{ do: "remove_silence" }]);
    expectOrders("去掉停頓", [{ do: "remove_silence" }]);
    for (const text of ["照拍攝時間排好", "順序亂掉了幫我排好"]) expectOrders(text, [{ do: "sort_by_time" }]);
    expect(heard("把嗯嗯啊啊的剪掉").hints[0]).toContain("AI 剪輯導演");
  });

  it("說了哪一種拍壞的，就只剪那一種；分兩句說是都要，不是改口", () => {
    expectOrders("晃的刪掉，太暗的調亮", [{ do: "remove_bad", kinds: ["shaky"] }, { do: "brighten" }]);
    expectOrders("晃的刪掉，模糊的也刪掉", [{ do: "remove_bad", kinds: ["shaky", "blurry"] }]);
    expectOrders("晃的刪掉，拍壞的都刪掉", [{ do: "remove_bad" }]);
    expectOrders("沒對焦的那段刪掉", [{ do: "remove_bad", kinds: ["blurry"] }]);
  });

  it("第幾段以後、以前、開始；從後面數超過了，留著數字才說得出「現在只有幾段」", () => {
    const gone = (...clips: number[]) => clips.map((clip): Order => ({ do: "delete_clip", clip }));
    expectOrders("第二段以後都不要", gone(3, 4, 5));
    expectOrders("第三段以前刪掉", gone(1, 2));
    expectOrders("第二段開始都刪掉", gone(2, 3, 4, 5));
    expectOrders("倒數第二段刪掉", gone(2), { clips: 1 });
  });

  it("兩個地方說了不同的事：不會兩邊都剪；加起來是整支就不剪", () => {
    expect(heard("前半段調成黑白，後半段刪掉")).toEqual({ orders: [{ do: "cut", from: 100, to: 200 }], hints: [expect.stringContaining("在播放頭分割") as string], unknown: [] });
    expect(heard("前面三秒調亮最後五秒刪掉")).toMatchObject({ orders: [{ do: "cut", from: 195, to: 200 }], hints: [expect.stringContaining("在播放頭分割")] });
    for (const text of ["0到200秒剪掉", "前面一百秒跟後面一百秒都剪掉"]) expect(heard(text), text).toMatchObject({ orders: [], hints: ["整支都剪掉就沒有影片了。"] });
  });

  it("拍重複的要使用者自己挑：說去哪裡勾，不要說會剪掉", () => {
    for (const text of ["重複的畫面拿掉", "同樣的畫面拍了三次，留最好的那次"]) expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining("找出拍壞的畫面") as string], unknown: [] });
    expect(heard("模糊的還有重複的都刪掉")).toEqual({ orders: [{ do: "remove_bad", kinds: ["blurry"] }], hints: [expect.stringContaining("拍重複的") as string], unknown: [] });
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

  it("換畫面的樣子，用自己的話說也聽得懂", () => {
    for (const [text, transition] of [
      ["段落和段落中間，要慢慢暗掉、再慢慢亮起來", "luma_fade"], ["換景的地方慢慢融過去就好", "cut.dissolve"], ["換場像卡通那樣一個圈圈打開", "cut.circle"], ["現在的轉場不要了", "none"], ["轉場接得順一點", "cut.dissolve"],
    ] as const) expect(heard(text).orders, text).toEqual([{ do: "transitions", transition }]);
  });

  it("畫面上選項的名字照著打，加不加「」都可以：不是要寫的標題", () => {
    expectOrders("用「淡出淡入」轉場", [{ do: "transitions", transition: "luma_fade" }]);
    expectOrders("選「電影感」", [{ do: "style", style: "cinema" }]);
    expectOrders("開頭寫「電影感」", [{ do: "title", text: "電影感" }]);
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

  it("並排：整支的照片，或緊接著的兩段；做不到的說怎麼做", () => {
    for (const text of ["直的照片兩兩並排", "照片兩張兩張並排", "把照片並排", "把直的照片拼在一起", "照片一張一張的好無聊，兩兩並排"]) expectOrders(text, [{ do: "side_by_side" }]);
    for (const text of ["第二段和第三段並排", "把第 2、3 段並排", "第 2 段和後面那段並排"]) expectOrders(text, [{ do: "side_by_side", clip: 2 }]);
    expectOrders("直的照片兩兩並排，字幕放大", [{ do: "side_by_side" }, { do: "caption_size", change: "bigger" }]);
    const hint = (text: string, said: string) => expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining(said) as unknown], unknown: [] });
    hint("第一段和第三段並排", "緊接著的兩段");
    hint("幫我做前後對比", "標上文字");
    hint("不要並排", "拆開");
    // 說的是顏色的對比，不是兩個畫面對比。
    expectOrders("對比強一點", [{ do: "filter", filter: "punchy" }]);
  });

  it("音樂和原本的聲音分開；「太小聲」是要大聲一點", () => {
    expectOrders("音樂小聲一點", [{ do: "music", change: "softer" }]);
    expectOrders("音樂太大聲了", [{ do: "music", change: "softer" }]);
    expectOrders("配樂拿掉", [{ do: "music", change: "remove" }]);
    expectOrders("聲音太小了", [{ do: "sound", change: "louder" }]);
    expectOrders("原本的聲音關掉", [{ do: "sound", change: "mute" }]);
    expectOrders("音樂小一點，聲音大一點", [{ do: "music", change: "softer" }, { do: "sound", change: "louder" }]);
  });

  it("說了是哪一段的，就不用猜整支；整支和那一段都說了要怎樣，兩件都做", () => {
    expectOrders("他講話超小聲，第四段聲音大一點", [{ do: "sound", change: "louder", clip: 4 }]);
    expectOrders("原本的聲音關掉，第二段大聲一點", [{ do: "sound", change: "mute" }, { do: "sound", change: "louder", clip: 2 }]);
    expectOrders("速度快一點，第二段慢動作", [{ do: "speed", rate: 1.25 }, { do: "speed", rate: 0.5, clip: 2 }]);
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
    for (const off of ["字幕不要逐字變色", "字幕那個變色的功能幫我關掉", "字不要一直變色"]) expectOrders(off, [{ do: "word_by_word", on: false }]);
    expectOrders("字幕全部刪掉", [{ do: "remove_captions" }]);
    expect(heard("幫我加上字幕").hints[0]).toContain("自動字幕");
  });

  it("重點字：用不同的說法都知道要放大、變色；顏色、大小一起說是同一件事", () => {
    const key = (more: Partial<Extract<Order, { do: "key_words" }>> = {}): Order[] => [{ do: "key_words", on: true, ...more }];
    for (const text of ["重點字放大", "重點字放大變色", "把字幕的重點標出來", "關鍵字變色", "重要的字放大", "自動挑重點字", "幫我挑重點字", "強調重點", "加重點字", "字幕要有重點", "每個重點都放大", "講到重點的時候字放大", "重點用不同顏色"]) expectOrders(text, key());
    for (const text of ["重點字變紅色", "重點字用紅色", "重點用紅色標出來", "重點字放大，變紅色", "重點字變藍色，不對，紅色", "重點字不要黃色的，用紅色"]) expectOrders(text, key({ color: "red" }));
    for (const text of ["重點字大一點", "重點字不夠明顯", "重點字太小"]) expectOrders(text, key({ size: "bigger" }));
    expectOrders("重點字太大了", key({ size: "smaller" }));
    for (const text of ["重點字變紅色，大一點", "重點字大一點，變紅色"]) expectOrders(text, key({ color: "red", size: "bigger" }));
    expectOrders("重點字放大，剪成 30 秒", [...key(), { do: "shorten", seconds: 30 }]);
    expectOrders("剪成三十秒字幕放大一點重點字變紅色", [{ do: "shorten", seconds: 30 }, { do: "caption_size", change: "bigger" }, ...key({ color: "red" })]);
    expectOrders("重點字放大，往上移", [...key(), { do: "caption_place", place: "higher" }]);
    // 前一句沒說「重點字」三個字，接著說的顏色還是它的，不是整句字幕的。
    expectOrders("把字幕的重點標出來，用紅色", key({ color: "red" }));
    expect(heard("價錢放大，變紅色").orders).toEqual(key({ color: "red" }));
    expectOrders("像網紅那樣重點字變大", [{ do: "style", style: "viral" }, ...key()]);
    // 只放大價錢做不到：照做，並說別的也會。
    for (const text of ["價錢的字放大", "字幕裡的數字放大", "強調價錢"]) expect(heard(text), text).toEqual({ orders: key(), hints: [expect.stringContaining("地名") as string], unknown: [] });
  });

  it("重點字不要了：只拿掉重點字，不會把整支字幕刪掉、也不會重新剪片", () => {
    const off: Order[] = [{ do: "key_words", on: false }];
    for (const text of ["重點字拿掉", "不要重點字", "重點字不要", "重點字不要放大", "取消重點字", "重點字關掉", "字幕的重點不要標了", "字幕不要重點字", "字幕留著，重點字不要", "重點字變紅色，算了，不要重點字"]) expectOrders(text, off);
    expectOrders("重點字跟字幕都拿掉", [...off, { do: "remove_captions" }]);
    expectOrders("字幕放大，算了，不要字幕", [{ do: "caption_size", change: "bigger" }, { do: "remove_captions" }]);
  });

  it("自己指定哪幾個字、別的樣子：說去哪裡弄；說的是畫面、內容的重點，不是字", () => {
    const hint = (text: string, said: string) => expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining(said) as string], unknown: [] });
    for (const text of ["把「免費」放大", "把免費兩個字放大", "第二句的重點字放大", "第二段的重點字拿掉"]) hint(text, "「逐句」");
    for (const text of ["重點字加底線", "重點字用粗體", "重點字閃一下", "重點字怎麼改"]) hint(text, "「樣式」");
    for (const text of ["重點字不要黃色", "黃色的重點字看不清楚"]) hint(text, "什麼顏色");
    hint("標題的重點字放大", "點畫面上的標題");
    hint("把重點畫面放大", "點那一段");
    for (const text of ["只留重點", "挑重點", "剪重點就好", "幫我剪出重點"]) expectOrders(text, [{ do: "shorten", seconds: 90 }]);
    expectOrders("抓重點剪成 30 秒", [{ do: "shorten", seconds: 30 }]);
    expectOrders("重點的地方慢動作", [{ do: "speed", rate: 0.5 }]);
    expectOrders("重點是小朋友要在中間", [{ do: "follow" }]);
    expectOrders("重點是字幕要放大", [{ do: "caption_size", change: "bigger" }]);
    for (const text of ["重點放在海邊", "這支影片沒有重點"]) expect(heard(text), text).toEqual({ orders: [], hints: [], unknown: [text] });
  });

  it("標題和片尾：「」裡的字、後面接著的字都可以，標點不會切斷", () => {
    expectOrders("開頭加標題「澎湖，三天兩夜！」", [{ do: "title", text: "澎湖，三天兩夜！" }]);
    expectOrders("前面加上標題 Penghu Trip", [{ do: "title", text: "Penghu Trip" }]);
    expectOrders("標題寫我們的夏天", [{ do: "title", text: "我們的夏天" }]);
    expectOrders("結尾放「下次見」", [{ do: "ending", text: "下次見" }]);
    expectOrders("片尾加上感謝收看的字樣", [{ do: "ending", text: "感謝收看" }]);
    expectOrders("開頭寫『出發』兩個字", [{ do: "title", text: "出發" }]);
    expect(heard("最後加一行字").hints[0]).toContain("謝謝觀看");
    // 接著說的「字」是標題的字，不是字幕。
    expect(heard("標題寫「出發」，然後字體大一點")).toEqual({ orders: [{ do: "title", text: "出發" }], hints: [expect.stringContaining("點畫面上的標題") as string], unknown: [] });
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

  it("一條一條列、「長度：60 秒」這種寫法", () => {
    expectOrders("1.照日期排 2.糊掉的丟掉 3.剪成一分鐘", [{ do: "sort_by_time" }, { do: "remove_bad", kinds: ["blurry"] }, { do: "shorten", seconds: 60 }]);
    expectOrders("長度：60秒，比例：直式，字幕：大一點", [{ do: "shorten", seconds: 60 }, { do: "format", format: "9:16" }, { do: "caption_size", change: "bigger" }]);
    expectOrders("我要改兩個地方：字幕放大，音樂小聲一點", [{ do: "caption_size", change: "bigger" }, { do: "music", change: "softer" }]);
  });

  it("聽寫常見的同音字", () => {
    const sentences: Array<[string, Order[]]> = [
      ["自幕放大", [{ do: "caption_size", change: "bigger" }]], ["專場用淡出淡入", [{ do: "transitions", transition: "luma_fade" }]], ["第一段跟第三段對掉", [{ do: "move_clip", clip: 1, to: 3 }, { do: "move_clip", clip: 3, to: 1 }]],
      ["因樂小聲一點", [{ do: "music", change: "softer" }]], ["騙尾寫「謝謝」", [{ do: "ending", text: "謝謝" }]], ["第五斷拿掉", [{ do: "delete_clip", clip: 5 }]], ["減成一分鐘", [{ do: "shorten", seconds: 60 }]],
    ];
    for (const [sentence, orders] of sentences) expectOrders(sentence, orders);
  });

  it("聽不懂的原句留著，聽得懂的照做", () => {
    expect(heard("剪成 60 秒，然後把「小狗」換成貓")).toEqual({ orders: [{ do: "shorten", seconds: 60 }], hints: [], unknown: ["把「小狗」換成貓"] });
    // 只是在說明、聊天的分開列：不是「沒照做」，但也不能不見。
    expect(heard("今天天氣真好")).toEqual({ orders: [], hints: [], unknown: [], talk: ["今天天氣真好"] });
    expect(heard("我兒子今天畢業，字幕放大，幫我訂便當")).toEqual({ orders: [{ do: "caption_size", change: "bigger" }], hints: [], unknown: ["幫我訂便當"], talk: ["我兒子今天畢業"] });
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
      ["換成我自己的音樂", "背景音樂"], ["把背景換成海邊", "去背"], ["英文字幕", "翻譯"], ["復原", "復原"], ["存起來", "匯出"], ["旁白大聲一點", "旁白"], ["剪成五段", "分割"], ["幫我想一個標題", "發文的標題"],
      ["節奏跟著音樂", "卡點"], ["留下有小孩的畫面", "看不懂畫面"], ["去掉雜音", "人聲降噪"], ["最後定格", "速度"],
      ["畫面填滿", "點那一段"], ["拉近一點", "慢慢推近"], ["片頭放店名", "標題要寫什麼"], ["只要小孩笑的地方", "看不懂畫面"], ["留下有笑的鏡頭", "看不懂畫面"], ["切蛋糕那幕放最前面", "看不懂畫面"], 
      ["檢查一下影片有沒有問題", "輸出前先檢查"], ["看看有沒有哪裡怪怪的", "輸出前先檢查"], ["中間的黑畫面拿掉", "輸出前先檢查"], ["中間有黑畫面", "輸出前先檢查"], ["字幕會不會被按鈕擋住", "輸出前先檢查"], ["檢查一下哪些拍壞了", "找出拍壞的畫面"],
      ["幫我寫旁白稿", "請 AI 寫"], ["打開提詞機", "請 AI 寫"], ["我想看著稿子唸", "請 AI 寫"], ["幫我寫稿", "請 AI 寫"], ["稿子捲太快了", "請 AI 寫"], ["幫我錄一段旁白", "可以調大小聲"],
      ["標題放在人後面", "大字躲在人後面"], ["讓字躲在人的背後", "大字躲在人後面"], ["字卡放到我後面", "大字躲在人後面"],
    ] as const) expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining(place) as string], unknown: [] });
    expect(heard("字幕換成白色字黑色底")).toEqual({ orders: [{ do: "caption_color", color: "white" }], hints: [expect.stringContaining("底色") as string], unknown: [] });
    expect(heard("找玩水的精彩畫面")).toEqual({ orders: [{ do: "shorten", seconds: 90 }], hints: [expect.stringContaining("看不懂畫面") as string], unknown: [] });
    expectOrders("幫我自動剪", [{ do: "shorten", seconds: 90 }]);
  });

  it("遮臉：全部、別人的、不要遮；手機認不出誰是誰、不會自己找車牌，要說去哪裡弄", () => {
    const hide = (who: "all" | "others" | "none", look?: "blur" | "solid"): Order[] => [{ do: "hide_faces", who, ...(look ? { look } : {}) }];
    for (const text of ["把臉遮起來", "臉都打馬賽克", "所有人的臉打上馬賽克", "人臉打碼", "每個人的臉都遮住", "幫我把臉遮一下", "臉馬賽克一下", "可以幫我遮臉嗎", "遮一下臉"]) expectOrders(text, hide("all"));
    for (const text of ["路人打馬賽克", "路人的臉遮起來", "把別人的臉遮住", "除了我以外的臉都遮起來", "旁邊的人打馬賽克", "後面的人臉遮掉", "其他人的臉都遮起來", "把不認識的人遮起來", "多餘的人遮掉", "不要的人遮掉", "把入鏡的人遮起來", "主角不要遮路人要遮"]) expectOrders(text, hide("others"));
    expectOrders("路人的臉模糊掉", hide("others", "blur"));
    expectOrders("把臉弄糊", hide("all", "blur"));
    expectOrders("臉塗黑", hide("all", "solid"));
    for (const text of ["馬賽克拿掉", "不要馬賽克", "取消馬賽克", "臉不要遮了", "臉不用遮", "臉的馬賽克全部拿掉", "拿掉臉上的馬賽克", "沒有要遮臉", "別遮臉"]) expectOrders(text, hide("none"));
    // 聽成「不要遮了」臉會露出來：同一句裡剛好有「不要」「刪掉」的不能算。
    for (const text of ["臉遮起來不要露出來", "臉打馬賽克不要露出來"]) expectOrders(text, hide("all"));
    expectOrders("臉遮掉刪掉第三段", [...hide("all"), { do: "delete_clip", clip: 3 }]);
    expect(heard("不要聲音遮臉").orders).toEqual(hide("all"));
    expect(heard("不要把臉遮住")).toEqual({ orders: [], hints: [], unknown: ["不要把臉遮住"] });
    expectOrders("剪成 30 秒，路人的臉遮起來，加輕快的音樂", [{ do: "shorten", seconds: 30 }, ...hide("others"), { do: "song", mood: "happy" }]);
    const hint = (text: string, place: string) => expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining(place) as string], unknown: [] });
    for (const text of ["車牌碼一下", "門牌遮起來", "把地址遮住", "電話號碼打馬賽克", "後面的招牌遮掉"]) hint(text, "遮別的東西");
    for (const text of ["小朋友的臉遮起來", "把我的臉打馬賽克", "客人的臉都要遮住", "第 2 段的臉遮起來", "我女兒的臉不要遮", "路人的馬賽克拿掉", "其他人不用遮"]) hint(text, "認不出誰是誰");
    for (const text of ["馬賽克大一點", "馬賽克太小了", "馬賽克不要太大"]) hint(text, "遮多大");
    for (const text of ["打馬賽克", "加馬賽克", "遮一下"]) hint(text, "要遮什麼");
    // 整個修掉還是做不到。
    for (const text of ["把路人 P 掉", "後面的垃圾桶弄不見", "把電線修掉"]) hint(text, "整個修掉");
  });

  it("「字幕遮到臉」說的是字幕，不是要遮臉；標題遮到人是要搬開，不是標題要寫「遮到人了」", () => {
    for (const cover of ["遮住", "遮到", "擋住", "蓋到"]) {
      expectOrders(`字幕${cover}臉了，往下移`, [{ do: "caption_place", place: "lower" }]);
      for (const text of [`標題${cover}人了`, `字卡${cover}他的臉`]) expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining("點畫面上的標題") as string], unknown: [] });
    }
    expectOrders("字幕放下面，不要遮住臉", [{ do: "caption_place", place: "bottom" }]);
    expectOrders("標題寫「遮住的臉」", [{ do: "title", text: "遮住的臉" }]);
  });

  it("拍模糊的人要刪掉：不能聽成「不要遮了」，臉會露出來", () => {
    for (const text of ["人拍模糊的刪掉", "把模糊的人臉剪掉", "臉糊掉的剪掉", "人拍得模糊的都不要"]) expectOrders(text, [{ do: "remove_bad", kinds: ["blurry"] }]);
    expect(heard("人都糊掉了").hints[0]).toContain("沒辦法變清楚");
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
    expectOrders("音樂小聲一點，換一首", [{ do: "music", change: "softer" }, { do: "song" }]);
    // 只提到、沒說要怎樣：說可以怎麼說。
    for (const text of ["字幕怪怪的", "音樂怪怪的"]) expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining("要怎麼改") as string], unknown: [] });
  });

  it("節奏快慢由風格決定：沒說長度就剪短一點，說了就照說的", () => {
    expectOrders("太無聊了，節奏快一點", [{ do: "shorten", seconds: 90 }, { do: "style", style: "viral" }]);
    expectOrders("節奏快一點，剪成 30 秒", [{ do: "style", style: "viral" }, { do: "shorten", seconds: 30 }]);
    expectOrders("剪成 60 秒，節奏太快了", [{ do: "shorten", seconds: 60 }, { do: "style", style: "cinema" }]);
    for (const text of ["節奏慢一點", "節奏太快了，慢一點"]) expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining("連長度一起說") as string], unknown: [] });
    expectOrders("剪成 15 秒，要有節奏感", [{ do: "shorten", seconds: 15 }, { do: "style", style: "viral" }]);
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

  it("「剪掉十秒」不會切成「剪成十秒」；後面接的是另一個地方才切開", () => {
    expectOrders("音樂太吵剪掉十秒", [softer, shorter(190)]);
    expectOrders("字幕放大剪掉十秒", [bigger, shorter(190)]);
    expectOrders("五秒到八秒剪掉十五秒到十九秒也剪掉", [cut(5, 8), cut(15, 19)]);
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

  it("一大段都在聊天、要做的事夾在裡面：聽不懂的跳過，但要說出來", () => {
    expect(heard("那個我跟你說喔我兒子今天國小畢業典禮我拍了好幾段前面大概十秒不要最後寫恭喜畢業")).toMatchObject({ orders: [cut(0, 10), { do: "ending", text: "恭喜畢業" }], hints: [] });
    expect(heard("那個你幫我減掉沒聲音的地方然後字幕換紅色的比較清楚第五斷都在拍地板拿掉沒關係").orders).toEqual([{ do: "remove_silence" }, { do: "caption_color", color: "red" }, { do: "delete_clip", clip: 5 }]);
  });

  it("很長的一段話也很快", () => {
    const long = "把第三段刪掉第二段快一點字幕放大往上移音樂小聲一點畫面調亮一點不要晃加上轉場剪成一分鐘做成直式配色暖一點".repeat(6).slice(0, 300);
    const start = performance.now();
    expect(heard(long).orders.length).toBeGreaterThan(8);
    // 邊打字邊聽：每按一個鍵都會重新聽一次整段話。
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("抱怨和要求", () => {
  it("抱怨要反過來做：太小聲是要大聲、太冷是要暖", () => {
    expectOrders("整體的感覺太冷了想要溫暖一點", [{ do: "filter", filter: "warm" }]);
    expectOrders("字幕太下面了，喬上來一點", [{ do: "caption_place", place: "higher" }]);
    expectOrders("第 1 段我講話超小聲，第 4 段又太大聲", [{ do: "sound", change: "louder", clip: 1 }, { do: "sound", change: "softer", clip: 4 }]);
    expect(heard("顏色太鮮豔了").hints[0]).toContain("飽和度");
  });

  it("只是抱怨就猜一個做法；同一句話說了要怎麼做，就照說的", () => {
    for (const text of ["好悶喔", "看起來很單調"]) expectOrders(text, [{ do: "shorten", seconds: 90 }, { do: "style", style: "viral" }]);
    expectOrders("有點單調，每一段慢慢放大", [{ do: "slow_zoom", move: "in" }]);
    expectOrders("對比強一點，現在灰灰的", [{ do: "filter", filter: "punchy" }]);
    expectOrders("字幕跟背景太像了看不清楚，換成白色", [{ do: "caption_color", color: "white" }]);
    expectOrders("有些地方黑到什麼都看不見，那種直接拿掉", [{ do: "remove_bad", kinds: ["dark"] }]);
    for (const text of ["畫面像在坐船", "手抖到不行"]) expectOrders(text, [{ do: "steady" }]);
    // 抱怨上一版剪得不好，不是要剪掉精彩的、廢的。
    expectOrders("你剪掉的都是精彩的欸，留的都是廢的，重來一次好嗎", [{ do: "again" }]);
  });

  it("剛說完那一段的毛病，接下去說的就是那一段；說完一件事再說的是整支", () => {
    for (const text of ["第一個片段太長了，可以短一點嗎", "第三段很晃，幫我穩一下", "第二段太暗調亮一點"]) expect(heard(text).orders, text).toEqual([]);
    expectOrders("第二段快一點，那邊靜音", [{ do: "speed", rate: 1.25, clip: 2 }, { do: "sound", change: "mute", clip: 2 }]);
    expectOrders("第三段的聲音太小了可以調大一點嗎第五段不用動", [{ do: "sound", change: "louder", clip: 3 }]);
    expectOrders("第二段 2 倍速，防手震", [{ do: "speed", rate: 2, clip: 2 }, { do: "steady" }]);
  });
});

describe("說不要", () => {
  it("說別動它：不用做什麼，更不能反過來刪掉、關掉", () => {
    for (const text of ["不要幫我剪短", "第一段不動", "字幕我打好了不要給我動到", "第三段不要刪", "千萬不要刪掉第三段", "不要把聲音關掉", "字幕不用改", "音樂先不要動", "字幕留著", "顏色不要變", "第三段要留著", "其他的不要動", "其他的留著", "後面都留著", "直的橫的都可以"]) expectOrders(text, []);
    // 「後面都留著」不能和下一句接成「只留開頭五秒」。
    expect(heard("後面都留著，開頭五秒要抓住人")).toEqual({ orders: [], hints: [], unknown: ["開頭五秒要抓住人"] });
    expectOrders("字幕留著音樂拿掉", [{ do: "music", change: "remove" }]);
    expectOrders("第三段不要動，畫面調亮", [{ do: "brighten" }]);
  });

  it("本來想怎樣、別人說怎樣：不是現在要的", () => {
    expectOrders("本來想說換成橫的，可是維持這樣就好", []);
    expectOrders("原本想剪成三十秒，現在改成一分鐘", [{ do: "shorten", seconds: 60 }]);
    expect(heard("本來想說換成橫的，可是想想大家都用手機看，比例就維持這樣不用換，只要鏡頭有那種慢慢往前靠的感覺就好").orders).toEqual([{ do: "slow_zoom", move: "in" }]);
  });

  it("不需要、別留也是不要", () => {
    expectOrders("2:30之後不需保留", [{ do: "cut", from: 150, to: 200 }]);
    expectOrders("第二段不需要", [{ do: "delete_clip", clip: 2 }]);
  });

  it("不要這種、要那種；沒說要哪一種就問", () => {
    expectOrders("不要直的，要橫的", [{ do: "format", format: "16:9" }]);
    expectOrders("不要搞笑的，要感動一點的", [{ do: "style", style: "family" }]);
    expectOrders("我不喜歡黑白的", [{ do: "filter", filter: "none" }]);
    expectOrders("轉場不要那麼花，用淡出淡入", [{ do: "transitions", transition: "luma_fade" }]);
    expect(heard("不要直式的")).toEqual({ orders: [], hints: [expect.stringContaining("要哪一種比例") as string], unknown: [] });
    expect(heard("字幕不要白色")).toEqual({ orders: [], hints: [expect.stringContaining("字幕要什麼顏色") as string], unknown: [] });
  });

  it("在問的、「特別」不是在說不要", () => {
    expectOrders("字幕要不要改成黃色", [{ do: "caption_color", color: "yellow" }]);
    expectOrders("能不能刪掉第二段", [{ do: "delete_clip", clip: 2 }]);
    expectOrders("特別晃的剪掉", [{ do: "remove_bad", kinds: ["shaky"] }]);
  });
});

describe("其他的、除了", () => {
  const mono = (...clips: number[]): Order[] => clips.map((clip) => ({ do: "filter", filter: "mono", clip }));

  it("說的是剩下的每一段", () => {
    expectOrders("除了第一段以外全部黑白", mono(2, 3, 4, 5));
    expectOrders("第一段跟第三段不要動，其他的調成黑白", mono(2, 4, 5));
    expectOrders("第二段快一點，其他的靜音", [{ do: "speed", rate: 1.25, clip: 2 }, ...[1, 3, 4, 5].map((clip): Order => ({ do: "sound", change: "mute", clip }))]);
    expectOrders("第三段留著，其他都刪掉", [1, 2, 4, 5].map((clip) => ({ do: "delete_clip", clip })));
    expectOrders("從第三段開始就好", [1, 2].map((clip) => ({ do: "delete_clip", clip })));
  });

  it("段數太多：不能只改前面 12 段，讓人以為全部都改了", () => {
    expect(heard("除了第一段以外全部黑白", { clips: 20 })).toEqual({ orders: [], hints: [expect.stringContaining("一次最多改 12 段") as string], unknown: [] });
  });
});

describe("改口、反悔", () => {
  it("重說的只有數字、第幾段：換掉前一句的那一個", () => {
    expectOrders("留最後三十秒啊等一下四十秒好了", [{ do: "cut", from: 0, to: 160 }]);
    expectOrders("第二段，喔不是，第三段整個拿掉", [{ do: "delete_clip", clip: 3 }]);
    expectOrders("第二段刪掉，不對，是第三段", [{ do: "delete_clip", clip: 3 }]);
    expectOrders("音樂大聲一點，說錯了，是小聲一點", [{ do: "music", change: "softer" }]);
  });

  it("「A 不是 B」要的是 A；「A，不是，B」要的是 B", () => {
    expectOrders("是一分鐘喔不是三十秒", [{ do: "shorten", seconds: 60 }]);
    expectOrders("剪成三十秒，不是，一分鐘", [{ do: "shorten", seconds: 60 }]);
    expect(heard("聲音太小了，我說的是現場收音，不是音樂喔").orders).toEqual([{ do: "sound", change: "louder" }]);
  });

  it("說要刪、又說留著：不刪了；別的照做", () => {
    expect(heard("第二段刪掉，等等那是我媽，留著，刪第三段").orders).toEqual([{ do: "delete_clip", clip: 3 }]);
    expectOrders("第二段刪掉，留著好了", []);
    // 說的是還沒提過的東西：不是收回。
    expectOrders("音樂小聲一點，留著", [{ do: "music", change: "softer" }]);
  });

  it("「算了」「不要了」：前一句不算；「那些晃的，不要了」是同一件事", () => {
    for (const text of ["加轉場，算了", "字幕改黃色，不要了", "剪成一分鐘，算了，不用剪", "剪成一分鐘，取消"]) expectOrders(text, []);
    expectOrders("字幕放大，改黃色，不要了", [{ do: "caption_size", change: "bigger" }]);
    expectOrders("那些晃的畫面，不要了", [{ do: "remove_bad", kinds: ["shaky"] }]);
    expectOrders("顏色不對", [{ do: "brighten" }]);
  });
});

describe("背景音樂", () => {
  const song = (mood?: Extract<Order, { do: "song" }>["mood"]): Order => ({ do: "song", ...(mood ? { mood } : {}) });
  const music = (change: Extract<Order, { do: "music" }>["change"]): Order => ({ do: "music", change });
  const mute: Order = { do: "sound", change: "mute" };
  const NONE = { music: false };
  /** 只給說明，沒有要動專案。 */
  const expectHint = (sentence: string, hint: string, film: Partial<FilmFacts> = {}) => expect(heard(sentence, film), sentence).toEqual({ orders: [], hints: [expect.stringContaining(hint) as string], unknown: [] });

  it("要哪種感覺：換成那一種；沒說就換一首", () => {
    for (const [text, mood] of [
      ["音樂換成輕快的", "happy"], ["換成日本風的音樂", "japanese"], ["音樂嗨一點", "energetic"], ["背景音樂換成有氣勢的", "epic"], ["配樂改成鋼琴的", "tender"], ["音樂要緊張一點的", "tense"], ["我想要夢幻一點的音樂", "dreamy"], ["放溫馨的音樂", "warm"],
      ["來點輕鬆的音樂", "relaxed"], ["幫我換成輕音樂就好", "relaxed"], ["換一首比較慢的", "relaxed"], ["幫我換成比較有節奏感的音樂", "energetic"], ["換一首歌", undefined], ["不要這首，換別的", undefined], ["換背景音樂", undefined], ["這歌好老喔感覺在逛市場換一首好聽的", undefined],
    ] as const) expectOrders(text, [song(mood)]);
    for (const [text, mood] of [["幫我配音樂", undefined], ["看起來很單調，幫我加點音樂吧", undefined], ["加一首輕快的背景音樂", "happy"], ["想要浪漫的鋼琴曲", "tender"], ["讀書vlog要配lofi那種chill的bgm", "relaxed"]] as const) expectOrders(text, [song(mood)], NONE);
  });

  it("嫌現在的音樂：換成相反的感覺；說了要換成怎樣就照說的", () => {
    for (const [text, mood] of [
      ["音樂好無聊", undefined], ["音樂跟畫面不搭", undefined], ["音樂不要這麼悲傷", "happy"], ["音樂太沉重了", "happy"], ["這音樂太嗨了", "relaxed"], ["聽起來好像在辦喪事 換一首", "happy"], ["這首歌太悲傷了，換開心一點的", "happy"], ["音樂太吵了，換一首安靜一點的", "relaxed"],
      ["這首太慢了聽了都快睡著了我這個是賣衣服的要動感一點的", "energetic"], ["這條歌不好聽啦聽起來怪怪的，幫我換一條", undefined],
    ] as const) expectOrders(text, [song(mood)]);
    expectOrders("音樂不要太吵", [music("softer")]);
    expectOrders("幫我換成溫柔一點的鋼琴聲然後小聲一點不要蓋過我唸信的聲音", [song("tender"), music("softer")]);
  });

  it("這首很好、我自己會配、現場就有音樂：不用做什麼", () => {
    for (const text of ["這首很好聽 不要換", "這首很好啊 為什麼要換", "這首歌是我老公寫的，不要換掉", "這首是我阿公最愛的", "把音樂留著", "幫我換一首歌好了等一下不用換了我覺得這首其實還不錯"]) expectOrders(text, []);
    for (const text of ["音樂我晚點再放", "配樂我會自己找", "不用配樂，現場有人唱歌", "現場就有音樂了，不要再放別的"]) expectOrders(text, [], NONE);
    expectOrders("現場本來就有樂團演奏 不用再配樂 剪成兩分鐘就好", [{ do: "shorten", seconds: 120 }], NONE);
  });

  it("改口：說的還是音樂；「再」不會被當成下一件事", () => {
    expectOrders("把音樂拿掉啊不對不要拿掉小聲一點就好", [music("softer")]);
    expectOrders("音樂調大聲，不對，調小聲一點", [music("softer")]);
    expectOrders("字幕刪掉，啊不對，不要刪，放大就好", [{ do: "caption_size", change: "bigger" }]);
    expectOrders("轉場拿掉，等一下，不要拿掉，改成淡入淡出", [{ do: "transitions", transition: "luma_fade" }]);
    // 拿掉又要換：後面說的才算。
    expectOrders("原本的音樂拿掉，加一首輕快的", [song("happy")]);
    expectOrders("換一首輕快的，算了音樂拿掉", [music("remove")]);
    // 後面那句沒說感覺：要的還是歡樂的。
    expectOrders("要歡樂的音樂，幫我換一首", [song("happy")]);
  });

  it("沒有標點也不會從不該切的地方切開", () => {
    expectOrders("這個音樂太吵了啦我聽了頭很痛幫我換成輕音樂就好", [song("relaxed")]);
    expectOrders("小聲一點不要蓋過我講話的聲音", [music("softer")]);
    // 切成「從第 10 秒開始」「放音樂」的話，前面 10 秒會被剪掉。
    expectHint("從第 10 秒開始放音樂", "整首一起");
  });

  it("只要音樂、只關音樂、兩個都不要", () => {
    for (const text of ["聲音都關掉只留音樂", "原音拿掉，留下音樂", "現場太吵了 原音關掉 留音樂就好"]) expect(heard(text).orders, text).toEqual([mute]);
    // 「其他聲音」說的可能是講話以外的：說清楚做不到只留一種，以及整個關掉要怎麼說。
    expectHint("其他聲音不要，音樂留著就好", "影片的聲音關掉");
    // 本來沒有音樂：只把聲音關掉，整支就沒有聲音了。
    expect(heard("原本的聲音關掉，只要音樂", NONE).orders).toEqual(expect.arrayContaining([mute, song()]));
    expect(heard("背景音樂拿掉影片原來的聲音也關掉我等一下要自己錄旁白")).toEqual({ orders: [music("remove"), mute], hints: [expect.stringContaining("錄旁白") as string], unknown: [] });
    expect(heard("那個音樂不要了啦我只要留我自己講話的聲音就好").orders).toEqual([music("remove")]);
  });

  it("只講某一截的音樂：整首一起改會改到別的地方，說怎麼自己改", () => {
    for (const text of ["第二段不要音樂", "最後十秒音樂拿掉", "開頭的音樂拿掉", "結尾音樂大聲一點", "前面十秒音樂小聲一點"]) expectHint(text, "整首一起");
    // 「前面那首」說的是哪一首，不是哪一截。
    expectHint("前面那首比較好", "復原");
  });

  it("做不了、問問題的：說在哪裡弄", () => {
    for (const [text, hint] of [["加生日快樂歌", "選音樂檔"], ["可以放抖音最近很紅的那首嗎", "選音樂檔"], ["怎麼都沒有歌詞", "選音樂檔"], ["這個音樂會不會有版權問題", "CC0"], ["音樂怎麼一下就沒了", "從頭再放"], ["音樂淡出", "淡"], ["音樂的節奏跟畫面對不起來", "卡點"], ["音樂還原", "復原"], ["為什麼把字幕刪掉", "復原"]] as const) expectHint(text, hint);
  });

  it("提到音樂、唱歌、鋼琴，但不是在說配樂", () => {
    expectOrders("標題寫「夏日音樂祭」", [{ do: "title", text: "夏日音樂祭" }], NONE);
    expect(heard("我女兒鋼琴發表會的影片，剪成一分鐘", NONE).orders).toEqual([{ do: "shorten", seconds: 60 }]);
    expectOrders("我唱歌的聲音大聲一點", [{ do: "sound", change: "louder" }], NONE);
    expectOrders("人聲太小聲被音樂蓋掉了", [music("softer")]);
  });

  it("和別的事一起說：都要做", () => {
    expectOrders("剪成一分鐘直式配輕快的音樂", [{ do: "shorten", seconds: 60 }, { do: "format", format: "9:16" }, song("happy")], NONE);
    expectOrders("加音樂加轉場", [song(), { do: "transitions", transition: "cut.dissolve" }], NONE);
    expectOrders("第二段刪掉，音樂換掉", [{ do: "delete_clip", clip: 2 }, song()]);
    expectOrders("整體亮一點，暖一點，音樂輕快一點", [{ do: "brighten" }, { do: "filter", filter: "warm" }, song("happy")]);
    expectOrders("幫我把這支影片剪成一分鐘然後配那種咖啡廳會放的慵懶一點的音樂", [{ do: "shorten", seconds: 60 }, song("relaxed")], NONE);
  });
});

describe("變聲", () => {
  const voice = (kind: "none" | "deep" | "cute" | "phone" | "robot", clip?: number): Order[] => [{ do: "voice", voice: kind, ...(clip ? { clip } : {}) }];

  it("四種，各種說法；說了第幾段就只變那一段", () => {
    for (const text of ["聲音變低沉", "聲音低沉一點", "聲音弄得低沉一點", "旁白變低沉", "人聲變低沉", "聲音粗一點", "音調低一點"]) expectOrders(text, voice("deep"));
    for (const text of ["我的聲音變可愛一點", "卡通的聲音", "要娃娃音", "聲音尖一點", "聲音變成花栗鼠", "音調高一點"]) expectOrders(text, voice("cute"));
    for (const text of ["聲音要像講電話那樣", "變成電話的聲音", "聲音像從電話裡傳出來的"]) expectOrders(text, voice("phone"));
    for (const text of ["幫我把聲音變成機器人", "旁白用機器人的聲音", "配音變機器人", "像機器人講話", "講話像機器人一樣", "電子音"]) expectOrders(text, voice("robot"));
    expectOrders("第二段的聲音變機器人", voice("robot", 2));
    expectOrders("第 3 段聲音變低沉，其他不要動", voice("deep", 3));
    expectOrders("第 3 段聲音變低沉，快一點", [...voice("deep", 3), { do: "speed", rate: 1.25, clip: 3 }]);
    expectOrders("剪成三十秒聲音變低沉然後字幕放大", [{ do: "shorten", seconds: 30 }, ...voice("deep"), { do: "caption_size", change: "bigger" }]);
  });

  it("不要變了：變回原本的，不能聽成把聲音關掉", () => {
    for (const text of ["不要變聲", "變聲拿掉", "變聲關掉", "聲音變回來", "聲音變回原本的", "恢復原本的聲音", "不要機器人的聲音了"]) expectOrders(text, voice("none"));
  });

  it("沒說哪一種、沒有那一種、要變成某個人、只變幾秒：說有哪些、怎麼弄", () => {
    const hint = (text: string, says: string) => expect(heard(text), text).toEqual({ orders: [], hints: [expect.stringContaining(says) as string], unknown: [] });
    for (const text of ["幫我變聲", "不要讓人認出我的聲音", "聲音打馬賽克", "讓別人聽不出來是我", "聲音變好笑一點", "換一個聲音", "聲音變惡魔"]) hint(text, "變聲有四種");
    for (const text of ["把我的聲音變成女生的聲音", "換成男生的聲音", "變成小孩的聲音"]) hint(text, "沒辦法變成別人的聲音");
    for (const text of ["10 秒到 20 秒聲音變機器人", "前面五秒的聲音變低沉"]) hint(text, "只變其中幾秒");
  });

  it("說的是大小聲、音樂、字幕、風格、畫面裡的電話：不是變聲", () => {
    for (const text of ["聲音高一點", "聲音調高", "聲音變大聲"]) expectOrders(text, [{ do: "sound", change: "louder" }]);
    expectOrders("講電話的聲音小一點", [{ do: "sound", change: "softer" }]);
    for (const text of ["音樂換成可愛的", "可愛一點的音樂"]) expectOrders(text, [{ do: "song", mood: "happy" }]);
    expectOrders("做成可愛的風格", [{ do: "style", style: "funny" }]);
    for (const text of ["字幕可愛一點", "我的聲音很低沉", "聲音可愛的那段留著", "把講電話的地方剪掉"]) expect(heard(text).orders, text).toEqual([]);
  });
});

describe("沒照做的都要說", () => {
  it("一句裡只聽懂一件，另一件也要說出來", () => {
    expect(heard("音樂小聲一點然後把畫面弄成像水彩畫那樣")).toEqual({ orders: [{ do: "music", change: "softer" }], hints: [], unknown: ["把畫面弄成像水彩畫那樣"] });
    expect(heard("把整支影片弄得像水彩畫，音樂小聲一點")).toEqual({ orders: [{ do: "music", change: "softer" }], hints: [], unknown: ["把整支影片弄得像水彩畫"] });
  });

  it("說原因的、客氣話、「幫我處理一下」不用提", () => {
    expectOrders("我要放在群組所以壓在一分鐘內", [{ do: "shorten", seconds: 60 }]);
    expectOrders("音樂小聲一點因為我們里長在致詞", [{ do: "music", change: "softer" }]);
    expectOrders("拍得很暗，幫我處理一下，謝謝您，辛苦了", [{ do: "brighten" }]);
    for (const text of ["謝謝", "好", "就這樣不用改了", "音樂不錯不用換"]) expectOrders(text, []);
  });
});

describe("orderText", () => {
  it("每一種都有給人看的說明", () => {
    const sentences = [
      "剪成 60 秒，換一版，前面 3 秒剪掉，刪掉第 2 段，第三段移到最前面，照時間排，拍壞的刪掉，空白剪掉，電影感，改直式，跟著人，黑白濾鏡",
      "加上轉場，第二段 2 倍速，防手震，調亮一點，照片慢慢拉近，標題「夏天」，結尾「再見」，字幕大一點，字幕放上面，字幕黃色，字幕逐字變色，字幕刪掉",
      "音樂小聲一點，聲音關掉，音樂換成輕快的，聲音變低沉，第二段聲音變回原本的",
    ];
    for (const [sentence, said] of [["重點字放大", "字幕的重點字放大、變色"], ["重點字變紅色", "字幕的重點字放大、變紅色"], ["重點字小一點", "字幕的重點字再縮小一點"], ["重點字變藍色，大一點", "字幕的重點字再放大一點、變藍色"], ["不要重點字", "字幕的重點字拿掉，變回和旁邊一樣"]] as const) {
      expect(heard(sentence).orders.map(orderText), sentence).toEqual([said]);
    }
    const orders = sentences.flatMap((sentence) => {
      const { orders: found, hints, unknown } = heard(sentence);
      expect({ hints, unknown }).toEqual({ hints: [], unknown: [] });
      return found;
    });
    expect(orders.map(orderText)).toEqual([
      "挑精彩的，剪成 1 分鐘", "重新挑畫面，換一版短影音", "剪掉 0:00 到 0:03", "刪掉第 2 段", "第 3 段移到第 1 個", "照拍攝時間排順序",
      "剪掉拍壞的畫面（太暗、晃得厲害、模糊）", "剪掉沒講話的空白", "套用「電影感」風格", "畫面改成 9:16 直式（TikTok、Reels、Shorts、限時動態）", "畫面對著人", "整支用「黑白」濾鏡",
      "每個換畫面的地方放「交叉溶解」轉場", "第 2 段改成 2 倍", "防手震", "自動調亮度、顏色", "每張照片慢慢推近", "開頭加標題「夏天」", "最後加上「再見」", "字幕放大", "字幕放上面", "字幕改成黃色", "字幕講到哪個字就變色", "刪掉全部字幕",
      "背景音樂小聲一點", "影片原本的聲音關掉", "背景音樂：放一首內建的（輕快）", "整支的聲音變成「低沉」", "第 2 段的聲音變回原本的",
    ]);
  });
});

describe("改同一個東西：後面說的算數", () => {
  it("拍壞的分幾次說是都要：哪幾種合在一起，三種都有就是全部", () => {
    const bad = (...kinds: ("dark" | "shaky" | "blurry")[]): Order => ({ do: "remove_bad", kinds });
    expect(lastSaid([bad("dark"), { do: "steady" }, bad("dark", "blurry")])).toEqual([{ do: "steady" }, bad("dark", "blurry")]);
    for (const all of [[bad("dark"), bad("shaky", "blurry")], [bad("dark"), { do: "remove_bad" }]] satisfies Order[][]) expect(lastSaid(all)).toEqual([{ do: "remove_bad" }]);
  });

  it("重點字的顏色、大小分幾次說：合在一起；中間說過不要，前面的就不算", () => {
    const key = (more: Partial<Extract<Order, { do: "key_words" }>> = {}): Order => ({ do: "key_words", on: true, ...more });
    expect(lastSaid([key({ color: "red" }), { do: "steady" }, key({ size: "bigger" }), key({ color: "blue" })])).toEqual([{ do: "steady" }, key({ color: "blue", size: "bigger" })]);
    expect(lastSaid([key({ color: "red" }), { do: "key_words", on: false }, key({ size: "bigger" })])).toEqual([key({ size: "bigger" })]);
    expect(lastSaid([key({ color: "red" }), { do: "key_words", on: false }])).toEqual([{ do: "key_words", on: false }]);
  });

  it("風格、同一段的濾鏡只留最後說的；剪掉哪裡、刪哪幾段都留著", () => {
    const orders: Order[] = [
      { do: "style", style: "vlog" }, { do: "filter", filter: "warm", clip: 2 }, { do: "delete_clip", clip: 1 }, { do: "delete_clip", clip: 3 }, { do: "filter", filter: "mono", clip: 2 },
      { do: "filter", filter: "cool" }, { do: "style", style: "cinema" }, { do: "delete_clip", clip: 3 }, { do: "voice", voice: "deep" }, { do: "voice", voice: "robot", clip: 2 }, { do: "voice", voice: "cute" },
    ];
    expect(lastSaid(orders)).toEqual([
      { do: "delete_clip", clip: 1 }, { do: "filter", filter: "mono", clip: 2 }, { do: "filter", filter: "cool" }, { do: "style", style: "cinema" }, { do: "delete_clip", clip: 3 },
      { do: "voice", voice: "robot", clip: 2 }, { do: "voice", voice: "cute" },
    ]);
  });
});

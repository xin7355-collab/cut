import { describe, expect, it } from "vitest";
import { apart, clipsIn, numberOf, pointedAt, secondsIn, spansIn, timed } from "./orderPlaces";

/** 一分四十秒的影片，5 段。 */
const film = { seconds: 100, clips: 5, captions: true, music: true };
const spans = (text: string) => spansIn(timed(text, film.seconds), film.seconds);

describe("數字", () => {
  it("阿拉伯數字、國字、半", () => {
    for (const [text, value] of [["60", 60], ["1.5", 1.5], ["六十", 60], ["十五", 15], ["兩百", 200], ["一百二十", 120], ["半", 0.5]] as const) expect(numberOf(text), text).toBe(value);
    expect(numberOf("六三")).toBeNaN();
  });

  it("各種寫法的長度；「十分好看」不是十分鐘、「9:16」不是時間", () => {
    for (const [text, seconds] of [["一分半", 90], ["1分30秒", 90], ["兩分鐘", 120], ["半分鐘", 30], ["1:30", 90], ["90s", 90], ["3分", 180]] as const) expect(secondsIn(timed(text, 100)), text).toEqual([seconds]);
    for (const text of ["十分好看", "9:16", "十六比九", "三分之一"]) expect(secondsIn(timed(text, 100)), text).toEqual([]);
    expect(secondsIn(timed("9:16到9:20", 1000))).toEqual([556, 560]);
  });

  it("說個大概的取中間；「一分二十」少說了秒，「一分二十段」不是", () => {
    for (const [text, seconds] of [["五六秒", 5.5], ["三四十秒", 35], ["十幾秒", 15], ["二十多秒", 25], ["兩分多鐘", 150], ["一分二十", 80], ["1分45", 105]] as const) expect(secondsIn(timed(text, 100)), text).toEqual([seconds]);
    expect(secondsIn(timed("一分二十段", 100))).not.toEqual([80]);
  });
});

describe("哪幾秒", () => {
  it("前面、最後、從哪裡到哪裡、以前以後、前半段", () => {
    for (const [text, from, to] of [
      ["前面三秒", 0, 3], ["開頭那5秒", 0, 5], ["最後五秒", 95, 100], ["10秒到20秒", 10, 20], ["3到5秒", 3, 5], ["40秒以後", 40, 100], ["二十秒之前", 0, 20], ["從1:10開始", 70, 100], ["後半段", 50, 100],
    ] as const) expect(spans(text), text).toEqual([[from, to]]);
    expect(spans("2秒")).toEqual([]);
    // 說了在哪裡，中間隔著別的話。
    expect(spans("尾巴我在找停止鍵那五秒")).toEqual([[95, 100]]);
  });

  it("兩個地方中間隔著別的話，說的是兩件事", () => {
    for (const [text, two] of [["後半段比較精彩，前半段剪掉", true], ["前面三秒調亮最後五秒剪掉", true], ["前面三秒和最後五秒剪掉", false], ["前面三秒還有最後五秒", false], ["前面三秒剪掉", false]] as const) expect(apart(timed(text, 100)), text).toBe(two);
  });
});

describe("第幾段", () => {
  const clips = (text: string) => clipsIn(text, film);

  it("一段、好幾段、一個範圍、從後面數", () => {
    for (const [text, group] of [
      ["第2段", [2]], ["第2、3段", [2, 3]], ["第二跟第四段", [2, 4]], ["第2到第4段", [2, 3, 4]], ["第一二段", [1, 2]], ["最後一段", [5]], ["最後兩段", [4, 5]], ["前面兩段", [1, 2]], ["倒數第二段", [4]], ["開頭那段", [1]], ["第三個鏡頭", [3]],
    ] as const) expect(clips(text), text).toEqual([group]);
  });

  it("中間隔著別的話就是兩件事；「後面那個垃圾桶」不是第幾段", () => {
    expect(clips("第二段調亮第三段刪掉")).toEqual([[2], [3]]);
    expect(clips("後面那個垃圾桶")).toEqual([]);
    expect(clips("前面三秒")).toEqual([]);
  });

  it("中間那段：段數是單數才知道是哪一段；倒數的超過了留著那個數字", () => {
    expect(clips("中間那段")).toEqual([[3]]);
    expect(clipsIn("中間那段", { ...film, clips: 4 })).toEqual([]);
    expect(clipsIn("倒數第二段", { ...film, clips: 1 })).toEqual([[2]]);
  });

  it("指著說的「這段」「那邊」；「這段影片」是整支、「在這邊打字」不是影片的某一段", () => {
    for (const [text, said] of [["這段太暗", "這段"], ["那邊靜音", "那邊"], ["這段影片剪短", ""], ["在這邊打字", ""], ["沒對焦的那段", ""]] as const) expect(pointedAt(text), text).toBe(said);
  });

  it("說的範圍大得離譜：只拿頭尾，不會排出幾百萬段把網頁卡住", () => {
    expect(clips("第1到第9999999段")).toEqual([[1, 9999999]]);
  });
});

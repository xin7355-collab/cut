import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lineAt, Prompter, READING_PACE, scriptLines, unitsOf } from "./prompter";
import { FRAME, SyllableCounter } from "./syllables";

interface Take {
  name: string;
  script: string;
  levels: string;
  path: Array<[number, number]>;
}
/** 稿子用不同速度唸出來，每 0.01 秒多大聲，和真的唸到第幾個字（沒有聲音，只有力道；怎麼做的寫在檔案裡）。 */
const READING = (JSON.parse(readFileSync("tests/fixtures/prompter-reading.json", "utf8")) as { takes: Take[] }).takes;

function truth(path: Take["path"], time: number): number {
  const after = path.findIndex(([at]) => at >= time);
  if (after < 0) return path.at(-1)![1];
  if (after === 0) return 0;
  const [[t0, a0], [t1, a1]] = [path[after - 1]!, path[after]!];
  return t1 === t0 ? a1 : a0 + ((a1 - a0) * (time - t0)) / (t1 - t0);
}

/** 照著錄音走一遍：每 0.01 秒差幾個字（正的是捲太快）。 */
function follow({ levels, path }: Take, step: (power: number) => number): number[] {
  const errors: number[] = [];
  [...Buffer.from(levels, "base64")].forEach((value, index) => {
    const time = (index + 1) * FRAME;
    const at = step(10 ** ((value / 3 - 80) / 10));
    if (time > path[0]![0] && time <= path.at(-1)![0]) errors.push(at - truth(path, time));
  });
  return errors;
}

const mean = (values: number[]) => values.reduce((sum, value) => sum + Math.abs(value), 0) / values.length;
/** 唸幾個音節：一秒 4 個，perSecond 可以改；gap 是每個音節後面空幾秒。回傳捲到第幾個字。 */
function read(prompter: Prompter, beats: number, perSecond = 4, gap = 0): number {
  const frames = Math.round(1 / FRAME / perSecond);
  const said = frames - Math.round(gap / FRAME);
  for (let index = 0; index < beats * frames; index += 1) prompter.hear({ talking: index % frames < said, beat: index % frames === said - 1 });
  return prompter.at;
}
/** 停幾秒。 */
function hush(prompter: Prompter, seconds: number): number {
  for (let index = 0; index < Math.round(seconds / FRAME); index += 1) prompter.hear({ talking: false, beat: false });
  return prompter.at;
}

describe("scriptLines", () => {
  it("一句一行：句號、問號、驚嘆號、換行都算；後面的引號跟著，逗號、小數點、網址裡的點不斷開", () => {
    expect(scriptLines("今天很熱。真的！？\n\n他說：「走吧！」我們就走了……好，3.5 公里，看 cut.tw 才知道\n～～\n").map(({ text }) => text)).toEqual([
      "今天很熱。", "真的！？", "他說：「走吧！」", "我們就走了……", "好，3.5 公里，看 cut.tw 才知道",
    ]);
    expect(scriptLines(" \n。。。\n")).toEqual([]);
  });

  it("字數接著算：標點不算，數字一個一個唸，英文照音節", () => {
    const lines = scriptLines("今天很熱。\n一共 120 元。");
    expect(lines.map(({ from, to }) => [from, to])).toEqual([[0, 4], [4, 10]]);
    expect([unitsOf("……！"), unitsOf("")]).toEqual([0, 0]);
  });
});

describe("lineAt", () => {
  const lines = scriptLines("一二三四。\n五六七八九十。");

  it("第幾個字在第幾句、唸了幾成；剛好唸完一句時指著下一句", () => {
    expect([0, 1, 4, 7, 10, 99].map((at) => lineAt(lines, at))).toEqual([
      { line: 0, share: 0 }, { line: 0, share: 0.25 }, { line: 1, share: 0 }, { line: 1, share: 0.5 }, { line: 1, share: 1 }, { line: 1, share: 1 },
    ]);
    expect(lineAt([], 3)).toEqual({ line: 0, share: 0 });
  });
});

describe("Prompter", () => {
  it("跟著唸的人走：慢慢唸的、一般的、趕的、唸到一半變快的都跟得上，固定速度做不到", () => {
    expect(READING.map(({ name }) => name)).toEqual(["baby-careful", "penghu-usual", "recipe-usual", "unbox-rush", "history-careful→penghu-rush"]);
    for (const take of READING) {
      const syllables = new SyllableCounter();
      const prompter = new Prompter(scriptLines(take.script));
      const errors = follow(take, (power) => {
        prompter.hear(syllables.hear(power));
        return prompter.at;
      });
      expect(mean(errors), `${take.name} 平均差幾個字`).toBeLessThan(2);
      expect(Math.max(...errors.map(Math.abs)), `${take.name} 差最多的時候`).toBeLessThan(10);
      let at = 0;
      const fixed = follow(take, () => (at += FRAME * READING_PACE));
      // 唸得剛好是一般速度的（recipe-usual），固定速度也只差一點；其他的都差到看不到正在唸的那一句。
      expect(mean(fixed), `${take.name} 固定速度`).toBeGreaterThan(take.name === "recipe-usual" ? 3 : 9);
    }
  });

  it("唸幾個音節就往下走幾個字（一下大約 1.2 個字）；沒在唸就停著等，唸完停在最後", () => {
    const prompter = new Prompter(scriptLines("今天要帶你們去看海。"));
    expect(hush(prompter, 20)).toBe(0);
    expect(read(prompter, 5)).toBeCloseTo(6, 5);
    expect(read(prompter, 50)).toBe(9);
    const empty = new Prompter([]);
    expect([read(empty, 3), hush(empty, 1)]).toEqual([0, 0]);
  });

  it("停下來時對回標點：多數到一下、少數到一下都停在同一個標點，指著下一句", () => {
    const lines = scriptLines("今天要帶你們去看海。\n風很大，記得帶外套。\n走吧。");
    for (const beats of [6, 7, 8, 9]) {
      const prompter = new Prompter(lines);
      read(prompter, beats);
      expect(hush(prompter, 0.5), `${beats} 下`).toBe(9);
      expect(lineAt(lines, prompter.at).line).toBe(1);
    }
  });

  it("停在沒有標點的地方就留在那裡，不會硬跳到標點", () => {
    const prompter = new Prompter(scriptLines("我們沿著海邊的步道一直走到最前面的燈塔下面看夕陽。"));
    read(prompter, 10);
    expect(hush(prompter, 0.5)).toBeCloseTo(12, 5);
    read(prompter, 6);
    expect(hush(prompter, 0.5)).toBeCloseTo(19.2, 5);
  });

  it("第一次停下來聽不出是哪個逗號，再多聽一口氣就連前面一起想通", () => {
    // 6 下大約是 7 個字：第一個逗號（3 個字）太近、第二個（11 個字）太遠。接著 5 下剛好是「水壺也要裝滿」。
    const prompter = new Prompter(scriptLines("風很大，今天要記得帶外套，水壺也要裝滿，等一下我們要走一個小時的山路。"));
    read(prompter, 6);
    expect(hush(prompter, 0.5)).toBeCloseTo(7.2, 5);
    read(prompter, 5);
    expect(hush(prompter, 0.5)).toBe(17);
    read(prompter, 11);
    expect(hush(prompter, 0.5)).toBe(31);
  });

  it("停很久多半是一句講完了，不是逗號", () => {
    // 9 下：第 10 個字是逗號、第 13 個字是句號，兩個都有可能。
    const after = (seconds: number) => {
      const prompter = new Prompter(scriptLines("今天天氣真的很舒服啊，去海邊。晚上我們再去逛夜市。"));
      read(prompter, 9);
      hush(prompter, seconds);
      return read(prompter, 1);
    };
    expect(after(0.5)).toBeCloseTo(11.2, 1);
    expect(after(1.2)).toBeCloseTo(14.2, 1);
  });

  it("停多久才算停頓，看這個人唸得多快：慢慢唸的人停 0.4 秒還不算，一個字一個字分開唸的也一樣", () => {
    const after = (perSecond: number, gap = 0) => {
      const prompter = new Prompter(scriptLines("我們沿著海邊走。風很大。小朋友在前面跑。媽媽在後面追。今天的夕陽很漂亮，大家都看呆了。"));
      for (const beats of [6, 3, 6, 5]) {
        read(prompter, beats, perSecond, gap);
        hush(prompter, 1);
      }
      expect(prompter.at).toBe(23);
      return [read(prompter, 5, perSecond, gap), hush(prompter, 0.4 - gap)];
    };
    for (const [slow, stillSlow] of [after(2.5), after(2.5, 0.2)]) expect(stillSlow).toBe(slow);
    expect(after(5)[1]).toBe(31);
  });

  it("等畫面的時候咳嗽、「嗯」都不算在唸，咳十次也不會往前偷跑", () => {
    for (const beats of [1, 2]) {
      const prompter = new Prompter(scriptLines("今天要帶你們去看海。沿著海邊的步道一直走到最前面的燈塔下面。"));
      read(prompter, 8);
      hush(prompter, 1);
      for (let time = 0; time < 10; time += 1) {
        read(prompter, beats);
        expect(hush(prompter, 0.8), `${beats} 下`).toBe(9);
      }
      expect(read(prompter, 7)).toBeCloseTo(17.35, 1);
    }
  });

  it("講了一陣子會學這個人一下是幾個字；學得慢，不會因為一兩句就跑掉", () => {
    const script = `${"我們沿著海邊的步道走。".repeat(12)}今天的夕陽真的非常非常漂亮大家都看呆了`;
    const after = (beats: number) => {
      const prompter = new Prompter(scriptLines(script));
      for (let sentence = 0; sentence < 12; sentence += 1) {
        read(prompter, beats);
        hush(prompter, 0.8);
      }
      expect(prompter.at).toBe(120);
      return read(prompter, 10) - 120;
    };
    // 真的是 14.3 個字和 11.1 個字；沒學的話兩個都是 12。
    expect(after(7)).toBeGreaterThan(13);
    expect(after(7)).toBeLessThan(14.3);
    expect(after(9)).toBeLessThan(11.7);
    expect(after(9)).toBeGreaterThan(11.1);
  });

  it("點了哪一句就從那一句的開頭接著唸；也可以指定從第幾句開始", () => {
    const lines = scriptLines("一二三四五六七八。\n一二三四五六七八。\n一二三四五六七八。\n一二三四五六七八。");
    const prompter = new Prompter(lines, 1);
    expect(prompter.at).toBe(8);
    expect(read(prompter, 5)).toBeCloseTo(14, 5);
    prompter.jump(3);
    expect(prompter.at).toBe(24);
    // 點的時候那一口氣數到的不能帶過去。
    expect(hush(prompter, 1)).toBe(24);
    expect(read(prompter, 5)).toBeCloseTo(30, 5);
    prompter.jump(0);
    expect(prompter.at).toBe(0);
  });

  it("量不到麥克風時照一般速度一直走，走到最後就停", () => {
    const prompter = new Prompter(scriptLines("一二三四。五六七八。"));
    prompter.roll(1);
    expect(prompter.at).toBeCloseTo(READING_PACE, 5);
    prompter.roll(30);
    expect(prompter.at).toBe(8);
  });
});

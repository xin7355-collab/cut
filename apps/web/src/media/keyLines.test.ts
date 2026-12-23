import { describe, expect, it } from "vitest";
import { keySentences, sentenceShots, sentencesOf, type Sentence } from "./keyLines";
import { transcriptOf } from "./director";
import { phrasesIn } from "./shots";
import { edit, movie, viewOf } from "./testing";

/** 一句一句接著講：每句 3 秒，中間停 0.5 秒。 */
function talk(...texts: string[]): Sentence[] {
  return texts.map((text, index) => ({ clipId: "clip-1", assetId: "asset-1", from: index * 3.5, to: index * 3.5 + 3, ids: [`line-${index}`], source: index * 3.5 + 1.5, text }));
}
const wish = { target: 15, take: 0, used: [] };
const textsOf = (sentences: readonly Sentence[]) => sentences.map(({ text }) => text);

const RAMEN = talk(
  "今天要帶大家去吃一間排隊拉麵",
  "我剛剛停車停了好久",
  "這間拉麵的湯頭熬了十八個小時",
  "旁邊有一隻狗在睡覺",
  "重點是這碗拉麵只要一百五",
  "昨天晚上我看了一部電影",
  "叉燒拉麵的叉燒厚到不行",
  "等一下可能會下雨",
  "湯頭喝起來很濃但是不會鹹",
  "剛剛那台車好吵",
  "想吃拉麵的一定要早點來排隊",
);

describe("照講的話挑重點", () => {
  it("一再提到的主題留著，不相干的閒聊先剪掉；照原本的順序，不超過想要的長度", () => {
    const chosen = keySentences(RAMEN, wish);
    expect(chosen).toHaveLength(5);
    expect([...chosen].sort((a, b) => a.from - b.from)).toEqual(chosen);
    expect(textsOf(chosen)).toContain("今天要帶大家去吃一間排隊拉麵");
    expect(textsOf(chosen)).toContain("重點是這碗拉麵只要一百五");
    for (const small of ["旁邊有一隻狗在睡覺", "昨天晚上我看了一部電影", "剛剛那台車好吵", "等一下可能會下雨"]) expect(textsOf(chosen)).not.toContain(small);
  });

  it("本來就不夠長：全部留著", () => {
    expect(keySentences(RAMEN.slice(0, 4), wish)).toEqual(RAMEN.slice(0, 4));
    expect(keySentences([], wish)).toEqual([]);
  });

  it("接著上一句講的（所以、結果）：上一句沒留就不容易被挑中", () => {
    const chosen = keySentences(talk("我們到了海邊看海浪", "海浪很大很好看", "手機放在包包裡面", "所以不能拍海浪的照片", "海浪打過來全身都濕了", "回家"), { ...wish, target: 9 });
    expect(textsOf(chosen)).not.toContain("所以不能拍海浪的照片");
  });

  it("換一版會換掉一些句子；每次算都一樣", () => {
    const first = keySentences(RAMEN, wish);
    const used = first.map(({ assetId, from, to }) => ({ assetId, from, to }));
    const second = keySentences(RAMEN, { ...wish, take: 1, used });
    expect(textsOf(second).filter((text) => !textsOf(first).includes(text)).length).toBeGreaterThanOrEqual(2);
    expect(keySentences(RAMEN, { ...wish, take: 1, used })).toEqual(second);
  });

  it("太長的一句放不下：挑別句，不會空手而回", () => {
    const long = { ...RAMEN[0]!, to: 40 };
    const chosen = keySentences([long, ...RAMEN.slice(1).map((one) => ({ ...one, from: one.from + 40, to: one.to + 40 }))], wish);
    expect(chosen).not.toContain(long);
    expect(chosen.length).toBe(5);
  });
});

it("字幕換成一句一句：知道在哪一段、素材的第幾秒；重疊的字幕算同一句", () => {
  const view = viewOf(edit(movie([10, 10]),
    { type: "trim_clip_start", clipId: "clip-1", seconds: 2 },
    { type: "add_caption", caption: { id: "a", start: 1, duration: 2, text: "第一句" } },
    { type: "add_caption", caption: { id: "b", start: 2, duration: 2, text: "同時講的" } },
    { type: "add_caption", caption: { id: "c", start: 12, duration: 2, text: "第二段" } }));
  const lines = transcriptOf(view);
  const clips = view.tracks[0]!.clips.map((clip) => ({ clip, phrases: phrasesIn(lines, clip) }));
  const sentences = sentencesOf(clips, lines);
  expect(sentences.map(({ clipId, text, ids }) => ({ clipId, text, ids }))).toEqual([
    { clipId: "clip-1", text: "第一句 同時講的", ids: ["a", "b"] },
    { clipId: "clip-2", text: "第二段", ids: ["c"] },
  ]);
  // 第一段剪掉了開頭 2 秒：換一版時要照素材的時間比，才知道這句用過沒有。
  const [first] = sentences;
  const clip = view.tracks[0]!.clips[0]!;
  expect(first!.source).toBeCloseTo(clip.sourceStart + (first!.from + first!.to) / 2, 6);
  expect(sentenceShots(sentences).every(({ firm }) => firm)).toBe(true);
});

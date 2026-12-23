import { describe, expect, it } from "vitest";
import { asObjects, BACKGROUND_MUSIC_ROLE, bundledSoundUri, graphicsOf, NARRATION_ROLE, SOUND_EFFECT_ROLE, validateEditable, type JsonObject } from "@cut/project-adapter";
import { cutBatch, graphicShiftCommands, type Cut, type CutBatchOptions } from "./cutShift";
import { cutsOf } from "./silence";
import { edit, movie, soundCommands, titleCommand, viewOf } from "./testing";

/** 兩段 10 秒的影片，一共 20 秒。 */
const base = () => movie([10, 10]);
const spans = (doc: JsonObject) => graphicsOf(doc).map((graphic) => [graphic.id, Number(graphic.start.toFixed(3)), Number(graphic.duration.toFixed(3))]);
/** 剪完主畫面也會變短：測試裡只看字卡，所以直接套字卡的指令。 */
const shifted = (doc: JsonObject, removed: Array<{ start: number; end: number }>) => spans(edit(doc, ...graphicShiftCommands(viewOf(doc), removed)));

describe("graphicShiftCommands：自動剪之後字卡跟著內容往前移", () => {
  it("沒有剪掉東西就沒有指令；剪的地方都在後面、時間沒有對齊格線的字卡也不碰", () => {
    const doc = edit(base(), titleCommand("a", 1.01, 2));
    expect(graphicShiftCommands(viewOf(doc), [])).toEqual([]);
    expect(graphicShiftCommands(viewOf(doc), [{ start: 5, end: 6 }])).toEqual([]);
  });

  it("往前移的秒數 = 它前面被剪掉的總長；重疊的範圍不重複算；開頭被剪掉的從剪接點開始", () => {
    const doc = edit(base(), titleCommand("before", 1, 2), titleCommand("inside", 5.5, 2), titleCommand("after", 12, 3));
    const removed = [{ start: 8, end: 9 }, { start: 5, end: 6.5 }, { start: 6, end: 7 }];
    // 5～7 秒與 8～9 秒，一共 3 秒。
    expect(shifted(doc, removed)).toEqual([["before", 1, 2], ["inside", 5, 2], ["after", 9, 3]]);
  });

  it("會超出影片結尾的往前挪、比整支還長的縮短；原本就超出影片的不幫他縮", () => {
    const doc = edit(base(), titleCommand("thanks", 17, 3), titleCommand("long", 1, 19), titleCommand("over", 18, 5));
    // 剪掉最後 4 秒：剩 16 秒。
    expect(shifted(doc, [{ start: 16, end: 20 }])).toEqual([["thanks", 13, 3], ["long", 0, 16], ["over", 16, 5]]);
  });

  it("「整支都顯示」的不用管（剪輯核心自己會對齊）；電腦版的動畫字卡只改時間、不改長度", () => {
    const doc = edit(base(), titleCommand("mark", 0, 20, { own: { align: "right", whole: true } }), titleCommand("rich", 17, 3));
    const rich: JsonObject = { ...doc, motionGraphics: asObjects(doc.motionGraphics).map((graphic) => (graphic.id === "rich" ? { ...graphic, schema: "hao.motion-composition/v2" } : graphic)) };
    // 剪到只剩 2 秒，比字卡還短。
    expect(graphicShiftCommands(viewOf(rich), [{ start: 0, end: 18 }])).toEqual([{ type: "update_motion_graphic", graphicId: "rich", patch: { timelineStart: 0 } }]);
  });
});

/** 剪一個主畫面片段，只留 keep 這幾段（片段裡的秒數）。 */
function cutting(doc: JsonObject, clipId: string, keep: ReadonlyArray<readonly [number, number]>): Cut {
  const clip = viewOf(doc).tracks.flatMap((track) => track.clips).find((item) => item.id === clipId)!;
  const keepRanges = keep.map(([start, end]) => ({ start, end }));
  return { clip, removed: cutsOf(clip, keepRanges), commands: [{ type: "smart_cut_clip", clipId, keepRanges }] };
}
const applied = (doc: JsonObject, ...cuts: Cut[]) => edit(doc, ...cutBatch(viewOf(doc), cuts));
/** 主畫面以外的片段：[id, 開始, 結束]。 */
const others = (doc: JsonObject) => viewOf(doc).tracks.filter((track) => track.id !== "video-main")
  .flatMap((track) => track.clips.map((clip) => [clip.id, Number(clip.start.toFixed(3)), Number(clip.end.toFixed(3))]));
const effect = (doc: JsonObject, id: string, start: number, duration: number, more: { track?: string; uri?: string; length?: number } = {}) => soundCommands(doc, id, start, duration, { role: SOUND_EFFECT_ROLE, ...more });
const voice = (doc: JsonObject, id: string, start: number, duration: number) => soundCommands(doc, id, start, duration, { role: NARRATION_ROLE });
const voiceOn = (doc: JsonObject, id: string, start: number, duration: number) => soundCommands(doc, id, start, duration, { role: NARRATION_ROLE, track: "voices" });

describe("cutBatch：疊在同一段時間上的聲音與畫面跟著內容走", () => {
  it("沒有要剪的就沒有指令", () => {
    expect(cutBatch(viewOf(base()), [])).toEqual([]);
  });

  it("前面的不動、剪掉的地方裡面的到剪接點、後面的往前移；只有字卡和聲音，沒有多出來的片段", () => {
    let doc = base();
    doc = edit(doc, ...effect(doc, "early", 1, 0.5));
    doc = edit(doc, ...effect(doc, "inside", 5, 0.5), ...effect(doc, "late", 8, 0.5), ...effect(doc, "next", 14, 0.5), titleCommand("title", 8, 1));
    // 第一段只留 0～4、6～10 秒。
    const next = applied(doc, cutting(doc, "clip-1", [[0, 4], [6, 10]]));
    expect(others(next)).toEqual([["early", 1, 1.5], ["inside", 4, 4.5], ["late", 6, 6.5], ["next", 12, 12.5]]);
    expect(spans(next)).toEqual([["title", 6, 1]]);
    expect(viewOf(next).duration).toBe(18);
  });

  it("好幾段一起剪：每個都用「它前面一共剪掉幾秒」算", () => {
    let doc = base();
    doc = edit(doc, ...effect(doc, "a", 9, 0.5));
    doc = edit(doc, ...effect(doc, "b", 19, 0.5));
    const next = applied(doc, cutting(doc, "clip-1", [[1, 3], [5, 10]]), cutting(doc, "clip-2", [[0, 2], [4, 10]]));
    expect(others(next)).toEqual([["a", 6, 6.5], ["b", 14, 14.5]]);
  });

  it("內建的音效對齊它打在點上的那一刻，不是檔案開頭", () => {
    let doc = base();
    // 「咻」0.22 秒時最大聲：放成剛好打在 6 秒（剪掉 4～6 秒之後，6 秒變成 4 秒）。
    doc = edit(doc, ...effect(doc, "whoosh", 5.8, 0.7, { uri: bundledSoundUri("air-whoosh") }));
    const next = applied(doc, cutting(doc, "clip-1", [[0, 4], [6, 10]]));
    // 5.8 + 0.22 = 6.02 → 剪完是 4.02 → 從 3.8 開始。
    expect(others(next)).toEqual([["whoosh", 3.8, 4.5]]);
  });

  it("音效擠在一起時前一個的尾巴切掉，完全蓋住的拿掉；旁白不切，後面的往後讓", () => {
    let doc = base();
    doc = edit(doc, ...effect(doc, "tail", 3, 1.5));
    doc = edit(doc, ...effect(doc, "covered", 5, 0.5), ...effect(doc, "keep", 5.5, 0.5));
    // 剪掉 4～6：tail 3～4.5、covered 和 keep 都到 4 秒。
    expect(others(applied(doc, cutting(doc, "clip-1", [[0, 4], [6, 10]])))).toEqual([["tail", 3, 4], ["keep", 4, 4.5]]);

    let talk = base();
    talk = edit(talk, ...voice(talk, "one", 3, 2.5));
    talk = edit(talk, ...voice(talk, "two", 6, 1));
    expect(others(applied(talk, cutting(talk, "clip-1", [[0, 4], [6, 10]])))).toEqual([["one", 3, 5.5], ["two", 5.5, 6.5]]);
  });

  it("旁白不會超出影片結尾：往前挪；音效超出的部分切掉；原本就超出影片的不動長度", () => {
    let doc = base();
    doc = edit(doc, ...voice(doc, "bye", 16, 3));
    doc = edit(doc, ...effect(doc, "clap", 19, 1, { track: "sfx" }), ...soundCommands(doc, "over", 18, 6, { track: "extra" }));
    // 第二段只留前 5 秒：影片剩 15 秒。
    const next = applied(doc, cutting(doc, "clip-2", [[0, 5]]));
    // 掌聲在被剪掉的那段裡：落在片尾，沒有時間可以響，拿掉。
    expect(others(next)).toEqual([["bye", 12, 15], ["over", 15, 21]]);
  });

  it("背景音樂：自動接到片尾的由剪輯核心對齊；播完就停的切到片尾為止", () => {
    let looped = base();
    looped = edit(looped, ...soundCommands(looped, "song", 0, 8, { role: BACKGROUND_MUSIC_ROLE }), { type: "set_clip_own", clipId: "song", patch: { loop: "song-key" } });
    const next = applied(looped, cutting(looped, "clip-1", [[0, 4], [6, 10]]));
    expect(others(next)[0]).toEqual(["song", 0, 8]);
    expect(Math.max(...viewOf(next).tracks.flatMap((track) => track.clips.map((clip) => clip.end)))).toBe(18);

    let plain = base();
    plain = edit(plain, ...soundCommands(plain, "song", 0, 20, { role: BACKGROUND_MUSIC_ROLE }));
    expect(others(applied(plain, cutting(plain, "clip-1", [[0, 4], [6, 10]])))).toEqual([["song", 0, 18]]);
  });

  it("疊在上面的子母畫面也跟著走、不切短", () => {
    const doc = edit(
      base(),
      { type: "add_track", track: { id: "pip", name: "疊加 1", kind: "video", locked: false, muted: false, clips: [] } },
      { type: "add_clip", clip: { ...(asObjects(asObjects(movie([3]).tracks)[0]!.clips)[0] as never as { id: string }), id: "small", trackId: "pip", timelineStart: 7, duration: 3 } as never },
    );
    expect(others(applied(doc, cutting(doc, "clip-1", [[0, 4], [6, 10]])))).toEqual([["small", 5, 8]]);
  });
});

describe("cutBatch 的 cutVoices：旁白和畫面剪在同一個地方（照字幕剪掉一句話時）", () => {
  let serial = 0;
  const options: CutBatchOptions = { cutVoices: true, newId: () => `n${++serial}` };
  /** 聲音軌的片段：[開始, 結束, 素材從第幾秒]。 */
  const heard = (doc: JsonObject) => viewOf(doc).tracks.filter((track) => track.kind === "audio")
    .flatMap((track) => track.clips.map((clip) => [clip.start, clip.end, clip.sourceStart].map((value) => Number(value.toFixed(2))))).sort((a, b) => a[0]! - b[0]!);
  const cut = (doc: JsonObject, ...cuts: Cut[]) => {
    const next = edit(doc, ...cutBatch(viewOf(doc), cuts, options));
    // 剪完還是一個開得起來、能再改的專案。
    expect(validateEditable(next)).toEqual([]);
    return next;
  };

  it("從頭講到尾的旁白被剪兩刀：剩三段，聲音接著聲音，每一段都還對著原本的畫面", () => {
    let doc = base();
    doc = edit(doc, ...voice(doc, "talk", 0, 20));
    const next = cut(doc, cutting(doc, "clip-1", [[0, 3], [5, 10]]), cutting(doc, "clip-2", [[0, 2], [6, 10]]));
    // 剪掉 3～5 秒和 12～16 秒。
    expect(heard(next)).toEqual([[0, 3, 0], [3, 10, 5], [10, 14, 16]]);
    expect(viewOf(next).duration).toBe(14);
  });

  it("剪到旁白的頭、尾：各剪掉那一截；整段都在被剪掉的地方：拿掉；沒碰到的整段往前移", () => {
    let doc = base();
    doc = edit(doc, ...voice(doc, "head", 1, 3));
    doc = edit(doc, ...voice(doc, "gone", 4.5, 0.5), ...voice(doc, "tail", 11, 3), ...voice(doc, "whole", 17, 2));
    // 剪掉 0～2、4～6、13～15 秒：一共 6 秒。
    const next = cut(doc, cutting(doc, "clip-1", [[2, 4], [6, 10]]), cutting(doc, "clip-2", [[0, 3], [5, 10]]));
    expect(heard(next)).toEqual([[0, 2, 1], [7, 9, 0], [11, 13, 0]]);
  });

  it("音樂不切（切了會跳拍）、音效照樣整個移過去；沒開 cutVoices 時旁白也不切", () => {
    let doc = base();
    doc = edit(doc, ...soundCommands(doc, "song", 0, 20, { role: BACKGROUND_MUSIC_ROLE }), ...voiceOn(doc, "talk", 0, 10), ...effect(doc, "ding", 8, 0.5, { track: "sfx" }));
    const target = cutting(doc, "clip-1", [[0, 4], [6, 10]]);
    expect(heard(cut(doc, target))).toEqual([[0, 18, 0], [0, 4, 0], [4, 8, 6], [6, 6.5, 0]]);
    expect(heard(applied(doc, target))).toEqual([[0, 18, 0], [0, 10, 0], [6, 6.5, 0]]);
  });
});

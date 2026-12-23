import { describe, expect, it } from "vitest";
import { BACKGROUND_MUSIC_ROLE, NARRATION_ROLE, SOUND_EFFECT_ROLE, validateEditable, type JsonObject } from "@cut/project-adapter";
import { planBeatCuts, songsIn, timelineBeats, usedRange, type BeatOptions } from "./beatCuts";
import type { SongBeats } from "./beats";
import { edit, movie, soundCommands, titleCommand, viewOf } from "./testing";

/** 120 BPM：每 0.5 秒一拍，第一拍在 first 秒（也是小節的第一拍）。 */
function steady(first = 0, seconds = 60, step = 0.5): SongBeats {
  return { bpm: 60 / step, beats: Array.from({ length: Math.floor((seconds - first) / step) + 1 }, (_, index) => first + index * step), downbeat: 0, strength: 0.9, steady: true };
}

/** 加一首音樂（預設從頭放、和影片一樣長）。 */
const withSong = (doc: JsonObject, start = 0, more: { duration?: number; length?: number; loop?: boolean } = {}) => edit(
  doc,
  ...soundCommands(doc, "song", start, more.duration ?? viewOf(doc).duration - start, { role: BACKGROUND_MUSIC_ROLE, length: more.length }),
  ...(more.loop ? [{ type: "set_clip_own", clipId: "song", patch: { loop: "song-key" } } as const] : []),
);
const NUDGE: BeatOptions = { mode: "nudge", keep: "start" };
const round = (value: number) => Number(value.toFixed(2));
const mainOf = (doc: JsonObject) => viewOf(doc).tracks.find((track) => track.id === "video-main")!.clips;
/** 主畫面每一段：[開始, 結束, 素材從第幾秒]。 */
const spans = (doc: JsonObject) => mainOf(doc).map((clip) => [round(clip.start), round(clip.end), round(clip.sourceStart)]);

function run(doc: JsonObject, beats: SongBeats, options: BeatOptions) {
  const view = viewOf(doc);
  let next = 0;
  const plan = planBeatCuts(view, songsIn(view)[0]!, beats, options, () => `b${++next}`);
  return { plan, after: plan.command ? edit(doc, plan.command) : doc };
}

describe("songsIn：可以對拍子的音樂", () => {
  it("旁白、音效不算；自動接到片尾的好幾段算一首；電腦版沒標用途的聲音也列出來", () => {
    let doc = withSong(movie([30]), 0, { duration: 10, length: 10, loop: true });
    doc = edit(doc, ...soundCommands(doc, "voice", 1, 2, { track: "talk", role: NARRATION_ROLE }), ...soundCommands(doc, "ding", 4, 1, { track: "sfx", role: SOUND_EFFECT_ROLE }), ...soundCommands(doc, "desktop", 5, 3, { track: "other" }));
    const songs = songsIn(viewOf(doc));
    expect(songs.map((song) => [song.name, song.segments.length])).toEqual([["song.mp3", 4], ["desktop.mp3", 1]]);
    expect(usedRange(songs[0]!)).toEqual({ start: 0, end: 10 });
  });
});

describe("timelineBeats：歌的拍子換算成時間軸的時間", () => {
  const times = (doc: JsonObject, beats: SongBeats) => timelineBeats(songsIn(viewOf(doc))[0]!, beats).map((beat) => round(beat.time));

  it("從 3 秒開始放、跳過前奏 1 秒：第一拍跟著算；放完之後沒有拍子", () => {
    let doc = withSong(movie([20]), 3, { duration: 4, length: 30 });
    doc = edit(doc, { type: "trim_clip_start", clipId: "song", seconds: 1 });
    // 素材 1～4 秒放在 3～6 秒；拍子在素材的 0.2、0.7、1.2…
    expect(times(doc, steady(0.2))).toEqual([3.2, 3.7, 4.2, 4.7, 5.2, 5.7]);
  });

  it("變速兩倍：拍子的間隔變一半", () => {
    let doc = withSong(movie([20]), 0, { duration: 4, length: 4 });
    doc = edit(doc, { type: "set_clip_speed", clipId: "song", speed: { rate: 2 } });
    expect(times(doc, steady(0, 4))).toEqual([0, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
  });

  it("從頭再放：在兩段交疊的中間換成下一段的拍子，擠在一起的不重複算", () => {
    const doc = withSong(movie([25]), 0, { duration: 10, length: 10, loop: true });
    // 接的地方重疊 1.2 秒：第二段從 8.8 秒開始，換手在 9.4 秒；第一段最後一拍 9.0，第二段的拍子在 8.8、9.3、9.8…
    const list = times(doc, steady(0, 10)).filter((time) => time > 8 && time < 11);
    expect(list).toEqual([8.5, 9, 9.8, 10.3, 10.8]);
  });
});

describe("planBeatCuts：把片段剪短，換畫面對準拍子", () => {
  it("對準最近的拍子：每段最多剪一拍，最後一段不剪；音樂不動、縮到新的片尾；再做一次沒有東西要剪", () => {
    const doc = withSong(movie([4.2, 3.4, 5.3]), 0, { length: 60 });
    const { plan, after } = run(doc, steady(0.1), NUDGE);
    // 4.2 → 4.1；第二段到 7.5 → 7.1；第三段是最後一段：7.1＋5.3。
    expect(spans(after)).toEqual([[0, 4.1, 0], [4.1, 7.1, 0], [7.1, 12.4, 0]]);
    expect(plan).toMatchObject({ count: 2, joints: 2, aligned: 2, captions: 0, skipped: [] });
    expect(round(plan.removed)).toBe(0.5);
    // 紅色標在剪之前的時間軸上。
    expect(plan.removedRanges.map((range) => [round(range.start), round(range.end)])).toEqual([[4.1, 4.2], [7.2, 7.6]]);
    expect(viewOf(after).tracks.find((track) => track.id === "audio-main")!.clips.map((clip) => [clip.start, round(clip.end)])).toEqual([[0, 12.4]]);
    expect(validateEditable(after)).toEqual([]);
    expect(run(after, steady(0.1), NUDGE).plan).toMatchObject({ count: 0, joints: 2, aligned: 2, command: null });
  });

  it("每 4 拍換一段：每段都剪成 2 秒，照片也一樣；留中間時頭尾各剪一半；做兩次結果一樣", () => {
    const doc = withSong(movie([6, -5, 3, 4]), 0, { length: 60 });
    const start = run(doc, steady(), { mode: 4, keep: "start" });
    expect(spans(start.after)).toEqual([[0, 2, 0], [2, 4, 0], [4, 6, 0], [6, 8, 0]]);
    const middle = run(doc, steady(), { mode: 4, keep: "middle" });
    expect(spans(middle.after)).toEqual([[0, 2, 2], [2, 4, 1.5], [4, 6, 0.5], [6, 8, 1]]);
    expect(middle.plan).toMatchObject({ count: 4, joints: 3, aligned: 3 });
    expect(run(middle.after, steady(), { mode: 4, keep: "middle" }).plan.command).toBeNull();
  });

  it("第一拍不在開頭：第一段多留一點，之後都在小節的第一拍換；不夠長的退回最近的拍子", () => {
    const doc = withSong(movie([6, 1.3, 6, 6]), 0, { length: 60 });
    const { after, plan } = run(doc, steady(0.4), { mode: 4, keep: "start" });
    // 小節在 0.4、2.4、4.4、6.4…。第一段不是只留 0.4 秒，到 2.4；第二段只有 1.3 秒 → 到 3.4 那一拍；第三段剛好半小節就回到小節上。
    expect(spans(after).map(([from, to]) => [from, to])).toEqual([[0, 2.4], [2.4, 3.4], [3.4, 4.4], [4.4, 6.4]]);
    expect(plan.aligned).toBe(3);
  });

  it("音樂放到一半才開始：前面的不剪；跨在音樂開頭的那一段只剪後面，音樂的位置不變", () => {
    const doc = withSong(movie([3, 6.3, 5.3, 5]), 5, { duration: 12, length: 60 });
    const { after, plan } = run(doc, steady(0.2), { mode: "nudge", keep: "middle" });
    // 音樂從 5 秒開始，拍子在 5.2、5.7…；第二段 3～9.3 → 9.2；第三段 9.2～14.5 → 14.2（中間：頭尾各剪一些）。
    expect(spans(after).map(([from, to]) => [from, to])).toEqual([[0, 3], [3, 9.2], [9.2, 14.2], [14.2, 19.2]]);
    expect(spans(after)[1]![2]).toBe(0);
    expect(viewOf(after).tracks.find((track) => track.id === "audio-main")!.clips[0]!.start).toBe(5);
    expect(plan.skipped).toEqual([{ reason: "outside", count: 1 }]);
    expect(plan.joints).toBe(2);
  });

  it("自動接到片尾的音樂：剪完影片變短，音樂還是剛好到片尾", () => {
    const doc = withSong(movie([8, 8, 8, 8]), 0, { duration: 10, length: 10, loop: true });
    const { after } = run(doc, steady(0, 10), { mode: 8, keep: "start" });
    const view = viewOf(after);
    const film = mainOf(after).at(-1)!.end;
    expect(film).toBeLessThan(20);
    expect(Math.max(...view.tracks.flatMap((track) => track.clips.map((clip) => clip.end)))).toBeCloseTo(film, 6);
    expect(validateEditable(after)).toEqual([]);
  });

  it("錄了旁白的、太短的不剪，並說明原因；字幕被剪到會提醒；轉場留著", () => {
    let doc = withSong(movie([4.2, 4.2, 0.4, 4.3, 4]), 0, { length: 60 });
    doc = edit(
      doc,
      ...soundCommands(doc, "voice", 5, 2, { track: "talk", role: NARRATION_ROLE }),
      { type: "add_caption", caption: { id: "said", text: "最後一句", start: 12, duration: 1 } },
      titleCommand("title", 9, 1),
      { type: "set_clip_creative", clipId: "clip-4", patch: { transitionOut: { presetId: "fade", duration: 0.5 } } },
      { type: "set_clip_creative", clipId: "clip-5", patch: { transitionIn: { presetId: "fade", duration: 0.5 } } },
    );
    const { after, plan } = run(doc, steady(), NUDGE);
    // 4.2 → 4；旁白那段不動（4～8.2）；0.4 秒那段再剪就太短（8.2～8.6）；第四段 8.6～12.9 → 12.5。
    expect(spans(after).map(([from, to]) => [from, to])).toEqual([[0, 4], [4, 8.2], [8.2, 8.6], [8.6, 12.5], [12.5, 16.5]]);
    expect(plan.skipped).toEqual([{ reason: "narration", count: 1 }, { reason: "short", count: 1 }]);
    expect(plan).toMatchObject({ count: 2, joints: 4, aligned: 2, captions: 1 });
    expect(mainOf(after)[3]!.transitionOut).toEqual({ presetId: "fade", duration: 0.5 });
    expect(mainOf(after)[4]!.transitionIn).toEqual({ presetId: "fade", duration: 0.5 });
  });
});

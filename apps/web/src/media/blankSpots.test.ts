import type { EditCommand } from "@cut/editor-core";
import { newMediaAsset, newTimelineClip, NARRATION_ROLE, type JsonObject } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { closeTail, gapProblems, gapsOf, tailOf, tailProblem } from "./blankSpots";
import { Draft } from "./draft";
import { edit, movie, soundCommands, titleCommand, viewOf } from "./testing";

const caption = (id: string, start: number, duration: number): EditCommand => ({ type: "add_caption", caption: { id, text: "字幕", start, duration } });
const narration = (doc: JsonObject, start: number, duration: number) => soundCommands(doc, "voice", start, duration, { role: NARRATION_ROLE });
const song = (doc: JsonObject, start: number, duration: number) => soundCommands(doc, "song", start, duration, { role: "background-music" });
/** 疊在上面的一張圖片。 */
const picture = (id: string, start: number, duration: number): EditCommand[] => [
  { type: "add_track", track: { id: `track-${id}`, name: "疊加", kind: "video", locked: false, muted: false, clips: [] } },
  { type: "import_asset", asset: newMediaAsset({ id: `asset-${id}`, name: `${id}.png`, kind: "image", duration, width: 400, height: 400 }) as never },
  { type: "add_clip", clip: newTimelineClip({ id, assetId: `asset-${id}`, trackId: `track-${id}`, timelineStart: start, sourceStart: 0, duration, volume: 1 }) as never },
];

/** 一行看得懂的時間軸：每一段從第幾秒到第幾秒。 */
const layout = (doc: JsonObject) => viewOf(doc).tracks.flatMap((track) => track.clips.map(({ id, start, end }) => `${id} ${start.toFixed(1)}–${end.toFixed(1)}`));
const closed = (doc: JsonObject) => {
  const draft = new Draft(doc);
  closeTail(draft);
  return draft;
};

/** 三段影片，中間那段拿掉但不補位：4～7 秒是黑的。 */
const holed = () => edit(movie([4, 3, 5]), { type: "delete_clip", clipId: "clip-2" });

describe("主畫面中間空著的地方", () => {
  it("片段之間、第一段之前都算；差不到半格不算", () => {
    expect(gapsOf(viewOf(movie([4, 3])))).toEqual([]);
    expect(gapsOf(viewOf(holed()))).toEqual([{ start: 4, end: 7 }]);
    expect(gapsOf(viewOf(edit(movie([4, 3]), { type: "delete_clip", clipId: "clip-1" })))).toEqual([{ start: 0, end: 4 }]);
    const sliver = movie([4, 3]);
    const [track] = (sliver.tracks as JsonObject[]).filter(({ id }) => id === "video-main");
    (track!.clips as JsonObject[])[1]!.timelineStart = 4.01;
    expect(gapsOf(viewOf(sliver))).toEqual([]);
  });

  it("上面放了字卡或圖片當底：故意的，不列；從頭到尾都在的浮水印不算", () => {
    expect(gapsOf(viewOf(edit(holed(), titleCommand("chapter", 4, 3))))).toEqual([]);
    expect(gapsOf(viewOf(edit(holed(), ...picture("card", 4.2, 2.5))))).toEqual([]);
    // 只有一點點蓋到、或主要不是放在這裡的，還是要說。
    expect(gapsOf(viewOf(edit(holed(), titleCommand("short", 4, 1))))).toHaveLength(1);
    expect(gapsOf(viewOf(edit(holed(), titleCommand("name", 0, 12))))).toHaveLength(1);
    expect(gapsOf(viewOf(edit(holed(), titleCommand("mark", 0, 12, { own: { whole: true } }))))).toHaveLength(1);
    // 空的地方佔了整支的一大半，浮水印還是不算。
    const mostly = edit(movie([3, 7, 2]), { type: "delete_clip", clipId: "clip-2" }, titleCommand("mark", 0, 12, { own: { whole: true } }));
    expect(gapsOf(viewOf(mostly))).toEqual([{ start: 3, end: 10 }]);
  });

  it("說得出在哪裡、多長；按一下往前補", () => {
    const [problem] = gapProblems(viewOf(holed()), holed());
    expect(problem).toMatchObject({ title: "0:04.0 起有 3.0 秒沒有畫面", at: 4, sure: true, fix: { how: "close", at: 4, label: "往前補" } });
  });

  it("空的那段有字幕，不能直接拿掉：說原因，不給按", () => {
    const doc = edit(holed(), caption("said", 5, 1));
    const [problem] = gapProblems(viewOf(doc), doc);
    expect(problem!.fix).toBeNull();
    expect(problem!.why).toMatch(/上面放了字或聲音.*先把它們移開/);
  });
});

describe("播完之後還有別的東西", () => {
  it("主畫面最長就沒事；空的專案不說話", () => {
    expect(tailOf(viewOf(movie([4, 3])))).toBeNull();
    expect(tailProblem(viewOf(movie([])), movie([]))).toBeNull();
    const even = edit(movie([4]), ...song(movie([4]), 0, 4));
    expect(tailOf(viewOf(even))).toBeNull();
  });

  it("片尾的黑底字卡是故意的", () => {
    expect(tailOf(viewOf(edit(movie([4]), titleCommand("bye", 4, 2))))).toBeNull();
    // 音樂多出一大截、字卡只有一點點：不是片尾字卡。
    const doc = edit(movie([4]), ...song(movie([4]), 0, 20), titleCommand("bye", 4, 2));
    expect(tailOf(viewOf(doc))).toEqual({ start: 4, end: 20 });
  });

  it("音樂、疊加的畫面比影片長：收在片尾；整個在後面的拿掉，而且先說", () => {
    const base = movie([6]);
    const music = edit(base, ...song(base, 0, 9));
    expect(tailProblem(viewOf(music), music)).toMatchObject({ title: "最後 3.0 秒沒有畫面", at: 6, sure: true, fix: { how: "tail", label: "收在片尾" } });
    expect(tailProblem(viewOf(music), music)!.why).toMatch(/背景音樂還沒完：一起收在影片結束的地方。/);
    expect(layout(closed(music).doc)).toEqual(["clip-1 0.0–6.0", "song 0.0–6.0"]);

    const late = edit(music, caption("across", 5, 2), caption("after", 7.5, 1), ...picture("logo", 7, 1), ...picture("half", 3, 4.5));
    const problem = tailProblem(viewOf(late), late)!;
    expect(problem.why).toMatch(/影片結束之後的 1 句字幕、1 個疊在上面的畫面會拿掉/);
    expect(problem.sure).toBe(false);
    const draft = closed(late);
    expect(tailOf(draft.view)).toBeNull();
    expect(draft.view.captions.map(({ id, start, end }) => [id, start, end])).toEqual([["across", 5, 6]]);
    expect(layout(draft.doc)).toEqual(["clip-1 0.0–6.0", "song 0.0–6.0", "half 3.0–6.0"]);
  });

  it("超過的字卡不剪短、不丟掉：往前挪到片尾", () => {
    const base = movie([6]);
    const doc = edit(base, ...song(base, 0, 9), titleCommand("bye", 5, 2.5), titleCommand("long", 1, 7.5));
    expect(closed(doc).view.graphics.map(({ id, start, end }) => [id, start, end])).toEqual([["bye", 3.5, 6], ["long", 0, 6]]);
  });

  it("旁白還沒講完：影片的最後一格停住等它，旁白和它的字幕留在原地", () => {
    const base = movie([6]);
    const doc = edit(base, ...narration(base, 2, 6.5), ...soundCommands(base, "song", 0, 12, { role: "background-music", track: "music" }), caption("said", 6.5, 1.5));
    const problem = tailProblem(viewOf(doc), doc)!;
    expect(problem).toMatchObject({ title: "最後 6.0 秒沒有畫面", sure: true, fix: { label: "停住最後的畫面" } });
    expect(problem.why).toMatch(/旁白、背景音樂、字幕還沒完：讓最後的畫面停住，等旁白講完。/);
    const { view } = closed(doc);
    expect(tailOf(view)).toBeNull();
    const main = view.tracks.find(({ id }) => id === "video-main")!.clips;
    expect(main.map(({ start, end }) => [start, Number(end.toFixed(2))])).toEqual([[0, 6], [6, 8.5]]);
    expect(main[1]!.timing).not.toBeNull();
    expect(view.tracks.flatMap(({ clips }) => clips).filter(({ id }) => id === "voice" || id === "song").map(({ id, start, end }) => [id, start, Number(end.toFixed(2))])).toEqual([["voice", 2, 8.5], ["song", 0, 8.5]]);
    expect(view.captions.map(({ start, end }) => [start, end])).toEqual([[6.5, 8]]);
  });

  it("最後是照片就把照片放久一點；停很久的順便慢慢推近", () => {
    const base = movie([3, -3]);
    const short = closed(edit(base, ...narration(base, 1, 7))).view;
    expect(short.tracks.find(({ id }) => id === "video-main")!.clips.map(({ id, start, end, motion }) => [id, start, end, motion])).toEqual([["clip-1", 0, 3, null], ["clip-2", 3, 8, null]]);
    const long = closed(edit(base, ...narration(base, 1, 14))).view;
    expect(long.tracks.find(({ id }) => id === "video-main")!.clips.at(-1)).toMatchObject({ end: 15, motion: { from: 1, to: 1.15 } });
  });

  it("旁白靜音的不用等，和其他聲音一樣收在片尾；鎖定的軌道收不了就說怎麼辦", () => {
    const base = movie([6]);
    const muted = edit(base, ...narration(base, 2, 6), { type: "set_clip_volume", clipId: "voice", volume: 0 });
    expect(layout(closed(muted).doc)).toEqual(["clip-1 0.0–6.0", "voice 2.0–6.0"]);
    const locked = edit(base, ...song(base, 0, 9));
    (locked.tracks as JsonObject[]).find(({ id }) => id === "audio-main")!.locked = true;
    const problem = tailProblem(viewOf(locked), locked)!;
    expect(problem.fix).toBeNull();
    expect(problem.why).toMatch(/手機沒辦法自動收好/);
  });

  it("旁白比影片長太多（一個畫面最多停 60 秒）：不能把講到一半的剪掉，說怎麼辦", () => {
    const base = movie([6]);
    const doc = edit(base, ...narration(base, 2, 80));
    const problem = tailProblem(viewOf(doc), doc)!;
    expect(problem.fix).toBeNull();
    expect(problem.why).toMatch(/旁白還沒完，手機沒辦法自動收好：.*在最後加照片、影片/);
    expect(closed(doc).view.tracks.flatMap(({ clips }) => clips).find(({ id }) => id === "voice")!.end).toBe(82);
  });
});

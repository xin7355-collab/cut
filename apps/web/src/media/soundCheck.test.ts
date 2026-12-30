import type { EditCommand } from "@cut/editor-core";
import { NARRATION_ROLE, type JsonObject } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { Draft } from "./draft";
import type { SoundMode } from "./exportAudio";
import { SOUND_STEP, soundProblems, speakingShare, type HeardSound } from "./soundCheck";
import { edit, movie, soundCommands, viewOf } from "./testing";

/** 響度（LUFS）換成能量，和 mastering.ts 的 loudnessOf 相反。 */
const energy = (lufs: number) => 10 ** ((lufs + 0.691) / 10);
const levels = (seconds: number, at: (time: number) => number) => Float64Array.from({ length: Math.round(seconds / SOUND_STEP) }, (_, index) => energy(at((index + 0.5) * SOUND_STEP)));
const NONE = -Infinity;
/** 聽到的聲音：每一秒多大聲（LUFS）、像不像在講話。 */
const heard = (seconds: number, front: (time: number) => number, music: (time: number) => number = () => NONE, voice: ((time: number) => number) | null = () => 0, unheard: HeardSound["unheard"] = []): HeardSound => ({
  front: levels(seconds, front), music: levels(seconds, music), unheard,
  voice: voice && Float32Array.from({ length: Math.round(seconds / SOUND_STEP) }, (_, index) => voice((index + 0.5) * SOUND_STEP)),
});

const caption = (id: string, start: number, duration: number): EditCommand => ({ type: "add_caption", caption: { id, text: "講話", start, duration } });
const song = (doc: JsonObject, start: number, duration: number, volume = 0.3, id = "song") => soundCommands(doc, id, start, duration, { role: "background-music", volume, length: 60, ...(id === "song" ? {} : { track: id }) });
const find = (doc: JsonObject, sound: HeardSound | null, mode: SoundMode = "level") => soundProblems(viewOf(doc), doc, sound, mode);
const titles = (doc: JsonObject, sound: HeardSound | null, mode?: SoundMode) => find(doc, sound, mode).map(({ title }) => title);

describe("沒有聲音", () => {
  it("全部關掉或只有照片：不用聽就知道；帶去加聲音，不自動替人決定", () => {
    expect(find(movie([-4, -5]), null)).toMatchObject([{ title: "整支都沒有聲音", at: null, sure: false, fix: { how: "go", tool: "sound" } }]);
    expect(titles(edit(movie([4]), { type: "set_clip_volume", clipId: "clip-1", volume: 0 }), null)).toEqual(["整支都沒有聲音"]);
    expect(titles(movie([4]), null)).toEqual([]);
  });

  it("檔案有聲音軌，但從頭到尾都沒聲音，也算", () => {
    expect(titles(movie([8]), heard(8, () => NONE))).toEqual(["整支都沒有聲音"]);
    expect(titles(movie([8]), heard(8, () => -90), "original")).toEqual(["整支都沒有聲音"]);
  });

  it("中間忽然沒聲音 3 秒以上才列；很安靜的環境聲不能說成沒聲音", () => {
    const doc = movie([20]);
    expect(titles(doc, heard(20, (time) => (time > 8 && time < 12.5 ? NONE : -20)))).toEqual(["0:08.0 起有 4.5 秒完全沒有聲音"]);
    expect(titles(doc, heard(20, (time) => (time > 8 && time < 10.5 ? NONE : -20)))).toEqual([]);
    expect(titles(doc, heard(20, (time) => (time > 8 && time < 12.5 ? -65 : -20)))).toEqual([]);
    expect(titles(doc, heard(20, (time) => (time < 4 || time > 15 ? NONE : -20)))).toEqual(["有 2 個地方完全沒有聲音，一共 9.0 秒"]);
  });

  it("沒聽到的地方（檔案沒連結、解不開）不能說沒有聲音；沒有畫面的地方已經另外列了", () => {
    const doc = movie([20]);
    expect(titles(doc, heard(20, (time) => (time > 8 && time < 14 ? NONE : -20), undefined, undefined, [{ start: 8, end: 14 }]))).toEqual([]);
    const holed = edit(movie([6, 5, 6]), { type: "delete_clip", clipId: "clip-2" });
    expect(titles(holed, heard(17, (time) => (time > 6 && time < 11 ? NONE : -20)))).toEqual([]);
  });

  it("音樂先播完：接到片尾就好了，其他的靜音照樣說", () => {
    const base = movie([-10, -10, -10]);
    const doc = edit(base, ...song(base, 4, 12));
    const sound = heard(30, () => NONE, (time) => (time > 4 && time < 16 ? -25 : NONE));
    const [start, ends] = find(doc, sound).sort((a, b) => a.at! - b.at!);
    expect(ends).toMatchObject({ title: "音樂播完之後，有 14.0 秒沒有聲音", at: 16, sure: true, fix: { label: "音樂接到片尾" } });
    expect(start).toMatchObject({ title: "0:00.0 起有 4.0 秒完全沒有聲音", fix: { how: "go" } });
    const draft = new Draft(doc);
    if (ends!.fix?.how === "edit") ends!.fix.run(draft);
    expect(draft.view.tracks.flatMap(({ clips }) => clips).filter(({ assetId }) => assetId === "asset-song").map(({ start: from, end }) => [from, end]).at(-1)![1]).toBe(30);
    // 已經會自動接的、只放一兩秒的片頭音樂不提。
    expect(titles(draft.doc, heard(30, () => NONE, (time) => (time > 4 ? -25 : NONE)))).toEqual(["0:00.0 起有 4.0 秒完全沒有聲音"]);
    const jingle = edit(base, ...song(base, 0, 2));
    expect(titles(jingle, heard(30, () => NONE, (time) => (time < 2 ? -25 : NONE)))).toEqual(["0:02.0 起有 28.0 秒完全沒有聲音"]);
  });
});

describe("太小聲", () => {
  it("原音很小聲：改成拉平；已經會拉平的不用", () => {
    const doc = movie([20]);
    expect(find(doc, heard(20, () => -38), "original")).toMatchObject([{ title: "整支很小聲", at: null, sure: true, fix: { how: "sound", mode: "level" } }]);
    expect(titles(doc, heard(20, () => -38), "level")).toEqual([]);
    expect(titles(doc, heard(20, () => -24), "original")).toEqual([]);
  });

  it("錄到的聲音很小：建議降噪，但不自動加；有一部分沒聽到就不下結論", () => {
    const doc = movie([20]);
    expect(find(doc, heard(20, () => -45))).toMatchObject([{ title: "錄到的聲音很小", sure: false, fix: { how: "sound", mode: "level-denoise" } }]);
    expect(titles(doc, heard(20, () => -45), "level-denoise")).toEqual([]);
    expect(titles(doc, heard(20, () => -45, undefined, undefined, [{ start: 0, end: 2 }]))).toEqual([]);
    // 照片配很輕的音效：沒有「錄到的聲音」，降噪也沒有用。
    const photos = movie([-10, -10]);
    const chime = edit(photos, ...soundCommands(photos, "chime", 1, 2, { role: "sound-effect" }));
    expect(titles(chime, heard(20, () => -45))).toEqual([]);
  });
});

describe("音樂蓋過講話", () => {
  const base = movie([20]);
  const narrated = edit(base, ...soundCommands(base, "voice", 2, 10, { role: NARRATION_ROLE, track: "voice" }), ...song(base, 0, 20, 0.5));
  const talking = (time: number) => (time > 2 && time < 12 ? -22 : -60);

  it("旁白一定是講話：差不到 7 就調小，留 12 的差距；說得出從多少調到多少", () => {
    const [problem] = find(narrated, heard(20, talking, () => -24));
    expect(problem).toMatchObject({ title: "音樂蓋過講話", at: 2, sure: true, fix: { label: "音樂調小" } });
    expect(problem!.why).toBe("音樂和講話差不多大聲，聽不清楚在說什麼：音量從 50% 調到 16%。");
    const draft = new Draft(narrated);
    if (problem!.fix?.how === "edit") problem!.fix.run(draft);
    expect(draft.view.tracks.flatMap(({ clips }) => clips).find(({ id }) => id === "song")!.volume).toBe(0.16);
    expect(find(narrated, heard(20, talking, () => -18))[0]!.why).toMatch(/音樂比講話還大聲/);
    expect(titles(narrated, heard(20, talking, () => -30))).toEqual([]);
  });

  it("影片本身的聲音：有字幕、聽起來又像講話才算，而且不自動改；海浪聲配手打的字幕不算", () => {
    const doc = edit(base, ...song(base, 0, 20, 0.5), caption("a", 3, 4), caption("b", 8, 4));
    expect(find(doc, heard(20, () => -22, () => -24, () => 0.8))).toMatchObject([{ title: "音樂蓋過講話", sure: false }]);
    expect(titles(doc, heard(20, () => -22, () => -24, () => 0.1))).toEqual([]);
    expect(titles(doc, heard(20, () => -22, () => -24, null))).toEqual([]);
    expect(titles(edit(base, ...song(base, 0, 20, 0.5)), heard(20, () => -22, () => -24, () => 0.8))).toEqual([]);
  });

  it("只看講話和音樂同時有的地方；兩首就說是哪一首", () => {
    const doc = edit(base, ...soundCommands(base, "voice", 0, 8, { role: NARRATION_ROLE, track: "voice" }), ...song(base, 0, 9, 0.5), ...song(base, 10, 10, 0.5, "late"));
    const found = find(doc, heard(20, (time) => (time < 8 ? -22 : -60), () => -22));
    expect(found.map(({ title }) => title)).toEqual(["「song.mp3」蓋過講話"]);
  });
});

it("這段時間有幾成像在講話：太小聲的不算；判斷不了的看大小聲", () => {
  const sound = heard(10, (time) => (time < 5 ? -20 : -60), undefined, (time) => (time < 2 ? 0.9 : 0.1));
  expect(speakingShare(sound, { start: 0, end: 10 })).toBeCloseTo(0.2);
  expect(speakingShare({ ...sound, voice: null }, { start: 0, end: 10 })).toBeCloseTo(0.5);
  expect(speakingShare(sound, { start: 20, end: 30 })).toBe(0);
});

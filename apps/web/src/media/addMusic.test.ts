import { describe, expect, it } from "vitest";
import { BACKGROUND_MUSIC_ROLE, buildView, NARRATION_ROLE, parseEditkinText, serializeEditkin, validateEditable, type JsonObject } from "@cut/project-adapter";
import { applyEdit } from "@cut/editor-core";
import { musicSummary, planMusic, type MusicOptions, type MusicPlan, type PickedMusic } from "./addMusic";
import type { MediaInfo } from "./library";
import { songById, songToAdd } from "./songs";
import { edit, fakeSong, movie, soundCommands } from "./testing";

const song = (duration: number, name = "song.m4a", patch: Partial<MediaInfo> = {}) => ({
  name,
  info: { kind: "audio", duration, startTime: 0, width: null, height: null, videoCodec: null, videoDecodable: false, audioCodec: "aac", audioDecodable: true, ...patch } as MediaInfo,
});

function ids(prefix = "t") {
  let next = 0;
  return () => `${prefix}${++next}`;
}

function plan(doc: JsonObject, picked: PickedMusic, options: Partial<MusicOptions> = {}): MusicPlan & { ok: true } {
  const result = planMusic(buildView(doc), picked, { start: 0, volume: 0.3, loop: true, newId: ids(), ...options });
  if (!result.ok) throw new Error(result.error);
  return result;
}
const added = (doc: JsonObject, picked: PickedMusic, options: Partial<MusicOptions> = {}) => applyEdit(doc, plan(doc, picked, options).command).doc;
const refused = (doc: JsonObject, picked: ReturnType<typeof song>, options: Partial<MusicOptions> = {}) => planMusic(buildView(doc), picked, { start: 0, volume: 0.3, loop: true, ...options });

/** 聲音軌上的片段：[軌道, 素材名稱, 開始, 結束]。 */
function sounds(doc: JsonObject) {
  const view = buildView(doc);
  return view.tracks.filter((track) => track.kind === "audio").flatMap((track) => track.clips.map((clip) => [track.id, view.assetById.get(clip.assetId)!.name, Number(clip.start.toFixed(3)), Number(clip.end.toFixed(3))]));
}

describe("planMusic（加背景音樂）", () => {
  it("比影片長：放到影片結尾為止，音量照選的，標成 Editkin 的背景音樂；電腦版打得開", () => {
    const doc = movie([4, 6]);
    const result = plan(doc, song(60));
    expect(result).toMatchObject({ start: 0, end: 10, plays: 1, tooShort: false, trimmed: true, silentTail: 0, replaced: null });
    expect(musicSummary(result, 0.3)).toBe("已加入背景音樂（0 秒起、放到 10 秒，音量 30%）。比影片長的部分切掉了。");
    const next = applyEdit(doc, result.command).doc;
    expect(sounds(next)).toEqual([["audio-main", "song.m4a", 0, 10]]);
    const view = buildView(next);
    expect(view.assetById.get(result.assetId)?.role).toBe(BACKGROUND_MUSIC_ROLE);
    expect(view.tracks.find((track) => track.id === "audio-main")!.clips[0]).toMatchObject({ id: result.clipId, volume: 0.3, loop: { part: 1 } });
    expect(validateEditable(next).filter((issue) => issue.level === "error")).toEqual([]);
    expect(parseEditkinText(serializeEditkin(next)).ok).toBe(true);
  });

  it("比影片短：從頭再接到片尾，說明接了幾次；算出來的和剪輯核心實際鋪的一樣", () => {
    const doc = movie([10, 10]);
    const result = plan(doc, song(8));
    // 重疊 1.2 秒：0～8、6.8～14.8、13.6～20（最後一次切在片尾）。
    expect(result).toMatchObject({ plays: 3, end: 20, trimmed: true, silentTail: 0 });
    expect(musicSummary(result, 0.3)).toContain("自動從頭接了 2 次。");
    const next = applyEdit(doc, result.command).doc;
    expect(sounds(next)).toEqual([["audio-main", "song.m4a", 0, 8], ["audio-main", "song.m4a", 13.6, 20], ["audio-music-b", "song.m4a", 6.8, 14.8]]);
    expect(Math.max(...sounds(next).map((item) => Number(item[3])))).toBe(result.end);
  });

  it("選「放完就停」：只放一次，算出後面幾秒沒有音樂", () => {
    const doc = movie([10, 10]);
    const result = plan(doc, song(8.01, "short.mp3"), { start: 1.01, loop: false });
    expect(result).toMatchObject({ start: 1, end: 9, plays: 1, trimmed: false, silentTail: 11 });
    expect(musicSummary(result, 0.5)).toBe("已加入背景音樂（1 秒起、放到 9 秒，音量 50%）。最後 11 秒沒有音樂。");
    expect(buildView(applyEdit(doc, result.command).doc).tracks.find((track) => track.id === "audio-main")!.clips[0]!.loop).toBeNull();
  });

  it("太短的聲音（不到 3 秒）不重複放，照樣加進去並說明", () => {
    const result = plan(movie([10]), song(2));
    expect(result).toMatchObject({ plays: 1, tooShort: true, end: 2, silentTail: 8 });
    expect(musicSummary(result, 0.3)).toContain("不到 3 秒，不適合一直重複，只放一次。最後 8 秒沒有音樂。");
  });

  it("同一個時間開始的音樂：換掉（自動接的整首、放完就停的都是），一次就能復原", () => {
    const doc = movie([10, 10]);
    const looped = added(doc, song(8, "old.m4a"));
    const swap = plan(looped, song(60, "new.m4a"), { newId: ids("n") });
    expect(swap.replaced).toBe("old.m4a");
    expect(musicSummary(swap, 0.3)).toContain("已把「old.m4a」換掉");
    expect(sounds(applyEdit(looped, swap.command).doc)).toEqual([["audio-main", "new.m4a", 0, 20]]);

    const plain = added(doc, song(8, "old.m4a"), { loop: false });
    expect(sounds(added(plain, song(60, "new.m4a"), { newId: ids("n") }))).toEqual([["audio-main", "new.m4a", 0, 20]]);
  });

  it("自動接的音樂正在放：新的從播放頭接手，原本那首縮到那裡為止", () => {
    const doc = added(movie([10, 10]), song(8, "one.m4a"));
    const next = added(doc, song(60, "two.m4a"), { start: 12, newId: ids("n") });
    expect(sounds(next)).toEqual([["audio-main", "one.m4a", 0, 8], ["audio-main", "two.m4a", 12, 20], ["audio-music-b", "one.m4a", 6.8, 12]]);
  });

  it("後面已經有一首：放到它之前；自己排好的音樂正在放、在影片最後、沒聲音的檔案：說明原因", () => {
    const base = movie([10, 10]);
    const doc = added(base, song(5, "later.m4a"), { start: 12, loop: false });
    const before = plan(doc, song(60, "first.m4a"), { newId: ids("n") });
    expect(before).toMatchObject({ end: 12, plays: 1, silentTail: 0 });
    expect(refused(doc, song(60), { start: 13 })).toMatchObject({ ok: false, error: expect.stringContaining("「later.m4a」還在放") });
    expect(refused(base, song(60), { start: 20 })).toMatchObject({ ok: false, error: expect.stringContaining("最後面") });
    expect(refused(movie([]), song(60))).toMatchObject({ ok: false, error: expect.stringContaining("先加影片") });
    expect(refused(base, song(5, "p.JPG", { kind: "image", audioCodec: null }))).toMatchObject({ ok: false, error: expect.stringContaining("沒有聲音") });
    expect(refused(base, song(5, "mute.MOV", { kind: "video", audioCodec: null }))).toMatchObject({ ok: false });
    expect(refused(base, song(0.01))).toMatchObject({ ok: false, error: expect.stringContaining("太短") });
  });

  it("聲音軌放著旁白、鎖定、靜音：另外開一條配樂軌，不擠在一起", () => {
    const base = movie([10]);
    const talking = edit(base, ...soundCommands(base, "talk", 2, 3, { role: NARRATION_ROLE }));
    expect(sounds(added(talking, song(60)))).toEqual([["audio-main", "talk.mp3", 2, 5], ["audio-music-a", "song.m4a", 0, 10]]);

    for (const state of ["locked", "muted"]) {
      const doc = { ...base, tracks: (base.tracks as JsonObject[]).map((track) => (track.id === "audio-main" ? { ...track, [state]: true } : track)) };
      expect(sounds(added(doc, song(60)))).toEqual([["audio-music-a", "song.m4a", 0, 10]]);
    }
    // 換掉在電腦上鎖定的那一首做不到：說明，不要變成兩首一起放。
    const old = added(base, song(60, "old.m4a"));
    const locked = { ...old, tracks: (old.tracks as JsonObject[]).map((track) => (track.id === "audio-main" ? { ...track, locked: true } : track)) };
    expect(refused(locked, song(60, "new.m4a"))).toMatchObject({ ok: false, error: expect.stringContaining("鎖定") });
  });
});

describe("內建的配樂", () => {
  const builtIn = (id: string) => songToAdd(songById(id)!, fakeSong(id).info);
  /** 聲音軌上的每一段：[從時間軸第幾秒, 到第幾秒, 從音樂的第幾秒開始]。 */
  const pieces = (doc: JsonObject) => buildView(doc).tracks.filter((track) => track.kind === "audio").flatMap((track) => track.clips)
    .map((clip) => [clip.start, clip.end, clip.sourceStart].map((value) => Number(value.toFixed(2)))).sort((a, b) => a[0]! - b[0]!);

  it("跳過開頭的前奏；影片比較長就接回同一個地方，檔案後面多的不會放出來；記成網站上的檔案", () => {
    const next = added(movie([60, 60]), builtIn("casual-afternoon"));
    // 用第 16～81.2 秒；剩最後 1.2 秒時從第 16 秒再疊上去，剛好是第 64 秒（八個四小節）。
    expect(pieces(next)).toEqual([[0, 65.2, 16], [64, 120, 16]]);
    const view = buildView(next);
    expect(view.assets.at(-1)).toMatchObject({ name: "配樂：悠閒的午後", bundled: "casual-afternoon", role: BACKGROUND_MUSIC_ROLE });
    expect(validateEditable(next).filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("換來換去：同一首只有一筆素材；換成別首，原本的拿掉", () => {
    let doc = movie([20]);
    for (const [turn, id] of ["happy-adventure", "techno-drive", "happy-adventure"].entries()) doc = added(doc, builtIn(id), { newId: ids(`turn${turn}-`) });
    const view = buildView(doc);
    expect(view.assets.map(({ bundled }) => bundled).filter(Boolean)).toEqual(["happy-adventure", "techno-drive"]);
    expect(view.tracks.flatMap(({ clips }) => clips).filter(({ assetId }) => view.assetById.get(assetId)!.bundled).map(({ assetId }) => view.assetById.get(assetId)!.name)).toEqual(["配樂：快樂冒險"]);
  });

  it("專案裡記的長度比現在的清單短（以前的版本加的）：照專案那一筆，不會放超過、專案打不開", () => {
    const happy = builtIn("happy-adventure");
    const old = added(movie([60]), { ...happy, info: { ...happy.info, duration: 20 } });
    const next = added(old, happy, { newId: ids("again") });
    expect(pieces(next)[0]).toEqual([0, 20, 0]);
    expect(validateEditable(next).filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("從播放頭開始：從那裡接手，不是疊在一起", () => {
    const doc = added(movie([20]), builtIn("happy-adventure"));
    const next = added(doc, builtIn("orchestral-ending"), { start: 12, newId: ids("n") });
    expect(pieces(next)).toEqual([[0, 12, 0], [12, 20, 60.4]]);
  });
});

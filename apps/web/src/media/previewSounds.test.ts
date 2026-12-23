import { describe, expect, it } from "vitest";
import { BACKGROUND_MUSIC_ROLE, NARRATION_ROLE, SOUND_EFFECT_ROLE } from "@cut/project-adapter";
import { mainVolumes, trackSounds, type AudioSegment } from "./plan";
import { assignPlayers, dueEffects, previewGain, type PlayerState } from "./previewSounds";
import { edit, movie, soundCommands, viewOf } from "./testing";

const segment = (clipId: string, start: number, end: number, more: Partial<AudioSegment> = {}): AudioSegment => ({ clipId, assetId: `asset-${clipId}`, start, end, sourceStart: 0, volume: 1, role: "voice", timing: null, ...more }) as AudioSegment;
const idle: PlayerState = { clipId: null, url: null };
/** 每個素材一個網址；名字是 big 的太大，不能預覽。 */
const urlOf = (item: AudioSegment) => (item.assetId === "asset-big" ? null : `url:${item.assetId}`);
const ids = (list: ReadonlyArray<AudioSegment | null>) => list.map((item) => item?.clipId ?? null);

describe("assignPlayers：哪個播放器放哪一段", () => {
  const all = [idle, idle, idle];

  it("現在的和 2 秒內要開始的都先準備好；放完的、還早的不佔播放器", () => {
    const list = [segment("past", 0, 3), segment("now", 2, 10), segment("soon", 6.5, 9), segment("later", 7.5, 9)];
    expect(ids(assignPlayers(list, 5, all, urlOf))).toEqual(["now", "soon", null]);
    expect(ids(assignPlayers(list, 3, all, urlOf))).toEqual(["now", null, null]);
  });

  it("已經在放的留在原本的播放器：換位置會斷一下", () => {
    const players = [idle, { clipId: "now", url: "url:asset-now" }, { clipId: "old", url: "url:asset-old" }];
    expect(ids(assignPlayers([segment("new", 4, 9), segment("now", 2, 10)], 5, players, urlOf))).toEqual(["new", "now", null]);
  });

  it("音樂從頭再放一次：給開著同一個檔案、已經閒下來的播放器", () => {
    const song = { assetId: "asset-song" };
    const players = [{ clipId: null, url: "url:asset-other" }, { clipId: "part-2", url: "url:asset-song" }, { clipId: null, url: "url:asset-song" }];
    expect(ids(assignPlayers([segment("part-2", 9, 20, song), segment("part-3", 19, 30, song)], 18, players, urlOf))).toEqual([null, "part-2", "part-3"]);
  });

  it("不夠用時，已經開始的先放；太大不能預覽的跳過", () => {
    const list = [segment("soon", 5.5, 9), segment("big", 1, 9), segment("a", 1, 9), segment("b", 2, 9), segment("c", 3, 9)];
    expect(ids(assignPlayers(list, 5, all, urlOf))).toEqual(["a", "b", "c"]);
  });
});

describe("previewGain：這一刻的音量", () => {
  it("背景音樂頭尾淡入淡出（和輸出同一套），中間是設定的音量；旁白一開始就是全部的音量", () => {
    const song = segment("song", 10, 30, { volume: 0.3, role: "music" });
    expect(previewGain(song, 10)).toBe(0);
    expect(previewGain(song, 20)).toBeCloseTo(0.3, 9);
    expect(previewGain(song, 10.6)).toBeGreaterThan(0);
    expect(previewGain(song, 10.6)).toBeLessThan(0.3);
    expect(previewGain(song, 30)).toBeCloseTo(0, 9);
    expect(previewGain(segment("talk", 10, 30, { volume: 1.5 }), 10)).toBe(1.5);
  });
});

describe("dueEffects：該排進去的音效", () => {
  const list = [segment("ding", 5, 5.5), segment("pop", 5.15, 5.4), segment("far", 6, 7)];

  it("快到的先排好、說還有幾秒；已經排過的不再排", () => {
    const due = dueEffects(list, 4.9, new Set());
    expect(due.map((item) => [item.segment.clipId, Number(item.delay.toFixed(3)), item.late])).toEqual([["ding", 0.1, 0]]);
    expect(dueEffects(list, 5, new Set(["ding"])).map((item) => item.segment.clipId)).toEqual(["pop"]);
  });

  it("從音效的中間開始播：從那裡接著放；快放完的就不放了", () => {
    expect(dueEffects(list, 5.3, new Set()).map((item) => [item.segment.clipId, item.delay, Number(item.late.toFixed(3))])).toEqual([["ding", 0, 0.3], ["pop", 0, 0.15]]);
    expect(dueEffects(list, 5.49, new Set())).toEqual([]);
  });
});

describe("預覽要用的聲音", () => {
  it("聲音軌的每一段都帶著用途；主畫面每一段的音量另外拿（靜音的軌道是 0）", () => {
    let doc = movie([4, 6]);
    doc = edit(
      doc,
      ...soundCommands(doc, "song", 0, 10, { role: BACKGROUND_MUSIC_ROLE, volume: 0.3 }),
      ...soundCommands(doc, "talk", 1, 2, { track: "talk", role: NARRATION_ROLE }),
      ...soundCommands(doc, "ding", 2, 1, { track: "sfx", role: SOUND_EFFECT_ROLE }),
      { type: "set_clip_volume", clipId: "clip-2", volume: 0.5 },
    );
    expect(trackSounds(viewOf(doc)).map((item) => [item.clipId, item.role, item.volume])).toEqual([["song", "music", 0.3], ["talk", "voice", 1], ["ding", "effect", 1]]);
    expect([...mainVolumes(viewOf(doc))]).toEqual([["clip-1", 1], ["clip-2", 0.5]]);
    const muted = { ...doc, tracks: (doc.tracks as Array<{ id: string }>).map((track) => (track.id === "video-main" ? { ...track, muted: true } : track)) } as typeof doc;
    expect([...mainVolumes(viewOf(muted)).values()]).toEqual([0, 0]);
  });
});

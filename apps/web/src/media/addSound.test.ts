import { describe, expect, it } from "vitest";
import { BACKGROUND_MUSIC_ROLE, buildView, bundledSoundUri, SOUND_EFFECT_ROLE, validateEditable, type JsonObject } from "@cut/project-adapter";
import { applyEdit } from "@cut/editor-core";
import { bundledAssets, planSound, soundTimes } from "./addSound";
import { soundRole } from "./plan";
import { hitOf, soundEffect } from "./sounds";
import { edit, movie, soundCommands, titleCommand } from "./testing";
import { jointCommands } from "./transitions";

const FPS = 30;
const whoosh = soundEffect("air-whoosh")!;
const ding = soundEffect("glass-ding")!;
const applause = soundEffect("stadium-crowd-applause")!;

function ids(prefix = "s") {
  let next = 0;
  return () => `${prefix}${++next}`;
}
const plan = (doc: JsonObject, sound: typeof whoosh, times: number[], newId = ids()) => planSound(buildView(doc), sound, { times, volume: 0.6, fileSeconds: sound.seconds + 1, newId });
const added = (doc: JsonObject, sound: typeof whoosh, times: number[], newId = ids()) => applyEdit(doc, plan(doc, sound, times, newId).command!).doc;
/** 每個音效：[軌道, 開始第幾格, 幾格, 打在第幾格]。 */
function effects(doc: JsonObject) {
  const view = buildView(doc);
  return view.tracks.filter((track) => track.kind === "audio").flatMap((track) => track.clips.map((clip) => {
    const hit = clip.start + hitOf(view.assetById.get(clip.assetId), clip);
    return [track.id, Math.round(clip.start * FPS), Math.round(clip.duration * FPS), Math.round(hit * FPS)];
  }));
}

describe("soundTimes（對準哪些時間點）", () => {
  const base = movie([4, 6, 5]);
  const doc = edit(
    base,
    ...jointCommands("clip-1", "clip-2", { presetId: "luma_fade", duration: 0.35 }),
    titleCommand("late", 9, 2), titleCommand("early", 2, 2), titleCommand("same", 2, 3),
    titleCommand("logo", 0, 15, { own: { align: "center", whole: true } }),
  );

  it("播放頭：對齊影格；轉場：只有設了轉場的接點；字卡：出現的那一刻，浮水印不算、同一格只算一次", () => {
    expect(soundTimes(buildView(doc), "playhead", 1.012)).toEqual([1]);
    expect(soundTimes(buildView(doc), "transitions", 0)).toEqual([4]);
    expect(soundTimes(buildView(doc), "titles", 0)).toEqual([2, 9]);
    expect(soundTimes(buildView(base), "transitions", 0)).toEqual([]);
  });
});

describe("planSound（加音效）", () => {
  it("最大聲的那一刻剛好在時間點上；只放聽得到的長度；標成音效、記成網站上的檔案，電腦版打得開", () => {
    const doc = movie([4, 6]);
    const next = added(doc, whoosh, [4]);
    // 咻：0.22 秒時最大聲（約第 7 格）、聽得到 0.71 秒（22 格）。
    expect(effects(next)).toEqual([["audio-sfx", 113, 22, 120]]);
    const view = buildView(next);
    const asset = view.assets.at(-1)!;
    expect(asset).toMatchObject({ name: "音效：咻", bundled: "air-whoosh", role: SOUND_EFFECT_ROLE });
    expect(soundRole(asset)).toBe("effect");
    expect(view.tracks.at(-1)).toMatchObject({ id: "audio-sfx", name: "音效", kind: "audio" });
    // 要從網站抓回來的：內建的音效、配樂；使用者自己的檔案、已經不在清單上的不算。
    const more = buildView(edit(next, ...["happy-adventure", "以前有的"].flatMap((id) => soundCommands(next, id, 0, 5, { track: id, role: BACKGROUND_MUSIC_ROLE, uri: bundledSoundUri(id) })), ...soundCommands(next, "mine", 0, 5, { track: "mine", role: BACKGROUND_MUSIC_ROLE })));
    expect(bundledAssets(more)).toEqual([{ assetId: asset.id, sound: "air-whoosh" }, { assetId: "asset-happy-adventure", sound: "happy-adventure" }]);
    expect(validateEditable(next).filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("開頭不夠放：從聲音中間開始，還是對準；片尾切掉；影片外面不加", () => {
    const doc = movie([2]);
    expect(effects(added(doc, whoosh, [0.1]))).toEqual([["audio-sfx", 0, 18, 3]]);
    expect(effects(added(doc, applause, [1]))).toEqual([["audio-sfx", 30, 30, 30]]);
    expect(plan(doc, ding, [2, 5])).toMatchObject({ command: null, outside: 2 });
    expect(plan(movie([]), ding, [0])).toMatchObject({ command: null, outside: 1 });
  });

  it("一次加很多個：同一份素材、疊到了就往下一條軌放，最多四條", () => {
    const doc = movie([20]);
    const next = added(doc, applause, [1, 2, 3, 12]);
    expect(effects(next)).toEqual([["audio-sfx", 30, 175, 30], ["audio-sfx", 360, 175, 360], ["audio-sfx-2", 60, 175, 60], ["audio-sfx-3", 90, 175, 90]]);
    expect(buildView(next).assets.filter((asset) => asset.bundled)).toHaveLength(1);
    expect(buildView(next).tracks.filter((track) => track.id.startsWith("audio-sfx")).map((track) => track.name)).toEqual(["音效", "音效 2", "音效 3"]);
    expect(plan(doc, applause, [1, 2, 3, 4, 5, 6])).toMatchObject({ crowded: 2 });
  });

  it("再加一次：已經有同一個音效的時間點不重複加；別的音效照樣加、沿用空的軌道", () => {
    const doc = added(movie([10, 10]), whoosh, [4]);
    const again = plan(doc, whoosh, [4, 12], ids("n"));
    expect(again).toMatchObject({ already: 1, clipIds: ["clip-n1"] });
    const next = applyEdit(doc, again.command!).doc;
    expect(buildView(next).assets.filter((asset) => asset.bundled)).toHaveLength(1);
    expect(effects(added(next, ding, [8], ids("d"))).map(([track, , , hit]) => [track, hit])).toEqual([["audio-sfx", 120], ["audio-sfx", 360], ["audio-sfx", 240]].sort((a, b) => Number(a[1]) - Number(b[1])));
    expect(plan(next, whoosh, [4, 12], ids("m"))).toMatchObject({ command: null, already: 2 });
  });

  it("音效軌在電腦上鎖定或靜音：不放在那裡，另外開一條", () => {
    const doc = added(movie([10]), whoosh, [4]);
    const locked = { ...doc, tracks: (doc.tracks as JsonObject[]).map((track) => (track.id === "audio-sfx" ? { ...track, locked: true } : track)) };
    expect(effects(added(locked, ding, [8], ids("d"))).map(([track, , , hit]) => [track, hit])).toEqual([["audio-sfx", 120], ["audio-sfx-2", 240]]);
  });
});

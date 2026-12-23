import { describe, expect, it } from "vitest";
import {
  asObjects, BACKGROUND_MUSIC_ROLE, buildView, createPhoneProject, newMediaAsset, newTimelineClip, validateEditable, type JsonObject,
} from "@cut/project-adapter";
import { applyEdit, EditError, loopPieces, type AssetInput, type ClipInput, type EditCommand } from "./index";

const FPS = 30;
let ids = 0;
const edit = (doc: JsonObject, ...commands: EditCommand[]): JsonObject =>
  applyEdit(doc, commands.length === 1 ? commands[0]! : { type: "batch", label: "測試", commands }, { idFactory: (prefix) => `${prefix}-new-${++ids}` }).doc;

/** 三支影片接在主軌：a 0～40、b 40～70、c 70～100 秒。 */
function project(): JsonObject {
  let next = 0;
  ids = 0;
  const media = [["a.MOV", 40], ["b.MOV", 30], ["c.MOV", 30]].map(([name, duration]) => ({ name: String(name), duration: Number(duration), width: 1080, height: 1920 }));
  return createPhoneProject(media, { name: "測試", newId: () => `n${++next}` }).doc;
}
const [A, B, C] = ["clip-n2", "clip-n4", "clip-n6"] as const;

/** 加一首歌，從 start 開始放；loop 給代號就自動接到片尾。 */
function song(id: string, seconds: number, start: number, loop: string | null = `loop-${id}`, more: { role?: string; frames?: number } = {}): EditCommand[] {
  const asset = newMediaAsset({ id: `asset-${id}`, name: `${id}.mp3`, kind: "audio", duration: seconds, role: more.role ?? BACKGROUND_MUSIC_ROLE });
  const clip = newTimelineClip({ id, assetId: `asset-${id}`, trackId: "audio-main", timelineStart: start, sourceStart: 0, duration: more.frames ? more.frames / FPS : seconds, volume: 0.3 });
  return [
    { type: "import_asset", asset: asset as unknown as AssetInput },
    { type: "add_clip", clip: clip as ClipInput },
    ...(loop ? [{ type: "set_clip_own", clipId: id, patch: { loop } } as const] : []),
  ];
}

/** 聲音軌上的片段：軌道、id、開始與結束第幾格、用素材的第幾格起。 */
const sounds = (doc: JsonObject) => buildView(doc).tracks.filter((track) => track.kind === "audio").flatMap((track) => track.clips.map((clip) => [
  track.id, clip.id, Math.round(clip.start * FPS), Math.round(clip.end * FPS), Math.round(clip.sourceStart * FPS),
])).sort((a, b) => Number(a[2]) - Number(b[2]));
const errors = (doc: JsonObject) => validateEditable(doc).filter((issue) => issue.level === "error").map((issue) => issue.message);
const looped = (doc: JsonObject) => buildView(doc).tracks.flatMap((track) => track.clips).filter((clip) => clip.loop !== null).length;

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof EditError) return error.detail ?? error.code;
    throw error;
  }
  return undefined;
}

const ONE = "audio-main";
const TWO = "audio-music-b";

describe("音樂要切成哪幾段", () => {
  const seconds = (span: number, length: number, fps = FPS) => loopPieces(span * fps, length * fps, fps).map((piece) => [piece.at / fps, (piece.at + piece.frames) / fps]);

  it("比影片長的放一段就好；比較短的從頭再放，重疊 1.2 秒，最後一段切在片尾", () => {
    expect(seconds(20, 60)).toEqual([[0, 20]]);
    expect(seconds(100, 30)).toEqual([[0, 30], [28.8, 58.8], [57.6, 87.6], [86.4, 100]]);
  });

  it("放完離片尾不到 2 秒：讓它自然結束，不要又從前奏開始", () => {
    expect(seconds(61.5, 60)).toEqual([[0, 60]]);
    expect(seconds(63, 60)).toEqual([[0, 60], [58.8, 63]]);
    // 短的歌照比例：10 秒的歌只容許最後 1 秒沒有聲音。
    expect(seconds(10.9, 10)).toEqual([[0, 10]]);
    expect(seconds(11.5, 10)).toEqual([[0, 10], [8.8, 11.5]]);
  });

  it("很短的音樂、奇怪的長度：段數有限、不重疊過頭，不會卡住", () => {
    const pieces = loopPieces(600 * FPS, 3 * FPS, FPS);
    expect(pieces).toHaveLength(250);
    expect(pieces.every((piece, index) => index === 0 || piece.at - pieces[index - 1]!.at === 72)).toBe(true);
    expect(loopPieces(10, 1, FPS)).toHaveLength(10);
    expect(loopPieces(0, 100, FPS)).toEqual([]);
    expect(loopPieces(100, 0, FPS)).toEqual([]);
  });

  it("任何長度：一段接一段蓋滿，最後的空白不超過 2 秒", () => {
    for (let length = 3; length <= 200; length += 7) {
      for (let span = 1; span <= 400; span += 13) {
        const pieces = loopPieces(span * FPS, length * FPS, FPS);
        let end = 0;
        for (const piece of pieces) {
          expect(piece.at).toBeLessThanOrEqual(end);
          expect(piece.frames).toBeGreaterThan(0);
          end = piece.at + piece.frames;
        }
        expect(end).toBeLessThanOrEqual(span * FPS);
        expect(span * FPS - end).toBeLessThanOrEqual(2 * FPS);
      }
    }
  });
});

describe("音樂自動接到片尾", () => {
  it("一開就鋪好，兩條軌輪流；專案不會變長、Editkin 打得開", () => {
    const doc = edit(project(), ...song("song", 30, 0));
    expect(sounds(doc)).toEqual([[ONE, "song", 0, 900, 0], [TWO, "song-2", 864, 1764, 0], [ONE, "song-3", 1728, 2628, 0], [TWO, "song-4", 2592, 3000, 0]]);
    expect(buildView(doc).duration).toBe(100);
    expect(errors(doc)).toEqual([]);
    expect(asObjects(doc.tracks).at(-1)).toMatchObject({ id: TWO, name: "配樂 B", kind: "audio", locked: false, muted: false });
    // 新的一段和原本的音量、位置都一樣，但不是同一個物件（之後改一段不會動到別段）。
    const clips = asObjects(asObjects(doc.tracks).at(-1)!.clips);
    expect(clips.map((clip) => [clip.volume, clip.trackId])).toEqual([[0.3, TWO], [0.3, TWO]]);
  });

  it("剪短、加長、插入、復原速度：每次都剛好到片尾，段的 id 不變", () => {
    const doc = edit(project(), ...song("song", 30, 0));
    const shorter = edit(doc, { type: "ripple_delete_clip", clipId: B });
    expect(sounds(shorter)).toEqual([[ONE, "song", 0, 900, 0], [TWO, "song-2", 864, 1764, 0], [ONE, "song-3", 1728, 2100, 0]]);
    const longer = edit(shorter, { type: "duplicate_clip", clipId: C });
    expect(sounds(longer)).toEqual(sounds(doc));
    const slow = edit(shorter, { type: "set_clip_speed", clipId: C, speed: { rate: 0.5 } });
    expect(sounds(slow).at(-1)).toEqual([TWO, "song-4", 2592, 3000, 0]);
    for (const next of [shorter, longer, slow]) expect(errors(next)).toEqual([]);
  });

  it("比影片長的音樂：先切在片尾，影片加長時自己接下去放", () => {
    const doc = edit(project(), ...song("song", 180, 0, "s", { frames: 3000 }));
    expect(sounds(doc)).toEqual([[ONE, "song", 0, 3000, 0]]);
    expect(sounds(edit(doc, { type: "duplicate_clip", clipId: A }))).toEqual([[ONE, "song", 0, 4200, 0]]);
    expect(sounds(edit(doc, { type: "delete_clip", clipId: C }))).toEqual([[ONE, "song", 0, 2100, 0]]);
    expect(asObjects(doc.tracks)).toHaveLength(3);
  });

  it("自動剪空白不會被它擋住；從中間開始放的音樂，起點照剪完的時間算", () => {
    const doc = edit(project(), ...song("song", 30, 10));
    const cut = edit(doc, { type: "smart_cut_clip", clipId: A, keepRanges: [{ start: 0, end: 4 }, { start: 9, end: 40 }] });
    expect(sounds(cut)[0]).toEqual([ONE, "song", 150, 1050, 0]);
    expect(buildView(cut).duration).toBe(95);
    expect(sounds(cut).at(-1)![3]).toBe(95 * FPS);
    expect(errors(cut)).toEqual([]);
    // 一般的音樂還是擋著（和 Editkin 一樣）：剪完會對不上。
    expect(code(() => edit(edit(project(), ...song("plain", 30, 0, null)), { type: "smart_cut_clip", clipId: A, keepRanges: [{ start: 0, end: 4 }] }))).toBe("OVERLAPPING_CLIPS");
  });

  it("音量、刪除、移動、跳過前奏都是整首一起", () => {
    const doc = edit(project(), ...song("song", 30, 0));
    const quiet = edit(doc, { type: "set_clip_volume", clipId: "song-3", volume: 0.1 });
    expect(buildView(quiet).tracks.flatMap((track) => track.clips).filter((clip) => clip.loop).map((clip) => clip.volume)).toEqual([0.1, 0.1, 0.1, 0.1]);
    expect(sounds(edit(doc, { type: "delete_clip", clipId: "song-2" }))).toEqual([]);
    expect(sounds(edit(doc, { type: "ripple_delete_clip", clipId: "song" }))).toEqual([]);
    const moved = edit(doc, { type: "move_clip", clipId: "song", timelineStart: 60 });
    expect(sounds(moved)).toEqual([[ONE, "song", 1800, 2700, 0], [TWO, "song-2", 2664, 3000, 0]]);
    expect(code(() => edit(moved, { type: "move_clip", clipId: "song-2", timelineStart: 5 }))).toBe("OUT_OF_RANGE");
    const skipped = edit(doc, { type: "trim_clip_start", clipId: "song", seconds: 10 });
    expect(sounds(skipped).slice(0, 2)).toEqual([[ONE, "song", 0, 600, 300], [TWO, "song-2", 564, 1164, 300]]);
    expect(sounds(skipped).at(-1)![3]).toBe(3000);
    expect(code(() => edit(doc, { type: "trim_clip_start", clipId: "song", seconds: 28 }))).toBe("OUT_OF_RANGE");
    for (const next of [quiet, moved, skipped]) expect(errors(next)).toEqual([]);
  });

  it("自己剪結尾、切開：變回一般的片段，之後不再自動接", () => {
    const doc = edit(project(), ...song("song", 30, 0));
    const trimmed = edit(doc, { type: "trim_clip_end", clipId: "song-4", seconds: 5 });
    expect([looped(trimmed), sounds(trimmed).at(-1)]).toEqual([0, [TWO, "song-4", 2592, 2850, 0]]);
    expect(sounds(edit(trimmed, { type: "duplicate_clip", clipId: C })).at(-1)![3]).toBe(2850);
    const split = edit(doc, { type: "split_clip", clipId: "song", at: 10, newClipId: "right" });
    expect([looped(split), sounds(split).slice(0, 2)]).toEqual([0, [[ONE, "song", 0, 300, 0], [ONE, "right", 300, 900, 300]]]);
    for (const next of [trimmed, split]) expect(errors(next)).toEqual([]);
  });

  it("關掉：只留第一段；再打開就又接滿", () => {
    const doc = edit(project(), ...song("song", 30, 0));
    const once = edit(doc, { type: "set_clip_own", clipId: "song-3", patch: { loop: null } });
    expect([looped(once), sounds(once)]).toEqual([0, [[ONE, "song", 0, 900, 0]]]);
    expect("cut" in asObjects(asObjects(once.tracks)[1]!.clips)[0]!).toBe(false);
    expect(sounds(edit(once, { type: "set_clip_own", clipId: "song", patch: { loop: "again" } }))).toEqual(sounds(doc));
  });

  it("後面換另一首：前一首放到那裡為止；兩首都在同一個開頭時留後來那首", () => {
    const two = edit(edit(project(), ...song("one", 30, 0)), ...song("two", 20, 40));
    expect(sounds(two)).toEqual([
      [ONE, "one", 0, 900, 0], [TWO, "one-2", 864, 1200, 0],
      [ONE, "two", 1200, 1800, 0], [TWO, "two-2", 1764, 2364, 0], [ONE, "two-3", 2328, 2928, 0], [TWO, "two-4", 2892, 3000, 0],
    ]);
    expect(errors(two)).toEqual([]);
    // 第一首配的那段影片整段刪掉：只剩第二首，從頭開始。
    const rest = edit(two, { type: "ripple_delete_clip", clipId: A });
    expect(sounds(rest).map((row) => row[1])).toEqual(["two", "two-2", "two-3", "two-4"]);
    expect(sounds(rest)[0]![2]).toBe(0);
    // 中間插一段：第一首變長，第二首跟著往後移。
    const gap = edit(two, { type: "insert_gap", at: 40, seconds: 30 });
    expect(sounds(gap).filter((row) => String(row[1]).startsWith("one"))).toEqual([[ONE, "one", 0, 900, 0], [TWO, "one-2", 864, 1764, 0], [ONE, "one-3", 1728, 2100, 0]]);
    expect(errors(gap)).toEqual([]);
  });

  it("加在正在放的那首中間：前一首自動讓開；壓到它的開頭就不行", () => {
    // 第二首放在第一首的第三段（1728～2628 格）中間：那一段切到第二首開始為止。
    const doc = edit(edit(project(), ...song("one", 30, 0)), ...song("two", 25, 70));
    expect(sounds(doc)).toEqual([
      [ONE, "one", 0, 900, 0], [TWO, "one-2", 864, 1764, 0], [ONE, "one-3", 1728, 2100, 0],
      [ONE, "two", 2100, 2850, 0], [TWO, "two-2", 2814, 3000, 0],
    ]);
    expect(errors(doc)).toEqual([]);
    expect(code(() => edit(edit(project(), ...song("one", 30, 10)), ...song("two", 25, 0, null)))).not.toBeUndefined();
  });

  it("後面有一般的音樂：接到它前面為止，也不會和同一軌的東西重疊", () => {
    const doc = edit(edit(project(), ...song("plain", 10, 50, null)), ...song("song", 30, 0));
    expect(sounds(doc)).toEqual([[ONE, "song", 0, 900, 0], [TWO, "song-2", 864, 1500, 0], [ONE, "plain", 1500, 1800, 0]]);
    expect(errors(doc)).toEqual([]);
    // 另一條軌道上原本就有別的聲音：另外開一條，不擠掉它。
    const busy = edit(project(), { type: "add_track", track: { id: TWO, name: "別的", kind: "audio", locked: false, muted: false, clips: [] } });
    const voice = newTimelineClip({ id: "voice", assetId: "asset-voice", trackId: TWO, timelineStart: 30, sourceStart: 0, duration: 5, volume: 1 });
    const crowded = edit(busy, { type: "import_asset", asset: newMediaAsset({ id: "asset-voice", name: "v.m4a", kind: "audio", duration: 5 }) as unknown as AssetInput }, { type: "add_clip", clip: voice as ClipInput }, ...song("song", 30, 0));
    expect(sounds(crowded).filter((row) => row[1] === "song-2")).toEqual([["audio-music-b-2", "song-2", 864, 1764, 0]]);
    expect(errors(crowded)).toEqual([]);
  });

  it("在最前面插入影片：從頭放的音樂還是從頭放", () => {
    const doc = edit(project(), ...song("song", 30, 0));
    const opened = edit(doc, { type: "insert_gap", at: 0, seconds: 5 });
    expect(sounds(opened)[0]).toEqual([ONE, "song", 0, 900, 0]);
    expect(sounds(opened).at(-1)![3]).toBe(105 * FPS);
    expect(errors(opened)).toEqual([]);
  });

  it("影片剪到比音樂開始的地方還短：先不動它，加長後再接上", () => {
    const doc = edit(project(), ...song("song", 30, 80));
    const short = edit(edit(doc, { type: "delete_clip", clipId: C }), { type: "delete_clip", clipId: B });
    expect(sounds(short)).toEqual(sounds(doc));
    const empty = edit(short, { type: "delete_clip", clipId: A });
    expect(sounds(empty)).toEqual(sounds(doc));
  });

  it("開頭那段畫面被刪掉：音樂還是從原本的時間開始，不會被先往前補的第二段帶走", () => {
    const doc = edit(project(), ...song("song", 30, 50));
    expect(sounds(doc)).toEqual([[ONE, "song", 1500, 2400, 0], [TWO, "song-2", 2364, 3000, 0]]);
    expect(sounds(edit(doc, { type: "ripple_delete_clip", clipId: B }))).toEqual([[ONE, "song", 1500, 2100, 0]]);
  });

  it("擋下：不是背景音樂、變速過、太短、畫面、複製、變速", () => {
    const plain = (role?: string) => edit(project(), ...song("x", 30, 0, null, role ? { role } : {}));
    expect(code(() => edit(plain("voice"), { type: "set_clip_own", clipId: "x", patch: { loop: "k" } }))).toBe("not-music");
    expect(code(() => edit(plain(), { type: "set_clip_own", clipId: A, patch: { loop: "k" } }))).toBe("not-music");
    expect(code(() => edit(edit(plain(), { type: "set_clip_speed", clipId: "x", speed: { rate: 2 } }), { type: "set_clip_own", clipId: "x", patch: { loop: "k" } }))).toBe("timed");
    expect(code(() => edit(project(), ...song("x", 2, 0)))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(plain(), { type: "set_clip_own", clipId: "x", patch: { loop: "" } }))).toBe("OUT_OF_RANGE");
    const doc = edit(project(), ...song("song", 30, 0));
    expect(code(() => edit(doc, { type: "duplicate_clip", clipId: "song" }))).toBe("loop");
    expect(code(() => edit(doc, { type: "set_clip_speed", clipId: "song", speed: { rate: 2 } }))).toBe("loop");
  });

  it("沒用到的專案：改別的東西時，聲音軌連物件都不換", () => {
    const doc = edit(project(), ...song("plain", 30, 0, null));
    const next = edit(doc, { type: "set_clip_volume", clipId: A, volume: 0.5 });
    expect(asObjects(next.tracks)[1]).toBe(asObjects(doc.tracks)[1]);
    const songDoc = edit(project(), ...song("song", 30, 0));
    expect(asObjects(edit(songDoc, { type: "set_clip_volume", clipId: A, volume: 0.5 }).tracks)[1]).toBe(asObjects(songDoc.tracks)[1]);
  });

  it("鎖定的軌道不動", () => {
    const doc = edit(project(), ...song("song", 30, 0));
    const locked: JsonObject = { ...doc, tracks: asObjects(doc.tracks).map((track) => (track.id === TWO ? { ...track, locked: true } : track)) };
    expect(sounds(edit(locked, { type: "delete_clip", clipId: C }))).toEqual(sounds(doc));
    expect(code(() => edit(locked, { type: "set_clip_volume", clipId: "song", volume: 1 }))).toBe("locked-track");
  });
});

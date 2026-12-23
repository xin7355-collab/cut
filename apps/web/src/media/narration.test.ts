import { describe, expect, it } from "vitest";
import { NARRATION_ROLE, validateEditable } from "@cut/project-adapter";
import type { EditCommand } from "@cut/editor-core";
import { duckGain } from "./mastering";
import { narrationName, planNarration, recordingOrigin, type NarrationPlan } from "./narration";
import { duckWindows, soundSegments } from "./plan";
import { edit, movie, soundCommands, viewOf } from "./testing";

let count = 0;
const newId = () => `n${(count += 1)}`;
const plan = (doc: ReturnType<typeof movie>, seconds: number, options: { start: number; origin?: number; duck?: number }): NarrationPlan & { ok: true } => {
  const result = planNarration(viewOf(doc), { name: "旁白.m4a", seconds }, { origin: options.start - 1, duck: 0.3, newId, ...options });
  if (!result.ok) throw new Error(result.error);
  return result;
};
/** 每一段旁白：[開始, 結束, 從檔案第幾秒開始, 素材]。 */
const voices = (doc: ReturnType<typeof movie>) => viewOf(doc).tracks.filter((track) => track.id.startsWith("audio-voice")).flatMap((track) => track.clips)
  .map((clip) => [clip.start, clip.end, clip.sourceStart, clip.assetId]);

describe("錄音對到時間軸的哪裡", () => {
  it("取中間值：預覽換片段頓了幾下也不影響", () => {
    const samples = Array.from({ length: 21 }, (_, index) => ({ at: 1 + index * 0.1, shown: 5 + index * 0.1 - (index > 17 ? 0.3 : 0) }));
    expect(recordingOrigin(samples, 0)).toBeCloseTo(4, 9);
    expect(recordingOrigin(samples.slice(0, 2), 0)).toBeCloseTo(4, 9);
  });

  it("檔案少了一截（麥克風剛打開時漏掉）就往後挪；一點點誤差不管；沒有對時間的資料是 null", () => {
    const samples = [{ at: 1, shown: 5 }];
    expect(recordingOrigin(samples, 0.35)).toBeCloseTo(4.35, 9);
    expect([recordingOrigin(samples, 0.05), recordingOrigin(samples, -0.4)]).toEqual([4, 4]);
    expect(recordingOrigin([], 0)).toBeNull();
  });
});

describe("把旁白放上時間軸", () => {
  it("多錄的開頭不用、到片尾為止；放在自己的軌道，影片原聲設成變小聲", () => {
    const doc = movie([4, 6]);
    const take = plan(doc, 12, { start: 3 });
    const next = edit(doc, take.command);
    expect(voices(next)).toEqual([[3, 10, 1, take.assetId]]);
    expect([take.start, take.end, take.replaced]).toEqual([3, 10, 0]);
    const view = viewOf(next);
    expect(view.assetById.get(take.assetId)?.role).toBe(NARRATION_ROLE);
    expect(view.tracks.at(-1)).toMatchObject({ id: "audio-voice", name: "旁白" });
    expect(duckWindows(view)).toEqual([{ start: 3, end: 10, level: 0.3 }]);
    expect(validateEditable(next).filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("麥克風比預覽晚打開：從真的錄到的地方開始；照舊的就不存設定", () => {
    const doc = movie([10]);
    const take = plan(doc, 3, { start: 2, origin: 2.21, duck: 1 });
    const next = edit(doc, take.command);
    const [[start, , sourceStart]] = voices(next) as [[number, number, number, string]];
    // 對齊影格後，檔案的第 0 秒和原本差不到一格。
    expect(start - sourceStart).toBeCloseTo(2.21, 1);
    expect(sourceStart).toBeLessThanOrEqual(1 / 30);
    expect(duckWindows(viewOf(next))).toEqual([]);
  });

  it("重錄中間一句：舊的那一段切成前後兩截，內容還是對在原本的時間", () => {
    const first = plan(movie([10]), 10, { start: 0, origin: 0 });
    const doc = edit(movie([10]), first.command);
    const again = plan(doc, 3, { start: 4 });
    const next = edit(doc, again.command);
    expect(again.replaced).toBe(1);
    expect(voices(next)).toEqual([[0, 4, 0, first.assetId], [4, 6, 1, again.assetId], [6, 10, 6, first.assetId]]);
    // 前後兩截都還是會讓影片變小聲。
    expect(duckWindows(viewOf(next)).map((window) => window.level)).toEqual([0.3, 0.3, 0.3]);
  });

  it("蓋到前一段的尾巴、後一段的開頭、整段蓋掉", () => {
    let doc = movie([20]);
    const takes = [0, 5, 10].map((start) => {
      const take = plan(doc, 4, { start, origin: start });
      doc = edit(doc, take.command);
      return take;
    });
    const again = plan(doc, 9, { start: 2, origin: 2 });
    doc = edit(doc, again.command);
    expect(again.replaced).toBe(3);
    expect(voices(doc)).toEqual([[0, 2, 0, takes[0]!.assetId], [2, 11, 0, again.assetId], [11, 14, 1, takes[2]!.assetId]]);
  });

  it("旁白的軌道鎖住了就另開一條；太短、影片最後面不能錄", () => {
    const base = edit(movie([10]), plan(movie([10]), 3, { start: 0, origin: 0 }).command);
    const locked = { ...base, tracks: (base.tracks as Array<{ id: string }>).map((track) => (track.id === "audio-voice" ? { ...track, locked: true } : track)) } as typeof base;
    expect((plan(locked, 3, { start: 1 }).command as { commands: EditCommand[] }).commands[0]).toMatchObject({ type: "add_track", track: { id: "audio-voice-2" } });
    for (const options of [{ start: 9.9, origin: 9.9 }, { start: 2, origin: 1 }]) {
      const result = planNarration(viewOf(movie([10])), { name: "a", seconds: 1.2 }, { duck: 0.3, ...options });
      expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/太短/) });
    }
  });

  it("檔名看得出是什麼時候錄的", () => {
    expect(narrationName(new Date(2026, 11, 3, 9, 5, 7))).toBe("旁白-20261203-090507");
  });
});

describe("講話時影片變小聲", () => {
  it("講話前慢慢變小、講完慢慢回來；兩段靠在一起時中間不會彈回來", () => {
    const windows = [{ start: 2, end: 4, level: 0.3 }, { start: 4.1, end: 6, level: 0 }];
    expect([1.7, 2, 3, 6.4].map((time) => Number(duckGain(windows, time).toFixed(3)))).toEqual([1, 0.3, 0.3, 1]);
    expect(duckGain(windows, 1.875)).toBeCloseTo(0.65, 6);
    expect(duckGain(windows, 6.2)).toBeCloseTo(0.5, 6);
    expect(duckGain(windows, 4.05)).toBeLessThan(0.3);
    expect(duckGain([], 3)).toBe(1);
  });

  it("只有影片本身的聲音要讓開；旁白靜音時不用讓", () => {
    const doc = edit(movie([10]), ...soundCommands(movie([10]), "song", 0, 10, { role: "background-music" }), plan(movie([10]), 5, { start: 1 }).command);
    const ducked = soundSegments(viewOf(doc)).filter((segment) => segment.ducks).map((segment) => segment.clipId);
    expect(ducked).toEqual(["clip-1"]);
    const voice = viewOf(doc).tracks.at(-1)!.clips[0]!;
    const quiet = edit(doc, { type: "set_clip_volume", clipId: voice.id, volume: 0 });
    expect([duckWindows(viewOf(quiet)), soundSegments(viewOf(quiet)).some((segment) => segment.ducks)]).toEqual([[], false]);
  });

  it("只有聲音軌上的能設；設定 1 以外、範圍外的值擋下來", () => {
    const doc = edit(movie([10]), plan(movie([10]), 5, { start: 1 }).command);
    const voice = viewOf(doc).tracks.at(-1)!.clips[0]!.id;
    expect(viewOf(edit(doc, { type: "set_clip_own", clipId: voice, patch: { duck: 0 } })).tracks.at(-1)!.clips[0]!.duck).toBe(0);
    expect(viewOf(edit(doc, { type: "set_clip_own", clipId: voice, patch: { duck: null } })).tracks.at(-1)!.clips[0]!.duck).toBeNull();
    expect(() => edit(doc, { type: "set_clip_own", clipId: "clip-1", patch: { duck: 0.3 } })).toThrow(/旁白/);
    expect(() => edit(doc, { type: "set_clip_own", clipId: voice, patch: { duck: 1.5 } })).toThrow(/0～1/);
    expect(() => edit(doc, { type: "set_clip_own", clipId: voice, patch: { shape: "circle" } })).toThrow(/畫面/);
  });
});

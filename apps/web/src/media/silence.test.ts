import { describe, expect, it } from "vitest";
import { asObjects, BACKGROUND_MUSIC_ROLE, buildView, createPhoneProject, NARRATION_ROLE, SOUND_EFFECT_ROLE, type JsonObject } from "@cut/project-adapter";
import { applyEdit } from "@cut/editor-core";
import {
  DEFAULT_SILENCE_SETTINGS, accumulatePeaks, hasDirectorMarkers, keepRangesOf, loadSilenceSettings, planSilenceCuts, saveSilenceSettings, silenceTargets, type SilenceLevels,
} from "./silence";
import { edit, soundCommands, titleCommand } from "./testing";

const FPS = 30;
const QUIET = 0.005;
const LOUD = 0.3;

/** 每格的最大振幅：segments 依序是 [秒數, 有沒有聲音]。 */
function levels(...segments: Array<[number, boolean]>): Float32Array {
  const values: number[] = [];
  for (const [seconds, loud] of segments) for (let frame = 0; frame < Math.round(seconds * FPS); frame += 1) values.push(loud ? LOUD : QUIET);
  return Float32Array.from(values);
}

describe("accumulatePeaks（每格最大振幅）", () => {
  it("30 fps、48 kHz：一格 1600 個取樣；兩個聲道取大的；跨窗格時同一格取兩邊較大的", () => {
    const peaks = new Float32Array(4);
    const left = new Float32Array(4000);
    const right = new Float32Array(4000);
    left[1599] = 0.5;
    right[100] = -0.9;
    left[1600] = -0.7;
    left[3999] = 0.2;
    accumulatePeaks(peaks, [left, right], 0, FPS, 48_000);
    expect([...peaks].map((value) => Number(value.toFixed(2)))).toEqual([0.9, 0.7, 0.2, 0]);
    const next = new Float32Array(2000);
    next[0] = 0.3;
    next[1999] = 0.4;
    accumulatePeaks(peaks, [next], 4000, FPS, 48_000);
    expect([...peaks].map((value) => Number(value.toFixed(2)))).toEqual([0.9, 0.7, 0.3, 0.4]);
  });

  it("29.97 fps（一格 1601.6 個取樣）：第 1000 格的邊界不會因為累積誤差跑掉；超出陣列的部分不寫", () => {
    const fps = 30000 / 1001;
    const peaks = new Float32Array(1001);
    const samples = new Float32Array(1_603_300);
    samples[1601] = 0.1; // 第 0 格最後一個取樣
    samples[1602] = 0.2; // 第 1 格第一個取樣
    samples[1_601_599] = 0.3; // 第 999 格
    samples[1_601_600] = 0.4; // 第 1000 格開頭（1000 × 1601.6）
    samples[1_603_299] = 0.9; // 第 1001 格：超出陣列
    accumulatePeaks(peaks, [samples], 0, fps, 48_000);
    expect([peaks[0], peaks[1], peaks[999], peaks[1000]].map((value) => Number(value!.toFixed(2)))).toEqual([0.1, 0.2, 0.3, 0.4]);
  });
});

describe("keepRangesOf（要保留哪裡）", () => {
  it("開頭的安靜剪掉、句子中間的長停頓剪短，講話前後各留 0.2 秒", () => {
    // 0～1 秒安靜、1～3 秒講話、3～4.5 秒安靜、4.5～6 秒講話（和 E2E 的測試影片一樣）。
    const ranges = keepRangesOf(levels([1, false], [2, true], [1.5, false], [1.5, true]), FPS, DEFAULT_SILENCE_SETTINGS);
    expect(ranges).toEqual([{ start: 0.8, end: 3.2 }, { start: 4.3, end: 6 }]);
  });

  it("扣掉前後保留後不到 0.3 秒的停頓不剪（剪太碎畫面會一直跳）", () => {
    // 停頓 0.6 秒：前後各留 0.2 秒，只剩 0.2 秒。
    expect(keepRangesOf(levels([1, true], [0.6, false], [1, true]), FPS, DEFAULT_SILENCE_SETTINGS)).toEqual([{ start: 0, end: 2.6 }]);
    // 停頓 0.7 秒：剩 0.3 秒，剪。
    expect(keepRangesOf(levels([1, true], [0.7, false], [1, true]), FPS, DEFAULT_SILENCE_SETTINGS)).toEqual([{ start: 0, end: 1.2 }, { start: 1.5, end: 2.7 }]);
  });

  it("前後保留時間照設定；結尾的安靜也會剪", () => {
    const ranges = keepRangesOf(levels([2, true], [2, false]), FPS, { threshold: 0.04, margin: 0.4 });
    expect(ranges).toEqual([{ start: 0, end: 2.4 }]);
  });

  it("太短的聲音（不到 0.1 秒，例如碰到手機）不算講話：整段都安靜時回傳 null，不整段刪掉", () => {
    expect(keepRangesOf(levels([1, false], [2 / FPS, true], [1, false]), FPS, DEFAULT_SILENCE_SETTINGS)).toBeNull();
    expect(keepRangesOf(levels([2, false]), FPS, DEFAULT_SILENCE_SETTINGS)).toBeNull();
    // 剛好 0.1 秒的聲音就算。
    expect(keepRangesOf(levels([1, false], [0.1, true], [1, false]), FPS, DEFAULT_SILENCE_SETTINGS)).toEqual([{ start: 0.8, end: 1.3 }]);
  });

  it("門檻越高，越多聲音算安靜", () => {
    const peaks = Float32Array.from({ length: 60 }, (_, index) => (index < 30 ? 0.03 : 0.3));
    expect(keepRangesOf(peaks, FPS, { threshold: 0.02, margin: 0.2 })).toEqual([{ start: 0, end: 2 }]);
    expect(keepRangesOf(peaks, FPS, { threshold: 0.04, margin: 0.2 })).toEqual([{ start: 0.8, end: 2 }]);
  });

  it("片段長度不是整數格（電腦專案）時，最後一段留到片段結尾，不為了不到一格的尾巴多剪一刀", () => {
    const peaks = levels([1, false], [1, true]);
    expect(keepRangesOf(peaks, FPS, DEFAULT_SILENCE_SETTINGS, 2.01)).toEqual([{ start: 0.8, end: 2.01 }]);
    expect(keepRangesOf(peaks, FPS, DEFAULT_SILENCE_SETTINGS, 1.99)).toEqual([{ start: 0.8, end: 1.99 }]);
  });
});

function phoneProject(): { doc: JsonObject; clipIds: string[] } {
  let counter = 0;
  const { doc } = createPhoneProject([
    { name: "a.mov", duration: 4, width: 1080, height: 1920 },
    { name: "b.mov", duration: 7, width: 1080, height: 1920 },
    { name: "c.mov", duration: 3, width: 1080, height: 1920 },
    { name: "d.mov", duration: 2, width: 1080, height: 1920 },
  ], { name: "測試", now: new Date("2026-12-05T00:00:00Z"), newId: () => `n${++counter}` });
  const clipIds = asObjects(asObjects(doc.tracks)[0]!.clips).map((clip) => clip.id as string);
  return { doc, clipIds };
}

describe("planSilenceCuts（整條主畫面軌）", () => {
  it("每個片段各自算；整段安靜、解不開聲音的不剪並列出原因；剪完的片段長度與後面往前補都對", () => {
    const { doc, clipIds } = phoneProject();
    const [a, b, c, d] = clipIds as [string, string, string, string];
    const view = buildView(doc);
    // a：一直在講（不用剪）；b：前 1 秒安靜＋中間停 2 秒；c：整段安靜；d：瀏覽器解不開。
    const peaks = Float32Array.from([...levels([4, true]), ...levels([1, false], [2, true], [2, false], [2, true]), ...levels([3, false]), ...levels([2, true]), 0]);
    const data: SilenceLevels = { fps: FPS, peaks, unmeasured: new Map([[d, "undecodable"]]) };
    const plan = planSilenceCuts(view, silenceTargets(view), data, DEFAULT_SILENCE_SETTINGS);

    expect(plan.cuts.map((cut) => [cut.clipId, cut.keepRanges])).toEqual([[b, [{ start: 0.8, end: 3.2 }, { start: 4.8, end: 7 }]]]);
    // 時間軸上的紅色區塊（剪之前的時間）：b 從 4 秒開始。
    expect(plan.cuts[0]!.removedRanges).toEqual([{ start: 4, end: 4.8 }, { start: 7.2, end: 8.8 }]);
    expect(plan.gaps).toBe(2);
    expect(plan.removed).toBeCloseTo(2.4, 6);
    expect(plan.skipped).toEqual([{ reason: "silent", count: 1 }, { reason: "undecodable", count: 1 }]);

    const result = applyEdit(doc, plan.command!);
    const clips = asObjects(asObjects(result.doc.tracks)[0]!.clips).map((clip) => [clip.timelineStart, clip.sourceStart, clip.duration]);
    expect(clips).toEqual([[0, 0, 4], [4, 0.8, 2.4], [6.4, 4.8, 2.2], [8.6, 0, 3], [11.6, 0, 2]]);
    expect(buildView(result.doc).duration).toBeCloseTo(16 - 2.4, 6);
  });

  it("改設定只要重算、不用重新量：前後保留越多，剪掉的越少", () => {
    const { doc } = phoneProject();
    const view = buildView(doc);
    const peaks = Float32Array.from([...levels([4, true]), ...levels([1, false], [2, true], [2, false], [2, true]), ...levels([3, true]), ...levels([2, true]), 0]);
    const data: SilenceLevels = { fps: FPS, peaks, unmeasured: new Map() };
    const tight = planSilenceCuts(view, silenceTargets(view), data, { threshold: 0.04, margin: 0.1 });
    const loose = planSilenceCuts(view, silenceTargets(view), data, { threshold: 0.04, margin: 0.4 });
    expect(tight.removed).toBeCloseTo(0.9 + 1.8, 6);
    expect(loose.removed).toBeCloseTo(0.6 + 1.2, 6);
  });

  it("同一段時間有鎖定的軌道、靜音、轉場資料不完整、在電腦上加了動畫的片段不剪；全部都不能剪時沒有指令", () => {
    const { doc, clipIds } = phoneProject();
    const tracks = asObjects(doc.tracks);
    const videoClips = asObjects(tracks[0]!.clips);
    // a 同一段時間有鎖定的聲音軌（剪了那段聲音沒辦法跟著移）；b 靜音；c 的轉場沒有樣式（剪完放不回去）；d 有關鍵影格。
    const music = { ...videoClips[0]!, id: "clip-music", trackId: "audio-main", timelineStart: 1, duration: 2 };
    const edited: JsonObject = {
      ...doc,
      tracks: [
        {
          ...tracks[0]!,
          clips: [
            videoClips[0]!,
            { ...videoClips[1]!, volume: 0 },
            { ...videoClips[2]!, creative: { transitionIn: { presetId: " ", duration: 0.5 } } },
            { ...videoClips[3]!, keyframes: [{ id: "k1", property: "opacity", time: 0, value: 1 }] },
          ],
        },
        { ...tracks[1]!, locked: true, clips: [music] },
        tracks[2]!,
      ],
    };
    const view = buildView(edited);
    const targets = silenceTargets(view);
    expect(targets.map((target) => [target.clip.id, target.skip])).toEqual([
      [clipIds[0], "overlap"], [clipIds[1], "muted"], [clipIds[2], "transitions"], [clipIds[3], "blocked"],
    ]);
    const plan = planSilenceCuts(view, targets, { fps: FPS, peaks: new Float32Array(16 * FPS + 1), unmeasured: new Map() }, DEFAULT_SILENCE_SETTINGS);
    expect(plan.command).toBeNull();
    expect(plan.skipped.map((item) => item.reason)).toEqual(["overlap", "transitions", "blocked", "muted"]);
  });
});

describe("疊了旁白、音效、音樂也能剪", () => {
  /** 只有 b（4～11 秒）有空白：前 1 秒安靜＋中間停 2 秒，一般會剪掉 4～4.8 與 7.2～8.8。 */
  const quiet = () => Float32Array.from([...levels([4, true]), ...levels([1, false], [2, true], [2, false], [2, true]), ...levels([3, true]), ...levels([2, true]), 0]);
  const plan = (doc: JsonObject) => planSilenceCuts(buildView(doc), silenceTargets(buildView(doc)), { fps: FPS, peaks: quiet(), unmeasured: new Map() }, DEFAULT_SILENCE_SETTINGS);
  const sounds = (doc: JsonObject) => buildView(doc).tracks.filter((track) => track.kind === "audio").flatMap((track) => track.clips.map((clip) => [clip.id, Number(clip.start.toFixed(3)), Number(clip.end.toFixed(3))]));

  it("音效跟著它底下的畫面往前移，音樂縮到新的片尾", () => {
    let { doc } = phoneProject();
    doc = edit(doc, ...soundCommands(doc, "ding", 9, 0.5, { role: SOUND_EFFECT_ROLE }), ...soundCommands(doc, "song", 0, 16, { track: "music", role: BACKGROUND_MUSIC_ROLE }));
    const cut = plan(doc);
    expect(cut.removed).toBeCloseTo(2.4, 6);
    expect(cut.skipped).toEqual([]);
    expect(sounds(applyEdit(doc, cut.command!).doc)).toEqual([["ding", 6.6, 7.1], ["song", 0, 13.6]]);
  });

  it("有旁白的地方留著：影片本身沒聲音，但旁白正在講；整段都安靜的片段照樣保留沒動", () => {
    let { doc } = phoneProject();
    // 旁白 7.5～8 秒：中間那段空白只剩前後兩小塊（7.2～7.5 剛好 0.3 秒、8～8.8）。
    doc = edit(doc, ...soundCommands(doc, "talk", 7.5, 0.5, { role: NARRATION_ROLE }));
    const cut = plan(doc);
    expect(cut.cuts[0]!.removedRanges.map((range) => [Number(range.start.toFixed(3)), Number(range.end.toFixed(3))])).toEqual([[4, 4.8], [7.2, 7.5], [8, 8.8]]);
    expect(sounds(applyEdit(doc, cut.command!).doc)).toEqual([["talk", 6.4, 6.9]]);

    const silent = planSilenceCuts(buildView(doc), silenceTargets(buildView(doc)), { fps: FPS, peaks: new Float32Array(16 * FPS + 1), unmeasured: new Map() }, DEFAULT_SILENCE_SETTINGS);
    expect(silent.command).toBeNull();
    expect(silent.skipped).toEqual([{ reason: "silent", count: 4 }]);
  });
});

describe("有轉場的片段（先拿掉、剪完放回頭尾）", () => {
  it("入場轉場回到第一小段、離場轉場回到最後一小段，中間的刀口沒有轉場；前後鄰居的轉場不變", () => {
    const { doc, clipIds } = phoneProject();
    const [a, b, c] = clipIds as [string, string, string, string];
    const fade = { presetId: "luma_fade", duration: 0.5 };
    const flash = { presetId: "prism_flash_cut", duration: 1 };
    const withTransitions = applyEdit(doc, {
      type: "batch", label: "轉場", commands: [
        { type: "set_clip_creative", clipId: a, patch: { transitionOut: fade } },
        { type: "set_clip_creative", clipId: b, patch: { transitionIn: fade, transitionOut: flash } },
        { type: "set_clip_creative", clipId: c, patch: { transitionIn: flash } },
      ],
    }).doc;
    const view = buildView(withTransitions);
    expect(silenceTargets(view).map((target) => target.skip)).toEqual([null, null, null, null]);
    // 只有 b 要剪：前 1 秒安靜＋中間停 2 秒（和上面同一組資料）。
    const peaks = Float32Array.from([...levels([4, true]), ...levels([1, false], [2, true], [2, false], [2, true]), ...levels([3, true]), ...levels([2, true]), 0]);
    let next = 0;
    const plan = planSilenceCuts(view, silenceTargets(view), { fps: FPS, peaks, unmeasured: new Map() }, DEFAULT_SILENCE_SETTINGS, () => `t${++next}`);
    expect(plan.command).toEqual({
      type: "batch", label: "自動剪掉空白", commands: [
        { type: "set_clip_creative", clipId: b, patch: { transitionIn: null, transitionOut: null } },
        { type: "smart_cut_clip", clipId: b, keepRanges: [{ start: 0.8, end: 3.2 }, { start: 4.8, end: 7 }], segmentIds: [b, "clip-t1"] },
        { type: "set_clip_creative", clipId: b, patch: { transitionIn: fade } },
        { type: "set_clip_creative", clipId: "clip-t1", patch: { transitionOut: flash } },
      ],
    });

    const result = applyEdit(withTransitions, plan.command!).doc;
    const main = asObjects(asObjects(result.tracks)[0]!.clips);
    expect(main.map((clip) => [clip.id, clip.timelineStart, clip.duration, (clip.creative as JsonObject | undefined)?.transitionIn ?? null, (clip.creative as JsonObject | undefined)?.transitionOut ?? null])).toEqual([
      [a, 0, 4, null, fade],
      [b, 4, 2.4, fade, null],
      ["clip-t1", 6.4, 2.2, null, flash],
      [c, 8.6, 3, flash, null],
      [clipIds[3], 11.6, 2, null, null],
    ]);
  });
});

describe("hasDirectorMarkers（自動剪不會移動、要先提醒的東西）", () => {
  it("手機專案沒有；電腦專案有導演台註記時要提醒；只有字卡不用（會跟著移）", () => {
    const { doc } = phoneProject();
    expect(hasDirectorMarkers(doc)).toBe(false);
    const director = doc.director as JsonObject;
    expect(hasDirectorMarkers({ ...doc, motionGraphics: [{ id: "mg-1", start: 9, duration: 2 }] })).toBe(false);
    expect(hasDirectorMarkers({ ...doc, director: { ...director, markers: [{ id: "m1", time: 10 }] } })).toBe(true);
  });
});

describe("字卡跟著往前移", () => {
  it("同一批指令裡把剪接點後面的字卡往前移、復原時一起回來；沒有空白要剪時不會多出指令", () => {
    const { doc } = phoneProject();
    const withTitles = applyEdit(doc, { type: "batch", label: "字卡", commands: [titleCommand("early", 1, 2), titleCommand("late", 12, 2)] }).doc;
    const view = buildView(withTitles);
    // 只有 b（4～11 秒）要剪：前 1 秒安靜＋中間停 2 秒，一共少 2.4 秒。
    const peaks = Float32Array.from([...levels([4, true]), ...levels([1, false], [2, true], [2, false], [2, true]), ...levels([3, true]), ...levels([2, true]), 0]);
    const plan = planSilenceCuts(view, silenceTargets(view), { fps: FPS, peaks, unmeasured: new Map() }, DEFAULT_SILENCE_SETTINGS);
    const result = buildView(applyEdit(withTitles, plan.command!).doc);
    expect(result.graphics.map((graphic) => [graphic.id, graphic.start, graphic.duration])).toEqual([["early", 1, 2], ["late", 9.6, 2]]);
    const talking = planSilenceCuts(view, silenceTargets(view), { fps: FPS, peaks: levels([16, true], [1, true]), unmeasured: new Map() }, DEFAULT_SILENCE_SETTINGS);
    expect(talking.command).toBeNull();
  });
});

describe("設定記在手機上", () => {
  it("存了再讀回來一樣；值不在選單裡、資料壞掉、不能存時用預設值", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };
    expect(loadSilenceSettings(storage)).toEqual(DEFAULT_SILENCE_SETTINGS);
    saveSilenceSettings({ threshold: 0.08, margin: 0.4 }, storage);
    expect(loadSilenceSettings(storage)).toEqual({ threshold: 0.08, margin: 0.4 });
    store.set("cut.silenceSettings", JSON.stringify({ threshold: 0.5, margin: "x" }));
    expect(loadSilenceSettings(storage)).toEqual(DEFAULT_SILENCE_SETTINGS);
    store.set("cut.silenceSettings", "{壞掉");
    expect(loadSilenceSettings(storage)).toEqual(DEFAULT_SILENCE_SETTINGS);
    expect(loadSilenceSettings(null)).toEqual(DEFAULT_SILENCE_SETTINGS);
    expect(() => saveSilenceSettings(DEFAULT_SILENCE_SETTINGS, { setItem: () => { throw new Error("QuotaExceededError"); } })).not.toThrow();
  });
});

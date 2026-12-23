import { describe, expect, it } from "vitest";
import {
  asObjects, buildView, clipsEditkinRejects, createPhoneProject, newMediaAsset, newTimelineClip, sourceOffsetAt, validateEditable,
  type ClipView, type JsonObject, type SpeedPoint,
} from "@cut/project-adapter";
import { applyEdit, commandLabel, EditError, OWN_COMMANDS, type EditCommand } from "./index";

const FPS = 30;
const RAMP: SpeedPoint[] = [[0, 0.5], [0.5, 2], [1, 0.5]];

let ids = 0;
function edit(doc: JsonObject, command: EditCommand): JsonObject {
  return applyEdit(doc, command, { idFactory: (prefix) => `${prefix}-new-${++ids}` }).doc;
}

/** 三支影片接在主軌：a 是 0～4 秒、b 是 4～11 秒、c 是 11～13 秒。片段 id 是 clip-n2／n4／n6。 */
function project(): JsonObject {
  let next = 0;
  ids = 0;
  const media = [["a.MOV", 4], ["b.MOV", 7], ["c.MOV", 2]].map(([name, duration]) => ({ name: String(name), duration: Number(duration), width: 1080, height: 1920 }));
  return createPhoneProject(media, { name: "測試", newId: () => `n${++next}` }).doc;
}

function withCaptions(doc: JsonObject, captions: Array<[string, number, number]>): JsonObject {
  return captions.reduce((current, [text, start, end]) => edit(current, { type: "add_caption", caption: { id: `cap-${text}`, text, start, duration: end - start } }), doc);
}

const clips = (doc: JsonObject, track = 0): ClipView[] => buildView(doc).tracks[track]!.clips;
const find = (doc: JsonObject, id: string): ClipView => buildView(doc).tracks.flatMap((track) => track.clips).find((clip) => clip.id === id)!;
const spans = (doc: JsonObject, track = 0) => clips(doc, track).map((clip) => [clip.id, Math.round(clip.start * FPS), Math.round(clip.end * FPS)]);
const captionFrames = (doc: JsonObject) => buildView(doc).captions.map((caption) => [caption.text, Math.round(caption.start * FPS), Math.round(caption.end * FPS)]);
const errors = (doc: JsonObject) => validateEditable(doc).filter((issue) => issue.level === "error").map((issue) => issue.key);

/** 片段的每一格顯示素材的第幾秒（從素材開頭算）。 */
function shown(clip: ClipView): number[] {
  return Array.from({ length: Math.round(clip.duration * FPS) }, (_, index) => clip.sourceStart + sourceOffsetAt(clip.timing, clip.duration, index / FPS, 1 / FPS));
}

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof EditError) return error.detail ?? error.code;
    throw error;
  }
  return undefined;
}

const speed = (clipId: string, value: Extract<EditCommand, { type: "set_clip_speed" }>["speed"]): EditCommand => ({ type: "set_clip_speed", clipId, speed: value });

describe("set_clip_speed", () => {
  it("快兩倍：長度剩一半，後面的片段往前補、字幕跟著講的那句話走", () => {
    const doc = withCaptions(project(), [["前", 1, 2], ["跨", 3, 5], ["中", 6, 8], ["後", 11.5, 12]]);
    const next = edit(doc, speed("clip-n4", { rate: 2 }));
    expect(spans(next)).toEqual([["clip-n2", 0, 120], ["clip-n4", 120, 225], ["clip-n6", 225, 285]]);
    expect(find(next, "clip-n4")).toMatchObject({ sourceStart: 0, sourceDuration: 7, timing: { source: 7, rate: 2, curve: null, reverse: false, sound: "keep" } });
    // b 從第 4 秒開始快兩倍：原本第 6～8 秒的字幕在 5～6 秒；跨接點的只有後半變短；之後的整批往前 3.5 秒。
    expect(captionFrames(next)).toEqual([["前", 30, 60], ["跨", 90, 135], ["中", 150, 180], ["後", 240, 255]]);
    expect(errors(next)).toEqual([]);
    expect(clipsEditkinRejects(next)).toEqual([]);
  });

  it("恢復原速：片段、後面的位置、字幕都回到原來，掌鏡的欄位整個拿掉", () => {
    const doc = withCaptions(project(), [["中", 6, 8], ["後", 11.5, 12]]);
    for (const value of [{ rate: 2 }, { rate: 0.5 }, { curve: RAMP }, { rate: 3 }, { rate: 1, reverse: true }] as const) {
      const back = edit(edit(doc, speed("clip-n4", value)), speed("clip-n4", null));
      expect(asObjects(back.tracks)[0]!.clips, JSON.stringify(value)).toEqual(asObjects(doc.tracks)[0]!.clips);
      expect(captionFrames(back)).toEqual(captionFrames(doc));
    }
    // 「1 倍、不倒轉」就是原速。
    expect(edit(doc, speed("clip-n4", { rate: 1 }))).toEqual(doc);
  });

  it("來回改速度不會越改越短：用到的素材一直是同一段，字幕也不會越跑越偏", () => {
    const captioned = withCaptions(project(), [["一", 5, 6.5], ["二", 7.1, 8.3]]);
    let doc = edit(captioned, { type: "trim_clip_end", clipId: "clip-n4", seconds: 1 / 30 });
    for (const rate of [3, 0.3, 1.7, 4, 0.25]) doc = edit(doc, speed("clip-n4", { rate }));
    expect(find(doc, "clip-n4").sourceDuration).toBeCloseTo(7 - 1 / 30, 9);
    const back = edit(doc, speed("clip-n4", null));
    expect(find(back, "clip-n4").duration).toBeCloseTo(7 - 1 / 30, 9);
    const starts = (value: JsonObject) => buildView(value).captions.map((caption) => [caption.start, caption.end]);
    starts(back).flat().forEach((time, index) => expect(time).toBeCloseTo(starts(captioned).flat()[index]!, 6));
  });

  it("放慢後比素材還長：手機照樣能用，另外列出電腦版 Editkin 會打不開的片段", () => {
    const next = edit(project(), speed("clip-n4", { rate: 0.5 }));
    expect(spans(next)).toEqual([["clip-n2", 0, 120], ["clip-n4", 120, 540], ["clip-n6", 540, 600]]);
    expect(errors(next)).toEqual([]);
    expect(clipsEditkinRejects(next)).toEqual(["clip-n4"]);
  });

  it("倒著播：每一格顛倒過來；字幕順序不變、照比例縮放", () => {
    const doc = withCaptions(project(), [["一", 5, 6], ["二", 9, 10]]);
    const next = edit(doc, speed("clip-n4", { reverse: true }));
    expect(captionFrames(next)).toEqual(captionFrames(doc));
    const before = shown(find(doc, "clip-n4"));
    shown(find(next, "clip-n4")).forEach((time, index) => expect(time).toBeCloseTo(before.at(-1 - index)!, 6));
  });

  it("其他軌道：在這段裡面開始的音樂跟著畫面移，之後的整批移，鎖定的軌道不動", () => {
    const music = (id: string, trackId: string, start: number, duration: number): EditCommand => ({
      type: "add_clip",
      clip: newTimelineClip({ id, assetId: "asset-song", trackId, timelineStart: start, sourceStart: 0, duration, volume: 0.3 }) as JsonObject & { id: string; assetId: string; trackId: string },
    });
    let doc = edit(project(), { type: "import_asset", asset: newMediaAsset({ id: "asset-song", name: "song.mp3", kind: "audio", duration: 60 }) as never });
    doc = [music("m-under", "audio-main", 0, 5), music("m-inside", "audio-main", 6, 1), music("m-close", "audio-main", 7.5, 1), music("m-later", "audio-main", 12, 1)].reduce(edit, doc);
    const next = edit(doc, speed("clip-n4", { rate: 4 }));
    // b 變成 4～5.75 秒：第 6 秒的音樂對到 4.5 秒，但第一首音樂到第 5 秒才停，往後推到剛好接著；後面的一路推。
    expect(spans(next, 1)).toEqual([["m-under", 0, 150], ["m-inside", 150, 180], ["m-close", 180, 210], ["m-later", 210, 240]]);
    expect(errors(next)).toEqual([]);
    const locked = { ...doc, tracks: asObjects(doc.tracks).map((track) => (track.id === "audio-main" ? { ...track, locked: true } : track)) } as JsonObject;
    expect(spans(edit(locked, speed("clip-n4", { rate: 4 })), 1)).toEqual(spans(doc, 1));

    // 改音樂自己的速度：主畫面和字幕都不動；變長壓到後面那首才往後推，變短不往前補。
    const slow = edit(doc, speed("m-inside", { rate: 0.5 }));
    expect(spans(slow)).toEqual(spans(doc));
    expect(spans(slow, 1)).toEqual([["m-under", 0, 150], ["m-inside", 180, 240], ["m-close", 240, 270], ["m-later", 360, 390]]);
    expect(spans(edit(doc, speed("m-inside", { rate: 2 })), 1)).toEqual([["m-under", 0, 150], ["m-inside", 180, 195], ["m-close", 225, 255], ["m-later", 360, 390]]);
  });

  it("轉場留著，長度超過變短的片段時縮成片段的長度", () => {
    const transition = { presetId: "luma_fade", duration: 1 };
    const doc = edit(project(), { type: "batch", label: "轉場", commands: [
      { type: "set_clip_creative", clipId: "clip-n4", patch: { transitionOut: transition } },
      { type: "set_clip_creative", clipId: "clip-n6", patch: { transitionIn: transition } },
    ] });
    const next = edit(doc, speed("clip-n6", { rate: 4 }));
    expect(find(next, "clip-n4").transitionOut).toEqual(transition);
    expect(find(next, "clip-n6")).toMatchObject({ duration: 0.5, transitionIn: { presetId: "luma_fade", duration: 0.5 } });
    expect(errors(next)).toEqual([]);
  });

  it("不能變速的：照片、定格、鎖定的軌道、只有聲音的倒轉、超出範圍的速度、壞掉的曲線、新版的時間元素", () => {
    const doc = project();
    const frozen = edit(doc, { type: "freeze_frame", clipId: "clip-n2", at: 1, seconds: 1, freezeId: "hold" });
    expect(code(() => edit(frozen, speed("hold", { rate: 2 })))).toBe("still");
    expect(code(() => edit(doc, speed("clip-n2", { rate: 0.01 })))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(doc, speed("clip-n2", { curve: [[0, 1], [0.5, 1]] })))).toBe("OUT_OF_RANGE");
    const locked = { ...doc, tracks: asObjects(doc.tracks).map((track) => ({ ...track, locked: true })) } as JsonObject;
    expect(code(() => edit(locked, speed("clip-n2", { rate: 2 })))).toBe("locked-track");
    expect(code(() => edit({ ...doc, captionTracks: [] }, speed("clip-n2", { rate: 2 })))).toBe("UNKNOWN_TIMED_CONTENT");
    const image = { ...doc, assets: asObjects(doc.assets).map((asset) => ({ ...asset, kind: "image" })) } as JsonObject;
    expect(code(() => edit(image, speed("clip-n2", { rate: 2 })))).toBe("still");
    const audio = { ...doc, assets: asObjects(doc.assets).map((asset) => ({ ...asset, kind: "audio" })) } as JsonObject;
    expect(code(() => edit(audio, speed("clip-n2", { rate: 1, reverse: true })))).toBe("audio-reverse");
  });
});

describe("變速過的片段再剪", () => {
  const variants = [{ rate: 1.5 }, { rate: 0.4 }, { curve: RAMP }, { rate: 2, reverse: true }, { curve: RAMP, reverse: true }] as const;

  it("分割：切開後每一格都和沒切一樣", () => {
    for (const value of variants) {
      const doc = edit(project(), speed("clip-n4", value));
      const whole = shown(find(doc, "clip-n4"));
      const next = edit(doc, { type: "split_clip", clipId: "clip-n4", at: 5, newClipId: "right" });
      const pieces = [...shown(find(next, "clip-n4")), ...shown(find(next, "right"))];
      expect(pieces).toHaveLength(whole.length);
      whole.forEach((time, index) => expect(pieces[index], `${JSON.stringify(value)} 第 ${index} 格`).toBeCloseTo(time, 5));
      expect(errors(next)).toEqual([]);
    }
  });

  it("修剪頭尾：留下來的每一格都和原本一樣", () => {
    for (const value of variants) {
      const doc = edit(project(), speed("clip-n4", value));
      const whole = shown(find(doc, "clip-n4"));
      const trimmed = edit(edit(doc, { type: "trim_clip_start", clipId: "clip-n4", seconds: 0.5 }), { type: "trim_clip_end", clipId: "clip-n4", seconds: 1 });
      const kept = shown(find(trimmed, "clip-n4"));
      expect(kept).toHaveLength(whole.length - 45);
      kept.forEach((time, index) => expect(time).toBeCloseTo(whole[index + 15]!, 5));
    }
  });

  it("自動剪空白：每一小段都對到原本的畫面", () => {
    const doc = edit(project(), speed("clip-n4", { rate: 0.5 }));
    const whole = shown(find(doc, "clip-n4"));
    const next = edit(doc, { type: "smart_cut_clip", clipId: "clip-n4", keepRanges: [{ start: 1, end: 3 }, { start: 5, end: 6 }], segmentIds: ["clip-n4", "second"] });
    expect(spans(next)).toEqual([["clip-n2", 0, 120], ["clip-n4", 120, 180], ["second", 180, 210], ["clip-n6", 210, 270]]);
    shown(find(next, "clip-n4")).forEach((time, index) => expect(time).toBeCloseTo(whole[30 + index]!, 5));
    shown(find(next, "second")).forEach((time, index) => expect(time).toBeCloseTo(whole[150 + index]!, 5));
    expect(errors(next)).toEqual([]);
  });
});

describe("freeze_frame", () => {
  const freeze = (at: number, seconds = 2, clipId = "clip-n4"): EditCommand => ({ type: "freeze_frame", clipId, at, seconds, freezeId: "hold", rightId: "right" });

  it("停在中間：切開、插進停住的畫面，後面往後移；接縫兩邊的畫面接得上", () => {
    const doc = withCaptions(project(), [["前", 5, 6], ["跨", 6.5, 7.5], ["後", 8, 9]]);
    const next = edit(doc, freeze(7));
    expect(spans(next)).toEqual([["clip-n2", 0, 120], ["clip-n4", 120, 210], ["hold", 210, 270], ["right", 270, 390], ["clip-n6", 390, 450]]);
    expect(find(next, "hold")).toMatchObject({ sourceStart: 3, sourceDuration: 0, timing: { source: 0 } });
    expect(new Set(shown(find(next, "hold")))).toEqual(new Set([3]));
    expect(find(next, "right").sourceStart).toBe(3);
    // 跨過停格點的字幕跟著延長，後面的往後 2 秒。
    expect(captionFrames(next)).toEqual([["前", 150, 180], ["跨", 195, 285], ["後", 300, 330]]);
    expect(errors(next)).toEqual([]);
    expect(clipsEditkinRejects(next)).toEqual([]);
  });

  it("停在頭尾：不切開，接在前面或後面；停在結尾用的是最後一格", () => {
    expect(spans(edit(project(), freeze(4))).map(([id]) => id)).toEqual(["clip-n2", "hold", "clip-n4", "clip-n6"]);
    const end = edit(project(), freeze(11));
    expect(spans(end)).toEqual([["clip-n2", 0, 120], ["clip-n4", 120, 330], ["hold", 330, 390], ["clip-n6", 390, 450]]);
    expect(find(end, "hold").sourceStart).toBeCloseTo(7 - 1 / 30, 9);
    // 停在素材結尾 2 秒：電腦版 Editkin 會說超過素材。
    expect(clipsEditkinRejects(end)).toEqual(["hold"]);
  });

  it("變速、倒轉過的片段也能停：停住的就是播放頭那一格", () => {
    for (const value of [{ rate: 2 }, { curve: RAMP, reverse: true }] as const) {
      const doc = edit(project(), speed("clip-n4", value));
      const whole = shown(find(doc, "clip-n4"));
      const next = edit(doc, freeze(5));
      expect(find(next, "hold").sourceStart).toBeCloseTo(whole[30]!, 6);
      expect(shown(find(next, "right"))[0]).toBeCloseTo(whole[30]!, 5);
    }
  });

  it("轉場留在最外面兩頭", () => {
    const transition = { presetId: "luma_fade", duration: 0.5 };
    const doc = edit(project(), { type: "batch", label: "轉場", commands: [
      { type: "set_clip_creative", clipId: "clip-n2", patch: { transitionOut: transition } },
      { type: "set_clip_creative", clipId: "clip-n4", patch: { transitionIn: transition, transitionOut: transition } },
      { type: "set_clip_creative", clipId: "clip-n6", patch: { transitionIn: transition } },
    ] });
    const next = edit(doc, freeze(7));
    expect(clips(next).map((clip) => [clip.id, clip.transitionIn !== null, clip.transitionOut !== null])).toEqual([
      ["clip-n2", false, true], ["clip-n4", true, false], ["hold", false, false], ["right", false, true], ["clip-n6", true, false],
    ]);
  });

  it("播放頭不在片段裡、秒數不合法、照片、已經是定格的：擋下並說明", () => {
    expect(code(() => edit(project(), freeze(2)))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(project(), freeze(7, 0)))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(project(), freeze(7, 600)))).toBe("OUT_OF_RANGE");
    const frozen = edit(project(), freeze(7));
    expect(code(() => edit(frozen, { type: "freeze_frame", clipId: "hold", at: 8, seconds: 1 }))).toBe("still");
  });
});

describe("set_still_duration", () => {
  it("定格改停留秒數，後面跟著移", () => {
    const doc = edit(project(), { type: "freeze_frame", clipId: "clip-n4", at: 7, seconds: 2, freezeId: "hold", rightId: "right" });
    const next = edit(doc, { type: "set_still_duration", clipId: "hold", seconds: 0.5 });
    expect(spans(next).slice(2)).toEqual([["hold", 210, 225], ["right", 225, 345], ["clip-n6", 345, 405]]);
  });

  it("照片可以停比 5 秒久：素材長度跟著加長，電腦版也打得開", () => {
    let doc = edit(project(), { type: "import_asset", asset: newMediaAsset({ id: "photo", name: "p.jpg", kind: "image", duration: 5, width: 100, height: 100 }) as never });
    doc = edit(doc, { type: "add_clip", clip: newTimelineClip({ id: "still", assetId: "photo", trackId: "video-main", timelineStart: 13, sourceStart: 0, duration: 3, volume: 1 }) as never });
    const next = edit(doc, { type: "set_still_duration", clipId: "still", seconds: 12 });
    expect(find(next, "still").duration).toBe(12);
    expect(asObjects(next.assets).at(-1)).toMatchObject({ id: "photo", duration: 12 });
    expect(errors(next)).toEqual([]);
    expect(clipsEditkinRejects(next)).toEqual([]);
    expect(code(() => edit(doc, { type: "set_still_duration", clipId: "clip-n2", seconds: 2 }))).toBe("not-still");
  });
});

describe("掌鏡自己的指令", () => {
  it("補好 id 的指令可以原樣重播（重新整理後還原用的就是這個），名稱是中文", () => {
    const doc = project();
    const first = applyEdit(doc, { type: "freeze_frame", clipId: "clip-n4", at: 7, seconds: 1 });
    expect(applyEdit(doc, first.command).doc).toEqual(first.doc);
    for (const type of OWN_COMMANDS) expect(commandLabel({ type } as EditCommand)).toMatch(/[\u4e00-\u9fff]/);
  });
});

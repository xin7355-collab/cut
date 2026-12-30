import { describe, expect, it } from "vitest";
import {
  asObjects, BACKGROUND_MUSIC_ROLE, buildView, clipsEditkinRejects, createPhoneProject, newGraphic, newMediaAsset, newTimelineClip, sourceOffsetAt, validateEditable,
  type ClipView, type JsonObject, type SpeedPoint,
} from "@cut/project-adapter";
import { applyEdit, EditError, resizeRange, type ClipEdge, type EditCommand, type GraphicInput } from "./index";

const FPS = 30;
const RAMP: SpeedPoint[] = [[0, 0.5], [0.5, 2], [1, 0.5]];

let ids = 0;
function edit(doc: JsonObject, command: EditCommand): JsonObject {
  return applyEdit(doc, command, { idFactory: (prefix) => `${prefix}-new-${++ids}` }).doc;
}

/** 三支影片接在主軌：a 是 0～4 秒、b 是 4～11 秒、c 是 11～13 秒，片段 id 是 a、b、c。b 的素材其實有 10 秒，用的是第 1～8 秒。 */
function project(): JsonObject {
  ids = 0;
  let next = 0;
  const media = [["a.MOV", 4], ["b.MOV", 10], ["c.MOV", 2]].map(([name, duration]) => ({ name: String(name), duration: Number(duration), width: 1080, height: 1920 }));
  const doc = createPhoneProject(media, { name: "測試", newId: () => `n${++next}` }).doc;
  const tracks = asObjects(doc.tracks).map((track) => (track.id !== "video-main" ? track : {
    ...track,
    clips: asObjects(track.clips).map((clip, index) => ({ ...clip, id: "abc"[index]!, ...(index === 1 ? { sourceStart: 1, duration: 7 } : index === 2 ? { timelineStart: 11 } : {}) })),
  }));
  return { ...doc, tracks };
}

const resize = (clipId: string, edge: ClipEdge, seconds: number): EditCommand => ({ type: "resize_clip", clipId, edge, seconds });
const clips = (doc: JsonObject, track = 0): ClipView[] => buildView(doc).tracks[track]!.clips;
const find = (doc: JsonObject, id: string): ClipView => buildView(doc).tracks.flatMap((track) => track.clips).find((clip) => clip.id === id)!;
const frames = (seconds: number) => Math.round(seconds * FPS);
const spans = (doc: JsonObject, track = 0) => clips(doc, track).map((clip) => [clip.id, frames(clip.start), frames(clip.end)]);
const errors = (doc: JsonObject) => validateEditable(doc).filter((issue) => issue.level === "error").map((issue) => issue.key);
const captions = (doc: JsonObject) => buildView(doc).captions.map((caption) => [caption.text, frames(caption.start), frames(caption.end)]);
const withCaptions = (doc: JsonObject, list: Array<[string, number, number]>) => list.reduce((current, [text, start, end]) => edit(current, { type: "add_caption", caption: { id: `cap-${text}`, text, start, duration: end - start } }), doc);

/** 片段的每一格顯示素材的第幾秒。 */
const shown = (clip: ClipView) => Array.from({ length: frames(clip.duration) }, (_, index) => clip.sourceStart + sourceOffsetAt(clip.timing, clip.duration, index / FPS, 1 / FPS));

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof EditError) return error.detail ?? error.code;
    throw error;
  }
  return undefined;
}

describe("拉主畫面片段的結尾", () => {
  it("變短：後面往前補，不留黑畫面；另一頭的畫面不動", () => {
    const next = edit(project(), resize("b", "end", 5));
    expect(spans(next)).toEqual([["a", 0, 120], ["b", 120, 270], ["c", 270, 330]]);
    expect(find(next, "b")).toMatchObject({ sourceStart: 1, duration: 5, timing: null });
    expect(errors(next)).toEqual([]);
    expect(clipsEditkinRejects(next)).toEqual([]);
  });

  it("變長：把剪掉的拉回來，最長到素材的結尾", () => {
    const doc = project();
    expect(resizeRange(doc, "b", "end")).toEqual({ min: 1 / 30, max: 9, limit: "source" });
    const next = edit(doc, resize("b", "end", 9));
    expect(spans(next)).toEqual([["a", 0, 120], ["b", 120, 390], ["c", 390, 450]]);
    expect(errors(next)).toEqual([]);
    expect(code(() => edit(doc, resize("b", "end", 9 + 1 / 30)))).toBe("source");
    expect(resizeRange(doc, "a", "end").max).toBe(4);
  });

  it("剪短再拉回來，和沒動過完全一樣", () => {
    const doc = withCaptions(project(), [["前", 1, 2], ["後", 11.5, 12]]);
    for (const [edge, seconds] of [["end", 2], ["start", 3.4]] as const) {
      const back = edit(edit(doc, resize("b", edge, seconds)), resize("b", edge, 7));
      expect(back).toEqual(doc);
    }
  });
});

describe("拉主畫面片段的開頭", () => {
  it("變短：開頭少掉、位置不變，後面往前補", () => {
    const next = edit(project(), resize("b", "start", 5));
    expect(spans(next)).toEqual([["a", 0, 120], ["b", 120, 270], ["c", 270, 330]]);
    expect(find(next, "b").sourceStart).toBe(3);
  });

  it("變長：往前拉出 1 秒就到素材開頭", () => {
    const doc = project();
    expect(resizeRange(doc, "b", "start")).toEqual({ min: 1 / 30, max: 8, limit: "source" });
    const next = edit(doc, resize("b", "start", 8));
    expect(spans(next)).toEqual([["a", 0, 120], ["b", 120, 360], ["c", 360, 420]]);
    expect(find(next, "b").sourceStart).toBe(0);
    expect(code(() => edit(doc, resize("b", "start", 8.5)))).toBe("source");
  });
});

describe("字幕、字卡、其他軌道", () => {
  const CAPTIONS: Array<[string, number, number]> = [["前", 2, 4], ["頭", 4, 5], ["中", 6, 8], ["尾", 10, 11], ["後", 11, 12]];

  it("變短：剪掉的地方的字幕跟著拿掉，剪到一半的變短，其他跟著內容走", () => {
    const doc = withCaptions(project(), CAPTIONS);
    expect(captions(edit(doc, resize("b", "end", 3)))).toEqual([["前", 60, 120], ["頭", 120, 150], ["中", 180, 210], ["後", 210, 240]]);
    expect(captions(edit(doc, resize("b", "start", 4)))).toEqual([["前", 60, 120], ["中", 120, 150], ["尾", 210, 240], ["後", 240, 270]]);
  });

  it("變長：剛好在頭尾的字幕留在原本那句話上，不會蓋到多出來的地方", () => {
    const doc = withCaptions(project(), CAPTIONS);
    // 結尾多 2 秒：「尾」還是停在第 11 秒，後面那一句跟著 c 往後移。
    expect(captions(edit(doc, resize("b", "end", 9)))).toEqual([["前", 60, 120], ["頭", 120, 150], ["中", 180, 240], ["尾", 300, 330], ["後", 390, 420]]);
    // 開頭多 1 秒：b 裡面講的話全部晚 1 秒；a 的字幕不動。
    expect(captions(edit(doc, resize("b", "start", 8)))).toEqual([["前", 60, 120], ["頭", 150, 180], ["中", 210, 270], ["尾", 330, 360], ["後", 360, 390]]);
  });

  it("字卡、疊加的聲音跟著內容移；影片剪短後，片尾的字卡還在片尾", () => {
    const title = (id: string, start: number, duration: number): EditCommand => ({
      type: "add_motion_graphic",
      graphic: newGraphic({
        id, name: "標題", kind: "title", text: "你好", timelineStart: start, duration, x: 0.1, y: 0.1, width: 0.5, fontSize: 80, fontFamily: "Noto Sans TC", fontWeight: 700,
        outlineWidth: 6, shadowDepth: 0, cornerRadius: 10, textColor: "#FFFFFF", backgroundColor: "#000000", accentColor: "#000000", animation: "fade", own: {},
      }) as GraphicInput,
    });
    let doc = [title("mid", 6, 2), title("end", 10, 3)].reduce(edit, project());
    doc = edit(doc, { type: "import_asset", asset: newMediaAsset({ id: "ding", name: "ding.mp3", kind: "audio", duration: 1 }) as never });
    doc = edit(doc, { type: "add_clip", clip: newTimelineClip({ id: "sfx", assetId: "ding", trackId: "audio-main", timelineStart: 12, sourceStart: 0, duration: 1, volume: 1 }) as never });
    const titles = (value: JsonObject) => buildView(value).graphics.map((graphic) => [graphic.id, frames(graphic.start), frames(graphic.end)]);
    const head = edit(doc, resize("b", "start", 6));
    expect(titles(head)).toEqual([["mid", 150, 210], ["end", 270, 360]]);
    expect(spans(head, 1)).toEqual([["sfx", 330, 360]]);
    // 最後一段少 1 秒：影片到第 12 秒，「謝謝觀看」從第 9 秒開始，不會留下只有字的黑畫面。
    const tail = edit(doc, resize("c", "end", 1));
    expect(titles(tail)).toEqual([["mid", 180, 240], ["end", 270, 360]]);
    // 自己放到影片外面的字卡不動它。
    const outside = edit(project(), title("later", 12, 5));
    expect(titles(edit(outside, resize("c", "end", 1.5)))).toEqual([["later", 360, 510]]);
  });
});

describe("變速、倒轉、照片、定格", () => {
  it("變速過的片段：留下來的每一格都一樣，拉長照原本的速度接下去", () => {
    for (const speed of [{ rate: 2 }, { curve: RAMP }, { rate: 0.5, reverse: true }, { curve: RAMP, reverse: true }] as const) {
      const doc = edit(project(), { type: "set_clip_speed", clipId: "b", speed });
      const before = find(doc, "b");
      const whole = shown(before);
      for (const edge of ["start", "end"] as const) {
        const range = resizeRange(doc, "b", edge);
        // 倒著播時，開頭用的是素材的後面（剩 2 秒），結尾用的是前面（剩 1 秒）。
        const spare = (edge === "start") !== ("reverse" in speed) ? 1 : 2;
        const slowest = "curve" in speed ? 0.5 / 1.25 : speed.rate;
        expect(range.max - before.duration, `${JSON.stringify(speed)} ${edge}`).toBeCloseTo(Math.floor((spare / (slowest * ("curve" in speed ? 7 / before.duration : 1))) * FPS + 1e-6) / FPS, 1);
        const longer = find(edit(doc, resize("b", edge, range.max)), "b");
        const offset = edge === "start" ? frames(range.max - before.duration) : 0;
        whole.forEach((time, index) => expect(shown(longer)[index + offset]).toBeCloseTo(time, 5));
        shown(longer).forEach((time) => {
          expect(time).toBeGreaterThan(-1e-6);
          expect(time).toBeLessThan(10 + 1e-6);
        });
        const shorter = find(edit(doc, resize("b", edge, 1)), "b");
        const kept = edge === "start" ? whole.slice(-30) : whole.slice(0, 30);
        shown(shorter).forEach((time, index) => expect(time).toBeCloseTo(kept[index]!, 5));
      }
    }
  });

  it("照片：最長 60 秒，素材長度跟著加長，電腦版也打得開；拉開頭和拉結尾一樣", () => {
    let doc = edit(project(), { type: "import_asset", asset: newMediaAsset({ id: "photo", name: "p.jpg", kind: "image", duration: 5, width: 100, height: 100 }) as never });
    doc = edit(doc, { type: "add_clip", clip: newTimelineClip({ id: "still", assetId: "photo", trackId: "video-main", timelineStart: 13, sourceStart: 0, duration: 3, volume: 1 }) as never });
    for (const edge of ["start", "end"] as const) {
      expect(resizeRange(doc, "still", edge)).toEqual({ min: 1 / 30, max: 60, limit: "still" });
      const next = edit(doc, resize("still", edge, 12));
      expect(find(next, "still")).toMatchObject({ start: 13, duration: 12, sourceStart: 0 });
      expect(asObjects(next.assets).at(-1)).toMatchObject({ id: "photo", duration: 12 });
      expect(clipsEditkinRejects(next)).toEqual([]);
      expect(code(() => edit(doc, resize("still", edge, 61)))).toBe("still");
    }
  });

  it("定格：停久一點、短一點都行，停住的是同一格", () => {
    const doc = edit(project(), { type: "freeze_frame", clipId: "b", at: 7, seconds: 2, freezeId: "hold", rightId: "right" });
    const next = edit(doc, resize("hold", "end", 5));
    expect(spans(next)).toEqual([["a", 0, 120], ["b", 120, 210], ["hold", 210, 360], ["right", 360, 480], ["c", 480, 540]]);
    expect(find(next, "hold").sourceStart).toBe(find(doc, "hold").sourceStart);
  });

  it("慢慢推近留著原本的頭尾：拉短再拉回來一樣", () => {
    const motion = { from: 1, to: 1.2 };
    const doc = edit(project(), { type: "set_clip_own", clipId: "b", patch: { motion } });
    expect(find(edit(doc, resize("b", "end", 2)), "b").motion).toEqual(motion);
    expect(edit(edit(doc, resize("b", "end", 2)), resize("b", "end", 7))).toEqual(doc);
  });
});

describe("疊加的畫面、聲音", () => {
  /** 聲音軌：x 是 2～4 秒（素材第 3～5 秒）、y 是 6～8 秒。 */
  function withSounds(): JsonObject {
    let doc = edit(project(), { type: "import_asset", asset: newMediaAsset({ id: "song", name: "song.mp3", kind: "audio", duration: 60 }) as never });
    for (const [id, start] of [["x", 2], ["y", 6]] as const) {
      doc = edit(doc, { type: "add_clip", clip: newTimelineClip({ id, assetId: "song", trackId: "audio-main", timelineStart: start, sourceStart: 3, duration: 2, volume: 1 }) as never });
    }
    return doc;
  }

  it("拉開頭時結尾不動；最多拉到隔壁那一段，也不會早於 0 秒；主畫面不受影響", () => {
    const doc = withSounds();
    expect(resizeRange(doc, "x", "start")).toEqual({ min: 1 / 30, max: 4, limit: "neighbour" });
    expect(resizeRange(doc, "x", "end")).toEqual({ min: 1 / 30, max: 4, limit: "neighbour" });
    expect(resizeRange(doc, "y", "start")).toEqual({ min: 1 / 30, max: 4, limit: "neighbour" });
    expect(resizeRange(doc, "y", "end")).toEqual({ min: 1 / 30, max: 57, limit: "source" });
    const next = edit(edit(doc, resize("x", "start", 3)), resize("y", "end", 1));
    expect(spans(next, 1)).toEqual([["x", 30, 120], ["y", 180, 210]]);
    expect(find(next, "x").sourceStart).toBe(2);
    expect(spans(next)).toEqual(spans(doc));
    expect(code(() => edit(doc, resize("x", "end", 4.5)))).toBe("neighbour");
    // 素材的開頭比隔壁近：拉到素材開頭為止。
    expect(resizeRange(edit(doc, { type: "move_clip", clipId: "y", timelineStart: 20 }), "y", "start")).toEqual({ min: 1 / 30, max: 5, limit: "source" });
  });

  it("本來就超過的（電腦上疊在一起的兩段、比 60 秒還久的圖片）：可以變短，不能再長；不會因為超過就拉不動", () => {
    const doc = withSounds();
    // 電腦版可以把兩段疊在一起：x 2～8 秒、y 6 秒開始。
    const overlapped = { ...doc, tracks: asObjects(doc.tracks).map((track) => ({ ...track, clips: asObjects(track.clips).map((clip) => (clip.id === "x" ? { ...clip, duration: 6 } : clip)) })) } as JsonObject;
    expect(resizeRange(overlapped, "x", "end")).toEqual({ min: 1 / 30, max: 6, limit: "neighbour" });
    expect(find(edit(overlapped, resize("x", "end", 5)), "x").duration).toBe(5);
    expect(code(() => edit(overlapped, resize("x", "end", 6.5)))).toBe("neighbour");

    const photo = edit(project(), { type: "import_asset", asset: newMediaAsset({ id: "photo", name: "p.jpg", kind: "image", duration: 90, width: 100, height: 100 }) as never });
    const long = edit(photo, { type: "add_clip", clip: newTimelineClip({ id: "still", assetId: "photo", trackId: "video-main", timelineStart: 13, sourceStart: 0, duration: 90, volume: 1 }) as never });
    expect(resizeRange(long, "still", "end")).toEqual({ min: 1 / 30, max: 90, limit: "still" });
    expect(find(edit(long, resize("still", "end", 80)), "still").duration).toBe(80);
  });

  it("自動接到片尾的音樂不能拉（它會自己對齊）；「整支都顯示」的圖片一拉就不再跟著整支走", () => {
    let doc = edit(project(), { type: "import_asset", asset: { ...newMediaAsset({ id: "song", name: "song.mp3", kind: "audio", duration: 6 }), role: BACKGROUND_MUSIC_ROLE } as never });
    doc = edit(doc, { type: "add_clip", clip: newTimelineClip({ id: "bgm", assetId: "song", trackId: "audio-main", timelineStart: 0, sourceStart: 0, duration: 6, volume: 0.3 }) as never });
    doc = edit(doc, { type: "set_clip_own", clipId: "bgm", patch: { loop: "song-1" } });
    expect(code(() => edit(doc, resize("bgm", "end", 3)))).toBe("loop");

    let marked = edit(project(), { type: "import_asset", asset: newMediaAsset({ id: "logo", name: "logo.png", kind: "image", duration: 5, width: 100, height: 100 }) as never });
    marked = edit(marked, { type: "add_track", track: { id: "video-over", name: "疊加", kind: "video", locked: false, muted: false, clips: [] } });
    marked = edit(marked, { type: "add_clip", clip: newTimelineClip({ id: "mark", assetId: "logo", trackId: "video-over", timelineStart: 0, sourceStart: 0, duration: 5, volume: 1 }) as never });
    marked = edit(marked, { type: "set_clip_own", clipId: "mark", patch: { whole: true } });
    expect(find(marked, "mark")).toMatchObject({ duration: 13, whole: true });
    expect(find(edit(marked, resize("mark", "end", 4)), "mark")).toMatchObject({ start: 0, duration: 4, whole: false });
  });
});

describe("擋下來的", () => {
  it("鎖定的軌道、找不到的片段、短於一格、不是數字、新版的時間元素", () => {
    const doc = project();
    const locked = { ...doc, tracks: asObjects(doc.tracks).map((track) => ({ ...track, locked: true })) } as JsonObject;
    expect(code(() => edit(locked, resize("b", "end", 3)))).toBe("locked-track");
    expect(code(() => resizeRange(locked, "b", "end"))).toBe("locked-track");
    expect(code(() => edit(doc, resize("nope", "end", 3)))).toBe("NOT_FOUND");
    expect(code(() => edit(doc, resize("b", "end", 0)))).toBe("OUT_OF_RANGE");
    expect(code(() => edit(doc, resize("b", "end", Number.NaN)))).toBe("OUT_OF_RANGE");
    expect(code(() => edit({ ...doc, secondCaptions: [{ start: 1 }] }, resize("b", "end", 3)))).toBe("UNKNOWN_TIMED_CONTENT");
  });

  it("沒有真的改到長度：整份專案原封不動", () => {
    const doc = project();
    expect(applyEdit(doc, resize("b", "end", 7 + 0.4 / 30)).doc).toEqual(doc);
  });

  it("轉場留著，比片段長時縮成片段的長度", () => {
    const transition = { presetId: "luma_fade", duration: 1 };
    const doc = edit(project(), { type: "batch", label: "轉場", commands: [
      { type: "set_clip_creative", clipId: "b", patch: { transitionOut: transition } },
      { type: "set_clip_creative", clipId: "c", patch: { transitionIn: transition } },
    ] });
    expect(find(edit(doc, resize("b", "end", 3)), "b").transitionOut).toEqual(transition);
    expect(find(edit(doc, resize("c", "end", 0.5)), "c").transitionIn).toEqual({ ...transition, duration: 0.5 });
  });
});

import { describe, expect, it } from "vitest";
import type { EditCommand } from "@cut/editor-core";
import { BACKGROUND_MUSIC_ROLE, NARRATION_ROLE, newMediaAsset, newTimelineClip, SOUND_EFFECT_ROLE, type JsonObject, type ProjectView } from "@cut/project-adapter";
import type { PickedMedia } from "./addMedia";
import type { SongBeats } from "./beats";
import { makeShort, openingSong, ShortError, talksALot, type ShortOptions, type ShortStyle } from "./autoShort";
import { filterOf } from "./color";
import { EDIT_STYLES, partsOfStyle, titleLookOf, type EditStyle } from "./editStyles";
import { CANVAS_FORMATS } from "./placement";
import { PUNCH_SCALE } from "./punch";
import { stitch, type SkimPlan } from "./skim";
import { songById } from "./songs";
import { edit, fakeSong, footage, GOOD, movie, shortToolsFor, soundCommands, titleCommand, viewOf } from "./testing";

const TALL = { width: 1080, height: 1920 };

const OPTIONS: ShortOptions = { seconds: 15, by: "auto", style: null, format: null, placing: "fill", music: null, byTime: false, title: "", takes: [] };
const run = (doc: JsonObject, options: Partial<ShortOptions> = {}, tools = shortToolsFor()) => makeShort(doc, { ...OPTIONS, ...options }, tools);

const styleOf = (id: string): ShortStyle => {
  const style = EDIT_STYLES.find((one) => one.id === id) as EditStyle;
  return { ...style, parts: (size) => partsOfStyle(style, size), title: titleLookOf(style) };
};
const mainOf = (view: ProjectView) => [...view.tracks[0]!.clips].sort((a, b) => a.start - b.start);
const endOf = (view: ProjectView) => Math.max(...mainOf(view).map(({ end }) => end));
/** 剪完用了素材的哪裡：[素材, 第幾秒, 到第幾秒]。 */
const used = (doc: JsonObject) => mainOf(viewOf(doc)).map(({ assetId, sourceStart, sourceDuration }) => [assetId, sourceStart, sourceStart + sourceDuration] as const);

const song = (name = "song.m4a", duration = 30): PickedMedia => ({ name, info: { kind: "audio", duration, width: null, height: null, videoCodec: null, audioCodec: "aac" } as PickedMedia["info"] });
/** 每 0.5 秒一拍（120 BPM）。 */
const BEATS: SongBeats = { beats: Array.from({ length: 200 }, (_, index) => index / 2), downbeat: 0, bpm: 120, strength: 0.6, steady: true };
/** 字幕：[第幾秒, 到第幾秒, 講了什麼]。 */
const say = (...lines: ReadonlyArray<readonly [number, number, string]>) => lines.map(([start, end, text], index): EditCommand => ({ type: "add_caption", caption: { id: `line-${index + 1}`, start, duration: end - start, text } }));

describe("一鍵短影音：照畫面", () => {
  it("剪成剛好想要的長度，每一段影片都有機會；拍壞的不用", async () => {
    const doc = movie([20, 20, 20]);
    const result = await run(doc, {}, shortToolsFor({ "asset-2": footage(20, undefined, (time) => time > 5 && time < 15) }));
    expect(result).toMatchObject({ by: "scene", seconds: 15, clips: 6, avoided: 1, beat: null });
    expect(endOf(viewOf(result.doc))).toBeCloseTo(15, 6);
    expect(new Set(used(result.doc).map(([assetId]) => assetId))).toEqual(new Set(["asset-1", "asset-2", "asset-3"]));
    for (const [assetId, from, to] of used(result.doc)) if (assetId === "asset-2") expect(to <= 5.1 || from >= 14.9).toBe(true);
    // 沒選風格：樣子完全不動。
    expect(mainOf(viewOf(result.doc)).every((clip) => !clip.transitionIn && !clip.transitionOut && clip.transform.scale === 1 && clip.volume === 1)).toBe(true);
  });

  it("換一版：挑的畫面大多和前一版不同，長度還是剛好", async () => {
    const doc = movie([40, 40]);
    const first = await run(doc);
    const second = await run(doc, { takes: [first.doc] });
    const third = await run(doc, { takes: [first.doc, second.doc] });
    expect([first, second, third].map(({ seconds }) => seconds)).toEqual([15, 15, 15]);
    const shared = (a: JsonObject, b: JsonObject) => used(a).reduce((sum, [asset, from, to]) => sum + used(b).reduce((most, [other, low, high]) => (other === asset ? most + Math.max(0, Math.min(to, high) - Math.max(from, low)) : most), 0), 0);
    expect(shared(first.doc, second.doc)).toBeLessThan(3);
    expect(shared(second.doc, third.doc)).toBeLessThan(5);
    // 第二版快一點、第三版慢一點。
    expect(second.clips).toBeGreaterThan(first.clips);
    expect(third.clips).toBeLessThan(second.clips);
  });

  it("影片很長沒有全部看完：只從看過的地方挑，說清楚看了多少；沒輪到的片段不會說成解不開", async () => {
    let seen: SkimPlan["blocks"] = [];
    const lengths = [600, 600, 8, 8];
    const { doc, notes, seconds } = await run(movie(lengths), { seconds: 30 }, shortToolsFor({}, {
      watch: async (clips, skim) => {
        // 看了 25 塊就停；兩段短的剛好都沒輪到。
        seen = skim!.blocks.filter(({ clip }) => clip.duration > 10).slice(0, 25);
        const footages = clips.flatMap((clip) => {
          const mine = seen.filter((block) => block.clip.id === clip.id).sort((a, b) => a.from - b.from);
          return mine.length ? [[clip.id, stitch(mine.map(({ from, to }) => ({ from, to, footage: footage(600) })))] as const] : [];
        });
        return { footage: new Map(footages), photos: new Map(), portraits: [], partly: { seconds: 100, total: 1216, missed: new Set(["clip-3", "clip-4"]) } };
      },
    }));
    expect(seconds).toBe(30);
    for (const [assetId, from, to] of used(doc)) {
      expect(seen.some((block) => block.clip.assetId === assetId && block.from <= from + 0.5 && to - 0.5 <= block.to), `${assetId} ${from}～${to}`).toBe(true);
    }
    expect(notes.join()).toContain("只挑了 1 分 40 秒 來看（全部 20 分 16 秒）");
    expect(notes.join()).not.toContain("看不到畫面");
  });

  it("選音樂：從頭放、鋪到新的片尾，換畫面落在拍子上；再剪一次換成別首、或不要音樂", async () => {
    const doc = movie([20, 20, 20]);
    const tools = shortToolsFor({}, { beats: async () => BEATS });
    const long = await run(doc, { music: { assetId: "asset-long", picked: song("long.m4a", 40) } }, tools);
    for (const clip of mainOf(viewOf(long.doc)).slice(1)) expect(clip.start * 2).toBeCloseTo(Math.round(clip.start * 2), 6);
    // 音樂比影片短：從頭再放的那幾次，拍子也算對。
    const music = { assetId: "asset-song", picked: song("a.m4a", 8) };
    const result = await run(doc, { music, style: styleOf("vlog") }, tools);
    const view = viewOf(result.doc);
    expect(result.beat!.joints).toBeGreaterThan(3);
    expect(result.beat!.aligned).toBe(result.beat!.joints);
    const songs = view.tracks.filter(({ kind }) => kind === "audio").flatMap(({ clips }) => clips).filter(({ assetId }) => assetId === "asset-song");
    expect(Math.min(...songs.map(({ start }) => start))).toBe(0);
    // 剩不到一秒就讓音樂自然結束，不會又從前奏開始。
    expect(Math.max(...songs.map(({ end }) => end))).toBeGreaterThan(14.2);
    expect(songs.length).toBeGreaterThan(1);
    // 沒有人講話的畫面小聲一點，讓音樂聽得清楚。
    expect(new Set(mainOf(view).map(({ volume }) => volume))).toEqual(new Set([0.6]));

    // 原本就在放同一首：不重複加；換一首：原本的拿掉。
    const again = await run(result.doc, { music }, tools);
    expect(openingSong(viewOf(again.doc))?.assetId).toBe("asset-song");
    const other = viewOf((await run(result.doc, { music: { ...music, assetId: "asset-other", picked: song("b.m4a", 60) } }, tools)).doc);
    expect(other.tracks.flatMap(({ clips }) => clips).filter((clip) => clip.assetId === "asset-song")).toEqual([]);
    expect(openingSong(other)?.assetId).toBe("asset-other");
    const quiet = viewOf((await run(result.doc, {}, tools)).doc);
    expect(quiet.tracks.filter(({ kind }) => kind === "audio").flatMap(({ clips }) => clips)).toEqual([]);
  });

  it("內建的配樂：現在才下載，從頭放、換畫面對到拍子；已經在放的不再下載，換成別首原本的就拿掉", async () => {
    const asked: string[] = [];
    const tools = shortToolsFor({}, { beats: async () => BEATS, song: async (id) => { asked.push(id); return fakeSong(id); } });
    const playing = (doc: JsonObject) => openingSong(viewOf(doc))?.bundled;
    const first = await run(movie([20, 20]), { music: songById("casual-afternoon")! }, tools);
    expect(playing(first.doc)).toBe("casual-afternoon");
    expect(first.beat!.aligned).toBe(first.beat!.joints);
    const [clip] = viewOf(first.doc).tracks.filter(({ kind }) => kind === "audio").flatMap(({ clips }) => clips);
    // 跳過 16 秒的前奏；沒有人講話，音樂是主角。
    expect(clip).toMatchObject({ start: 0, sourceStart: 16, volume: 0.6, loop: { part: 1 } });
    expect(asked).toEqual(["casual-afternoon"]);
    const again = await run(first.doc, { music: songById("casual-afternoon")! }, tools);
    expect([playing(again.doc), asked.length]).toEqual(["casual-afternoon", 1]);
    const other = await run(first.doc, { music: songById("techno-drive")! }, tools);
    expect(viewOf(other.doc).tracks.filter(({ kind }) => kind === "audio").flatMap(({ clips }) => clips)).toHaveLength(1);
    expect(playing(other.doc)).toBe("techno-drive");
    expect(playing((await run(first.doc, { music: "keep" }, tools)).doc)).toBe("casual-afternoon");
  });

  it("音樂沒有明顯的拍子：照樣剪，老實說沒有對拍子", async () => {
    const music = { assetId: "asset-song", picked: song() };
    for (const beats of [null, { ...BEATS, strength: 0.05 }]) {
      const result = await run(movie([30]), { music }, shortToolsFor({}, { beats: async () => beats }));
      expect(result.beat).toBeNull();
      expect(result.notes.join()).toContain("沒有明顯的拍子");
    }
  });

  it("先放最精彩的：短影音風格把動得最多的那個畫面排到最前面，字幕、音效跟著它走", async () => {
    const doc = edit(
      movie([20, 20]),
      { type: "add_caption", caption: { id: "wow", start: 30.5, duration: 1.2, text: "哇" } },
      ...soundCommands(movie([20, 20]), "ding", 31, 0.5, { role: SOUND_EFFECT_ROLE }),
    );
    const lively = footage(20, (time) => time > 9 && time < 13);
    const { doc: next } = await run(doc, { style: styleOf("viral") }, shortToolsFor({ "asset-2": lively }));
    const [first, ...rest] = mainOf(viewOf(next));
    expect(first!.assetId).toBe("asset-2");
    expect(first!.sourceStart).toBeGreaterThan(8.5);
    expect(first!.sourceStart + first!.sourceDuration).toBeLessThan(13.5);
    // 後面的照原本的順序，精彩的那個不會再出現一次。
    const order = rest.map(({ assetId, sourceStart }) => Number(assetId.slice(-1)) * 100 + sourceStart);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(rest.some(({ assetId, sourceStart, sourceDuration }) => assetId === "asset-2" && sourceStart < first!.sourceStart + 0.1 && first!.sourceStart < sourceStart + sourceDuration - 0.1)).toBe(false);
  });

  it("講到一半的話不會被剪斷：有字幕的地方整句留或整句不留", async () => {
    const lines = say([2, 5.2, "第一句很長很長的話"], [24, 26, "第二句"], [33, 34.5, "第三句"]);
    const view = viewOf((await run(edit(movie([20, 20]), ...lines), { style: styleOf("sport") })).doc);
    const lengths = new Map([["line-1", 3.2], ["line-2", 2], ["line-3", 1.5]]);
    for (const caption of view.captions) expect(caption.end - caption.start, caption.id).toBeCloseTo(lengths.get(caption.id)!, 1);
  });

  it("疊在剪掉的畫面上的東西一起拿掉；整支的浮水印、開頭標題、片尾謝謝觀看留著", async () => {
    const doc = edit(
      movie([20, 20]),
      titleCommand("open", 0, 3), titleCommand("middle", 18, 3), titleCommand("mark", 0, 40, { own: { align: "center", whole: true } }), titleCommand("bye", 37, 3),
      { type: "add_track", track: { id: "pip", name: "疊加", kind: "video", locked: false, muted: false, clips: [] } },
      { type: "add_clip", clip: newTimelineClip({ id: "small", assetId: "asset-1", trackId: "pip", timelineStart: 17, sourceStart: 0, duration: 3, volume: 0 }) as never },
      ...soundCommands(movie([20, 20]), "ding", 18, 0.5, { role: SOUND_EFFECT_ROLE }),
    );
    // 中間那幾秒是黑的：一定會剪掉。
    const seen = { "asset-1": footage(20, undefined, (time) => time > 12), "asset-2": footage(20, undefined, (time) => time < 6) };
    const view = viewOf((await run(doc, {}, shortToolsFor(seen))).doc);
    expect(view.graphics.map(({ id }) => id).sort()).toEqual(["bye", "mark", "open"]);
    expect(view.graphics.find(({ id }) => id === "bye")).toMatchObject({ start: 12, end: 15 });
    expect(view.graphics.find(({ id }) => id === "mark")).toMatchObject({ start: 0, end: 15 });
    expect(view.tracks.slice(1).flatMap(({ clips }) => clips)).toEqual([]);
  });

  it("照拍攝時間：先排好再挑；讀不到時間、鎖住的片段講清楚", async () => {
    const doc = movie([20, 20, 20]);
    const at = (times: Record<string, number | null>) => shortToolsFor({}, { takenAt: async () => new Map(Object.entries(times)) });
    const sorted = await run(doc, { byTime: true }, at({ "asset-1": 300, "asset-2": 100, "asset-3": 200 }));
    expect([...new Set(used(sorted.doc).map(([assetId]) => assetId))]).toEqual(["asset-2", "asset-3", "asset-1"]);
    expect((await run(doc, { byTime: true }, at({ "asset-1": null, "asset-2": 100, "asset-3": 200 }))).notes).toContain("1 個檔案裡沒有拍攝時間，排在最後面。");
    expect((await run(doc, { byTime: true }, at({ "asset-1": null, "asset-2": null, "asset-3": null }))).notes).toContain("沒有一個檔案讀得到拍攝時間，照原本的順序。");
  });

  it("影片不夠長：有多少剪多少，說清楚", async () => {
    const result = await run(movie([4, 3]), { seconds: 30 });
    expect(result.seconds).toBeLessThan(7.01);
    expect(result.seconds).toBeGreaterThan(5);
    expect(result.notes[0]).toMatch(/^能用的內容不夠 30 秒，剪出來 .* 秒。$/);
  });

  it("沒連結、解不開的影片：不用它，說有幾段", async () => {
    const tools = shortToolsFor();
    const result = await run(movie([20, 20]), {}, { ...tools, watch: async (clips) => ({ ...(await tools.watch(clips.slice(0, 1))) }) });
    expect(new Set(used(result.doc).map(([assetId]) => assetId))).toEqual(new Set(["asset-1"]));
    expect(result.notes.join()).toContain("1 段看不到畫面");
  });

  it("加標題：放在開頭；接著現在的樣子再剪一次，不會疊兩張一樣的", async () => {
    const first = await run(movie([30]), { title: " 澎湖三天兩夜 " });
    expect(viewOf(first.doc).graphics).toMatchObject([{ text: "澎湖三天兩夜", start: 0, end: 3 }]);
    expect(viewOf((await run(first.doc, { title: "澎湖三天兩夜" })).doc).graphics).toHaveLength(1);
  });
});

describe("一鍵短影音：照講的話", () => {
  const LINES = say(
    [1, 4, "今天要來介紹澎湖的海鮮"], [6, 9, "我剛剛找停車位找了很久"], [11, 14, "澎湖的海鮮真的很新鮮"], [16, 19, "旁邊有一隻貓在睡覺"],
    [21, 24, "重點是海鮮的價格很便宜"], [26, 29, "昨天看了一部電影"], [31, 34, "吃海鮮的時候記得早點來"],
  );

  it("字幕夠多就照講的話剪：整句留、沒講話的都剪掉，字幕的時間跟著對", async () => {
    const doc = edit(movie([40]), ...LINES);
    expect(talksALot(viewOf(doc))).toBe(true);
    const result = await run(doc);
    const view = viewOf(result.doc);
    expect(result.by).toBe("talk");
    expect(result.seconds).toBeLessThanOrEqual(15);
    expect(view.captions.map(({ text }) => text)).toEqual(["今天要來介紹澎湖的海鮮", "澎湖的海鮮真的很新鮮", "重點是海鮮的價格很便宜", "吃海鮮的時候記得早點來"]);
    for (const caption of view.captions) {
      const clip = mainOf(view).find(({ start, end }) => start <= caption.start && caption.start < end)!;
      const original = LINES.flatMap((line) => (line.type === "add_caption" ? [line.caption] : [])).find(({ text }) => text === caption.text)!;
      expect(clip.sourceStart + caption.start - clip.start).toBeCloseTo(original.start, 1);
    }
  });

  it("旁白配照片：照旁白講的話剪，旁白跟著剪短、還對得上畫面", async () => {
    const base = movie([-20, -20]);
    const doc = edit(base, ...LINES, ...soundCommands(base, "voice", 0, 36, { role: NARRATION_ROLE }));
    const view = viewOf((await run(doc)).doc);
    const voice = view.tracks.filter(({ kind }) => kind === "audio").flatMap(({ clips }) => clips).filter(({ assetId }) => assetId === "asset-voice");
    expect(voice.length).toBeGreaterThan(1);
    for (const caption of view.captions) {
      const part = voice.find(({ start, end }) => start <= caption.start + 0.05 && caption.end <= end + 0.05);
      expect(part, caption.text).toBeDefined();
    }
  });

  it("請 AI 挑：它說要剪的句子不留", async () => {
    const asked: number[] = [];
    const tools = shortToolsFor({}, { ask: async (lines, seconds) => (asked.push(lines.length, seconds), { removed: new Set(["line-1", "line-3"]), notes: ["第 2 段沒有建議。"] }) });
    const result = await run(edit(movie([40]), ...LINES), { by: "ai" }, tools);
    const view = viewOf(result.doc);
    expect(asked).toEqual([7, 15]);
    expect(result.notes).toContain("第 2 段沒有建議。");
    expect(view.captions.map(({ id }) => id)).not.toContain("line-1");
    expect(view.captions.map(({ id }) => id)).not.toContain("line-3");
  });

  it("沒有字幕：照講的話剪不了；有旁白又沒字幕：照畫面剪會剪斷，都要說怎麼做", async () => {
    await expect(run(movie([30]), { by: "talk" })).rejects.toThrow("先到「字幕」用自動字幕");
    const base = movie([30]);
    await expect(run(edit(base, ...soundCommands(base, "voice", 0, 20, { role: NARRATION_ROLE })))).rejects.toThrow("旁白");
    await expect(run(edit(movie([40]), ...say([0, 20, "一句超級長的話"], [20, 38, "另一句也超級長"])), { by: "talk" })).rejects.toThrow("最短的一句話也超過 15 秒");
  });
});

describe("一鍵短影音：樣子", () => {
  it("套風格：濾鏡、字幕樣式、隔幾個接點一個轉場、剪開的地方一大一小", async () => {
    const result = await run(movie([30, 30]), { seconds: 30, style: styleOf("vlog") });
    const view = viewOf(result.doc);
    const clips = mainOf(view);
    expect(clips.every((clip) => filterOf(clip.color) === "bright")).toBe(true);
    expect(clips.map(({ transitionOut }, index) => (transitionOut ? index + 1 : 0)).filter(Boolean)).toEqual([4, 8]);
    expect(view.captionStyle!.fontSize).toBe(65);
    expect(new Set(clips.map(({ transform }) => transform.scale))).toEqual(new Set([1, PUNCH_SCALE]));
  });

  it("網紅、廣告這種風格：字幕的重點字自動放大，並說在哪裡改；安靜的風格、自己點過重點字的不動", async () => {
    const doc = edit(movie([30]), ...say([1, 6, "一球只要三十五塊"], [6, 12, "真的超級好吃"], [12, 18, "先吃再說"]));
    const marksIn = (result: JsonObject) => viewOf(result).captions.map(({ marks }) => marks);
    const viral = await run(doc, { style: styleOf("viral"), by: "scene", seconds: 30 });
    expect(marksIn(viral.doc)).toEqual([["三十五塊"], ["超級好吃"], []]);
    expect(viral.notes).toContain("2 句字幕的重點字放大、變色了：要改、要拿掉，到「字幕」的「樣式」。");
    for (const [style, from] of [[styleOf("cinema"), doc], [styleOf("viral"), edit(doc, { type: "set_caption_own", captionId: "line-3", patch: { marks: ["先吃"] } })]] as const) {
      const result = await run(from, { style, by: "scene", seconds: 30 });
      expect(marksIn(result.doc)).toEqual(marksIn(from));
      expect(result.notes.join()).not.toContain("重點字");
    }
    // 沒有字幕樣式的專案，字幕不會畫出來：挑了也看不到，不能說改了幾句。
    const bare = await run({ ...doc, captionStyle: null }, { style: styleOf("viral"), by: "scene", seconds: 30 });
    expect([marksIn(bare.doc), bare.notes.join().includes("重點字")]).toEqual([[[], [], []], false]);
  });

  it("照片慢慢推近、拉遠；影片不動", async () => {
    const photos = async (doc: JsonObject) => {
      const tools = shortToolsFor();
      return run(doc, { style: styleOf("family") }, { ...tools, watch: async (clips) => ({ ...(await tools.watch(clips.filter(({ assetId }) => assetId === "asset-1"))), photos: new Map(clips.filter(({ assetId }) => assetId !== "asset-1").map(({ id }) => [id, GOOD])) }) });
    };
    const view = viewOf((await photos(movie([10, -5, -5]))).doc);
    for (const clip of mainOf(view)) expect(clip.motion === null, clip.assetId).toBe(clip.assetId === "asset-1");
  });

  it("換成直式：橫的影片填滿；對著人的話鏡頭會跟著", async () => {
    const doc = movie([20, 20], { width: 1920, height: 1080 });
    const format = CANVAS_FORMATS.find(({ id }) => id === "9:16")!;
    const filled = viewOf((await run(doc, { format })).doc);
    expect(filled).toMatchObject(TALL);
    expect(mainOf(filled).every(({ transform }) => transform.scale > 3)).toBe(true);
    const sightings = [0, 5, 10, 15, 20].map((time) => ({ time, found: [{ kind: "person" as const, score: 0.9, left: 0.7, right: 0.9, top: 0.2, bottom: 0.9 }] }));
    const followed = viewOf((await run(doc, { format, placing: "follow" }, shortToolsFor({}, { people: async (clips) => new Map(clips.map(({ id }) => [id, sightings])) }))).doc);
    expect(mainOf(followed).every(({ follow }) => follow !== null)).toBe(true);
    const blurred = viewOf((await run(doc, { format, placing: "blur" })).doc);
    expect(blurred.backdrop).toBe("blur");
    // 已經是這種比例：不用換。
    expect(viewOf((await run(movie([30]), { format, placing: "blur" })).doc).backdrop).toBeNull();
  });

  it("十種風格 × 每種長度 × 有沒有字幕：都剪得出來，而且長度對", async () => {
    const plain = movie([30, 45, -5, 60, 25, -5, 50]);
    const talky = edit(plain, ...say([3, 6, "第一句"], [20, 23, "第二句話"], [50, 54, "第三句話比較長"], [100, 103, "第四句"], [150, 152, "第五句"]));
    const tools = shortToolsFor({ "asset-4": footage(60, (time) => time > 20 && time < 30) }, { beats: async () => BEATS });
    const music = { assetId: "asset-song", picked: song("a.m4a", 40) };
    for (const style of EDIT_STYLES) {
      for (const seconds of [15, 30, 60, 90, 180]) {
        for (const [doc, name] of [[plain, "沒字幕"], [talky, "有字幕"]] as const) {
          const result = await run(doc, { seconds, style: styleOf(style.id), music, title: "標題" }, tools);
          // 一共 220 秒要剪成 180 秒：幾乎每一刻都要用到，差一點點湊不滿。
          expect(Math.abs(result.seconds - seconds), `${style.label} ${seconds} ${name} ${result.notes.join()}`).toBeLessThan(seconds === 180 ? 3 : 0.05);
          const clips = mainOf(viewOf(result.doc));
          clips.slice(1).forEach((clip, index) => expect(clip.start).toBeCloseTo(clips[index]!.end, 6));
        }
      }
    }
  });
});

describe("一鍵短影音：變了聲的", () => {
  it("剪完還是變了聲的（變聲常常是不想讓人認出來，不能剪一剪就變回原本的聲音）", async () => {
    const base = movie([20, 20]);
    const changed: EditCommand[] = ["clip-1", "clip-2"].map((clipId) => ({ type: "set_clip_own", clipId, patch: { voice: "robot" } }));
    const style = styleOf("viral");
    for (const doc of [(await run(edit(base, ...changed), { style })).doc, (await run(edit(base, ...changed, ...say([1, 4, "第一句話"], [6, 9, "第二句話"], [21, 24, "第三句話"])), { by: "talk", style })).doc]) {
      expect(new Set(mainOf(viewOf(doc)).map(({ voice }) => voice))).toEqual(new Set(["robot"]));
    }
  });
});

describe("一鍵短影音：做不了的時候", () => {
  const lock = (doc: JsonObject, ids: readonly string[]) => ({ ...doc, tracks: (doc.tracks as JsonObject[]).map((track) => ({ ...track, clips: (track.clips as JsonObject[]).map((clip) => (ids.includes(clip.id as string) ? { ...clip, keyframes: [{ time: 0, property: "scale", value: 1 }, { time: 1, property: "scale", value: 2 }] } : clip)) })) }) as JsonObject;

  it("沒有影片、全部都不能剪：說該怎麼辦", async () => {
    await expect(run(movie([]))).rejects.toThrow(ShortError);
    await expect(run(lock(movie([20, 20]), ["clip-1", "clip-2"]))).rejects.toThrow("在電腦上用 Editkin 解鎖");
  });

  it("有幾段不能剪：整段留著，其他的補滿剩下的時間", async () => {
    const result = await run(lock(movie([20, 6, 20]), ["clip-2"]));
    expect(result.seconds).toBeCloseTo(15, 6);
    expect(used(result.doc)).toContainEqual(["asset-2", 0, 6]);
    expect(result.notes.join()).toContain("1 段在電腦上鎖住了");
  });

  it("全部都拍壞了：不交出空的影片", async () => {
    const dark = footage(20, undefined, () => true);
    await expect(run(movie([20]), {}, shortToolsFor({ "asset-1": dark }))).rejects.toThrow("沒有找到可以用的畫面");
  });
});

describe("做不到、但不影響剪的事", () => {
  const fails = async (): Promise<never> => { throw new Error("連不上網路"); };

  it("對拍子、找人、AI 挑句子失敗：照樣剪好，說明少了什麼", async () => {
    const music = { assetId: "asset-song", picked: song() };
    const quiet = await run(movie([30]), { music }, shortToolsFor({}, { beats: fails }));
    expect(quiet).toMatchObject({ seconds: 15, beat: null, notes: ["換畫面沒有對拍子：連不上網路。"] });
    const format = CANVAS_FORMATS.find(({ id }) => id === "9:16")!;
    const middle = await run(movie([30], { width: 1920, height: 1080 }), { format, placing: "follow" }, shortToolsFor({}, { people: fails }));
    expect(middle.notes).toEqual(["連不上網路。畫面先對著中間。"]);
    expect(viewOf(middle.doc)).toMatchObject(TALL);
    const alone = await run(edit(movie([40]), ...say([1, 4, "第一句話"], [6, 9, "第二句話"])), { by: "ai" }, shortToolsFor({}, { ask: fails }));
    expect(alone.notes[0]).toBe("能用的內容不夠 15 秒，剪出來 6.9 秒。");
    expect(alone.notes).toContain("AI 沒有挑成，這一版是手機自己挑的：連不上網路。");
  });

  it("內建的配樂下載不了：不交出沒有音樂的影片，說怎麼辦；下載到一半取消就停", async () => {
    const music = songById("techno-drive")!;
    const failed = run(movie([30]), { music }, shortToolsFor({}, { song: fails }));
    await expect(failed).rejects.toThrow(ShortError);
    await expect(failed).rejects.toThrow("連不上網路。不想等的話，把「配樂」改成「不要音樂」。");
    const task = new AbortController();
    const cancelled = run(movie([30]), { music }, shortToolsFor({}, { signal: task.signal, song: async () => { task.abort(); return Promise.reject(task.signal.reason as Error); } }));
    // 原封不動丟出去：包成「連不上網路…」的話，按了取消還會跳出錯誤訊息。
    await expect(cancelled).rejects.toBe(task.signal.reason);
  });

  it("按了取消就停，不會當成失敗繼續剪", async () => {
    const task = new AbortController();
    const music = { assetId: "asset-song", picked: song() };
    const cancelled = run(movie([30]), { music }, shortToolsFor({}, { signal: task.signal, beats: async () => { task.abort(); task.signal.throwIfAborted(); return null; } }));
    await expect(cancelled).rejects.toThrow(/abort/i);
  });
});

describe("素材", () => {
  it("配樂的素材已經在專案裡：只放片段，不重複加素材", async () => {
    const base = movie([30]);
    const doc = { ...base, assets: [...(base.assets as JsonObject[]), newMediaAsset({ id: "asset-song", name: "a.m4a", kind: "audio", duration: 40, role: BACKGROUND_MUSIC_ROLE })] } as JsonObject;
    const { doc: next } = await run(doc, { music: { assetId: "asset-song", picked: song("a.m4a", 40) } }, shortToolsFor({}, { beats: async () => BEATS }));
    expect((next.assets as JsonObject[]).filter(({ id }) => id === "asset-song")).toHaveLength(1);
    expect(openingSong(viewOf(next))?.assetId).toBe("asset-song");
  });
});

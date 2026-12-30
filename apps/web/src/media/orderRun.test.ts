import { describe, expect, it } from "vitest";
import type { Order } from "@cut/director-protocol";
import { BACKGROUND_MUSIC_ROLE, DEFAULT_EMPHASIS, NARRATION_ROLE, SOUND_EFFECT_ROLE, type JsonObject, type ProjectView } from "@cut/project-adapter";
import type { EditCommand } from "@cut/editor-core";
import { makeShort } from "./autoShort";
import { musicOf } from "./beatCuts";
import { filterOf } from "./color";
import { EDIT_STYLES } from "./editStyles";
import type { FaceTrace } from "./faceTrace";
import type { Sighting } from "./follow";
import { markedCaptions } from "./keyWordEdit";
import { mosaicItems, unseenPictures, type FaceJob } from "./mosaicEdit";
import { orderProblem, runOrders, type OrderOptions, type OrderTools } from "./orderRun";
import { orderText } from "./orders";
import { mainEnd } from "./plan";
import { loadShortPrefs, shortStyleOf } from "./shortPrefs";
import { edit, fakeFace, footage, linkedAssets, movie, shortToolsFor, soundCommands, titleCommand, viewOf, type Seen } from "./testing";

const WIDE = { width: 1920, height: 1080 };

function toolsFor(doc: JsonObject, seen: Seen = {}, more: Partial<OrderTools> = {}): OrderTools {
  return {
    ...shortToolsFor(seen), media: linkedAssets(doc), brighten: async () => ({ commands: [], dark: 0, unlinked: 0 }), faces: async (jobs) => lookedAt(jobs, () => []), ...more,
  };
}

/** 看過這幾段了，每個素材裡有 facesIn 說的臉。 */
const lookedAt = (jobs: readonly FaceJob[], facesIn: (assetId: string) => FaceTrace[]) => ({ found: jobs.map(({ asset, spans }) => ({ assetId: asset.id, seen: spans, faces: facesIn(asset.id) })), unlinked: [], unreadable: [] });

const OPTIONS: OrderOptions = { history: null, prefs: loadShortPrefs(null), styleOf: (id) => shortStyleOf(id, []) };
const run = (doc: JsonObject, orders: readonly Order[], more: { options?: Partial<OrderOptions>; tools?: OrderTools } = {}) =>
  runOrders(doc, orders, { ...OPTIONS, ...more.options }, more.tools ?? toolsFor(doc));

/** 有一個人站在畫面右邊。 */
const SOMEONE: Sighting[] = [0, 1, 2, 3].map((time) => ({ time, found: [{ kind: "person", score: 0.9, left: 0.7, right: 0.9, top: 0.2, bottom: 0.9 }] }));

const mainOf = (view: ProjectView) => [...view.tracks[0]!.clips].sort((a, b) => a.start - b.start);
/** 主畫面每一段：[素材, 從素材第幾秒, 多長]。 */
const film = (doc: JsonObject) => mainOf(viewOf(doc)).map(({ assetId, sourceStart, duration }) => [assetId, Number(sourceStart.toFixed(3)), Number(duration.toFixed(3))]);
const say = (...lines: ReadonlyArray<readonly [number, number, string]>) => lines.map(([start, end, text], index): EditCommand => ({ type: "add_caption", caption: { id: `line-${index + 1}`, start, duration: end - start, text } }));
/** 只說這一件，做不成：專案不動，說明裡有 why。 */
async function refused(doc: JsonObject, order: Order, why: string, tools = toolsFor(doc)): Promise<void> {
  const outcome = await run(doc, [order], { tools });
  expect(outcome).toMatchObject({ short: null, done: [], notes: [expect.stringContaining(why)] });
  expect(outcome.doc).toBe(doc);
}

/** 開頭 20 秒的音樂、一句字幕。 */
const dressed = (doc: JsonObject) => edit(doc, ...soundCommands(doc, "song", 0, 20, { role: BACKGROUND_MUSIC_ROLE, volume: 0.4 }), ...say([1, 3, "今天去澎湖"]));

describe("照著說的做", () => {
  it("一次好幾件：剪短、比例、風格、標題、片尾都在，原本的專案不動", async () => {
    const doc = movie([20, 20, 20], WIDE);
    const text = JSON.stringify(doc);
    const { doc: result, short, done, notes } = await run(doc, [
      { do: "ending", text: "謝謝觀看" }, { do: "title", text: "澎湖三天兩夜" }, { do: "style", style: "viral" }, { do: "format", format: "9:16" }, { do: "shorten", seconds: 30 },
    ]);
    expect(JSON.stringify(doc)).toBe(text);
    const view = viewOf(result);
    expect([view.width, view.height]).toEqual([1080, 1920]);
    expect(mainEnd(view)).toBeCloseTo(30, 6);
    expect(short).toMatchObject({ result: { seconds: 30 }, prefs: { seconds: 30, style: "viral" } });
    expect(mainOf(view).every((clip) => filterOf(clip.color) === EDIT_STYLES.find(({ id }) => id === "viral")!.filter)).toBe(true);
    const [title, ending] = [...view.graphics].sort((a, b) => a.start - b.start);
    expect([title!.text, title!.start, ending!.text]).toEqual(["澎湖三天兩夜", 0, "謝謝觀看"]);
    expect(ending!.end).toBeCloseTo(30, 6);
    expect(done).toEqual([expect.stringMatching(/^剪成 30\.0 秒、/), "套用「網紅短影音」風格", expect.stringMatching(/^畫面改成 9:16/), "開頭加標題「澎湖三天兩夜」", "最後加上「謝謝觀看」"]);
    expect(notes).toEqual([]);
    // 記「第幾段」用的欄位不會留在專案裡。
    expect(JSON.stringify(result)).not.toContain('"number"');
  });

  it("說的第幾段，是使用者現在看到的那一段：前面剪掉、搬走都不會認錯", async () => {
    const { doc, done } = await run(movie([4, 5, 6, 7]), [
      { do: "filter", filter: "mono", clip: 3 }, { do: "speed", rate: 2, clip: 4 }, { do: "sound", change: "mute", clip: 1 },
      { do: "move_clip", clip: 4, to: 1 }, { do: "delete_clip", clip: 2 }, { do: "cut", from: 0, to: 1 },
    ]);
    expect(done).toHaveLength(6);
    const clips = mainOf(viewOf(doc));
    expect(film(doc)).toEqual([["asset-4", 0, 3.5], ["asset-1", 1, 3], ["asset-3", 0, 6]]);
    expect(clips.map(({ color }) => filterOf(color))).toEqual(["", "", "mono"]);
    expect(clips.map(({ volume }) => volume)).toEqual([1, 0, 1]);
  });

  it("剪開的好幾小段還是同一段：一起搬、一起改；對調", async () => {
    const { doc } = await run(movie([6, 5, 4]), [{ do: "cut", from: 2, to: 4 }, { do: "move_clip", clip: 1, to: 3 }, { do: "filter", filter: "warm", clip: 1 }]);
    expect(film(doc)).toEqual([["asset-2", 0, 5], ["asset-3", 0, 4], ["asset-1", 0, 2], ["asset-1", 4, 2]]);
    expect(mainOf(viewOf(doc)).map(({ color }) => filterOf(color))).toEqual(["", "", "warm", "warm"]);
    const swapped = await run(movie([4, 5, 6, 7]), [{ do: "move_clip", clip: 2, to: 4 }, { do: "move_clip", clip: 4, to: 2 }]);
    expect(film(swapped.doc).map(([asset]) => asset)).toEqual(["asset-1", "asset-4", "asset-3", "asset-2"]);
    // 剪短之後也還認得：沒有被挑到的就說清楚。
    const short = await run(movie([20, 20]), [{ do: "shorten", seconds: 10 }, { do: "filter", filter: "mono", clip: 2 }]);
    for (const clip of mainOf(viewOf(short.doc))) expect(filterOf(clip.color)).toBe(clip.assetId === "asset-2" ? "mono" : "");
  });

  it("剪掉一段時間：跨過好幾段、旁白一起剪、疊在上面的跟著拿掉；開頭標題和片尾留著", async () => {
    let doc = movie([4, 4, 4]);
    doc = edit(doc, ...soundCommands(doc, "voice", 1, 8, { track: "voices", role: NARRATION_ROLE }), ...soundCommands(doc, "ding", 5, 0.5, { track: "effects", role: SOUND_EFFECT_ROLE }));
    doc = edit(doc, titleCommand("head", 0, 2), titleCommand("tag", 4.5, 1), titleCommand("tail", 10, 2));
    const { doc: result, notes } = await run(doc, [{ do: "cut", from: 3, to: 7 }]);
    const view = viewOf(result);
    expect(film(result)).toEqual([["asset-1", 0, 3], ["asset-2", 3, 1], ["asset-3", 0, 4]]);
    expect(view.graphics.map(({ id, start }) => [id, start])).toEqual([["head", 0], ["tail", 6]]);
    expect(notes).toEqual(["疊在剪掉的畫面上的字卡、貼圖、音效也一起拿掉了（2 個）。"]);
    // 旁白第 3～7 秒那一段跟著不見：剩 1～3、7～9 秒講的。
    const voice = view.tracks.flatMap(({ clips }) => clips).filter(({ assetId }) => assetId === "asset-voice").sort((a, b) => a.start - b.start);
    expect(voice.map(({ start, sourceStart, duration }) => [start, sourceStart, duration].map((value) => Number(value.toFixed(3))))).toEqual([[1, 0, 2], [3, 6, 2]]);
  });

  it("一件做不成，其他照做，說清楚哪一件、為什麼；全部做不成就不動專案", async () => {
    const doc = movie([4, -3]);
    const { doc: result, done, notes } = await run(doc, [{ do: "remove_silence" }, { do: "caption_size", change: "bigger" }, { do: "speed", rate: 2, clip: 2 }, { do: "filter", filter: "cool" }]);
    expect(done).toEqual(["整支用「冷色」濾鏡"]);
    expect(mainOf(viewOf(result)).every(({ color }) => filterOf(color) === "cool")).toBe(true);
    expect(notes).toEqual([
      expect.stringMatching(/^沒有做「第 2 段改成 2 倍」：照片、定格沒有速度/), expect.stringMatching(/^沒有做「剪掉沒講話的空白」：聽不到聲音/), expect.stringMatching(/^沒有做「字幕放大」：還沒有字幕/),
    ]);
    const nothing = await run(doc, [{ do: "music", change: "remove" }, { do: "delete_clip", clip: 9 }]);
    expect(nothing.doc).toBe(doc);
    expect([nothing.done, nothing.notes.length]).toEqual([[], 2]);
    await refused(movie([4]), { do: "delete_clip", clip: 1 }, "這樣整支影片都剪掉了");
    // 瀏覽器自己的錯誤也要說得出來，不是只有英文。
    const broken = toolsFor(doc, {}, { listen: async () => Promise.reject(new TypeError("decoder is closed")) });
    await refused(doc, { do: "remove_silence" }, "沒有做「剪掉沒講話的空白」：出了錯（decoder is closed）。", broken);
  });

  it("按了取消就停，不會當成「這一件做不成」", async () => {
    const doc = movie([4, 5]);
    const task = new AbortController();
    const tools = toolsFor(doc, {}, {
      signal: task.signal,
      watch: async () => {
        task.abort();
        throw new DOMException("已取消", "AbortError");
      },
    });
    await expect(run(doc, [{ do: "remove_bad" }, { do: "filter", filter: "warm" }], { tools })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("剪掉拍壞的：正在講話的、拍重複的不動，但要說", async () => {
    const doc = edit(movie([10, 10]), ...say([12, 14, "這裡很暗但是有在講話"]));
    const tools = toolsFor(doc, { "asset-1": footage(10, undefined, (time) => time >= 3 && time < 6), "asset-2": footage(10, undefined, (time) => time >= 1 && time < 5) });
    const { doc: result, done, notes } = await run(doc, [{ do: "remove_bad" }], { tools });
    expect(done).toEqual(["剪掉 1 處拍壞的畫面，共 3.0 秒"]);
    expect(mainEnd(viewOf(result))).toBeCloseTo(17, 1);
    expect(notes).toEqual(["有 1 處拍壞，但那時候正在講話，沒有剪。"]);
    await refused(movie([4]), { do: "remove_bad" }, "沒有找到太暗、晃得厲害、模糊的畫面");
  });

  it("只說晃的就只剪晃的；太暗的要調亮就留著；說的那一種沒有就說沒有", async () => {
    const doc = movie([10, 10]);
    // 第一支 1～3 秒太暗；第二支（影片的 10 秒以後）4～7 秒晃得很厲害。
    const tools = toolsFor(doc, { "asset-1": footage(10, undefined, (time) => time >= 1 && time < 3), "asset-2": footage(10, undefined, undefined, (time) => (time >= 4 && time < 7 ? Math.sin(time * 40) / 5 : 0)) }, {
      brighten: async (_view, clips) => ({ commands: clips.map(({ id }) => ({ type: "set_clip_color", clipId: id, patch: { whiteBalanceRed: 0.1 } })), dark: 0, unlinked: 0 }),
    });
    const lengths = async (...orders: Order[]) => {
      const { doc: result, notes } = await run(doc, orders, { tools });
      expect(notes).toEqual([]);
      return ["asset-1", "asset-2"].map((asset) => Math.round(mainOf(viewOf(result)).filter(({ assetId }) => assetId === asset).reduce((sum, { duration }) => sum + duration, 0)));
    };
    const dark: Order = { do: "remove_bad", kinds: ["dark"] };
    const shaky: Order = { do: "remove_bad", kinds: ["shaky"] };
    expect(await lengths(dark)).toEqual([8, 10]);
    expect(await lengths(shaky)).toEqual([10, 7]);
    expect(await lengths(dark, shaky)).toEqual([8, 7]);
    expect(await lengths({ do: "remove_bad" })).toEqual([8, 7]);
    expect(await lengths({ do: "remove_bad" }, { do: "brighten" })).toEqual([10, 7]);
    await refused(doc, { do: "remove_bad", kinds: ["blurry"] }, "沒有找到模糊的畫面", tools);
  });

  it("剪的幾段加起來是整支：不剪，說清楚", async () => {
    const doc = movie([4, 4, 4]);
    const { doc: result, done, notes } = await run(doc, [{ do: "cut", from: 0, to: 8 }, { do: "cut", from: 0, to: 3 }, { do: "cut", from: 7, to: 12 }]);
    expect(result).toBe(doc);
    expect([done, notes]).toEqual([[], ["沒有做「剪掉 0:00 到 0:08、剪掉 0:00 到 0:03、剪掉 0:07 到 0:12」：這樣整支影片都剪掉了。"]]);
    // 疊在一起的照剪，只算一次。
    expect(film((await run(doc, [{ do: "cut", from: 0, to: 5 }, { do: "cut", from: 3, to: 6 }])).doc)).toEqual([["asset-2", 2, 2], ["asset-3", 0, 4]]);
  });

  it("剪掉空白：量到的聲音說哪裡沒人講話", async () => {
    const doc = movie([10]);
    const peaks = Float32Array.from({ length: 301 }, (_, frame) => (frame < 90 || frame >= 210 ? 0.5 : 0));
    const { doc: result, done } = await run(doc, [{ do: "remove_silence" }], { tools: toolsFor(doc, {}, { listen: async () => ({ fps: 30, peaks, unmeasured: new Map() }) }) });
    expect(done[0]).toMatch(/^剪掉 1 段空白，共 3\.\d 秒$/);
    expect(mainEnd(viewOf(result))).toBeCloseTo(6.4, 1);
  });

  it("照拍攝時間排、防手震、自動調亮度", async () => {
    const doc = movie([4, 5, 6]);
    const tools = toolsFor(doc, { "asset-1": footage(4, undefined, undefined, (time) => Math.sin(time * 40) / 50) }, {
      takenAt: async () => new Map([["asset-1", 300], ["asset-2", null], ["asset-3", 100]]),
      brighten: async (_view, clips) => ({ commands: clips.map(({ id }) => ({ type: "set_clip_color", clipId: id, patch: { whiteBalanceRed: 0.1 } })), dark: 1, unlinked: 0 }),
    });
    const { doc: result, done, notes } = await run(doc, [{ do: "brighten" }, { do: "steady" }, { do: "sort_by_time" }], { tools });
    expect(film(result).map(([asset]) => asset)).toEqual(["asset-3", "asset-1", "asset-2"]);
    expect(mainOf(viewOf(result)).map(({ steady, color }) => [Boolean(steady), color?.whiteBalanceRed])).toEqual([[false, 0.1], [true, 0.1], [false, 0.1]]);
    expect(done).toEqual(["照拍攝時間排順序", "自動調亮度、顏色", "1 段加上防手震（畫面四周裁掉一點點）"]);
    expect(notes).toEqual([expect.stringContaining("沒有拍攝時間"), expect.stringContaining("1 段幾乎全黑"), expect.stringContaining("2 段本來就很穩")]);
  });

  it("畫面對著人：和直式一起說，或已經是直式才說；比例一樣就說不用", async () => {
    const doc = movie([4, 5], WIDE);
    const people: OrderTools["people"] = async (clips) => new Map(clips.map(({ id }) => [id, id === "clip-1" ? SOMEONE : [{ time: 0, found: [] }]]));
    const { doc: tall, notes, done } = await run(doc, [{ do: "follow" }, { do: "format", format: "9:16" }], { tools: toolsFor(doc, {}, { people }) });
    expect(mainOf(viewOf(tall)).map(({ follow }) => Boolean(follow))).toEqual([true, false]);
    expect(notes).toEqual(["1 段沒看到人，畫面對著中間。"]);
    expect(done).toEqual(["畫面改成 9:16 直式（TikTok、Reels、Shorts、限時動態）", "畫面對著人"]);
    // 先做成直式（沒有對著人），之後才說。
    const { doc: middle, notes: placed } = await run(doc, [{ do: "format", format: "9:16" }]);
    expect(placed).toEqual([expect.stringContaining("留中間")]);
    const later = await run(middle, [{ do: "follow" }], { tools: toolsFor(doc, {}, { people }) });
    expect(mainOf(viewOf(later.doc)).map(({ follow }) => Boolean(follow))).toEqual([true, false]);
    await refused(doc, { do: "follow" }, "沒有被裁掉的地方", toolsFor(doc, {}, { people }));
    // 找人的程式下載不下來：比例還是照換，先對著中間。
    const offline = await run(doc, [{ do: "follow" }, { do: "format", format: "1:1" }], { tools: toolsFor(doc, {}, { people: async () => Promise.reject(new Error("下載失敗")) }) });
    expect([viewOf(offline.doc).width, offline.notes[0]]).toEqual([1080, "下載失敗。畫面先對著中間。"]);
  });

  it("字幕：大小、位置、顏色、逐字變色；到底了就說", async () => {
    const doc = dressed(movie([4, 6]));
    const style = viewOf(doc).captionStyle!;
    const { doc: result } = await run(doc, [{ do: "caption_size", change: "bigger" }, { do: "caption_place", place: "higher" }, { do: "caption_color", color: "black" }, { do: "word_by_word", on: true }]);
    const view = viewOf(result);
    expect(view.captionStyle).toMatchObject({ fontSize: Math.round(style.fontSize * 1.25), color: "#111827", outlineColor: "#FFFFFF", alignment: style.alignment });
    expect(view.captionStyle!.marginV).toBeGreaterThan(style.marginV);
    expect(view.karaoke?.mode).toBe("word");
    const top = await run(doc, [{ do: "caption_place", place: "top" }, { do: "caption_color", color: "yellow" }]);
    expect(viewOf(top.doc).captionStyle).toMatchObject({ alignment: style.alignment + 6, color: "#FFE14D" });
    // 在上面的時候「往上」是離上緣更近。
    const nearer = await run(top.doc, [{ do: "caption_place", place: "higher" }]);
    expect(viewOf(nearer.doc).captionStyle!.marginV).toBeLessThan(style.marginV);
    // 正中間沒有離邊緣多遠：「往下一點」換成離下緣三成。
    const centre = await run(doc, [{ do: "caption_place", place: "middle" }]);
    const below = await run(centre.doc, [{ do: "caption_place", place: "lower" }]);
    expect(viewOf(below.doc).captionStyle).toMatchObject({ alignment: 2, marginV: 576 });
    const huge = edit(doc, { type: "set_caption_style", patch: { fontSize: 160, marginV: 0 } });
    await refused(huge, { do: "caption_size", change: "bigger" }, "字已經是最大了");
    await refused(huge, { do: "caption_place", place: "lower" }, "不能再往下了");
    const none = await run(doc, [{ do: "remove_captions" }]);
    expect(viewOf(none.doc).captions).toEqual([]);
  });

  it("重點字：挑出來放大、換顏色、再大一點、全部拿掉；沒做成的說為什麼", async () => {
    const doc = edit(movie([8]), ...say([1, 3, "一球只要三十五塊"], [3, 5, "先吃再說"], [5, 7, "真的超級好吃"]));
    const marksIn = (result: JsonObject) => viewOf(result).captions.map(({ marks }) => marks);
    const picked = await run(doc, [{ do: "key_words", on: true }]);
    expect([picked.done, picked.notes]).toEqual([["2 句字幕的重點字放大、變色"], []]);
    expect([marksIn(picked.doc), viewOf(picked.doc).emphasis]).toEqual([[["三十五塊"], [], ["超級好吃"]], DEFAULT_EMPHASIS]);
    await refused(picked.doc, { do: "key_words", on: true }, "本來就是這樣了");
    // 第一次就說了顏色、大一點：挑好就比旁邊大了，不用再加倍。
    const red = await run(doc, [{ do: "key_words", on: true, color: "red", size: "bigger" }]);
    expect([red.done, viewOf(red.doc).emphasis]).toEqual([["2 句字幕的重點字放大、變紅色"], { color: "#EF4444", scale: DEFAULT_EMPHASIS.scale }]);

    // 使用者自己拿掉一句，之後只是要換顏色、大小：那一句不能又跑出來。
    const own = edit(picked.doc, { type: "set_caption_own", captionId: "line-3", patch: { marks: null } });
    const bigger = await run(own, [{ do: "key_words", on: true, size: "bigger", color: "white" }]);
    expect([bigger.done, marksIn(bigger.doc), viewOf(bigger.doc).emphasis]).toEqual([["字幕的重點字再放大一點、變白色"], [["三十五塊"], [], []], { color: "#FFFFFF", scale: 1.55 }]);
    const smaller = await run(own, [{ do: "key_words", on: true, size: "smaller" }]);
    expect(viewOf(smaller.doc).emphasis).toEqual({ color: null, scale: 1.15 });
    await refused(edit(own, { type: "set_project_own", patch: { emphasis: { color: null, scale: 2 } } }), { do: "key_words", on: true, size: "bigger" }, "重點字已經是最大了");
    await refused(edit(own, { type: "set_project_own", patch: { emphasis: { color: null, scale: 1 } } }), { do: "key_words", on: true, size: "smaller" }, "重點字已經是最小了");

    // 拿掉的只有重點字，字幕都還在。
    const plain = await run(picked.doc, [{ do: "key_words", on: false }]);
    expect(viewOf(plain.doc).captions.map(({ text, marks }) => [text, marks])).toEqual([["一球只要三十五塊", []], ["先吃再說", []], ["真的超級好吃", []]]);
    await refused(plain.doc, { do: "key_words", on: false }, "本來就沒有重點字");
    await refused(edit(movie([8]), ...say([1, 3, "先吃再說"])), { do: "key_words", on: true }, "可以自己選要放大的詞");
    await refused(movie([8]), { do: "key_words", on: true }, "還沒有字幕");
  });

  it("重點字、逐字變色和風格一起說：風格已經做好的不會說成「本來就這樣」；說了不要，風格也不要自己挑", async () => {
    const doc = edit(movie([30]), ...say([1, 4, "一球只要三十五塊"], [4, 8, "真的超級好吃"], [8, 12, "先吃再說"]));
    const viral: Order[] = [{ do: "shorten", seconds: 15 }, { do: "style", style: "viral" }];
    const auto = await run(doc, viral);
    expect(markedCaptions(viewOf(auto.doc))).toHaveLength(2);
    expect(auto.notes).toEqual([expect.stringContaining("2 句字幕的重點字放大、變色了")]);
    const asked = await run(doc, [...viral, { do: "key_words", on: true, size: "bigger" }, { do: "word_by_word", on: true }]);
    expect(asked.done).toEqual([expect.stringMatching(/^剪成/), "套用「網紅短影音」風格", "字幕講到哪個字就變色", "2 句字幕的重點字放大、變色"]);
    expect(asked.notes.filter((note) => note.startsWith("沒有做"))).toEqual([]);
    expect(viewOf(asked.doc).emphasis).toEqual(DEFAULT_EMPHASIS);
    const without = await run(doc, [...viral, { do: "key_words", on: false }]);
    expect(markedCaptions(viewOf(without.doc))).toEqual([]);
    expect([without.done.at(-1), without.notes]).toEqual(["字幕的重點字拿掉，變回和旁邊一樣", []]);
  });

  it("標題再說一次是換掉，不是疊上去；片尾同樣的字不重複放", async () => {
    const doc = movie([8]);
    const { doc: first } = await run(doc, [{ do: "title", text: "看海" }, { do: "ending", text: "謝謝觀看" }]);
    const { doc: second, done, notes } = await run(first, [{ do: "title", text: "看山" }, { do: "ending", text: "謝謝觀看" }]);
    expect(viewOf(second).graphics.map(({ text }) => text)).toEqual(["看山", "謝謝觀看"]);
    expect([done, notes]).toEqual([["開頭的標題「看海」換成「看山」"], ["沒有做「最後加上「謝謝觀看」」：片尾已經有這行字了。"]]);
    await refused(second, { do: "title", text: "看山" }, "開頭已經有這個標題了");
  });

  it("音樂、原本的聲音：大聲、小聲、拿掉；關掉的說大聲一點就開回來", async () => {
    const doc = dressed(movie([4, 6, -3]));
    const songs = (result: JsonObject) => viewOf(result).tracks.flatMap(({ clips }) => clips).filter(({ assetId }) => assetId === "asset-song").map(({ volume }) => volume);
    const { doc: result } = await run(doc, [{ do: "music", change: "louder" }, { do: "sound", change: "softer" }, { do: "sound", change: "mute", clip: 2 }]);
    expect(songs(result)).toEqual([0.6]);
    expect(mainOf(viewOf(result)).map(({ volume }) => volume)).toEqual([0.6, 0, 1]);
    const back = await run(result, [{ do: "sound", change: "louder" }]);
    expect(mainOf(viewOf(back.doc)).map(({ volume }) => volume)).toEqual([0.9, 1, 1]);
    expect(songs((await run(doc, [{ do: "music", change: "remove" }])).doc)).toEqual([]);
    await refused(doc, { do: "sound", change: "mute", clip: 3 }, "照片沒有聲音");
  });

  it("並排：連著的照片兩兩排好；說了哪兩段就排那兩段；沒有可以排的說清楚", async () => {
    const doc = movie([4, -3, -3, 5], WIDE);
    const media = new Map([["asset-2", { info: { width: 1080, height: 1920 } }], ["asset-3", { info: { width: 1080, height: 1920 } }]]) as unknown as OrderTools["media"];
    const tools = { ...toolsFor(doc), media };
    const pairs = (result: JsonObject) => mainOf(viewOf(result)).map(({ side }) => side?.others.length ?? 0);
    const { doc: paired, done } = await run(doc, [{ do: "side_by_side" }], { tools });
    expect([pairs(paired), done]).toEqual([[0, 1, 0], ["2 張照片並排成 1 組"]]);
    // 換成直式之後，直的照片就不用並排了：先換比例，再看哪些要排。
    const tall = await run(doc, [{ do: "side_by_side" }, { do: "format", format: "9:16" }], { tools });
    expect(pairs(tall.doc)).toEqual([0, 0, 0, 0]);
    expect(tall.notes).toContainEqual(expect.stringContaining("沒有連著放"));
    // 前面剪掉之後，「第 3 段」還是使用者看到的第 3 段。
    const third = await run(doc, [{ do: "side_by_side", clip: 3 }, { do: "delete_clip", clip: 1 }], { tools });
    expect(mainOf(viewOf(third.doc)).map(({ id }) => id)).toEqual(["clip-2", "clip-4"]);
    expect(pairs(third.doc)).toEqual([0, 1]);
    await refused(doc, { do: "side_by_side", clip: 4 }, "後面沒有別的片段");
  });

  it("轉場、鏡頭慢慢動、變速（倒轉的還是倒轉）", async () => {
    const doc = edit(movie([4, 6, -3]), { type: "set_clip_speed", clipId: "clip-2", speed: { rate: 1, reverse: true } });
    const { doc: result, notes } = await run(doc, [{ do: "transitions", transition: "cut.circle" }, { do: "slow_zoom", move: "in", photos: true }, { do: "speed", rate: 2 }]);
    const clips = mainOf(viewOf(result));
    expect(clips.map(({ transitionOut }) => transitionOut?.presetId ?? null)).toEqual(["cut.circle", "cut.circle", null]);
    expect(clips.map(({ motion }) => Boolean(motion))).toEqual([false, false, true]);
    expect(clips.map(({ timing }) => [timing?.rate ?? 1, timing?.reverse ?? false])).toEqual([[2, false], [2, true], [1, false]]);
    expect(notes).toEqual([]);
    const plain = await run(result, [{ do: "speed", rate: 1 }, { do: "transitions", transition: "none" }]);
    expect(mainOf(viewOf(plain.doc)).map(({ timing, transitionOut }) => [timing?.rate ?? 1, transitionOut])).toEqual([[1, null], [1, null], [1, null]]);
  });
});

describe("換一版、比現在長", () => {
  it("從剪之前的完整影片重剪：樣子、比例照現在這一版，長度一樣，挑不同的畫面", async () => {
    const before = movie([40, 40], WIDE);
    const first = await run(before, [{ do: "shorten", seconds: 15 }, { do: "style", style: "food" }, { do: "format", format: "9:16" }]);
    const options = { history: { before, takes: [first.doc] }, prefs: first.short!.prefs };
    const second = await run(first.doc, [{ do: "again" }], { options });
    const view = viewOf(second.doc);
    expect([view.width, view.height, Number(mainEnd(view).toFixed(3))]).toEqual([1080, 1920, 15]);
    expect(film(second.doc)).not.toEqual(film(first.doc));
    expect(mainOf(view).map(({ color }) => filterOf(color))).toEqual(mainOf(view).map(() => EDIT_STYLES.find(({ id }) => id === "food")!.filter));
    // 要比現在長：現在這一版不夠用，從完整的影片重剪。
    const longer = await run(first.doc, [{ do: "shorten", seconds: 60 }], { options });
    expect(mainEnd(viewOf(longer.doc))).toBeCloseTo(60, 6);
    // 這時候「第 2 段」說的是哪一版的？不猜。
    const mixed = await run(first.doc, [{ do: "again" }, { do: "delete_clip", clip: 2 }], { options });
    expect(mixed.notes).toContainEqual(expect.stringContaining("先看新的一版"));
  });

  it("現在的音樂接著用；說不要音樂就不要", async () => {
    const before = dressed(movie([40, 40]));
    const first = await makeShort(before, { seconds: 15, by: "scene", style: null, format: null, placing: "fill", music: "keep", byTime: false, title: "", takes: [] }, shortToolsFor());
    const options = { history: { before, takes: [first.doc] } };
    const songs = (doc: JsonObject) => viewOf(doc).tracks.flatMap(({ clips }) => clips).filter(({ assetId }) => assetId === "asset-song").length;
    expect(songs(first.doc)).toBe(1);
    const tools = toolsFor(before);
    expect(songs((await run(first.doc, [{ do: "again" }], { options, tools })).doc)).toBe(1);
    expect(songs((await run(first.doc, [{ do: "again" }, { do: "music", change: "remove" }], { options, tools })).doc)).toBe(0);
    // 現在這一版已經把音樂拿掉了：換一版不會又跑出來。
    const silent = await run(first.doc, [{ do: "music", change: "remove" }]);
    expect(songs((await run(silent.doc, [{ do: "again" }], { options, tools })).doc)).toBe(0);
  });
});

describe("配樂換成內建的", () => {
  const songs = (doc: JsonObject) => {
    const view = viewOf(doc);
    return musicOf(view).map(({ bundled, clipId, segments }) => ({ bundled, start: segments[0]!.start, volume: view.tracks.flatMap(({ clips }) => clips).find(({ id }) => id === clipId)!.volume }));
  };
  const song = (mood?: Extract<Order, { do: "song" }>["mood"]): Order => ({ do: "song", ...(mood ? { mood } : {}) });

  it("還沒有音樂：放上那種感覺的，從頭放；有人講話就小聲一點", async () => {
    const silent = await run(movie([20]), [song("epic")]);
    expect(silent).toMatchObject({ done: ["配樂放上「交響樂終章」（有氣勢）"], notes: [] });
    expect(songs(silent.doc)).toEqual([{ bundled: "orchestral-ending", start: 0, volume: 0.6 }]);
    const talking = edit(movie([20]), ...say([0, 3, "第一句"], [3, 6, "第二句"], [7, 10, "第三句"], [11, 14, "第四句"], [15, 18, "第五句"]));
    expect(songs((await run(talking, [song()])).doc)).toEqual([{ bundled: "casual-afternoon", start: 0, volume: 0.3 }]);
  });

  it("已經有音樂：換掉，開始的地方、大小聲照原本的；一直說「換一首」每次都不一樣", async () => {
    let doc = edit(movie([40]), ...soundCommands(movie([40]), "song", 4, 30, { role: BACKGROUND_MUSIC_ROLE, volume: 0.4 }));
    const heard = new Set<string | null>();
    // 同一組工具用到底：假的編號才會一直往下數，不會每說一次又從 1 開始。
    const tools = toolsFor(doc);
    for (let turn = 0; turn < 4; turn += 1) {
      const next = await run(doc, [song()], { tools });
      expect(next.done).toEqual([expect.stringMatching(/^配樂換成「/)]);
      [doc] = [next.doc];
      expect(songs(doc)).toMatchObject([{ start: 4, volume: 0.4 }]);
      heard.add(songs(doc)[0]!.bundled);
    }
    expect(heard.size).toBe(4);
  });

  it("好幾首音樂：全部換成一首，說清楚；連大小聲一起說也照做", async () => {
    const base = movie([40]);
    const doc = edit(base, ...soundCommands(base, "one", 0, 10, { role: BACKGROUND_MUSIC_ROLE, volume: 0.3 }), ...soundCommands(base, "two", 12, 10, { role: BACKGROUND_MUSIC_ROLE, volume: 0.3 }));
    const { doc: result, notes, done } = await run(doc, [song("happy"), { do: "music", change: "louder" }]);
    expect(notes).toEqual(["原本的 2 首音樂都換掉了。"]);
    expect(done).toHaveLength(2);
    expect(songs(result)).toMatchObject([{ bundled: "happy-adventure", start: 0 }]);
    expect(songs(result)[0]!.volume).toBeGreaterThan(0.3);
    // 本來沒有音樂：「加一首輕快的音樂，小聲一點」調的是剛放上去的那一首。
    const fresh = await run(movie([20]), [song("happy"), { do: "music", change: "softer" }]);
    expect(fresh).toMatchObject({ done: [expect.stringContaining("快樂冒險"), expect.any(String)], notes: [] });
    expect(songs(fresh.doc)[0]!.volume).toBeLessThan(0.6);
  });

  it("只動背景音樂：電腦版放的、不知道是不是音樂的聲音留著", async () => {
    const base = movie([20]);
    const doc = edit(base, ...soundCommands(base, "wind", 0, 8), ...soundCommands(base, "old", 0, 8, { role: BACKGROUND_MUSIC_ROLE, track: "audio-music" }));
    const names = (result: JsonObject) => {
      const { assetById, tracks } = viewOf(result);
      return tracks.filter(({ kind }) => kind === "audio").flatMap(({ clips }) => clips).map(({ assetId }) => assetById.get(assetId)!.name).sort();
    };
    expect(names((await run(doc, [song("energetic")])).doc)).toEqual(["wind.mp3", "配樂：節拍的力量"]);
    expect(names((await run(doc, [{ do: "music", change: "remove" }])).doc)).toEqual(["wind.mp3"]);
  });

  it("那種感覺只有正在放的這首、下載不了：說明原因，音樂不動，其他照做", async () => {
    const doc = (await run(movie([20]), [song("epic")])).doc;
    await refused(doc, song("epic"), "內建的「有氣勢」只有現在這一首");
    const offline = await run(doc, [song("happy"), { do: "filter", filter: "mono" }], { tools: toolsFor(doc, {}, { song: async () => Promise.reject(new Error("連不上網路，抓不到配樂。")) }) });
    expect(offline.done).toEqual(["整支用「黑白」濾鏡"]);
    expect(offline.notes).toEqual([expect.stringContaining("連不上網路，抓不到配樂。")]);
    expect(songs(offline.doc)).toMatchObject([{ bundled: "orchestral-ending" }]);
  });

  it("一起說要剪短、換一版：剪好的那支用新的這首；沒說要換就留著現在這首", async () => {
    const before = movie([40, 40]);
    const measured: (string | null)[] = [];
    const tools = toolsFor(before, {}, { beats: async ({ bundled }) => { measured.push(bundled); return null; } });
    const first = await run(before, [{ do: "shorten", seconds: 15 }, song("warm")], { tools });
    expect(mainEnd(viewOf(first.doc))).toBeCloseTo(15, 6);
    expect(songs(first.doc)).toMatchObject([{ bundled: "a-place-i-call-home", start: 0 }]);
    // 換畫面要對的是新的這一首。
    expect(measured).toEqual(["a-place-i-call-home"]);
    const options = { history: { before, takes: [first.doc] } };
    expect(songs((await run(first.doc, [{ do: "again" }], { options, tools })).doc)).toMatchObject([{ bundled: "a-place-i-call-home" }]);
    expect(songs((await run(first.doc, [{ do: "again" }, song("tense")], { options, tools })).doc)).toMatchObject([{ bundled: "now-thats-automation", start: 0 }]);
    // 畫面從剪之前的重挑，「換一首」是從現在在放的那首換，大小聲也照現在的：剪之前的影片裡還沒有音樂。
    const louder = await run(first.doc, [{ do: "music", change: "louder" }]);
    const now = songs(louder.doc)[0]!;
    const next = songs((await run(louder.doc, [{ do: "again" }, song()], { options, tools })).doc);
    expect(next).toMatchObject([{ bundled: "summer-memories", start: 0, volume: now.volume }]);
    expect(now.volume).toBeGreaterThan(0.6);
  });
});

describe("變聲", () => {
  const voice = (kind: "none" | "deep" | "robot", clip?: number): Order => ({ do: "voice", voice: kind, ...(clip ? { clip } : {}) });
  const voices = (doc: JsonObject) => viewOf(doc).tracks.flatMap(({ clips }) => clips).filter((clip) => clip.voice).map((clip) => [clip.id, clip.voice]);
  /** 影片、影片、照片、旁白、背景音樂。 */
  const base = () => {
    const doc = dressed(movie([4, 6, -3]));
    return edit(doc, ...soundCommands(doc, "talk", 5, 3, { track: "voices", role: NARRATION_ROLE }));
  };

  it("整支：影片、旁白都變，照片、音樂不動；另外說了第幾段的，那一段照它自己的", async () => {
    const { doc, done, notes } = await run(base(), [voice("robot", 2), voice("deep")]);
    expect([voices(doc), notes]).toEqual([[["clip-1", "deep"], ["clip-2", "robot"], ["talk", "deep"]], []]);
    expect(done).toEqual(["整支的聲音變成「低沉」", "第 2 段的聲音變成「機器人」"]);
    const back = await run(doc, [voice("none")]);
    expect([voices(back.doc), back.done]).toEqual([[], ["整支的聲音變回原本的"]]);
  });

  it("做不到的說原因：照片、本來就是、沒有聲音的影片", async () => {
    const doc = base();
    await refused(doc, voice("deep", 3), "照片沒有聲音");
    await refused(doc, voice("none"), "本來就是這樣");
    await refused(movie([-3]), voice("deep"), "沒有影片、旁白");
    await refused(edit(movie([4]), { type: "set_clip_volume", clipId: "clip-1", volume: 0 }), voice("none"), "影片大聲一點");
  });

  it("影片的聲音關掉了：照樣設好，說現在聽不到、怎麼打開", async () => {
    const { doc, notes } = await run(movie([4, 6]), [{ do: "sound", change: "mute" }, voice("deep")]);
    expect(voices(doc)).toEqual([["clip-1", "deep"], ["clip-2", "deep"]]);
    expect(notes).toEqual([expect.stringContaining("聽不到變聲")]);
  });

  it("有的在電腦上鎖住了：其他的照變，說有幾段沒變；全部鎖住就說做不到", async () => {
    const lock = (doc: JsonObject, ...ids: string[]) => ({ ...doc, tracks: (doc.tracks as JsonObject[]).map((track) => (ids.includes(String(track.id)) ? { ...track, locked: true } : track)) });
    const { doc, done, notes } = await run(lock(base(), "voices"), [voice("deep")]);
    expect(voices(doc)).toEqual([["clip-1", "deep"], ["clip-2", "deep"]]);
    expect([done.length, notes]).toEqual([1, ["1 段鎖住了，聲音沒有變。"]]);
    await refused(lock(base(), "voices", "video-main"), voice("deep"), "在電腦上鎖住了");
  });
});

describe("遮臉", () => {
  /** 主角的大臉從頭到尾都在，路人的小臉只有一下子。 */
  const people = () => [fakeFace(0, 10, { height: 0.4 }), fakeFace(2, 5, { x: 0.1, height: 0.1 }), fakeFace(6, 8, { x: 0.9, height: 0.12 })];
  const hidden = (doc: JsonObject) => mosaicItems(viewOf(doc), "face").map(({ track }) => !track.off);
  const face = (who: "all" | "others" | "none", look?: "blur"): Order => ({ do: "hide_faces", who, ...(look ? { look } : {}) });

  it("全部遮、只遮別人；說做了幾張，也說會漏、要自己看一遍", async () => {
    const doc = movie([10], WIDE);
    const tools = toolsFor(doc, {}, { faces: async (jobs) => lookedAt(jobs, people) });
    const all = await run(doc, [face("all")], { tools });
    expect([all.done, hidden(all.doc)]).toEqual([["遮住 3 張臉"], [true, true, true]]);
    expect(all.notes).toEqual([expect.stringContaining("會漏")]);
    const others = await run(doc, [face("others", "blur")], { tools });
    expect([others.done, hidden(others.doc)]).toEqual([["遮住 2 張臉，留 1 張"], [false, true, true]]);
    expect(others.notes).toEqual([expect.stringContaining("當成主角"), expect.stringContaining("會漏")]);
    expect([viewOf(all.doc).mosaicStyle.face, viewOf(others.doc).mosaicStyle.face]).toEqual(["blocks", "blur"]);
  });

  it("先剪再找：剪掉的不用看；找過的不用再看一次，只換誰要遮", async () => {
    const doc = movie([10, 10], WIDE);
    const asked: string[][] = [];
    const tools = toolsFor(doc, {}, {
      faces: async (jobs) => {
        asked.push(jobs.map(({ asset }) => asset.id));
        return lookedAt(jobs, people);
      },
    });
    const first = await run(doc, [face("all"), { do: "delete_clip", clip: 2 }], { tools });
    expect(asked).toEqual([["asset-1"]]);
    expect(unseenPictures(viewOf(first.doc))).toEqual([]);
    const second = await run(first.doc, [face("others")], { tools });
    expect(asked).toHaveLength(1);
    expect(hidden(second.doc)).toEqual([false, true, true]);
    const none = await run(second.doc, [face("none")], { tools });
    expect([asked.length, none.done, none.notes, hidden(none.doc)]).toEqual([1, ["臉都不要遮"], [], [false, false, false]]);
    await refused(none.doc, face("none"), "現在沒有遮臉", tools);
  });

  it("看不出誰是主角：先全部遮，寧可多遮也不要露出來", async () => {
    const doc = movie([10], WIDE);
    // 兩張一樣大的臉輪流比較大：沒有一張大多數時候是最大的。
    const twins = () => [fakeFace(0, 10, { x: 0.2, height: 0.1 }), fakeFace(0, 10, { x: 0.4, height: 0.101 }), fakeFace(0, 1, { x: 0.8, height: 0.3 })].slice(0, 2).map((trace, index) => ({
      ...trace, points: [0, 5, 10].map((time) => ({ time, x: 0.2 + index * 0.4, y: 0.4, width: 0.1, height: (time === 0) === (index === 0) || time === 5 ? 0.12 : 0.08, angle: 0 })),
    }));
    const { done, notes, doc: result } = await run(doc, [face("others")], { tools: toolsFor(doc, {}, { faces: async (jobs) => lookedAt(jobs, twins) }) });
    expect([done, hidden(result)]).toEqual([["遮住 2 張臉"], [true, true]]);
    expect(notes[0]).toContain("看不出誰是主角");
  });

  it("沒有臉、只有主角的臉、看不到畫面：說原因，專案不動", async () => {
    const doc = movie([10], WIDE);
    await refused(doc, face("all"), "沒有找到臉");
    await refused(doc, face("others"), "只有主角的臉", toolsFor(doc, {}, { faces: async (jobs) => lookedAt(jobs, () => [fakeFace(0, 10)]) }));
    await refused(doc, face("all"), "影片還沒連結，或這支手機解不開（家.mov）", toolsFor(doc, {}, { faces: async () => ({ found: [], unlinked: ["家.mov"], unreadable: [] }) }));
  });

  it("有的檔案沒看成：看得成的照遮，說是哪一個沒看", async () => {
    const doc = movie([10, 5], WIDE);
    const { done, notes } = await run(doc, [face("all")], { tools: toolsFor(doc, {}, { faces: async (jobs) => ({ ...lookedAt(jobs.slice(0, 1), people), unreadable: ["壞掉.mov"] }) }) });
    expect(done).toEqual(["遮住 3 張臉"]);
    expect(notes[0]).toContain("1 個檔案沒有找臉（還沒連結，或這支手機解不開）：壞掉.mov");
  });
});

describe("做之前就說做不到", () => {
  const scene = { view: viewOf(movie([4, 6])), history: null };
  it.each<[Order, string]>([
    [{ do: "again" }, "還沒剪過短影音"], [{ do: "shorten", seconds: 60 }, "影片只有 10.0 秒"], [{ do: "delete_clip", clip: 3 }, "現在只有 2 段"], [{ do: "move_clip", clip: 1, to: 5 }, "現在只有 2 段"],
    [{ do: "caption_place", place: "top" }, "還沒有字幕"], [{ do: "music", change: "softer" }, "還沒有背景音樂"], [{ do: "cut", from: 12, to: 15 }, "影片只到"],
  ])("%o", (order, why) => {
    expect(orderProblem(order, [order], scene)).toContain(why);
  });

  it("做得到的不囉嗦；只有一段時不用排、不用轉場", () => {
    for (const order of [{ do: "shorten", seconds: 5 }, { do: "remove_bad" }, { do: "title", text: "哈" }, { do: "speed", rate: 2, clip: 2 }] satisfies Order[]) expect(orderProblem(order, [order], scene)).toBeNull();
    const single = { view: viewOf(movie([30])), history: null };
    expect(orderProblem({ do: "sort_by_time" }, [], single)).toContain("只有一段");
    expect(orderProblem({ do: "transitions", transition: "cut.dissolve" }, [], single)).toContain("只有一段");
    // 一起說要剪短的話，剪完就會有好幾段。
    expect(orderProblem({ do: "transitions", transition: "cut.dissolve" }, [{ do: "shorten", seconds: 10 }], single)).toBeNull();
  });
});

/** 每一種都要有例子：協定加了新動作、忘了做，這裡（和型別檢查）會擋下來。 */
const EVERY: Readonly<Record<Order["do"], Order>> = {
  shorten: { do: "shorten", seconds: 10 }, again: { do: "again" }, sort_by_time: { do: "sort_by_time" }, remove_bad: { do: "remove_bad" }, remove_silence: { do: "remove_silence" },
  follow: { do: "follow" }, steady: { do: "steady" }, brighten: { do: "brighten" }, remove_captions: { do: "remove_captions" }, cut: { do: "cut", from: 1, to: 2 },
  delete_clip: { do: "delete_clip", clip: 1 }, move_clip: { do: "move_clip", clip: 1, to: 2 }, style: { do: "style", style: "vlog" }, format: { do: "format", format: "1:1" },
  filter: { do: "filter", filter: "mono" }, transitions: { do: "transitions", transition: "cut.blur" }, speed: { do: "speed", rate: 2 }, slow_zoom: { do: "slow_zoom", move: "in" },
  title: { do: "title", text: "標題" }, ending: { do: "ending", text: "再見" }, caption_size: { do: "caption_size", change: "smaller" }, caption_place: { do: "caption_place", place: "middle" },
  caption_color: { do: "caption_color", color: "red" }, word_by_word: { do: "word_by_word", on: true }, music: { do: "music", change: "softer" }, sound: { do: "sound", change: "mute" },
  song: { do: "song", mood: "happy" }, side_by_side: { do: "side_by_side", clip: 1 }, hide_faces: { do: "hide_faces", who: "all" }, voice: { do: "voice", voice: "deep" },
  key_words: { do: "key_words", on: true },
};

describe("清單上的每一種動作都真的有做", () => {
  const before = dressed(movie([12, 12], WIDE));
  // 直式畫面放橫的影片，才有「對著人」可以做。
  const doc = edit(before, { type: "set_project_resolution", width: 1080, height: 1920 });
  const tools = toolsFor(doc, { "asset-1": footage(12, undefined, (time) => time > 5 && time < 8, (time) => (time < 4 ? Math.sin(time * 40) / 50 : 0)) }, {
    listen: async () => ({ fps: 30, peaks: Float32Array.from({ length: 721 }, (_, frame) => (frame % 200 < 100 ? 0.5 : 0)), unmeasured: new Map() }),
    takenAt: async () => new Map([["asset-1", 200], ["asset-2", 100]]),
    brighten: async (_view, clips) => ({ commands: clips.map(({ id }) => ({ type: "set_clip_color", clipId: id, patch: { whiteBalanceRed: 0.1 } })), dark: 0, unlinked: 0 }),
    people: async (clips) => new Map(clips.map(({ id }) => [id, SOMEONE])),
    faces: async (jobs) => lookedAt(jobs, () => [fakeFace(1, 9)]),
  });
  it.each(Object.values(EVERY))("$do", async (order) => {
    const take = await makeShort(before, { seconds: 10, by: "scene", style: null, format: null, placing: "fill", music: "keep", byTime: false, title: "", takes: [] }, shortToolsFor());
    const again = order.do === "again";
    const { doc: result, done } = await run(again ? take.doc : doc, [order], { tools, options: again ? { history: { before, takes: [take.doc] } } : {} });
    expect(done).toHaveLength(1);
    expect(orderText(order)).not.toBe("");
    expect(JSON.stringify(result)).not.toBe(JSON.stringify(again ? take.doc : doc));
    expect(JSON.stringify(result)).not.toContain('"number"');
  });
});

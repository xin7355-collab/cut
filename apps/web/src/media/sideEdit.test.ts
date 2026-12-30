import { NEUTRAL_COLOR, type EditCommand } from "@cut/editor-core";
import { DEFAULT_KEYS, chromaKeyJson, type ClipView, type JsonObject } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import type { PickedMedia } from "./addMedia";
import { Draft } from "./draft";
import type { LinkedMedia, MediaInfo } from "./library";
import { mainVideoTrack } from "./plan";
import { addBeside, cellCommand, cellsOf, groupClips, leadWith, lonelyPhotos, mergeClips, mergeProblem, pairPhotos, removeCell, splitSide, styleCommand, swapCommand } from "./sideEdit";
import { edit, movie, soundCommands, titleCommand, viewOf } from "./testing";

const WIDE = { width: 1920, height: 1080 };
const TALL = { width: 1080, height: 1920 };

const clipsOf = (draft: Draft) => mainVideoTrack(draft.view)!.clips;
const clip = (draft: Draft, id = "clip-1") => clipsOf(draft).find((item) => item.id === id)!;
/** 主畫面現在的樣子：每一段的 id、開始、長度。 */
const shape = (draft: Draft) => clipsOf(draft).map(({ id, start, duration }) => [id, start, Number(duration.toFixed(4))]);
/** 每一格是哪個素材、從第幾秒開始。 */
const cells = (item: ClipView) => cellsOf(item).map(({ asset, start }) => [asset, Number(start.toFixed(4))]);
const counter = () => { let next = 0; return () => `n${(next += 1)}`; };
const caption = (text: string, start: number, duration: number): EditCommand => ({ type: "add_caption", caption: { id: `caption-${start}`, text, start, duration } });

const sizes = (known: Record<string, { width: number; height: number }>): ReadonlyMap<string, LinkedMedia> => new Map(Object.entries(known).map(([id, size]) => [id, { info: size } as unknown as LinkedMedia]));
const picked = (name: string, info: Partial<MediaInfo>): PickedMedia => ({ name, info: { kind: "image", duration: 5, width: 1080, height: 1920, videoDecodable: true, ...info } as MediaInfo });

describe("mergeClips：連著的幾段排在一起", () => {
  it("兩張照片：變成一段，照停最久的那張；字幕、後面的東西跟著往前移", () => {
    const draft = new Draft(edit(movie([-3, -5, 4]), caption("前", 0.5, 2), caption("被拿掉", 4, 2), caption("後", 9, 1)));
    const { clipId, notes } = mergeClips(draft, ["clip-1", "clip-2"]);
    expect(clipId).toBe("clip-1");
    expect(shape(draft)).toEqual([["clip-1", 0, 5], ["clip-3", 5, 4]]);
    expect(cells(clip(draft))).toEqual([["asset-1", 0], ["asset-2", 0]]);
    expect(draft.view.captions.map(({ text, start }) => [text, Math.round(start * 100) / 100])).toEqual([["前", 0.5], ["後", 6]]);
    expect(notes).toEqual(["併進來的那幾段上的 1 句字幕拿掉了。"]);
  });

  it("照片和影片：影片是主要的（有聲音、長度照它），格子照原本的順序", () => {
    const draft = new Draft(movie([-3, 6, -2]));
    expect(mergeClips(draft, ["clip-1", "clip-2", "clip-3"])).toEqual({ clipId: "clip-2", notes: [] });
    expect(shape(draft)).toEqual([["clip-2", 0, 6]]);
    expect(clip(draft, "clip-2").side).toMatchObject({ at: 1, layout: null, line: null, labels: null });
    expect(cells(clip(draft, "clip-2")).map(([asset]) => asset)).toEqual(["asset-1", "asset-2", "asset-3"]);
  });

  it("兩支影片：照短的剪短，旁邊那支從它自己剪好的地方開始；說只有哪一支有聲音", () => {
    const doc = edit(movie([10, 8]), { type: "resize_clip", clipId: "clip-1", edge: "start", seconds: 9 }, { type: "resize_clip", clipId: "clip-2", edge: "start", seconds: 5 });
    const draft = new Draft(doc);
    const { notes } = mergeClips(draft, ["clip-1", "clip-2"]);
    // 第 1 支從素材的第 1 秒開始，第 2 支從第 3 秒開始、只有 5 秒。
    expect(shape(draft)).toEqual([["clip-1", 0, 5]]);
    expect(cells(clip(draft))).toEqual([["asset-1", 1], ["asset-2", 3]]);
    expect(notes).toEqual(["只有「1.mov」有聲音，可以改成用另一支的。", "影片不一樣長，照短的那支剪成 5.0 秒；拉後面的把手可以拉長，短的那支放完會停在最後一格。"]);
  });

  it("變速過的影片：短的那支照素材的秒數算，不是照時間軸", () => {
    // 第 1 支 2 倍速：6 秒的素材放 3 秒；第 2 支 4 秒 → 第 1 支只能用到 4 秒的素材，放 2 秒。
    const draft = new Draft(edit(movie([6, 4]), { type: "set_clip_speed", clipId: "clip-1", speed: { rate: 2 } }));
    mergeClips(draft, ["clip-1", "clip-2"]);
    expect(shape(draft)).toEqual([["clip-1", 0, 2]]);
  });

  it("不能一起用的先拿掉並說出來；位置回到正中間", () => {
    const doc = edit(movie([4, 4]),
      { type: "set_clip_chroma_key", clipId: "clip-1", settings: chromaKeyJson(DEFAULT_KEYS.green) },
      { type: "set_clip_own", clipId: "clip-1", patch: { behind: "#112233" } },
      { type: "update_clip_transform", clipId: "clip-1", patch: { x: 30, scale: 1.4, opacity: 0.8 } },
      { type: "set_clip_own", clipId: "clip-2", patch: { follow: { path: [[0, 0.5, 0.5]] } } },
      { type: "set_clip_color", clipId: "clip-2", patch: { saturation: 0 } });
    const draft = new Draft(doc);
    const { notes } = mergeClips(draft, ["clip-1", "clip-2"]);
    expect(notes[0]).toBe("沒有帶過來的：去背、畫面跟著人、濾鏡。");
    expect(clip(draft)).toMatchObject({ chroma: null, behind: null, follow: null, transform: { x: 0, y: 0, scale: 1, opacity: 0.8 } });
    expect(clip(draft).side!.others).toHaveLength(1);
  });

  it("頭尾的轉場留著：前面那個用第一段的，後面那個用最後一段的", () => {
    const joint = (left: string, right: string, presetId: string): EditCommand[] => [
      { type: "set_clip_creative", clipId: left, patch: { transitionOut: { presetId, duration: 0.5 } } }, { type: "set_clip_creative", clipId: right, patch: { transitionIn: { presetId, duration: 0.5 } } },
    ];
    // 主要的是第 3 段（影片）：第 2 段拿掉之後，前面的轉場要換成第 1、2 段之間那一個。
    const draft = new Draft(edit(movie([-3, -3, 4, -3]), ...joint("clip-1", "clip-2", "cut.wipe"), ...joint("clip-2", "clip-3", "cut.zoom"), ...joint("clip-3", "clip-4", "cut.blur")));
    mergeClips(draft, ["clip-2", "clip-3"]);
    expect(clipsOf(draft).map(({ id, transitionIn, transitionOut }) => [id, transitionIn?.presetId, transitionOut?.presetId])).toEqual([
      ["clip-1", undefined, "cut.wipe"], ["clip-3", "cut.wipe", "cut.blur"], ["clip-4", "cut.blur", undefined],
    ]);
  });

  it("已經兩個並排的，後面再接一段變成三個；標的字補一格空的", () => {
    const draft = new Draft(movie([-3, -3, -3]));
    mergeClips(draft, ["clip-1", "clip-2"]);
    draft.apply(styleCommand(clip(draft), { labels: ["之前", "之後"], line: "#FFFFFF", layout: "rows" }));
    mergeClips(draft, ["clip-1", "clip-3"]);
    expect(cells(clip(draft)).map(([asset]) => asset)).toEqual(["asset-1", "asset-2", "asset-3"]);
    expect(clip(draft).side).toMatchObject({ labels: ["之前", "之後", ""], line: "#FFFFFF", layout: "rows" });
  });

  it("做不到的講清楚原因，專案不動", () => {
    const problem = (doc: JsonObject, ...ids: string[]) => mergeProblem(viewOf(doc), viewOf(doc).tracks[0]!.clips.filter(({ id }) => ids.includes(id)));
    const doc = movie([4, -3, -3, -3]);
    expect(problem(doc, "clip-1")).toContain("沒有別的片段");
    expect(problem(doc, "clip-1", "clip-2", "clip-3", "clip-4")).toContain("最多並排 3 個");
    expect(problem(edit(doc, { type: "delete_clip", clipId: "clip-2" }), "clip-1", "clip-3")).toContain("空白");
    // 定格的旁邊放照片可以，放另一支影片不行。
    const frozen = edit(movie([4, 4, -3]), { type: "freeze_frame", clipId: "clip-2", at: 8, seconds: 2, freezeId: "frozen", rightId: "right" });
    expect(problem(frozen, "clip-2", "frozen")).toContain("一起停住");
    expect(problem(frozen, "frozen", "clip-3")).toBeNull();
    const draft = new Draft(edit(movie([4, 4]), { type: "set_clip_speed", clipId: "clip-2", speed: { reverse: true } }));
    const before = draft.doc;
    expect(() => mergeClips(draft, ["clip-1", "clip-2"])).toThrow("一起倒著走");
    expect(draft.doc).toBe(before);
  });

  it("疊在拿掉的那段上面的旁白、字卡：旁白留著往前移，不會消失", () => {
    const doc = movie([4, -4, 4]);
    const draft = new Draft(edit(doc, ...soundCommands(doc, "voice", 5, 2, { role: "narration" }), titleCommand("title", 9, 2)));
    mergeClips(draft, ["clip-1", "clip-2"]);
    const voice = draft.view.tracks.flatMap((track) => track.clips).find(({ id }) => id === "voice")!;
    expect(voice.duration).toBe(2);
    expect(voice.start).toBe(4);
    expect(draft.view.graphics[0]!.start).toBe(5);
  });
});

describe("addBeside：從手機選的放到旁邊", () => {
  it("影片旁邊加照片：後面的東西都不動，素材連得回選的檔案", () => {
    const draft = new Draft(edit(movie([4, 4]), caption("跨過接縫", 3.5, 1)));
    const { added, problems, notes } = addBeside(draft, "clip-1", [picked("a.jpg", {}), picked("song.m4a", { kind: "audio" }), picked("b.jpg", {}), picked("c.jpg", {})], counter());
    expect(shape(draft)).toEqual([["clip-1", 0, 4], ["clip-2", 4, 4]]);
    expect(cells(clip(draft)).map(([asset]) => asset)).toEqual(["asset-1", "asset-n1", "asset-n2"]);
    expect(added).toEqual([{ assetId: "asset-n1", index: 0 }, { assetId: "asset-n2", index: 2 }]);
    expect(problems.map(({ name, reason }) => [name, reason.slice(0, 5)])).toEqual([["song.m4a", "這是聲音檔"], ["c.jpg", "一段最多並"]]);
    expect(notes).toEqual([]);
    expect(draft.view.captions[0]).toMatchObject({ start: 3.5, duration: 1 });
  });

  it("影片旁邊加影片：從它的開頭放（這一段是從素材中間開始的也一樣）；比較短的先說會停住", () => {
    const draft = new Draft(edit(movie([10]), { type: "resize_clip", clipId: "clip-1", edge: "start", seconds: 6 }));
    const { notes } = addBeside(draft, "clip-1", [picked("b.mov", { kind: "video", duration: 3 })], counter());
    expect(cells(clip(draft))).toEqual([["asset-1", 4], ["asset-n1", 0]]);
    expect(shape(draft)).toEqual([["clip-1", 0, 6]]);
    expect(notes).toEqual(["「b.mov」只有 3.0 秒，放完會停在最後一格。"]);
  });

  it("照片旁邊加影片：影片變成主要的，才有聲音；轉場留著", () => {
    const joint: EditCommand[] = [
      { type: "set_clip_creative", clipId: "clip-1", patch: { transitionOut: { presetId: "cut.wipe", duration: 0.5 } } }, { type: "set_clip_creative", clipId: "clip-2", patch: { transitionIn: { presetId: "cut.wipe", duration: 0.5 } } },
    ];
    const draft = new Draft(edit(movie([-3, -3]), ...joint));
    const { clipId, added } = addBeside(draft, "clip-1", [picked("song.m4a", { kind: "audio" }), picked("b.mov", { kind: "video", duration: 7 })], counter());
    expect(added).toEqual([{ assetId: expect.any(String), index: 1 }]);
    expect(clipsOf(draft).map(({ id, duration }) => [id, duration])).toEqual([[clipId, 7], ["clip-2", 3]]);
    const beside = clip(draft, clipId);
    expect(beside).toMatchObject({ assetId: added[0]!.assetId, volume: 1, side: { at: 1 } });
    expect(cells(beside).map(([asset]) => asset)).toEqual(["asset-1", added[0]!.assetId]);
    expect([beside.transitionOut?.presetId, clip(draft, "clip-2").transitionIn?.presetId]).toEqual(["cut.wipe", "cut.wipe"]);
  });

  it("倒著播的影片旁邊只能放照片：影片說原因，照片照加", () => {
    const draft = new Draft(edit(movie([6]), { type: "set_clip_speed", clipId: "clip-1", speed: { rate: 1, reverse: true } }));
    const { added, problems } = addBeside(draft, "clip-1", [picked("a.mov", { kind: "video" }), picked("b.jpg", {})], counter());
    expect(problems).toEqual([{ name: "a.mov", reason: "倒著播、定格的影片旁邊只能放照片。" }]);
    expect(added.map(({ index }) => index)).toEqual([1]);
    expect(cellsOf(clip(draft))).toHaveLength(2);
  });

  it("沒有一個能加：專案不動，只說原因", () => {
    const draft = new Draft(movie([4]));
    const before = draft.doc;
    expect(addBeside(draft, "clip-1", [picked("a.mov", { kind: "video", videoDecodable: false })], counter())).toMatchObject({ added: [], problems: [{ name: "a.mov" }] });
    expect(draft.doc).toBe(before);
  });
});

describe("改並排的內容", () => {
  /** 影片（素材第 2～6 秒）＋照片＋影片（第 1 秒開始）。 */
  const three = () => {
    const draft = new Draft(edit(movie([6, -4, 5]), { type: "resize_clip", clipId: "clip-1", edge: "start", seconds: 4 }, { type: "resize_clip", clipId: "clip-3", edge: "start", seconds: 4 }));
    mergeClips(draft, ["clip-1", "clip-2", "clip-3"]);
    return draft;
  };

  it("只改一格：露出哪裡、從第幾秒開始，其他格不變", () => {
    const draft = three();
    draft.apply(cellCommand(draft.view, clip(draft), 2, { start: 0.5, crop: { x: 0, y: 1, zoom: 2 } }));
    draft.apply(cellCommand(draft.view, clip(draft), 0, { crop: { x: 1, y: 0, zoom: 1.5 } }));
    expect(cellsOf(clip(draft)).map(({ start, crop }) => [start, crop])).toEqual([[2, { x: 1, y: 0, zoom: 1.5 }], [2, null], [0.5, { x: 0, y: 1, zoom: 2 }]]);
  });

  it("對調：畫面換位置、裁切跟著走，標的字留在原位；主要的還是同一支", () => {
    const draft = three();
    draft.apply(styleCommand(clip(draft), { labels: ["左", "中", "右"] }));
    draft.apply(cellCommand(draft.view, clip(draft), 0, { crop: { x: 1, y: 0, zoom: 1 } }));
    draft.apply(swapCommand(draft.view, clip(draft), 0, 2));
    expect(clip(draft)).toMatchObject({ assetId: "asset-1", sourceStart: 2, side: { at: 2, labels: ["左", "中", "右"], crop: { x: 1, y: 0, zoom: 1 } } });
    expect(cells(clip(draft)).map(([asset]) => asset)).toEqual(["asset-3", "asset-2", "asset-1"]);
    draft.apply(swapCommand(draft.view, clip(draft), 0, 1));
    expect(cells(clip(draft)).map(([asset]) => asset)).toEqual(["asset-2", "asset-3", "asset-1"]);
  });

  it("換另一支當主要的：每一格同一刻的畫面都不變，只有聲音換了", () => {
    const draft = three();
    expect(cells(clip(draft))).toEqual([["asset-1", 2], ["asset-2", 2], ["asset-3", 1]]);
    expect(leadWith(draft, "clip-1", 2)).toEqual([]);
    expect(clip(draft)).toMatchObject({ assetId: "asset-3", sourceStart: 1, duration: 4, side: { at: 2 } });
    expect(cells(clip(draft)).filter(([asset]) => asset !== "asset-2")).toEqual([["asset-1", 2], ["asset-3", 1]]);
    // 再換回來就和原本一樣。
    leadWith(draft, "clip-1", 0);
    expect(clip(draft)).toMatchObject({ assetId: "asset-1", sourceStart: 2 });
    expect(cells(clip(draft)).at(-1)).toEqual(["asset-3", 1]);
    expect(() => leadWith(draft, "clip-1", 1)).toThrow("只能換成另一支影片");
  });

  it("換成比較短的那支當主要的：這一段跟著剪短，並說出來", () => {
    const draft = three();
    draft.apply(cellCommand(draft.view, clip(draft), 2, { start: 3 }));
    expect(leadWith(draft, "clip-1", 2)).toEqual(["「3.mov」比較短，這一段跟著剪成 2.0 秒。"]);
    expect(clip(draft)).toMatchObject({ assetId: "asset-3", sourceStart: 3, duration: 2 });
    // 旁邊那支早就放完了：沒有畫面可以當主要的。
    const late = three();
    late.apply(cellCommand(late.view, clip(late), 2, { start: 5 }));
    expect(() => leadWith(late, "clip-1", 2)).toThrow("往前調");
  });

  it("拿掉一格：標的字少一個；剩一個就變回一般的片段，大小照影片裡其他段", () => {
    const draft = new Draft(three().doc);
    draft.apply(styleCommand(clip(draft), { labels: ["左", "中", "右"] }));
    removeCell(draft, new Map(), "clip-1", 1);
    expect(clip(draft).side).toMatchObject({ at: 0, labels: ["左", "右"] });
    expect(cells(clip(draft)).map(([asset]) => asset)).toEqual(["asset-1", "asset-3"]);
    // 拿掉主要的那一格：另一支影片接手。
    removeCell(draft, new Map(), "clip-1", 0);
    expect(clip(draft)).toMatchObject({ assetId: "asset-3", side: null, sourceStart: 1 });
    // 拿掉的在主要的前面：主要的還是同一支，位置往前一格。
    const last = three();
    last.apply(swapCommand(last.view, clip(last), 0, 2));
    removeCell(last, new Map(), "clip-1", 0);
    expect(clip(last)).toMatchObject({ assetId: "asset-1", side: { at: 1 } });
    expect(cells(clip(last)).map(([asset]) => asset)).toEqual(["asset-2", "asset-1"]);
    // 影片裡其他段都填滿：變回一般片段時也填滿。
    const other = new Draft(edit(movie([-3, -3, -3], WIDE), { type: "update_clip_transform", clipId: "clip-3", patch: { scale: 3.1605 } }));
    mergeClips(other, ["clip-1", "clip-2"]);
    const media = sizes({ "asset-1": TALL, "asset-2": TALL, "asset-3": TALL });
    removeCell(other, media, "clip-1", 1);
    expect(clip(other).transform.scale).toBeCloseTo(3.1605, 3);
  });

  it("拿掉影片、旁邊只剩照片：不硬做，說怎麼辦", () => {
    const draft = new Draft(movie([4, -3]));
    mergeClips(draft, ["clip-1", "clip-2"]);
    expect(() => removeCell(draft, new Map(), "clip-1", 0)).toThrow("先按「拆開」");
  });
});

describe("splitSide：拆開", () => {
  it("每一格變回自己的一段，順序照格子；轉場留在最外面，濾鏡一樣", () => {
    const doc = edit(movie([-3, 4, 5, -3]), { type: "set_clip_color", clipId: "clip-2", patch: { saturation: 0 } });
    const draft = new Draft(doc);
    mergeClips(draft, ["clip-1", "clip-2", "clip-3"]);
    draft.apply([
      { type: "set_clip_creative", clipId: "clip-2", patch: { transitionOut: { presetId: "cut.wipe", duration: 0.5 } } }, { type: "set_clip_creative", clipId: "clip-4", patch: { transitionIn: { presetId: "cut.wipe", duration: 0.5 } } },
    ]);
    expect(shape(draft)).toEqual([["clip-2", 0, 4], ["clip-4", 4, 3]]);
    splitSide(draft, new Map(), "clip-2", counter());
    // 照片停多久照並排時的長度（4 秒，素材記的是 3 秒也可以）；影片放並排時用到的那 4 秒。
    expect(shape(draft)).toEqual([["clip-n1", 0, 4], ["clip-2", 4, 4], ["clip-n2", 8, 4], ["clip-4", 12, 3]]);
    expect(clipsOf(draft).map(({ side }) => side)).toEqual([null, null, null, null]);
    expect(clipsOf(draft).map(({ transitionIn, transitionOut }) => [transitionIn?.presetId, transitionOut?.presetId])).toEqual([[undefined, undefined], [undefined, undefined], [undefined, "cut.wipe"], ["cut.wipe", undefined]]);
    expect(clipsOf(draft).slice(0, 3).map(({ color }) => color!.saturation)).toEqual([0, 0, 0]);
    expect(clipsOf(draft)[3]!.color?.saturation ?? NEUTRAL_COLOR.saturation).toBe(1);
  });

  it("開頭的轉場交給拆出來最前面的那一段", () => {
    const draft = new Draft(edit(movie([5, -3, 4]), { type: "set_clip_creative", clipId: "clip-1", patch: { transitionOut: { presetId: "cut.wipe", duration: 0.5 } } }, { type: "set_clip_creative", clipId: "clip-2", patch: { transitionIn: { presetId: "cut.wipe", duration: 0.5 } } }));
    mergeClips(draft, ["clip-2", "clip-3"]);
    expect(clip(draft, "clip-3").transitionIn?.presetId).toBe("cut.wipe");
    splitSide(draft, new Map(), "clip-3", counter());
    expect(clipsOf(draft).map(({ id, transitionIn, transitionOut }) => [id, transitionIn?.presetId, transitionOut?.presetId])).toEqual([["clip-1", undefined, "cut.wipe"], ["clip-n1", "cut.wipe", undefined], ["clip-3", undefined, undefined]]);
  });

  it("旁邊那支早就停在最後一格的：拆開時從頭放，不會變成放不出來的一段", () => {
    const draft = new Draft(movie([4, 4]));
    mergeClips(draft, ["clip-1", "clip-2"]);
    draft.apply(cellCommand(draft.view, clip(draft), 1, { start: 4 }));
    splitSide(draft, new Map(), "clip-1", counter());
    expect(clip(draft, "clip-n1")).toMatchObject({ sourceStart: 0, duration: 4, start: 4 });
  });
});

describe("照片兩兩並排", () => {
  const photos = (count: number) => movie(Array.from({ length: count }, () => -3), WIDE);
  const portrait = (count: number) => sizes(Object.fromEntries(Array.from({ length: count }, (_, index) => [`asset-${index + 1}`, { width: 1080, height: 1440 }])));

  it("只挑連著的、方向相反的照片；影片、方向一樣的、已經並排的不算", () => {
    const doc = movie([-3, -3, 4, -3, -3, -3], WIDE);
    const media = sizes({ "asset-1": TALL, "asset-2": TALL, "asset-3": TALL, "asset-4": TALL, "asset-5": WIDE, "asset-6": TALL });
    expect(lonelyPhotos(viewOf(doc), media).map((run) => run.map(({ id }) => id))).toEqual([["clip-1", "clip-2"]]);
    const draft = new Draft(doc);
    expect(pairPhotos(draft, media)).toEqual({ photos: 2, groups: 1, notes: [] });
    expect(lonelyPhotos(draft.view, media)).toEqual([]);
    // 中間空著（電腦存的檔案才會有）：不是連著的，排在一起會把空白也吃掉。
    expect(lonelyPhotos(viewOf(edit(photos(2), { type: "insert_gap", at: 3, seconds: 1 })), portrait(2))).toEqual([]);
  });

  it("單數不會剩一張：五張排成兩張、三張", () => {
    const draft = new Draft(photos(5));
    const { groups } = pairPhotos(draft, portrait(5));
    expect(groups).toBe(2);
    expect(clipsOf(draft).map((item) => cellsOf(item).length)).toEqual([2, 3]);
    expect(shape(draft)).toEqual([["clip-1", 0, 3], ["clip-3", 3, 3]]);
  });

  it("加入時選「三個並排」：照選的順序，一組三個", () => {
    const draft = new Draft(photos(7));
    expect(groupClips(draft, clipsOf(draft), 3).groups).toBe(3);
    expect(clipsOf(draft).map((item) => cellsOf(item).map(({ asset }) => asset))).toEqual([["asset-1", "asset-2", "asset-3"], ["asset-4", "asset-5"], ["asset-6", "asset-7"]]);
    // 只選一張：沒有東西可以並排，照一般的放。
    expect(groupClips(new Draft(photos(1)), clipsOf(new Draft(photos(1))), 2).groups).toBe(0);
  });
});

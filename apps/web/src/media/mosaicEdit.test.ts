import { mosaicAt, type JsonObject } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import type { FaceTrace } from "./faceTrace";
import {
  doubtfulPlaces, dropItem, faceJobs, facesSought, hiddenFaces, hideFaces, keepFaces, keepSpot, mainFaces, mosaicItems, mosaicUsed, pathOf, picturesAt, settleDoubt, showOnly, spotSpan, timelineAt,
  unseenPictures, whereToLook, type FaceJob, type FacesFound,
} from "./mosaicEdit";
import { visualSegments } from "./plan";
import type { PathPoint } from "./spotTrail";
import { edit, fakeFace, movie, viewOf } from "./testing";

const find = (assetId: string, seen: [number, number][], ...faces: FaceTrace[]): FacesFound => ({ assetId, seen: seen.map(([from, to]) => ({ from, to })), faces });
const withFaces = (doc: JsonObject, ...found: FacesFound[]) => edit(doc, ...keepFaces(viewOf(doc), found));
const spansOf = (jobs: readonly FaceJob[]) => Object.fromEntries(jobs.map(({ asset, spans }) => [asset.id, spans.map(({ from, to }) => [Number(from.toFixed(3)), Number(to.toFixed(3))])]));
const faces = (doc: JsonObject) => mosaicItems(viewOf(doc), "face");
const idsOf = (doc: JsonObject) => faces(doc).map(({ track }) => track.id);

describe("哪些地方要找臉", () => {
  /** 一支 20 秒的影片，剪掉中間的 [a, b] 秒。 */
  const without = (a: number, b: number) => edit(movie([20]), { type: "smart_cut_clip", clipId: "clip-1", keepRanges: [{ start: 0, end: a }, { start: b, end: 20 }] });

  it("影片用到的每一段前後多看半秒；照片一張一次；聲音不看", () => {
    const doc = edit(movie([10, 6, -3]), { type: "trim_clip_start", clipId: "clip-1", seconds: 2 }, { type: "trim_clip_end", clipId: "clip-1", seconds: 3 });
    const view = viewOf(doc);
    expect(spansOf(unseenPictures(view))).toEqual({ "asset-1": [[2, 7]], "asset-2": [[0, 6]], "asset-3": [[0, 0]] });
    expect(spansOf(faceJobs(view))).toEqual({ "asset-1": [[1.5, 7.5]], "asset-2": [[0, 6.5]], "asset-3": [[0, 0]] });
    expect(facesSought(view)).toBe(false);
  });

  it("中間只剪掉一點點的連著看，同一張臉才不會剪一刀就多一張；剪掉很多的分開看", () => {
    expect(spansOf(faceJobs(viewOf(without(8, 10.9))))).toEqual({ "asset-1": [[0, 20.5]] });
    expect(spansOf(faceJobs(viewOf(without(8, 11.1))))).toEqual({ "asset-1": [[0, 8.5], [10.6, 20.5]] });
    // 要不要提醒「還沒找過」照真的用到的算，不算多看的。
    expect(spansOf(unseenPictures(viewOf(without(8, 10.9))))).toEqual({ "asset-1": [[0, 8], [10.9, 20]] });
  });

  it("找過的不用再找；之後片段拉長一點點還在多看的範圍裡，拉長很多才要再找，而且只找新的部分", () => {
    const short = edit(movie([20]), { type: "trim_clip_end", clipId: "clip-1", seconds: 12 });
    const jobs = faceJobs(viewOf(short));
    const doc = withFaces(short, { assetId: "asset-1", seen: jobs[0]!.spans, faces: [] });
    expect([facesSought(viewOf(doc)), unseenPictures(viewOf(doc)), faceJobs(viewOf(doc))]).toEqual([true, [], []]);
    const longer = (seconds: number) => viewOf(edit(doc, { type: "resize_clip", clipId: "clip-1", edge: "end", seconds }));
    expect(unseenPictures(longer(8.4))).toEqual([]);
    expect(spansOf(unseenPictures(longer(11)))).toEqual({ "asset-1": [[8.5, 11]] });
    expect(spansOf(faceJobs(longer(11)))).toEqual({ "asset-1": [[8.5, 11.5]] });
  });

  it("只剩前後多看的那一點點不算漏掉：不會為了半秒再叫使用者找一次", () => {
    const doc = withFaces(movie([10]), find("asset-1", [[0, 9.95]]));
    expect([unseenPictures(viewOf(doc)), faceJobs(viewOf(doc))]).toEqual([[], []]);
    // 後面真的有一段沒找過：只看那一段，前面剩下的半秒還是不用看。
    const more = edit(doc, { type: "smart_cut_clip", clipId: "clip-1", keepRanges: [{ start: 0, end: 5 }, { start: 9, end: 10 }] });
    const left = edit(more, { type: "set_asset_own", assetId: "asset-1", patch: { mosaic: { seen: [[0, 4.95]], tracks: [] } } });
    expect(spansOf(faceJobs(viewOf(left)))).toEqual({ "asset-1": [[8.5, 10.5]] });
  });

  it("並排的其他畫面、疊在上面的、去背後放在後面的照片都要找；同一個素材用好幾次合在一起", () => {
    const base = movie([6, 6, -3, 6, -3]);
    const doc = edit(base,
      { type: "delete_clip", clipId: "clip-5" }, { type: "delete_clip", clipId: "clip-4" }, { type: "delete_clip", clipId: "clip-3" },
      { type: "set_clip_own", clipId: "clip-1", patch: { side: { at: 0, others: [{ asset: "asset-4", shift: 0 }] } } },
      { type: "set_clip_own", clipId: "clip-2", patch: { cutout: "person", behind: { asset: "asset-5" } } },
      { type: "add_track", track: { id: "over", name: "over", kind: "video", locked: false, muted: false, clips: [] } },
      { type: "add_clip", clip: { ...(base.tracks as { clips: JsonObject[] }[])[0]!.clips[2]!, id: "sticker", trackId: "over", timelineStart: 1 } as never },
    );
    expect(Object.keys(spansOf(unseenPictures(viewOf(doc)))).sort()).toEqual(["asset-1", "asset-2", "asset-3", "asset-4", "asset-5"]);
  });

  it("只剩一段定格：停住的那一格也要找；定格在片頭也算", () => {
    const held = (at: number) => {
      const doc = edit(movie([10]), { type: "freeze_frame", clipId: "clip-1", at, seconds: 3, freezeId: "held", rightId: "right" });
      const others = viewOf(doc).tracks.flatMap(({ clips }) => clips).filter(({ id }) => id !== "held");
      return viewOf(edit(doc, ...others.map(({ id }) => ({ type: "ripple_delete_clip" as const, clipId: id }))));
    };
    const [job] = unseenPictures(held(4));
    expect(job!.spans[0]!.from).toBeLessThan(4);
    expect(job!.spans[0]!.to).toBeGreaterThan(4);
    expect(unseenPictures(held(0))).toHaveLength(1);
  });

  it("並排的另一支比較短，播完停在最後一格：看的是檔案最後面，不是檔案外面", () => {
    const doc = edit(movie([10, 3]), { type: "delete_clip", clipId: "clip-2" }, { type: "trim_clip_start", clipId: "clip-1", seconds: 6 },
      { type: "set_clip_own", clipId: "clip-1", patch: { side: { at: 0, others: [{ asset: "asset-2", shift: 0 }] } } });
    const [, other] = unseenPictures(viewOf(doc));
    expect([other!.asset.id, other!.spans[0]!.from, other!.spans[0]!.to]).toEqual(["asset-2", 2.85, 3.15]);
  });

  it("只框過車牌：有東西要遮，但不算找過臉", () => {
    const doc = edit(movie([4]), keepSpot(viewOf(movie([4])), "asset-1", { points: fakeFace(0, 4).points, at: 1, unsure: [] })!);
    expect([facesSought(viewOf(doc)), mosaicUsed(viewOf(doc)), mosaicUsed(viewOf(movie([4])))]).toEqual([false, true, false]);
  });
});

describe("播放頭這一刻可以框哪些畫面", () => {
  const at = (doc: JsonObject, time: number) => picturesAt(viewOf(doc), time).map(({ name, asset, at }) => [name, asset.id, Number(at.toFixed(3))]);

  it("素材的第幾秒照剪的、變速的算；照片是 0；停在片尾是最後一格；空的地方沒有", () => {
    const doc = edit(movie([10, -3]), { type: "trim_clip_start", clipId: "clip-1", seconds: 2 }, { type: "set_clip_speed", clipId: "clip-1", speed: { rate: 2 } });
    const start = viewOf(doc).tracks[0]!.clips[0]!.start;
    expect(at(doc, start + 1)).toEqual([["主畫面：1.mov", "asset-1", 4]]);
    const { duration } = viewOf(doc);
    expect(at(doc, duration)).toEqual([["主畫面：2.jpg", "asset-2", 0]]);
    expect(at(edit(movie([4, 4]), { type: "delete_clip", clipId: "clip-1" }), 2)).toEqual([]);
  });

  it("並排的每一格、疊在上面的、人後面的照片都列出來，看名字就知道是哪一個", () => {
    const base = movie([6, 6, -3]);
    const doc = edit(base,
      { type: "delete_clip", clipId: "clip-2" }, { type: "delete_clip", clipId: "clip-3" },
      { type: "add_track", track: { id: "over", name: "over", kind: "video", locked: false, muted: false, clips: [] } },
      { type: "add_clip", clip: { ...(base.tracks as { clips: JsonObject[] }[])[0]!.clips[2]!, id: "sticker", trackId: "over", timelineStart: 1 } as never },
      { type: "set_clip_own", clipId: "clip-1", patch: { side: { at: 1, others: [{ asset: "asset-2", shift: 0.5 }] } } },
    );
    expect(at(doc, 2)).toEqual([["並排的第 1 格：2.mov", "asset-2", 2.5], ["並排的第 2 格：1.mov", "asset-1", 2], ["疊在上面的：3.jpg", "asset-3", 0]]);
    const keys = picturesAt(viewOf(doc), 2).map(({ key }) => key);
    expect(new Set(keys).size).toBe(3);
    const cutout = edit(movie([6, -3]), { type: "delete_clip", clipId: "clip-2" }, { type: "set_clip_own", clipId: "clip-1", patch: { cutout: "person", behind: { asset: "asset-2" } } });
    expect(at(cutout, 2)).toEqual([["主畫面：1.mov", "asset-1", 2], ["人後面的照片：2.jpg", "asset-2", 0]]);
  });
});

describe("框起來的東西要跟哪一段", () => {
  const cut = (a: number, b: number) => viewOf(edit(movie([40]), { type: "smart_cut_clip", clipId: "clip-1", keepRanges: [{ start: 5, end: a }, { start: b, end: 35 }] }));
  const span = (view: ReturnType<typeof viewOf>, at: number) => spotSpan(view, view.assetById.get("asset-1")!, at);

  it("中間剪掉幾秒也接著跟，後面不用再框一次；剪掉很久的只跟框的那一段", () => {
    expect(span(cut(12, 21), 8)).toEqual({ from: 4.5, to: 35.5 });
    expect(span(cut(12, 23), 8)).toEqual({ from: 4.5, to: 12.5 });
    expect(span(cut(12, 23), 30)).toEqual({ from: 22.5, to: 35.5 });
  });

  it("框的那一格剛好在外面一點點：從那一格開始算", () => {
    expect(span(cut(12, 23), 35.6)).toEqual({ from: 22.5, to: 35.6 });
    expect(span(cut(12, 23), 3)).toEqual({ from: 3, to: 12.5 });
  });
});

describe("路徑只留需要的點", () => {
  const line = (count: number, x: (index: number) => number): PathPoint[] => Array.from({ length: count }, (_, index) => ({ time: index / 30, x: x(index), y: 0.5, width: 0.1, height: 0.1, angle: 0 }));

  it("直直走的只留頭尾；轉彎的地方留著，每一刻都差不到寬度的百分之三", () => {
    expect(pathOf(line(90, (index) => 0.2 + index * 0.005)).times).toHaveLength(2);
    const curve = line(300, (index) => 0.5 + 0.3 * Math.sin(index / 25));
    const path = pathOf(curve);
    expect(path.times.length).toBeLessThan(80);
    expect(path.times.length).toBeGreaterThan(10);
    expect(Math.max(...curve.map(({ time, x }) => Math.abs(mosaicAt(path, time)!.x - x)))).toBeLessThan(0.0031);
  });

  it("變大變小、轉了角度也算；只有一點的（照片）照樣存得下", () => {
    const grow = line(60, () => 0.5).map((point, index) => ({ ...point, height: index < 30 ? 0.1 : 0.1 + (index - 30) * 0.01 }));
    expect([...pathOf(grow).times].map((time) => Math.round(time * 30))).toEqual([0, 30, 59]);
    const turn = line(60, () => 0.5).map((point, index) => ({ ...point, angle: index < 30 ? 0 : (index - 30) * 0.02 }));
    expect([...pathOf(turn).times].map((time) => Math.round(time * 30))).toEqual([0, 30, 59]);
    expect([...pathOf(line(1, () => 0.5)).times]).toEqual([0]);
  });
});

describe("存進專案", () => {
  it("找到的臉存在素材上，一律先遮；再找一次會接在後面，代號不重複，找過的地方合在一起", () => {
    const once = withFaces(movie([10]), find("asset-1", [[0, 5]], fakeFace(1, 2), fakeFace(3, 4, { unsure: [[3, 3.5], [3.4, 3.8]] })));
    const asset = viewOf(once).assetById.get("asset-1")!;
    expect(asset.mosaic!.tracks.map(({ id, kind, off, best, unsure }) => ({ id, kind, off, best, unsure }))).toEqual([
      { id: "face-1", kind: "face", off: false, best: 1.5, unsure: [] }, { id: "face-2", kind: "face", off: false, best: 3.5, unsure: [[3, 3.8]] },
    ]);
    const twice = withFaces(once, find("asset-1", [[5, 10.5]], fakeFace(6, 7)));
    const { mosaic } = viewOf(twice).assetById.get("asset-1")!;
    expect([mosaic!.seen, mosaic!.tracks.map(({ id }) => id)]).toEqual([[[0, 10.5]], ["face-1", "face-2", "face-3"]]);
  });

  it("看完沒有臉也要記下來；素材已經不在了就略過", () => {
    const doc = movie([4]);
    expect(viewOf(withFaces(doc, find("asset-1", [[0, 4.5]]))).assetById.get("asset-1")!.mosaic).toEqual({ seen: [[0, 4.5]], tracks: [] });
    expect([keepFaces(viewOf(doc), [find("gone", [[0, 1]], fakeFace(0, 1))]), keepSpot(viewOf(doc), "gone", { points: fakeFace(0, 1).points, at: 0, unsure: [] })]).toEqual([[], null]);
  });

  it("框的東西拿掉之後，什麼都不剩就整個不留", () => {
    const doc = movie([4]);
    const framed = edit(doc, keepSpot(viewOf(doc), "asset-1", { points: fakeFace(0, 4).points, at: 1, unsure: [[1, 2]] })!);
    const [spot] = mosaicItems(viewOf(framed), "spot");
    expect([spot!.track.id, spot!.track.best, spot!.track.unsure]).toEqual(["spot-1", 1, [[1, 2]]]);
    expect(viewOf(edit(framed, dropItem(spot!))).assetById.get("asset-1")!.mosaic).toBeNull();
  });
});

describe("清單", () => {
  const doc = withFaces(movie([10, 6]), find("asset-1", [[0, 10]], fakeFace(0, 2, { height: 0.1 }), fakeFace(0, 9, { height: 0.3, x: 0.2 }), fakeFace(8, 9, { height: 0.12 })), find("asset-2", [[0, 6]], fakeFace(1, 5, { height: 0.2 })));

  it("又大又久的在前面；剪掉的那幾秒才有的不列", () => {
    expect(faces(doc).map(({ key, seconds }) => [key, seconds])).toEqual([["asset-1|face-2", 9], ["asset-2|face-1", 4], ["asset-1|face-1", 2], ["asset-1|face-3", 1]]);
    const cut = edit(doc, { type: "trim_clip_end", clipId: "clip-1", seconds: 4 });
    expect(faces(cut).map(({ key, seconds }) => [key, seconds])).toEqual([["asset-1|face-2", 6], ["asset-2|face-1", 4], ["asset-1|face-1", 2]]);
  });

  it("照片裡的臉沒有秒數，也要列", () => {
    const photo = withFaces(movie([-3]), find("asset-1", [[0, 0]], fakeFace(0, 0)));
    expect(faces(photo).map(({ key, seconds }) => [key, seconds])).toEqual([["asset-1|face-1", 0]]);
  });

  it("點「看」的時候跳到最清楚的那一刻；那一刻剪掉了就看留下來的地方；完全沒用到是 null", () => {
    const where = (one: JsonObject) => faces(one).map((item) => whereToLook(viewOf(one), item)!.toFixed(2));
    expect(where(doc)).toEqual(["4.50", "13.00", "1.00", "8.50"]);
    const cut = edit(doc, { type: "smart_cut_clip", clipId: "clip-1", keepRanges: [{ start: 0, end: 2 }, { start: 6, end: 10 }] });
    // face-2 最清楚的第 4.5 秒剪掉了：看它留下來的第一段的中間。
    expect(where(cut)[0]).toBe("1.00");
    const gone = edit(doc, { type: "delete_clip", clipId: "clip-1" });
    expect(whereToLook(viewOf(gone), faces(doc)[0]!)).toBeNull();
  });
});

describe("誰的臉要遮", () => {
  /** 主角一直在而且最大；路人只有兩張；另一支影片只有一個小小的路人。 */
  const doc = withFaces(movie([10, 6]), find("asset-1", [[0, 10]], fakeFace(0, 9, { height: 0.3 }), fakeFace(2, 4, { height: 0.1 }), fakeFace(5, 6, { height: 0.12 })), find("asset-2", [[0, 6]], fakeFace(1, 5, { height: 0.08 })));
  const shownOf = (one: JsonObject) => faces(one).filter(({ track }) => track.off).map(({ key }) => key);

  it("主角是出現時大多最大的那張臉；空景裡剛好最大的路人不算", () => {
    expect([...mainFaces(faces(doc))]).toEqual(["asset-1|face-1"]);
    expect([...mainFaces([])]).toEqual([]);
  });

  it("兩個人輪流出現在不同的時間：兩個都是主角；同時出現、差不多大的也不漏掉比較大的", () => {
    const turns = withFaces(movie([10]), find("asset-1", [[0, 10]], fakeFace(0, 4, { height: 0.3 }), fakeFace(5, 9, { height: 0.25 })));
    expect([...mainFaces(faces(turns))].sort()).toEqual(["asset-1|face-1", "asset-1|face-2"]);
    const both = withFaces(movie([10]), find("asset-1", [[0, 10]], fakeFace(0, 9, { height: 0.3 }), fakeFace(0, 9, { height: 0.29, x: 0.2 })));
    expect([...mainFaces(faces(both))]).toEqual(["asset-1|face-1"]);
  });

  it("全部、主角以外、都不遮，選了哪一個看得出來；自己點的是「自己點的」", () => {
    expect(hiddenFaces(faces(doc))).toBe("all");
    const others = edit(doc, ...hideFaces(faces(doc), "others"));
    expect([shownOf(others), hiddenFaces(faces(others))]).toEqual([["asset-1|face-1"], "others"]);
    const none = edit(others, ...hideFaces(faces(others), "none"));
    expect([shownOf(none).length, hiddenFaces(faces(none)), mosaicUsed(viewOf(none))]).toEqual([4, "none", false]);
    const picked = edit(doc, ...showOnly(faces(doc), new Set(["asset-1|face-2"])));
    expect([shownOf(picked), hiddenFaces(faces(picked))]).toEqual([["asset-1|face-2"], "custom"]);
    expect(shownOf(edit(picked, ...hideFaces(faces(picked), "all")))).toEqual([]);
  });

  it("只改有變的素材；路徑、沒把握的地方照原樣留著；剪掉的臉維持原本的選擇", () => {
    expect(showOnly(faces(doc), new Set()).length).toBe(0);
    expect(showOnly(faces(doc), new Set(["asset-2|face-1"])).map((command) => "assetId" in command && command.assetId)).toEqual(["asset-2"]);
    const before = viewOf(doc).assetById.get("asset-1")!.mosaic!.tracks.map(({ data }) => data);
    const after = viewOf(edit(doc, ...hideFaces(faces(doc), "none"))).assetById.get("asset-1")!.mosaic!.tracks.map(({ data }) => data);
    expect(after).toEqual(before.map((data) => ({ ...data, off: true })));
    // 第 5～6 秒剪掉了：那張臉不在清單上，之前選的「不遮」不會因為按了別的就變掉。
    const picked = edit(doc, ...showOnly(faces(doc), new Set(["asset-1|face-3"])), { type: "smart_cut_clip", clipId: "clip-1", keepRanges: [{ start: 0, end: 4.5 }, { start: 7, end: 10 }] });
    expect(idsOf(picked)).not.toContain("face-3");
    const all = edit(picked, ...showOnly(faces(picked), new Set(["asset-1|face-1"])));
    expect(viewOf(all).assetById.get("asset-1")!.mosaic!.tracks.map(({ off }) => off)).toEqual([true, false, true]);
  });
});

describe("素材的時間換成時間軸的時間", () => {
  const first = (doc: JsonObject) => visualSegments(viewOf(doc))[0]!;

  it("原速、加速、倒轉都對得回來；沒用到的地方停在最近的那一頭", () => {
    const plain = edit(movie([10]), { type: "trim_clip_start", clipId: "clip-1", seconds: 2 });
    const { start, end } = first(plain);
    expect(timelineAt(first(plain), 5)).toBeCloseTo(start + 3, 5);
    expect([timelineAt(first(plain), 0), timelineAt(first(plain), 50)].map((time) => time.toFixed(3))).toEqual([start, end].map((time) => time.toFixed(3)));
    const fast = edit(movie([10]), { type: "set_clip_speed", clipId: "clip-1", speed: { rate: 2 } });
    expect(timelineAt(first(fast), 6)).toBeCloseTo(3, 5);
    const back = edit(movie([10]), { type: "set_clip_speed", clipId: "clip-1", speed: { rate: 1, reverse: true } });
    expect(timelineAt(first(back), 3)).toBeCloseTo(7, 1);
  });
});

describe("要請使用者自己看的地方", () => {
  const places = (doc: JsonObject) => doubtfulPlaces(viewOf(doc)).map(({ from, to, about }) => [Number(from.toFixed(2)), Number(to.toFixed(2)), about.length]);
  const doc = withFaces(movie([10, 6]), find("asset-1", [[0, 10]], fakeFace(0, 9, { unsure: [[2, 3], [6, 6.1]] }), fakeFace(0, 9, { x: 0.2, unsure: [[3.5, 4]] })), find("asset-2", [[0, 6]], fakeFace(1, 5, { unsure: [[2, 3]] })));

  it("換成時間軸的秒數；太短的不列；靠近的合成一處", () => {
    expect(places(doc)).toEqual([[2, 4, 2], [12, 13, 1]]);
  });

  it("剪掉的、選了不遮的不列；同一段用兩次就列兩次", () => {
    expect(places(edit(doc, { type: "delete_clip", clipId: "clip-1" }))).toEqual([[12, 13, 1]]);
    expect(places(edit(doc, ...hideFaces(faces(doc), "none")))).toEqual([]);
    const twice = edit(doc, { type: "duplicate_clip", clipId: "clip-2", newClipId: "again" });
    expect(places(twice)).toEqual([[2, 4, 2], [12, 13, 1], [18, 19, 1]]);
  });

  it("剛好在那裡定格：整段停住的畫面都要看", () => {
    const held = edit(doc, { type: "freeze_frame", clipId: "clip-2", at: 12.5, seconds: 3, freezeId: "held", rightId: "right" });
    expect(places(held)).toEqual([[2, 4, 2], [12, 16, 3]]);
  });

  it("並排的另一支比較短，播完停在最後一格：最後那一格沒把握，就是一路到這一段結束都要看", () => {
    const side = edit(movie([10, 3]), { type: "delete_clip", clipId: "clip-2" }, { type: "set_clip_own", clipId: "clip-1", patch: { side: { at: 0, others: [{ asset: "asset-2", shift: 0 }] } } });
    expect(places(withFaces(side, find("asset-2", [[0, 3.5]], fakeFace(0, 3, { unsure: [[2, 3]] }))))).toEqual([[2, 10, 1]]);
    expect(places(withFaces(side, find("asset-2", [[0, 3.5]], fakeFace(0, 3, { unsure: [[1, 2]] }))))).toEqual([[1, 2, 1]]);
  });

  it("按了沒問題：只拿掉那個地方，其他的、路徑都不動", () => {
    const view = viewOf(doc);
    const settled = edit(doc, ...settleDoubt(doubtfulPlaces(view)[0]!));
    expect(places(settled)).toEqual([[12, 13, 1]]);
    // 太短沒列出來的那一段還留著：不是使用者看過的。
    expect(viewOf(settled).assetById.get("asset-1")!.mosaic!.tracks.map(({ unsure }) => unsure)).toEqual([[[6, 6.1]], []]);
    expect(viewOf(settled).assetById.get("asset-1")!.mosaic!.tracks.map(({ data }) => data.path)).toEqual(view.assetById.get("asset-1")!.mosaic!.tracks.map(({ data }) => data.path));
    expect(places(edit(settled, ...settleDoubt(doubtfulPlaces(viewOf(settled))[0]!)))).toEqual([]);
  });
});

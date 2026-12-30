import type { EditCommand } from "@cut/editor-core";
import { newMediaAsset, newTimelineClip, type JsonObject } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { Draft } from "./draft";
import type { Problem } from "./preflight";
import { coverage, quietFootageProblems, stillProblems } from "./stillShots";
import { edit, footage, movie, titleCommand, viewOf } from "./testing";

const caption = (id: string, start: number, duration: number): EditCommand => ({ type: "add_caption", caption: { id, text: "字幕", start, duration } });
/** 疊在上面的一支影片（子母畫面）。 */
const onTop = (start: number, duration: number): EditCommand[] => [
  { type: "add_track", track: { id: "track-top", name: "疊加", kind: "video", locked: false, muted: false, clips: [] } },
  { type: "import_asset", asset: newMediaAsset({ id: "asset-top", name: "top.mp4", kind: "video", duration, width: 1080, height: 1920 }) as never },
  { type: "add_clip", clip: newTimelineClip({ id: "top", assetId: "asset-top", trackId: "track-top", timelineStart: start, sourceStart: 0, duration, volume: 0 }) as never },
];
const run = (doc: JsonObject, problem: Problem) => {
  const draft = new Draft(doc);
  if (problem.fix?.how !== "edit") throw new Error("沒有辦法修");
  problem.fix.run(draft);
  return draft.view;
};
const motions = (doc: JsonObject, problem: Problem) => run(doc, problem).tracks.flatMap(({ clips }) => clips).map(({ motion }) => (motion ? [motion.from, motion.to] : null));

it("有東西的時間佔幾成：重疊的只算一次、超出去的不算", () => {
  expect(coverage([], { start: 0, end: 10 })).toBe(0);
  expect(coverage([{ start: 0, end: 4 }, { start: 2, end: 5 }, { start: 9, end: 20 }], { start: 0, end: 10 })).toBeCloseTo(0.6);
});

describe("照片停太久", () => {
  it("超過 6 秒才列；按一下慢慢推近，輪流推近、拉遠", () => {
    const doc = movie([-6, -8, 4, -7]);
    const problems = stillProblems(viewOf(doc));
    expect(problems.map(({ title, at, sure }) => [title, at, sure])).toEqual([["同一張照片停了 8.0 秒", 6, true], ["同一張照片停了 7.0 秒", 18, true]]);
    expect(motions(doc, problems[0]!)).toEqual([null, [1, 1.15], null, null]);
    expect(motions(doc, problems[1]!)).toEqual([null, null, null, [1.15, 1]]);
  });

  it("切成好幾段的同一張照片合起來算，推近接著推，不會一頓一頓的", () => {
    const doc = edit(movie([-9]), { type: "split_clip", clipId: "clip-1", at: 3, newClipId: "clip-b" });
    const [problem, ...others] = stillProblems(viewOf(doc));
    expect(others).toEqual([]);
    expect(problem!.title).toBe("同一張照片停了 9.0 秒");
    expect(motions(doc, problem!)).toEqual([[1, 1.05], [1.05, 1.15]]);
    // 切開之後擺法不一樣（一大一小）：看起來是兩個畫面。
    expect(stillProblems(viewOf(edit(doc, { type: "update_clip_transform", clipId: "clip-b", patch: { scale: 1.3 } }))).map(({ title }) => title)).toEqual([]);
  });

  it("已經在慢慢推近的、上面在播影片的不算；有字在換可以停到 10 秒", () => {
    const doc = movie([-9]);
    expect(stillProblems(viewOf(edit(doc, { type: "set_clip_own", clipId: "clip-1", patch: { motion: { from: 1, to: 1.2 } } })))).toEqual([]);
    expect(stillProblems(viewOf(edit(doc, caption("a", 0, 3), caption("b", 4, 4))))).toEqual([]);
    expect(stillProblems(viewOf(edit(doc, caption("a", 0, 3))))).toHaveLength(1);
    expect(stillProblems(viewOf(edit(movie([-12]), titleCommand("t", 0, 12))))).toHaveLength(1);
    expect(stillProblems(viewOf(edit(doc, ...onTop(1, 7))))).toEqual([]);
    expect(stillProblems(viewOf(edit(doc, ...onTop(1, 2))))).toHaveLength(1);
  });

  it("停住的畫面（定格）也算；影片不算", () => {
    const doc = edit(movie([10]), { type: "freeze_frame", clipId: "clip-1", at: 5, seconds: 8, freezeId: "hold", rightId: "rest" });
    expect(stillProblems(viewOf(doc)).map(({ title, at }) => [title, at])).toEqual([["停住的畫面停了 8.0 秒", 5]]);
    expect(stillProblems(viewOf(movie([30])))).toEqual([]);
  });

  it("電腦上加了動畫的手機不能改：說原因，不給按", () => {
    const doc = movie([-9]);
    const [track] = (doc.tracks as JsonObject[]).filter(({ id }) => id === "video-main");
    (track!.clips as JsonObject[])[0]!.keyframes = [{ id: "k", time: 0, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, easing: "linear" }];
    const [problem] = stillProblems(viewOf(doc));
    expect(problem!.fix).toBeNull();
    expect(problem!.why).toMatch(/電腦/);
  });
});

describe("影片裡什麼都沒動", () => {
  const quiet = (doc: JsonObject, seen = footage(60), speaking = 0) => quietFootageProblems(viewOf(doc), new Map(viewOf(doc).tracks.flatMap(({ clips }) => clips).map(({ id }) => [id, seen])), () => speaking);

  it("12 秒以上、東西和鏡頭都沒動才列，而且不自動幫忙改", () => {
    const [problem, ...others] = quiet(movie([4, 15]));
    expect(others).toEqual([]);
    expect(problem).toMatchObject({ title: "0:04.0 起 15 秒，畫面幾乎沒有動", at: 4, sure: false, fix: { label: "慢慢推近" } });
    expect(quiet(movie([11]))).toEqual([]);
  });

  it("有東西在動、鏡頭在走、有人在講話、有字幕、沒看過的都不列", () => {
    const doc = movie([15]);
    expect(quiet(doc, footage(60, (time) => time > 5 && time < 7))).toEqual([]);
    expect(quiet(doc, footage(60, undefined, undefined, () => 0.002))).toEqual([]);
    expect(quiet(doc, footage(60), 0.5)).toEqual([]);
    expect(quiet(edit(doc, caption("a", 0, 6)))).toEqual([]);
    expect(quiet(doc, footage(8))).toEqual([]);
    expect(quietFootageProblems(viewOf(doc), new Map(), () => 0)).toEqual([]);
  });

  it("動得很少的也是在動（坐著轉個頭）；中間有一段沒看到，不能說沒動", () => {
    const doc = movie([15]);
    const seen = footage(60);
    expect(quiet(doc, { ...seen, action: { ...seen.action, values: seen.action.values.map(() => 5) } })).toEqual([]);
    expect(quiet(doc, { ...seen, action: { ...seen.action, values: seen.action.values.map((value, index) => (index > 40 && index < 80 ? NaN : value)) } })).toEqual([]);
  });

  it("手拿著拍、晃來晃去但沒走遠，也算鏡頭有動；切開的同一段合起來算", () => {
    expect(quiet(movie([15]), footage(60, undefined, undefined, (time) => 0.03 * Math.sin(time * 9)))).toEqual([]);
    const split = edit(movie([16]), { type: "split_clip", clipId: "clip-1", at: 8, newClipId: "clip-b" });
    const [problem] = quiet(split);
    expect(problem!.title).toBe("0:00.0 起 16 秒，畫面幾乎沒有動");
    expect(motions(split, problem!)).toEqual([[1, 1.075], [1.075, 1.15]]);
  });
});

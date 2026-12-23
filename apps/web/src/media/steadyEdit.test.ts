import { steadyAt } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import { mergeSpans } from "./footage";
import type { CameraTrack } from "./steady";
import { steadyCommands, steadyFallsShort } from "./steadyEdit";
import { edit, movie, viewOf } from "./testing";

/** 一支 20 秒影片的鏡頭紀錄：shake 是手抖的大小（畫面寬度的幾倍）。 */
function camera(shake: number, seconds = 20): CameraTrack {
  const count = seconds * 30;
  const place = Array.from({ length: count }, (_, index) => Math.sin(index * 1.7) * shake);
  const x = Float64Array.from(place, (value, index) => (index ? value - place[index - 1]! : 0));
  return { times: Float64Array.from({ length: count }, (_, index) => index / 30), x, y: x.map((value) => value / 2), angle: new Float64Array(count), cuts: [], ratio: 16 / 9 };
}
const clipsOf = (doc: ReturnType<typeof movie>) => viewOf(doc).tracks.flatMap((track) => track.clips);
const same = (doc: ReturnType<typeof movie>, track: CameraTrack) => new Map(clipsOf(doc).map((clip) => [clip.id, track]));

describe("防手震的修改", () => {
  it("會晃的片段加上防手震，一次可以復原；再按一次同樣的強度不會多一筆；換強度會換掉", () => {
    const doc = movie([20]);
    const track = camera(0.01);
    const { commands, results } = steadyCommands(clipsOf(doc), same(doc, track), 1.1);
    expect([commands.length, results.get("clip-1")]).toEqual([1, "done"]);
    const steady = edit(doc, ...commands);
    expect(clipsOf(steady)[0]!.steady?.zoom).toBe(1.1);
    expect(steadyCommands(clipsOf(steady), same(steady, track), 1.1).commands).toEqual([]);
    const stronger = edit(steady, ...steadyCommands(clipsOf(steady), same(steady, track), 1.2).commands);
    expect(clipsOf(stronger)[0]!.steady?.zoom).toBe(1.2);
  });

  it("同一段影片剪開的幾段：一起算，接點前後移動的量接得上；每段只帶自己前後兩秒", () => {
    const doc = edit(movie([20]), { type: "split_clip", clipId: "clip-1", at: 10, newClipId: "right" });
    const track = camera(0.01);
    const cut = edit(doc, ...steadyCommands(clipsOf(doc), same(doc, track), 1.1).commands);
    const [left, right] = clipsOf(cut).map((clip) => clip.steady!) as [NonNullable<ReturnType<typeof clipsOf>[number]["steady"]>, NonNullable<ReturnType<typeof clipsOf>[number]["steady"]>];
    for (const time of [8.5, 9.99, 10, 11.5]) expect(steadyAt(left, time)).toEqual(steadyAt(right, time));
    expect([left.times.at(-1), right.times[0]].map((time) => Math.round(time! * 10) / 10)).toEqual([12, 8]);
  });

  it("本來就很穩、看不出鏡頭怎麼動的：不改，並說得出是哪一種；以前開過的拿掉", () => {
    const doc = movie([20]);
    const dark = camera(0.01);
    dark.x.fill(NaN, 1, 400);
    for (const [track, result] of [[camera(0.0001), "still"], [dark, "unclear"]] as const) {
      expect(steadyCommands(clipsOf(doc), same(doc, track), 1.1)).toEqual({ commands: [], results: new Map([["clip-1", result]]) });
    }
    const steady = edit(doc, ...steadyCommands(clipsOf(doc), same(doc, camera(0.01)), 1.1).commands);
    const { commands } = steadyCommands(clipsOf(steady), same(steady, camera(0)), 1.1);
    expect(edit(steady, ...commands)).toEqual(doc);
  });

  it("沒看過的片段（沒連結影片、解不開）不在結果裡", () => {
    const doc = movie([20, 5]);
    expect([...steadyCommands(clipsOf(doc), new Map([["clip-1", camera(0.01)]]), 1.1).results.keys()]).toEqual(["clip-1"]);
  });

  it("片段拉長超出看過的範圍：認得出來", () => {
    const doc = movie([20]);
    const steady = clipsOf(edit(doc, ...steadyCommands(clipsOf(doc), same(doc, camera(0.01, 10)), 1.1).commands))[0]!;
    expect(steadyFallsShort(steady)).toBe(true);
    expect(steadyFallsShort({ ...steady, sourceDuration: 10 })).toBe(false);
    expect(steadyFallsShort({ ...steady, sourceDuration: 10, steady: null })).toBe(false);
  });
});

it("重疊的幾段合成一段，只看一次", () => {
  expect(mergeSpans([{ from: 8, to: 12 }, { from: 0, to: 3 }, { from: 2, to: 5 }, { from: 9, to: 10 }])).toEqual([{ from: 0, to: 5 }, { from: 8, to: 12 }]);
  expect(mergeSpans([])).toEqual([]);
});

import type { JsonObject } from "@cut/project-adapter";
import { describe, expect, it } from "vitest";
import type { FaceTrace } from "./faceTrace";
import { mosaicProblems } from "./mosaicCheck";
import { hideFaces, keepFaces, mosaicItems } from "./mosaicEdit";
import { problemsOf, repair } from "./preflight";
import { Draft } from "./draft";
import { edit, fakeFace, measure, movie, viewOf } from "./testing";

const seen = (doc: JsonObject, assetId: string, to: number, ...faces: FaceTrace[]) => edit(doc, ...keepFaces(viewOf(doc), [{ assetId, seen: [{ from: 0, to }], faces }]));
const find = (doc: JsonObject) => mosaicProblems(viewOf(doc));

describe("輸出前檢查馬賽克", () => {
  it("沒用過馬賽克的不說：不能逼每個人都去找臉", () => {
    expect(find(movie([5, -3]))).toEqual([]);
  });

  it("後來才加進來、拉長的還沒找過：說多長、幾張照片，帶去找", () => {
    const doc = seen(movie([5, 3, -3, -2]), "asset-1", 5.5, fakeFace(1, 4));
    expect(find(doc)).toMatchObject([{ id: "faces-unseen", title: "有 3.0 秒、2 張照片還沒找過臉", at: null, sure: false, fix: { how: "go", tool: "mosaic" } }]);
    expect(find(seen(seen(seen(doc, "asset-2", 3.5), "asset-3", 0), "asset-4", 0))).toEqual([]);
  });

  it("只有一個地方可能沒遮好：看一眼，按一下就好；按了就不再提醒", () => {
    const doc = seen(movie([10]), "asset-1", 10.5, fakeFace(1, 9, { unsure: [[4, 5.5]] }));
    const [problem, ...others] = problemsOf(viewOf(doc), doc, measure, "level", null).filter(({ id }) => id.startsWith("mosaic"));
    expect(others).toEqual([]);
    expect(problem).toMatchObject({ title: "0:04.0 起有 1.5 秒，馬賽克可能沒遮好", sure: false, fix: { how: "edit" } });
    expect(problem!.at).toBeCloseTo(4, 5);
    const draft = new Draft(doc);
    repair(draft, [problem!.fix!]);
    expect(mosaicProblems(draft.view)).toEqual([]);
    expect(mosaicItems(draft.view, "face")).toHaveLength(1);
  });

  it("好幾個地方：合成一項，帶去一個一個看，不要把檢查的清單塞滿", () => {
    const doc = seen(movie([20]), "asset-1", 20.5, fakeFace(1, 19, { unsure: [[4, 5], [9, 10], [15, 16]] }));
    expect(find(doc)).toMatchObject([{ id: "mosaic-doubts", title: "有 3 個地方，馬賽克可能沒遮好", at: null, sure: false, fix: { how: "go", tool: "doubts" } }]);
    // 說不用遮的那張臉，跟丟了也不用提醒。
    expect(find(edit(doc, ...hideFaces(mosaicItems(viewOf(doc), "face"), "none")))).toEqual([]);
  });
});

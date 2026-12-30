import { describe, expect, it } from "vitest";
import { applyEdit, type EditCommand } from "@cut/editor-core";
import { buildView, createPhoneProject, type JsonObject } from "@cut/project-adapter";
import { PUNCH_SCALE, punchCommands, withPunchIn } from "./punch";

/** 一支 20 秒、一支 4 秒的影片（1080×1920）。 */
function phone(): JsonObject {
  let next = 0;
  return createPhoneProject([
    { name: "talk.MOV", duration: 20, width: 1080, height: 1920 },
    { name: "view.MOV", duration: 4, width: 1080, height: 1920 },
  ], { name: "測試", newId: () => `n${++next}` }).doc;
}

const main = (doc: JsonObject) => buildView(doc).tracks.find((track) => track.id === "video-main")!.clips;
const scales = (doc: JsonObject) => main(doc).map((clip) => clip.transform.scale);

/** 從講話的那段剪掉中間三處：四小段。 */
function cutTalk(doc: JsonObject): EditCommand {
  return {
    type: "batch",
    label: "剪掉空白",
    commands: [{ type: "smart_cut_clip", clipId: main(doc)[0]!.id, keepRanges: [{ start: 0, end: 4 }, { start: 5, end: 9 }, { start: 10, end: 14 }, { start: 15, end: 20 }] }],
  };
}

describe("剪開的地方一大一小", () => {
  it("同一支影片剪開的每個接點輪流放大；別的影片不動；和剪的動作是同一筆", () => {
    const doc = phone();
    const command = withPunchIn(doc, buildView(doc), cutTalk(doc));
    expect(command.type === "batch" && command.label).toBe("剪掉空白");
    const next = applyEdit(doc, command).doc;
    expect(scales(next)).toEqual([1, PUNCH_SCALE, 1, PUNCH_SCALE, 1]);
    // 畫面中心上方一成的那一點不動：放大後往下移 0.1 ×（倍數 − 1）× 高。
    expect(main(next)[1]!.transform).toMatchObject({ x: 0, y: 28.8, scale: PUNCH_SCALE });
  });

  it("做第二次不會再變：已經不一樣大的接點不動", () => {
    const doc = phone();
    const next = applyEdit(doc, withPunchIn(doc, buildView(doc), cutTalk(doc))).doc;
    expect(punchCommands(buildView(next))).toEqual([]);
  });

  it("只切開、沒有剪掉中間的不處理（畫面本來就連著）", () => {
    const doc = phone();
    const split = applyEdit(doc, { type: "split_clip", clipId: main(doc)[0]!.id, at: 6 }).doc;
    expect(punchCommands(buildView(split))).toEqual([]);
  });

  it("自己放大過的片段照它的比例再放大；只處理指定片段附近的接點", () => {
    const doc = phone();
    const cut = applyEdit(doc, cutTalk(doc)).doc;
    const ids = main(cut).map((clip) => clip.id);
    const framed = ids.slice(0, 4).reduce((current, clipId) => applyEdit(current, { type: "update_clip_transform", clipId, patch: { scale: 2 } }).doc, cut);
    const commands = punchCommands(buildView(framed), new Set([ids[1]!]));
    const next = commands.reduce((current, command) => applyEdit(current, command).doc, framed);
    // 第 3、4 段之間的接點沒有指定到（不是這次剪出來的）：照舊。
    expect(scales(next)).toEqual([2, 2 * PUNCH_SCALE, 2, 2, 1]);
    expect(punchCommands(buildView(framed), new Set([ids[4]!]))).toEqual([]);
  });

  it("並排的不放大：旁邊那個畫面、中間的線會被推出去", () => {
    const doc = phone();
    const [talk, view] = main(doc);
    const beside = applyEdit(doc, { type: "set_clip_own", clipId: talk!.id, patch: { side: { at: 0, others: [{ asset: view!.assetId, shift: 0 }] } } }).doc;
    expect(scales(applyEdit(beside, withPunchIn(beside, buildView(beside), cutTalk(beside))).doc)).toEqual([1, 1, 1, 1, 1]);
  });

  it("剪不了的批次原樣交回，由真正執行的地方說明原因", () => {
    const doc = phone();
    const broken: EditCommand = { type: "batch", label: "剪", commands: [{ type: "smart_cut_clip", clipId: "沒有這段", keepRanges: [{ start: 0, end: 1 }] }] };
    expect(withPunchIn(doc, buildView(doc), broken)).toBe(broken);
  });
});

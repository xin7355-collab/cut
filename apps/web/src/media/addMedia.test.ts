import { describe, expect, it } from "vitest";
import { asObjects, buildView, createPhoneProject, parseEditkinText, serializeEditkin, validateEditable, type JsonObject } from "@cut/project-adapter";
import { applyEdit } from "@cut/editor-core";
import { planMusic, planVisual, type PickedMedia } from "./addMedia";
import type { MediaInfo } from "./library";

/** 兩支影片接在主軌：0～3 秒、3～5 秒（30 fps）。 */
function phone(): JsonObject {
  let next = 0;
  return createPhoneProject([
    { name: "a.MOV", duration: 3, width: 1080, height: 1920 },
    { name: "b.MOV", duration: 2, width: 1080, height: 1920 },
  ], { name: "測試", newId: () => `n${++next}` }).doc;
}

function info(kind: MediaInfo["kind"], duration: number, patch: Partial<MediaInfo> = {}): MediaInfo {
  const visual = kind !== "audio";
  return {
    kind, duration, startTime: 0, width: visual ? 1080 : null, height: visual ? 1920 : null,
    videoCodec: kind === "video" ? "avc" : null, videoDecodable: kind === "video", audioCodec: kind === "image" ? null : "aac", audioDecodable: kind !== "image", ...patch,
  };
}

function ids() {
  let next = 0;
  return () => `t${++next}`;
}

function clipsOn(doc: JsonObject, trackId: string): Array<[string, number, number, number]> {
  const track = asObjects(doc.tracks).find((item) => item.id === trackId)!;
  return asObjects(track.clips).map((clip) => [String(clip.assetId), clip.timelineStart as number, clip.duration as number, clip.volume as number]);
}

describe("planVisual（加影片、照片）", () => {
  it("照選的順序接在主畫面最後面、時間是整數格；聲音檔與解不開的影片列出原因；一次加完可以一次復原", () => {
    const doc = phone();
    const picked: PickedMedia[] = [
      { name: "c.MOV", info: info("video", 2.51) },
      { name: "song.m4a", info: info("audio", 60) },
      { name: "IMG_0005.JPG", info: info("image", 5) },
      { name: "hevc.MOV", info: info("video", 4, { videoDecodable: false }) },
    ];
    const plan = planVisual(buildView(doc), picked, { photoSeconds: 3, newId: ids() });
    expect(plan.problems.map((problem) => problem.name)).toEqual(["song.m4a", "hevc.MOV"]);
    expect(plan).toMatchObject({ videos: 1, photos: 1, added: [{ assetId: "asset-t1", index: 0 }, { assetId: "asset-t3", index: 2 }] });
    expect(plan.command).toMatchObject({ type: "batch", label: "加入影片和照片" });
    const next = applyEdit(doc, plan.command!).doc;
    // 2.51 秒的影片只放得下 75 格（2.5 秒）；照片從 7.5 秒開始放 3 秒。
    expect(clipsOn(next, "video-main").slice(2)).toEqual([["asset-t1", 5, 2.5, 1], ["asset-t3", 7.5, 3, 1]]);
    expect(asObjects(next.assets).at(-1)).toEqual({ id: "asset-t3", name: "IMG_0005.JPG", kind: "image", uri: "IMG_0005.JPG", duration: 5, width: 1080, height: 1920 });
    expect(validateEditable(next).filter((issue) => issue.level === "error")).toEqual([]);
    expect(parseEditkinText(serializeEditkin(next)).ok).toBe(true);
  });

  it("照片最長 5 秒（Editkin 匯入照片的長度）；全部不能用時不產生動作", () => {
    const view = buildView(phone());
    const long = planVisual(view, [{ name: "p.JPG", info: info("image", 5) }], { photoSeconds: 10, newId: ids() });
    expect(applyEdit(phone(), long.command!).doc).toBeTruthy();
    expect((long.command as { commands: Array<{ type: string; clip?: JsonObject }> }).commands[1]!.clip!.duration).toBe(5);
    const none = planVisual(view, [{ name: "x.mp3", info: info("audio", 3) }], { photoSeconds: 3 });
    expect(none.command).toBeNull();
    expect(none.problems).toHaveLength(1);
  });
});

describe("planVisual：插在播放頭的位置", () => {
  const photo: PickedMedia[] = [{ name: "p.JPG", info: info("image", 5) }];

  it("播放頭在片段中間：切開那一段、插進去、後面往後移（字幕也是），一次可以復原", () => {
    const doc = phone();
    doc.captions = [
      { id: "c1", text: "前面", start: 0.2, duration: 0.5 },
      { id: "c2", text: "後面", start: 3.5, duration: 1 },
    ];
    const plan = planVisual(buildView(doc), photo, { photoSeconds: 2, at: 1.011, newId: ids() });
    expect(plan.insertedAt).toBe(1);
    const next = applyEdit(doc, plan.command!).doc;
    const [first, inserted, rest, last] = clipsOn(next, "video-main");
    expect([first![1], first![2]]).toEqual([0, 1]);
    expect([inserted![0], inserted![1], inserted![2]]).toEqual(["asset-t1", 1, 2]);
    expect([rest![1], rest![2]]).toEqual([3, 2]);
    expect(last![1]).toBe(5);
    expect(asObjects(next.captions).map((caption) => caption.start)).toEqual([0.2, 5.5]);
    expect(validateEditable(next).filter((issue) => issue.level === "error")).toEqual([]);
  });

  it("播放頭在接縫上：不切片段；原本的轉場留在插入那段的前面", () => {
    const base = phone();
    const ends = clipsOn(base, "video-main");
    expect(ends).toHaveLength(2);
    const [left, right] = buildView(base).tracks.find((track) => track.id === "video-main")!.clips;
    const doc = applyEdit(base, {
      type: "batch",
      label: "轉場",
      commands: [
        { type: "set_clip_creative", clipId: left!.id, patch: { transitionOut: { presetId: "luma_fade", duration: 0.35 } } },
        { type: "set_clip_creative", clipId: right!.id, patch: { transitionIn: { presetId: "luma_fade", duration: 0.35 } } },
      ],
    }).doc;
    const plan = planVisual(buildView(doc), photo, { photoSeconds: 2, at: 3, newId: ids() });
    const next = buildView(applyEdit(doc, plan.command!).doc).tracks.find((track) => track.id === "video-main")!.clips;
    expect(next.map((clip) => [clip.start, clip.end])).toEqual([[0, 3], [3, 5], [5, 7]]);
    expect(next.map((clip) => [clip.transitionIn?.presetId ?? null, clip.transitionOut?.presetId ?? null])).toEqual([[null, "luma_fade"], ["luma_fade", null], [null, null]]);
  });

  it("播放頭在最後面（或影片結束之後）：接在最後面，不留黑畫面", () => {
    const plan = planVisual(buildView(phone()), photo, { photoSeconds: 2, at: 5, newId: ids() });
    expect(plan.insertedAt).toBeNull();
    expect(clipsOn(applyEdit(phone(), plan.command!).doc, "video-main").at(-1)!.slice(1, 3)).toEqual([5, 2]);
  });
});

describe("planMusic（加背景音樂）", () => {
  it("從開頭放到影片結尾，比影片長的部分切掉；音量照選的", () => {
    const doc = phone();
    const plan = planMusic(buildView(doc), { name: "song.m4a", info: info("audio", 60) }, { start: 0, volume: 0.3, newId: ids() });
    expect(plan).toMatchObject({ ok: true, start: 0, duration: 5, trimmed: true, silentTail: 0 });
    if (!plan.ok) throw new Error(plan.error);
    const next = applyEdit(doc, plan.command).doc;
    expect(clipsOn(next, "audio-main")).toEqual([["asset-t1", 0, 5, 0.3]]);
    // 標成 Editkin 的背景音樂：輸出時（手機、電腦版都一樣）頭尾淡入淡出、有人講話時壓低。
    expect(buildView(next).assetById.get("asset-t1")?.role).toBe("background-music");
  });

  it("從播放頭開始、音樂比影片短：放完為止，並算出後面幾秒沒有音樂", () => {
    const plan = planMusic(buildView(phone()), { name: "short.mp3", info: info("audio", 2.01) }, { start: 1.01, volume: 0.5, newId: ids() });
    expect(plan).toMatchObject({ ok: true, start: 1, duration: 2, trimmed: false, silentTail: 2 });
  });

  it("後面已經有一段音樂時放到它之前；起點落在音樂上、在影片最後、選到照片或沒聲音的影片時說明原因", () => {
    const doc = phone();
    const first = planMusic(buildView(doc), { name: "a.m4a", info: info("audio", 60) }, { start: 3, volume: 0.3, newId: ids() });
    if (!first.ok) throw new Error(first.error);
    const withMusic = applyEdit(doc, first.command).doc;
    const view = buildView(withMusic);
    const before = planMusic(view, { name: "b.m4a", info: info("audio", 60) }, { start: 0, volume: 0.3, newId: ids() });
    expect(before).toMatchObject({ ok: true, duration: 3, silentTail: 0 });
    expect(planMusic(view, { name: "c.m4a", info: info("audio", 60) }, { start: 4, volume: 0.3 })).toMatchObject({ ok: false, error: expect.stringContaining("已經有音樂") });
    expect(planMusic(buildView(doc), { name: "c.m4a", info: info("audio", 60) }, { start: 5, volume: 0.3 })).toMatchObject({ ok: false, error: expect.stringContaining("最後面") });
    expect(planMusic(view, { name: "p.JPG", info: info("image", 5) }, { start: 0, volume: 0.3 })).toMatchObject({ ok: false, error: expect.stringContaining("沒有聲音") });
    expect(planMusic(view, { name: "mute.MOV", info: info("video", 5, { audioCodec: null }) }, { start: 0, volume: 0.3 })).toMatchObject({ ok: false });
  });
});

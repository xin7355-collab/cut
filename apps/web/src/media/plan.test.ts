import { describe, expect, it } from "vitest";
import { buildView, createPhoneProject, parseEditkinText, type JsonObject } from "@cut/project-adapter";
import { fixtureText } from "@cut/project-adapter/testing";
import { buildRenderPlan, estimateBytes, mainVideoTrack, outputSize, segmentIndexAt, sourceTimeAt, videoBitrate, videoSegments, type Segment } from "./plan";

function fixture(name: string): JsonObject {
  const parsed = parseEditkinText(fixtureText(name));
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.doc;
}

function phoneDoc(): JsonObject {
  return createPhoneProject([
    { name: "a.mov", duration: 3, width: 1080, height: 1920 },
    { name: "b.mov", duration: 2, width: 1080, height: 1920 },
  ], { name: "手機", now: new Date("2026-12-05T00:00:00Z") }).doc;
}

describe("buildRenderPlan", () => {
  it("手機建立的專案：兩段影片、聲音就是影片自己的聲音、沒有做不到的效果；連結後就沒有缺檔", () => {
    const doc = phoneDoc();
    const view = buildView(doc);
    const empty = buildRenderPlan(doc, view, new Set());
    expect(empty.video.map((segment) => [segment.start, segment.end])).toEqual([[0, 3], [3, 5]]);
    expect(empty.audio.map((segment) => [segment.start, segment.volume])).toEqual([[0, 1], [3, 1]]);
    expect(empty.warnings).toEqual([]);
    expect(empty.missingVideo.map((asset) => asset.name)).toEqual(["a.mov", "b.mov"]);
    expect(empty).toMatchObject({ width: 1080, height: 1920, fps: 30, duration: 5, frameCount: 150 });
    const linked = buildRenderPlan(doc, view, new Set(view.assets.map((asset) => asset.id)));
    expect(linked.missingVideo).toEqual([]);
    expect(linked.missingAudio).toEqual([]);
  });

  it("電腦做的澎湖專案：背景音樂照音量混進來；缺音樂只提醒、缺影片才擋；轉場與調色列成提醒", () => {
    const doc = fixture("penghu-trip.editkin.json");
    const view = buildView(doc);
    const plan = buildRenderPlan(doc, view, new Set(["asset-beach", "asset-boat", "asset-sunset"]));
    expect(plan.video.map((segment) => segment.clipId)).toEqual(["clip-beach", "clip-boat", "clip-sunset"]);
    expect(plan.audio.map((segment) => [segment.clipId, segment.volume])).toEqual([["clip-beach", 1], ["clip-music", 0.6], ["clip-boat", 1], ["clip-sunset", 1]]);
    expect(plan.missingVideo).toEqual([]);
    expect(plan.missingAudio.map((asset) => asset.name)).toEqual(["summer.mp3"]);
    expect(plan.warnings).toEqual(["2 個片段有調色、特效、轉場、遮罩或動畫，手機輸出時這些效果不會出現。"]);
    expect(plan.captions).toHaveLength(4);
    expect(plan.captionStyle?.fontSize).toBe(54);
  });

  it("進階專案：只輸出主畫面軌，疊加的畫面軌、動畫都列成提醒", () => {
    const doc = fixture("advanced.editkin.json");
    const view = buildView(doc);
    expect(mainVideoTrack(view)?.id).toBe("video-main");
    const plan = buildRenderPlan(doc, view, new Set());
    expect(plan.video.map((segment) => segment.clipId)).toEqual(["clip-plain", "clip-animated"]);
    expect(plan.warnings).toEqual([
      "另外 2 條畫面軌（疊在主畫面上的畫面）不會輸出。",
      "1 個片段有調色、特效、轉場、遮罩或動畫，手機輸出時這些效果不會出現。",
    ]);
  });

  it("靜音的軌道、音量 0 的片段不混音", () => {
    const doc = fixture("penghu-trip.editkin.json");
    const tracks = (doc.tracks as JsonObject[]).map((track) => (track.id === "audio-main" ? { ...track, muted: true } : track));
    const view = buildView({ ...doc, tracks });
    expect(buildRenderPlan({ ...doc, tracks }, view, new Set()).audio.map((segment) => segment.clipId)).toEqual(["clip-beach", "clip-boat", "clip-sunset"]);
    const quiet = (doc.tracks as JsonObject[]).map((track) => (track.id === "video-main" ? { ...track, clips: (track.clips as JsonObject[]).map((clip) => ({ ...clip, volume: 0 })) } : track));
    expect(buildRenderPlan({ ...doc, tracks: quiet }, buildView({ ...doc, tracks: quiet }), new Set()).audio.map((segment) => segment.clipId)).toEqual(["clip-music"]);
  });

  it("主畫面軌是靜音時，影片自己的聲音不混", () => {
    const doc = phoneDoc();
    const tracks = (doc.tracks as JsonObject[]).map((track) => (track.id === "video-main" ? { ...track, muted: true } : track));
    expect(buildRenderPlan({ ...doc, tracks }, buildView({ ...doc, tracks }), new Set()).audio).toEqual([]);
  });
});

describe("segmentIndexAt／sourceTimeAt", () => {
  const segments: Segment[] = [
    { clipId: "a", assetId: "x", start: 0, end: 2, sourceStart: 5 },
    { clipId: "b", assetId: "y", start: 2, end: 3, sourceStart: 0 },
    { clipId: "c", assetId: "x", start: 4, end: 5, sourceStart: 1 },
  ];

  it("開頭算、結尾不算，空隙與範圍外是 -1", () => {
    expect([0, 1.999, 2, 2.5, 3, 3.5, 4, 4.999, 5, -1].map((time) => segmentIndexAt(segments, time))).toEqual([0, 0, 1, 1, -1, -1, 2, 2, -1, -1]);
    // 浮點誤差：1.9999999999 秒（其實就是第 60 格）算下一段，不會多畫一格舊畫面。
    expect(segmentIndexAt(segments, 2 - 1e-9)).toBe(1);
  });

  it("帶提示從中間往後找，結果和從頭找一樣；提示錯了也不會出錯", () => {
    let hint = 0;
    for (let frame = 0; frame <= 150; frame += 1) {
      const time = frame / 30;
      const found = segmentIndexAt(segments, time, hint);
      expect(found).toBe(segmentIndexAt(segments, time));
      if (found >= 0) hint = found;
    }
    expect(segmentIndexAt(segments, 0.5, 2)).toBe(0);
    expect(segmentIndexAt(segments, 0.5, 99)).toBe(0);
  });

  it("素材時間 = sourceStart + 進入片段的秒數", () => {
    expect(sourceTimeAt(segments[0]!, 1.5)).toBe(6.5);
    expect(sourceTimeAt(segments[2]!, 4.25)).toBe(1.25);
  });

  it("videoSegments 依時間排序、略過圖片與長度 0 的片段", () => {
    const view = buildView(fixture("advanced.editkin.json"));
    expect(videoSegments(view).map((segment) => segment.clipId)).toEqual(["clip-plain", "clip-animated"]);
  });
});

describe("outputSize／videoBitrate／estimateBytes", () => {
  it("短邊縮到 1080 或 720、不放大、寬高是偶數", () => {
    expect(outputSize(1920, 1080, "1080p")).toEqual({ width: 1920, height: 1080 });
    expect(outputSize(1920, 1080, "720p")).toEqual({ width: 1280, height: 720 });
    expect(outputSize(1080, 1920, "720p")).toEqual({ width: 720, height: 1280 });
    expect(outputSize(1080, 1080, "720p")).toEqual({ width: 720, height: 720 });
    expect(outputSize(3840, 2160, "1080p")).toEqual({ width: 1920, height: 1080 });
    expect(outputSize(640, 360, "1080p")).toEqual({ width: 640, height: 360 });
    const odd = outputSize(1001, 563, "1080p");
    expect(odd.width % 2).toBe(0);
    expect(odd.height % 2).toBe(0);
  });

  it("位元率：1080p30 約 10 Mbps、720p30 約 4.4 Mbps，上下限有擋", () => {
    expect(videoBitrate({ width: 1920, height: 1080 }, 30)).toBe(9_953_280);
    expect(videoBitrate({ width: 1280, height: 720 }, 30)).toBe(4_423_680);
    expect(videoBitrate({ width: 160, height: 90 }, 30)).toBe(1_000_000);
    expect(videoBitrate({ width: 3840, height: 2160 }, 60)).toBe(20_000_000);
  });

  it("檔案大小估計：1 分鐘 1080p 含聲音約 80 MB", () => {
    const bytes = estimateBytes({ duration: 60, width: 1920, height: 1080, fps: 30 }, "1080p", true);
    expect(bytes).toBe(Math.round((((9_953_280 + 160_000) * 60) / 8) * 1.05));
    expect(estimateBytes({ duration: 60, width: 1920, height: 1080, fps: 30 }, "720p", false)).toBeLessThan(bytes / 2);
  });
});

import { describe, expect, it } from "vitest";
import { applyEdit, NEUTRAL_COLOR, type ClipOwnPatch, type EditCommand } from "@cut/editor-core";
import { asObjects, BACKGROUND_MUSIC_ROLE, buildView, chromaKeyJson, createPhoneProject, DEFAULT_KEYS, DEFAULT_MOSAIC, mosaicPathJson, NARRATION_ROLE, newTimelineClip, parseEditkinText, SOUND_EFFECT_ROLE, steadyJson, type JsonObject } from "@cut/project-adapter";
import { fixtureText } from "@cut/project-adapter/testing";
import { behindPhotoOf, besideOf, buildRenderPlan, clipSizeOf, companionsOf, estimateBytes, isCutOut, mainVideoTrack, outputSize, overlaySegments, segmentIndexAt, sourceTimeAt, speechOf, trackSounds, videoBitrate, visualSegments, type Segment } from "./plan";
import { edit, movie, soundCommands } from "./testing";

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

  it("電腦做的澎湖專案：背景音樂照音量混進來；缺音樂只提醒、缺影片才擋；濾鏡樣式與手機不認得的轉場列成提醒", () => {
    const doc = fixture("penghu-trip.editkin.json");
    const view = buildView(doc);
    const plan = buildRenderPlan(doc, view, new Set(["asset-beach", "asset-boat", "asset-sunset"]));
    expect(plan.video.map((segment) => segment.clipId)).toEqual(["clip-beach", "clip-boat", "clip-sunset"]);
    expect(plan.audio.map((segment) => [segment.clipId, segment.volume])).toEqual([["clip-beach", 1], ["clip-music", 0.6], ["clip-boat", 1], ["clip-sunset", 1]]);
    expect(plan.missingVideo).toEqual([]);
    expect(plan.missingAudio.map((asset) => asset.name)).toEqual(["summer.mp3"]);
    // clip-sunset 的濾鏡（lookPresetId）做不到；兩邊的 cross_dissolve 不是 Editkin 0.15 內建的樣式，手機不知道怎麼畫。
    expect(plan.warnings).toEqual([
      "1 個片段有電腦版的濾鏡樣式、特效、遮罩、圖層混合、父子圖層連動或動畫，手機輸出時這些效果不會出現。",
      "2 個轉場是手機不認得的樣式（cross_dissolve），輸出時那裡會直接切換。",
    ]);
    expect(plan.video.every((segment) => segment.transitions === undefined)).toBe(true);
    expect(plan.captions).toHaveLength(4);
    expect(plan.captionStyle?.fontSize).toBe(54);
  });

  it("進階專案：疊加的畫面軌照軌道順序輸出，動畫、父子圖層列成提醒", () => {
    const doc = fixture("advanced.editkin.json");
    const view = buildView(doc);
    expect(mainVideoTrack(view)?.id).toBe("video-main");
    const plan = buildRenderPlan(doc, view, new Set(["asset-main", "asset-logo"]));
    expect(plan.video.map((segment) => segment.clipId)).toEqual(["clip-plain", "clip-animated"]);
    expect(plan.overlays.map((segments) => segments.map((segment) => [segment.clipId, segment.kind, segment.start, segment.end]))).toEqual([
      [["clip-logo", "image", 1, 4]], [["clip-locked", "video", 0, 2]],
    ]);
    // 主畫面的 clip-animated（關鍵影格）與疊加的 clip-logo（跟著父圖層）。
    expect(plan.warnings).toEqual(["2 個片段有電腦版的濾鏡樣式、特效、遮罩、圖層混合、父子圖層連動或動畫，手機輸出時這些效果不會出現。"]);
  });

  it("疊加的畫面：沒連結的跳過、只提醒，不擋輸出；靜音的軌道不畫也不出聲；它的聲音照音量混進來", () => {
    const doc = fixture("advanced.editkin.json");
    const partial = buildRenderPlan(doc, buildView(doc), new Set(["asset-main"]));
    expect(partial.overlays.map((segments) => segments.map((segment) => segment.clipId))).toEqual([["clip-locked"]]);
    expect(partial.missingOverlays.map((asset) => asset.name)).toEqual(["logo.png"]);
    expect(partial.missingVideo).toEqual([]);
    // 圖片沒有聲音；主畫面兩段＋疊加的影片一段。
    expect(partial.audio.map((segment) => segment.clipId).sort()).toEqual(["clip-animated", "clip-locked", "clip-plain"]);
    const muted = { ...doc, tracks: asObjects(doc.tracks).map((track) => (track.id === "video-locked" ? { ...track, muted: true } : track)) };
    const quiet = buildRenderPlan(muted, buildView(muted), new Set(["asset-main", "asset-logo"]));
    expect(quiet.overlays.map((segments) => segments.map((segment) => segment.clipId))).toEqual([["clip-logo"]]);
    expect(quiet.audio.map((segment) => segment.clipId)).toEqual(["clip-plain", "clip-animated"]);
  });

  it("在電腦上關掉的圖層、調整圖層、控制圖層：不畫也不出聲（和 Editkin 0.15 一樣）；關掉的不用提醒，調整圖層、混合模式要提醒", () => {
    const base = fixture("advanced.editkin.json");
    const plain = { enabled: true, blendMode: "normal", role: "content" };
    const withLayer = (layer: JsonObject) => {
      const doc = {
        ...base,
        tracks: asObjects(base.tracks).filter((track) => track.id !== "video-overlay").map((track) => ({
          ...track, clips: asObjects(track.clips).filter((clip) => clip.id !== "clip-animated").map((clip) => (clip.id === "clip-locked" ? { ...clip, layer: { ...plain, ...layer } } : clip)),
        })),
      };
      const plan = buildRenderPlan(doc, buildView(doc), new Set(["asset-main"]));
      return { drawn: plan.overlays.flat().map((segment) => segment.clipId), heard: plan.audio.map((segment) => segment.clipId), warnings: plan.warnings.length };
    };
    expect(withLayer({})).toEqual({ drawn: ["clip-locked"], heard: ["clip-plain", "clip-locked"], warnings: 0 });
    expect(withLayer({ enabled: false, blendMode: "multiply" })).toEqual({ drawn: [], heard: ["clip-plain"], warnings: 0 });
    expect(withLayer({ role: "controller" })).toEqual({ drawn: [], heard: ["clip-plain"], warnings: 0 });
    expect(withLayer({ role: "adjustment" })).toEqual({ drawn: [], heard: ["clip-plain"], warnings: 1 });
    expect(withLayer({ blendMode: "screen" })).toEqual({ drawn: ["clip-locked"], heard: ["clip-plain", "clip-locked"], warnings: 1 });
  });

  it("濾鏡／調色：帶進畫面片段（輸出與預覽照著畫），不列成提醒；有關鍵影格動畫的片段不畫調色", () => {
    const doc = phoneDoc();
    const [first, second] = mainVideoTrack(buildView(doc))!.clips;
    const next = applyEdit(doc, { type: "set_clip_color", clipId: first!.id, patch: { saturation: 0, contrast: 1.15 } }).doc;
    const plan = buildRenderPlan(next, buildView(next), new Set());
    expect(plan.video.find((segment) => segment.clipId === first!.id)?.grade).toEqual({ ...NEUTRAL_COLOR, saturation: 0, contrast: 1.15 });
    expect(plan.video.find((segment) => segment.clipId === second!.id)?.grade).toBeUndefined();
    expect(plan.warnings).toEqual([]);

    // 電腦版：有關鍵影格的片段即使有調色值也不畫（Editkin 的調色跟著動畫走），列在「動畫」的提醒裡。
    const advanced = fixture("advanced.editkin.json");
    const tracks = asObjects(advanced.tracks).map((track) => ({
      ...track,
      clips: asObjects(track.clips).map((clip) => (clip.id === "clip-animated" || clip.id === "clip-plain" ? { ...clip, color: { ...(clip.color as JsonObject), saturation: 0 } } : clip)),
    }));
    const animated = { ...advanced, tracks };
    const graded = buildRenderPlan(animated, buildView(animated), new Set());
    expect(graded.video.map((segment) => [segment.clipId, segment.grade?.saturation])).toEqual([["clip-plain", 0], ["clip-animated", undefined]]);

    // 只有表達式動畫（沒有關鍵影格）也一樣：不畫調色，而且要列在提醒裡，不是默默照原色輸出。
    const expressive = {
      ...next,
      tracks: asObjects(next.tracks).map((track) => ({
        ...track,
        clips: asObjects(track.clips).map((clip) => (clip.id === first!.id ? { ...clip, expressions: { opacity: "0.5 + 0.5 * sin(t)" } } : clip)),
      })),
    };
    const withExpressions = buildRenderPlan(expressive, buildView(expressive), new Set());
    expect(withExpressions.video.find((segment) => segment.clipId === first!.id)?.grade).toBeUndefined();
    expect(withExpressions.warnings).toContain("1 個片段有電腦版的濾鏡樣式、特效、遮罩、圖層混合、父子圖層連動或動畫，手機輸出時這些效果不會出現。");
  });

  it("位置與大小：帶進畫面片段（輸出與預覽照著畫），不列成提醒；動畫片段不畫；父子圖層的片段列成提醒", () => {
    const doc = phoneDoc();
    const [first, second] = mainVideoTrack(buildView(doc))!.clips;
    const next = applyEdit(doc, { type: "update_clip_transform", clipId: first!.id, patch: { scale: 1.78, rotation: 90, x: -20 } }).doc;
    const plan = buildRenderPlan(next, buildView(next), new Set());
    expect(plan.video.find((segment) => segment.clipId === first!.id)?.transform).toEqual({ x: -20, y: 0, scale: 1.78, rotation: 90, opacity: 1 });
    expect(plan.video.find((segment) => segment.clipId === second!.id)?.transform).toBeUndefined();
    expect(plan.warnings).toEqual([]);

    const advanced = fixture("advanced.editkin.json");
    const moved = (clip: JsonObject): JsonObject => ({ ...clip, transform: { x: 0, y: 0, scale: 2, rotation: 0, opacity: 1 } });
    const tracks = asObjects(advanced.tracks).map((track) => ({
      ...track,
      clips: asObjects(track.clips).map((clip) => {
        if (clip.id === "clip-animated") return moved(clip);
        if (clip.id === "clip-plain") return { ...moved(clip), layer: { enabled: true, blendMode: "normal", role: "content", parentClipId: "clip-animated" } };
        return clip;
      }),
    }));
    const project = { ...advanced, tracks };
    const placed = buildRenderPlan(project, buildView(project), new Set());
    expect(placed.video.map((segment) => [segment.clipId, segment.transform?.scale])).toEqual([["clip-plain", 2], ["clip-animated", undefined]]);
    // 主畫面這兩段，加上疊加的 clip-logo（也跟著父圖層）。
    expect(placed.warnings).toContain("3 個片段有電腦版的濾鏡樣式、特效、遮罩、圖層混合、父子圖層連動或動畫，手機輸出時這些效果不會出現。");
  });

  it("手機加的轉場：認得的樣式帶進畫面片段（輸出與預覽照著畫），不列成提醒", () => {
    const doc = phoneDoc();
    const [first, second] = mainVideoTrack(buildView(doc))!.clips;
    const fade = { presetId: "luma_fade", duration: 0.35 };
    const next = applyEdit(doc, {
      type: "batch", label: "轉場", commands: [
        { type: "set_clip_creative", clipId: first!.id, patch: { transitionOut: fade } },
        { type: "set_clip_creative", clipId: second!.id, patch: { transitionIn: fade } },
      ],
    }).doc;
    const plan = buildRenderPlan(next, buildView(next), new Set());
    expect(plan.video.map((segment) => segment.transitions)).toEqual([
      { in: null, out: { kind: "fade", duration: 0.35 } },
      { in: { kind: "fade", duration: 0.35 }, out: null },
    ]);
    expect(plan.warnings).toEqual([]);
  });

  describe("去背、畫面跟著人", () => {
    const own = (clipId: string, patch: ClipOwnPatch): EditCommand => ({ type: "set_clip_own", clipId, patch });
    const key = (clipId: string): EditCommand => ({ type: "set_clip_chroma_key", clipId, settings: chromaKeyJson(DEFAULT_KEYS.green) });
    const first = (doc: JsonObject) => visualSegments(buildView(doc))[0]!;

    it("設定帶進畫面片段，不列成提醒；背景要有去背才算，模糊原本的背景只給「只留人」", () => {
      const doc = edit(movie([4, 6]), own("clip-1", { cutout: "person", behind: "blur" }), key("clip-2"), own("clip-2", { behind: "#112233" }));
      const [person, green] = visualSegments(buildView(doc));
      expect([person!.person, person!.behind, isCutOut(person!)]).toEqual([true, "blur", true]);
      expect([green!.chroma, green!.behind, isCutOut(green!)]).toEqual([DEFAULT_KEYS.green, "#112233", true]);
      expect(buildRenderPlan(doc, buildView(doc), new Set(["asset-1", "asset-2"])).warnings).toEqual([]);
      const plain = first(edit(movie([4]), own("clip-1", { behind: "#112233" })));
      expect([plain.behind, isCutOut(plain)]).toEqual([undefined, false]);
      expect(first(edit(movie([4]), key("clip-1"), own("clip-1", { behind: "blur" }))).behind).toBeUndefined();
    });

    it("後面放的照片也算要用到的檔案：沒連結就擋輸出", () => {
      const doc = edit(movie([4, -3]), { type: "delete_clip", clipId: "clip-2" }, own("clip-1", { cutout: "person", behind: { asset: "asset-2" } }));
      expect(behindPhotoOf(first(doc))).toBe("asset-2");
      const missing = (linked: string[]) => buildRenderPlan(doc, buildView(doc), new Set(linked)).missingVideo.map((asset) => asset.id);
      expect([missing(["asset-1"]), missing(["asset-1", "asset-2"])]).toEqual([["asset-2"], []]);
    });

    it("跟著人只給主畫面：疊在上面的、有電腦版動畫的不跟", () => {
      const path = { path: [[0, 0.3, 0.5]] as const };
      const doc = edit(movie([4, 6]), own("clip-1", { follow: path }));
      expect(first(doc).follow).toEqual(path.path);
      const overlay = edit(doc, { type: "add_track", track: { id: "video-2", name: "疊加", kind: "video", locked: false, muted: false, clips: [] } },
        { type: "add_clip", clip: newTimelineClip({ id: "pip", assetId: "asset-2", trackId: "video-2", timelineStart: 0, sourceStart: 0, duration: 3, volume: 1 }) as never }, own("pip", { follow: path }));
      expect(overlaySegments(buildView(overlay))[0]![0]!.follow).toBeUndefined();
      const clip = asObjects(asObjects(doc.tracks)[0]!.clips)[0]!;
      const animated = { ...doc, tracks: asObjects(doc.tracks).map((track, index) => (index ? track : { ...track, clips: [{ ...clip, keyframes: [{ id: "k", time: 0, transform: clip.transform!, color: clip.color!, easing: "linear" }] }] })) };
      expect(first(animated).follow).toBeUndefined();
    });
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

describe("並排", () => {
  const crop = { x: 0.2, y: 0.3, zoom: 1.5 };
  /** 第 1 段（影片，4 秒，從素材第 1 秒開始）和第 2、3 個素材並排。 */
  const beside = (patch: ClipOwnPatch = {}) => edit(
    movie([6, -3, 8]),
    { type: "ripple_delete_clip", clipId: "clip-3" },
    { type: "ripple_delete_clip", clipId: "clip-2" },
    { type: "trim_clip_start", clipId: "clip-1", seconds: 1 },
    { type: "set_clip_own", clipId: "clip-1", patch: { side: { at: 1, others: [{ asset: "asset-2", shift: 0 }, { asset: "asset-3", shift: -2.5, crop }], line: "#FFFFFF", labels: ["之前", "", "之後"] }, ...patch } },
  );
  const segments = (doc: JsonObject) => visualSegments(buildView(doc));

  it("每一格是時間一樣、素材不同的一段：自己那格照順序插進去，別的影片差幾秒算進起點", () => {
    const [segment] = segments(beside());
    const { side } = segment!;
    expect(side).toMatchObject({ layout: null, own: 1, line: "#FFFFFF", labels: ["之前", "", "之後"] });
    expect(side!.cells.map((cell) => [cell.segment.assetId, cell.segment.kind, cell.segment.start, cell.segment.end, cell.segment.sourceStart])).toEqual([
      ["asset-2", "image", 0, 5, 1], ["asset-1", "video", 0, 5, 1], ["asset-3", "video", 0, 5, -1.5],
    ]);
    // 沒調過露出哪裡的用預設（中間偏上），調過的照調的。
    expect(side!.cells.map((cell) => cell.crop)).toEqual([{ x: 0.5, y: 0.4, zoom: 1 }, { x: 0.5, y: 0.4, zoom: 1 }, crop]);
    // 還沒開始的那支影片停在第一格，不會去要「負的第幾秒」。
    const late = side!.cells[2]!.segment;
    expect([0, 1.5, 2.5].map((time) => sourceTimeAt(late, time))).toEqual([0, 0, 1]);
  });

  it("慢慢推近是每一格自己推，防手震只動自己那一格；位置、濾鏡、轉場是整張的", () => {
    const steady = steadyJson({ zoom: 1.1, times: Float64Array.of(0, 1), x: Float32Array.of(0, 0.01), y: new Float32Array(2), angle: new Float32Array(2) });
    const [segment] = segments(edit(beside({ motion: { from: 1, to: 1.3 }, steady }), { type: "set_clip_color", clipId: "clip-1", patch: { ...NEUTRAL_COLOR, saturation: 0 } }));
    expect(segment!.motion).toBeUndefined();
    expect(segment!.steady).toBeUndefined();
    expect(segment!.grade).toBeDefined();
    expect(segment!.side!.cells.map((cell) => cell.segment.motion)).toEqual([{ from: 1, to: 1.3 }, { from: 1, to: 1.3 }, { from: 1, to: 1.3 }]);
    expect(segment!.side!.cells.map((cell) => cell.segment.steady !== undefined)).toEqual([false, true, false]);
    expect(segment!.side!.cells.every((cell) => cell.segment.grade === undefined)).toBe(true);
  });

  it("要用到的素材包含其他格的：少了哪一個輸出前就擋；大小是整個畫面", () => {
    const doc = beside();
    const view = buildView(doc);
    const [segment] = segments(doc);
    expect(besideOf(segment!).map(({ assetId }) => assetId)).toEqual(["asset-2", "asset-3"]);
    expect(companionsOf(segment!)).toEqual(["asset-2", "asset-3"]);
    expect(buildRenderPlan(doc, view, new Set(["asset-1", "asset-3"])).missingVideo.map(({ id }) => id)).toEqual(["asset-2"]);
    expect(buildRenderPlan(doc, view, new Set(["asset-1", "asset-2", "asset-3"])).missingVideo).toEqual([]);
    const clip = mainVideoTrack(view)!.clips[0]!;
    expect(clipSizeOf(view, new Map(), clip)).toEqual({ width: 1080, height: 1920 });
    expect(clipSizeOf(view, new Map([["asset-1", { info: { width: 400, height: 300 } } as never]]), { ...clip, side: null })).toEqual({ width: 400, height: 300 });
  });

  it("只有主畫面會並排：疊在上面的片段寫了也照一般的畫", () => {
    const doc = beside();
    const [main, ...rest] = asObjects(doc.tracks);
    const [[segment] = []] = overlaySegments(buildView({ ...doc, tracks: [{ ...main, clips: [] }, { ...main, id: "video-over" }, ...rest] }));
    expect(segment).toMatchObject({ assetId: "asset-1" });
    expect(segment!.side).toBeUndefined();
  });

  it("素材不見了就照一般的片段畫，不要整段變黑", () => {
    const doc = beside();
    const assets = asObjects(doc.assets).filter((asset) => asset.id !== "asset-3");
    expect(segments({ ...doc, assets })[0]).toMatchObject({ assetId: "asset-1", kind: "video" });
    expect(segments({ ...doc, assets })[0]!.side).toBeUndefined();
  });
});

describe("馬賽克帶進畫面片段", () => {
  /** 素材的 from～to 秒有一張臉。 */
  const hide = (assetId: string, ...faces: { from: number; to: number; off?: true }[]): EditCommand => ({
    type: "set_asset_own", assetId,
    patch: {
      mosaic: {
        seen: [[0, 100]],
        tracks: faces.map(({ from, to, off }, index) => {
          const two = (value: number) => Float32Array.of(value, value);
          return { id: `face-${index + 1}`, kind: "face", best: from, ...mosaicPathJson({ times: Float64Array.of(from, to), x: two(0.5), y: two(0.5), width: two(0.1), height: two(0.1), angle: two(0) }), ...(off ? { off } : {}) };
        }),
      },
    },
  });
  const segments = (doc: JsonObject) => visualSegments(buildView(doc));
  const ids = (doc: JsonObject) => segments(doc).map(({ mosaic }) => mosaic?.tracks.map(({ id }) => id) ?? null);

  it("只帶這一段看得到的；說不用遮的、都沒有的就沒有這一項（才能用最省電的方法播）", () => {
    const doc = edit(movie([10, 4]), hide("asset-1", { from: 1, to: 2 }, { from: 6, to: 8 }, { from: 1, to: 9, off: true }));
    expect(ids(doc)).toEqual([["face-1", "face-2"], null]);
    expect(ids(edit(doc, { type: "trim_clip_start", clipId: "clip-1", seconds: 4 }))).toEqual([["face-2"], null]);
    // 差不到一格的照樣算：影格的時間和片段的頭尾會差一點點。
    expect(ids(edit(doc, { type: "trim_clip_start", clipId: "clip-1", seconds: 2.05 }))).toEqual([["face-1", "face-2"], null]);
  });

  it("定格、照片：停住的那一格有臉就要遮", () => {
    const doc = edit(movie([10, -3]), hide("asset-1", { from: 1, to: 2 }), hide("asset-2", { from: 0, to: 0.0001 }));
    const held = edit(doc, { type: "freeze_frame", clipId: "clip-1", at: 1.5, seconds: 2, freezeId: "held", rightId: "right" });
    expect(ids(held)).toEqual([["face-1"], ["face-1"], ["face-1"], ["face-1"]]);
    const later = edit(doc, { type: "freeze_frame", clipId: "clip-1", at: 5, seconds: 2, freezeId: "held", rightId: "right" });
    expect(ids(later)).toEqual([["face-1"], null, null, ["face-1"]]);
  });

  it("並排：每一格遮自己的，整張不再遮一次；比較短的那支播完停在最後一格，那一格的臉還是遮著", () => {
    const beside = edit(movie([20, 3]), { type: "delete_clip", clipId: "clip-2" }, hide("asset-1", { from: 0, to: 20 }), hide("asset-2", { from: 1, to: 3 }),
      { type: "set_clip_own", clipId: "clip-1", patch: { side: { at: 0, others: [{ asset: "asset-2", shift: 0 }] } } }, { type: "split_clip", clipId: "clip-1", at: 10, newClipId: "late" });
    for (const segment of segments(beside)) {
      expect(segment.mosaic).toBeUndefined();
      expect(segment.side!.cells.map((cell) => cell.segment.mosaic?.tracks.length)).toEqual([1, 1]);
    }
  });

  it("疊在上面的、去背後放在後面的照片也一起帶", () => {
    const base = movie([6, -3, 6]);
    const over = asObjects(asObjects(base.tracks)[0]!.clips)[2]!;
    const doc = edit(base, { type: "delete_clip", clipId: "clip-2" }, { type: "delete_clip", clipId: "clip-3" }, hide("asset-2", { from: 0, to: 0.0001 }), hide("asset-3", { from: 0, to: 6 }),
      { type: "set_clip_own", clipId: "clip-1", patch: { cutout: "person", behind: { asset: "asset-2" } } },
      { type: "add_track", track: { id: "over", name: "over", kind: "video", locked: false, muted: false, clips: [] } }, { type: "add_clip", clip: { ...over, id: "small", trackId: "over", timelineStart: 0 } as never });
    const [main] = segments(doc);
    expect([main!.mosaic, main!.behindMosaic?.tracks.length]).toEqual([undefined, 1]);
    expect(overlaySegments(buildView(doc))[0]![0]!.mosaic?.tracks).toHaveLength(1);
  });

  it("遮的東西、位置、樣子有一個不同，代號就不同：留著的舊畫面才會重做", () => {
    const key = (doc: JsonObject) => segments(doc)[0]!.mosaic!.key;
    const doc = edit(movie([10]), hide("asset-1", { from: 1, to: 2 }));
    const keys = [
      key(doc), key(edit(movie([10]), hide("asset-1", { from: 1, to: 3 }))), key(edit(movie([10]), hide("asset-1", { from: 1, to: 2 }, { from: 4, to: 5 }))),
      ...([{ face: "blur" }, { grow: 1.5 }] as const).map((patch) => key(edit(doc, { type: "set_project_own", patch: { mosaic: { ...DEFAULT_MOSAIC, ...patch } } }))),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    expect(key(edit(movie([10]), hide("asset-1", { from: 1, to: 2 })))).toBe(keys[0]);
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

  it("變速、倒轉、定格的素材時間", () => {
    const base = { source: 4, rate: 2, curve: null, reverse: false, sound: "keep" as const };
    const fast: Segment = { ...segments[0]!, timing: base };
    expect(sourceTimeAt(fast, 0)).toBe(5);
    expect(sourceTimeAt(fast, 1.5)).toBe(8);
    // 倒著播：第一格是素材這段的最後一格（一格 = 1/30 秒的時間軸，2 倍速用掉 2/30 秒素材）。
    const backwards: Segment = { ...segments[0]!, timing: { ...base, reverse: true } };
    expect(sourceTimeAt(backwards, 0, 1 / 30)).toBeCloseTo(9 - 2 / 30, 9);
    expect(sourceTimeAt(backwards, 2 - 1 / 30, 1 / 30)).toBeCloseTo(5, 9);
    const frozen: Segment = { ...segments[0]!, timing: { ...base, source: 0 } };
    expect([0, 0.7, 1.9].map((time) => sourceTimeAt(frozen, time, 1 / 30))).toEqual([5, 5, 5]);
  });

  it("變速後靜音、倒轉、定格的片段不混音，其他變速的照樣有聲音", () => {
    const doc = phoneDoc();
    const withTime = (time: JsonObject) => ({
      ...doc,
      tracks: (doc.tracks as JsonObject[]).map((track) => ({ ...track, clips: (track.clips as JsonObject[]).map((clip, index) => (index === 0 ? { ...clip, cut: { time } } : clip)) })),
    });
    const sounds = (changed: JsonObject) => buildRenderPlan(changed, buildView(changed), new Set()).audio.length;
    const before = sounds(doc);
    expect(before).toBeGreaterThan(0);
    expect(sounds(withTime({ source: 1, rate: 2 }))).toBe(before);
    expect(sounds(withTime({ source: 1, rate: 2, sound: "tape" }))).toBe(before);
    expect(sounds(withTime({ source: 1, rate: 2, sound: "mute" }))).toBe(before - 1);
    expect(sounds(withTime({ source: 1, rate: 1, reverse: true }))).toBe(before - 1);
    expect(sounds(withTime({ source: 0 }))).toBe(before - 1);
    expect(buildRenderPlan(withTime({ source: 1, rate: 2 }), buildView(withTime({ source: 1, rate: 2 })), new Set()).video[0]?.timing?.rate).toBe(2);
  });

  it("visualSegments 只取主畫面軌、依時間排序、略過長度 0 的片段", () => {
    const view = buildView(fixture("advanced.editkin.json"));
    expect(visualSegments(view).map((segment) => [segment.clipId, segment.kind])).toEqual([["clip-plain", "video"], ["clip-animated", "video"]]);
  });

  it("後來加的照片算主畫面（整段同一張）、背景音樂照音量混音；照片沒連結也擋輸出，音樂沒連結只提醒", () => {
    const base = phoneDoc();
    const doc: JsonObject = {
      ...base,
      assets: [
        ...(base.assets as JsonObject[]),
        { id: "asset-photo", name: "IMG_0005.JPG", kind: "image", uri: "IMG_0005.JPG", duration: 5, width: 4032, height: 3024 },
        { id: "asset-song", name: "song.m4a", kind: "audio", uri: "song.m4a", duration: 60 },
      ],
      tracks: (base.tracks as JsonObject[]).map((track): JsonObject => {
        const clip = (id: string, assetId: string, timelineStart: number, duration: number, volume = 1) => ({
          id, assetId, trackId: track.id as string, timelineStart, sourceStart: 0, duration, volume,
          transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, keyframes: [],
        });
        if (track.id === "video-main") return { ...track, clips: [...(track.clips as JsonObject[]), clip("clip-photo", "asset-photo", 5, 3)] };
        if (track.id === "audio-main") return { ...track, clips: [clip("clip-song", "asset-song", 0, 8, 0.3)] };
        return track;
      }),
    };
    const view = buildView(doc);
    expect(visualSegments(view).map((segment) => [segment.clipId, segment.kind, segment.start, segment.end])).toEqual([
      [expect.any(String), "video", 0, 3], [expect.any(String), "video", 3, 5], ["clip-photo", "image", 5, 8],
    ]);
    expect(trackSounds(view).map((segment) => [segment.clipId, segment.volume])).toEqual([["clip-song", 0.3]]);
    const videos = view.assets.filter((asset) => asset.kind === "video").map((asset) => asset.id);
    const plan = buildRenderPlan(doc, view, new Set(videos));
    expect(plan.audio.map((segment) => segment.clipId)).toEqual([expect.any(String), "clip-song", expect.any(String)]);
    expect(plan.missingVideo.map((asset) => asset.name)).toEqual(["IMG_0005.JPG"]);
    expect(plan.missingAudio.map((asset) => asset.name)).toEqual(["song.m4a"]);
    expect(plan.warnings).toEqual([]);

    // 自動字幕預設只聽影片本身的聲音：背景音樂（含沒連結的提醒）都不算。
    const speech = speechOf(plan, view, false);
    expect(speech.audio.map((segment) => segment.clipId)).toEqual(plan.audio.filter((segment) => segment.clipId !== "clip-song").map((segment) => segment.clipId));
    expect(speech.audio).toHaveLength(2);
    expect(speech.missingAudio).toEqual([]);
    expect(speech.duration).toBe(plan.duration);
    expect(speech.extra).toEqual({ kind: "other", count: 1 });
    expect(speechOf(plan, view, true).audio).toHaveLength(3);
  });

  it("聲音分三種：背景音樂、音效、其他（人聲）；自動字幕有旁白就多聽旁白，不聽音效與音樂", () => {
    const base = movie([10]);
    const doc = edit(base,
      ...soundCommands(base, "song", 0, 10, { role: BACKGROUND_MUSIC_ROLE }),
      ...soundCommands(base, "pop", 2, 1, { role: SOUND_EFFECT_ROLE, track: "audio-sfx" }),
      ...soundCommands(base, "voice", 4, 3, { role: NARRATION_ROLE, track: "audio-voice" }));
    const view = buildView(doc);
    const plan = buildRenderPlan(doc, view, new Set());
    expect(plan.audio.map((segment) => [segment.clipId, segment.role])).toEqual([["clip-1", "voice"], ["song", "music"], ["pop", "effect"], ["voice", "voice"]]);
    expect(speechOf(plan, view, false)).toMatchObject({ extra: { kind: "narration", count: 1 }, audio: [{ clipId: "clip-1" }] });
    expect(speechOf(plan, view, true).audio.map((segment) => segment.clipId)).toEqual(["clip-1", "voice"]);
    // 只有音效時沒有別的可以聽。
    const popOnly = edit(base, ...soundCommands(base, "pop", 2, 1, { role: SOUND_EFFECT_ROLE }));
    expect(speechOf(buildRenderPlan(popOnly, buildView(popOnly), new Set()), buildView(popOnly), true)).toMatchObject({ extra: null, audio: [{ clipId: "clip-1" }] });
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

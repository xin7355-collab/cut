import { describe, expect, it } from "vitest";
import type { MediaInfo } from "./library";
import { validateEditable, type ClipView, type JsonObject } from "@cut/project-adapter";
import { anchorClipPatch, MAX_OVERLAY_TRACKS, planOverlay, reframeOverlays, releaseWholeCommands, reshapeClipPatch, resizeClipPatch, scaleForShare, shareOf, type OverlayClip } from "./addOverlay";
import { anchorOf, clipBox } from "./overlayPlace";
import { overlayTracks } from "./plan";
import { edit, movie, viewOf } from "./testing";

const portrait = { width: 1080, height: 1920 };
const wide = { width: 1920, height: 1080 };
const info = (patch: Partial<MediaInfo> = {}): MediaInfo => ({ kind: "image", width: 400, height: 400, duration: 5, startTime: 0, hasAudio: false, videoDecodable: true, audioDecodable: true, ...patch }) as MediaInfo;
const video = (duration = 5) => info({ kind: "video", width: 1920, height: 1080, duration });
let ids = 0;
const newId = () => `o${++ids}`;
const plan = (doc: JsonObject, picked: MediaInfo, playhead = 0, whole = false) => planOverlay(viewOf(doc), { name: "檔案", info: picked }, { playhead, whole, newId });
function added(doc: JsonObject, picked: MediaInfo, playhead = 0, whole = false): { doc: JsonObject; clip: ClipView } {
  const result = plan(doc, picked, playhead, whole);
  if (!result.ok) throw new Error(result.error);
  const next = edit(doc, result.command);
  const clip = viewOf(next).tracks.flatMap((track) => track.clips).find((item) => item.id === result.clipId)!;
  expect(result.span).toEqual({ start: clip.start, duration: clip.duration });
  expect(validateEditable(next).filter((issue) => issue.level === "error")).toEqual([]);
  return { doc: next, clip };
}

describe("planOverlay：在主畫面上疊東西", () => {
  it("圖片：從播放頭起 4 秒、放正中間、長邊是短邊的 45%；主畫面不變", () => {
    const { doc, clip } = added(movie(), info(), 2);
    expect([clip.start, clip.duration]).toEqual([2, 4]);
    expect(clip.transform).toMatchObject({ x: 0, y: 0, opacity: 1 });
    expect(shareOf(clip.transform, { width: 400, height: 400 }, portrait)).toBeCloseTo(0.45, 3);
    expect(viewOf(doc).duration).toBe(10);
    expect(overlayTracks(viewOf(doc)).map((track) => track.name)).toEqual(["疊加 1"]);
  });

  it("浮水印：整支都顯示、右上角、小一點、淡一點；影片剪短時跟著變短", () => {
    const { doc, clip } = added(movie(), info(), 7, true);
    expect(clip).toMatchObject({ start: 0, duration: 10, whole: true });
    expect(clip.transform.opacity).toBe(0.85);
    expect(anchorOf(clipBox(clip.transform, null, { width: 400, height: 400 }, portrait), portrait)).toBe("top-right");
    const cut = viewOf(edit(doc, { type: "ripple_delete_clip", clipId: "clip-1" }));
    expect(overlayTracks(cut)[0]!.clips[0]).toMatchObject({ start: 0, duration: 6 });
  });

  it("子母畫面：圓角、靜音、右下角；放到自己播完或影片結束為止，不會多出黑畫面", () => {
    const short = added(movie(), video(5), 2).clip;
    expect(short).toMatchObject({ start: 2, duration: 5, volume: 0, shape: "rounded" });
    expect(anchorOf(clipBox(short.transform, "rounded", wide, portrait), portrait)).toBe("bottom-right");
    const long = added(movie(), video(60), 8);
    expect([long.clip.start, long.clip.duration]).toEqual([8, 2]);
    expect(viewOf(long.doc).duration).toBe(10);
    // 播放頭在最後一刻：至少一格，不會變成 0 秒。
    expect(added(movie(), video(60), 10).clip.duration).toBeCloseTo(1 / 30, 9);
  });

  it("那段時間空著的軌道就共用，重疊才開新的；最多 4 層，同時最多 2 支影片", () => {
    let { doc } = added(movie([20]), info(), 0);
    doc = added(doc, info(), 10).doc;
    expect(overlayTracks(viewOf(doc)).map((track) => track.clips.length)).toEqual([2]);
    doc = added(doc, video(5), 0).doc;
    doc = added(doc, video(5), 0).doc;
    expect(plan(doc, video(5), 0)).toMatchObject({ ok: false, error: expect.stringContaining("最多疊 2 支影片") });
    doc = added(doc, info(), 0).doc;
    expect(overlayTracks(viewOf(doc))).toHaveLength(MAX_OVERLAY_TRACKS);
    expect(plan(doc, info(), 0)).toMatchObject({ ok: false, error: expect.stringContaining("最多疊 4 層") });
    expect(added(doc, info(), 15).clip.start).toBe(15);
  });

  it("不能疊的說清楚原因：沒有主畫面、聲音檔、解不開、讀不到大小", () => {
    expect(plan(movie([]), info())).toMatchObject({ ok: false, error: expect.stringContaining("要先有主畫面") });
    expect(plan(movie(), info({ kind: "audio" }))).toMatchObject({ ok: false, error: expect.stringContaining("聲音檔") });
    expect(plan(movie(), { ...video(), videoDecodable: false })).toMatchObject({ ok: false, error: expect.stringContaining("最相容") });
    expect(plan(movie(), info({ width: 0, height: 0 }))).toMatchObject({ ok: false, error: expect.stringContaining("畫面大小") });
  });
});

describe("調整疊加的畫面", () => {
  const source = wide;
  const base = { x: 0, y: 0, scale: 0.4, rotation: 0, opacity: 1 };

  it("在角落上的改大小、轉角度後還是靠同一個角落；自己拖過的以中心縮放", () => {
    const corner = { ...base, ...anchorClipPatch("bottom-right", base, null, source, portrait) };
    for (const change of [{ scale: 0.7 }, { rotation: 40 }]) {
      const after = { ...corner, ...resizeClipPatch(corner, change, null, source, portrait) };
      expect(anchorOf(clipBox(after, null, source, portrait), portrait)).toBe("bottom-right");
    }
    expect(resizeClipPatch({ ...base, x: 33, y: 77 }, { scale: 0.7 }, null, source, portrait)).toEqual({ scale: 0.7 });
  });

  it("換成圓形：角落的照變小的範圍重新靠好，換回長方形也是；自己拖過的不動", () => {
    const corner = { ...base, ...anchorClipPatch("bottom-right", base, "rounded", source, portrait) };
    const circle = { ...corner, ...reshapeClipPatch(corner, "rounded", "circle", source, portrait) };
    expect(anchorOf(clipBox(circle, "circle", source, portrait), portrait)).toBe("bottom-right");
    expect(circle.x).toBeGreaterThan(corner.x);
    expect({ ...circle, ...reshapeClipPatch(circle, "circle", "rounded", source, portrait) }).toEqual(corner);
    expect(reshapeClipPatch({ ...base, x: 33, y: 77 }, null, "circle", source, portrait)).toBeNull();
  });

  it("大小的換算來回一致", () => {
    const scale = scaleForShare(source, portrait, 0.6);
    expect(shareOf({ ...base, scale }, source, portrait)).toBeCloseTo(0.6, 4);
  });

  it("圖片不要整支都顯示：從播放頭起 4 秒，快到結尾時往前挪", () => {
    const { doc, clip } = added(movie(), info(), 0, true);
    for (const [playhead, start] of [[3, 3], [9, 6], [0, 0]] as const) {
      const next = viewOf(edit(doc, ...releaseWholeCommands(viewOf(doc), clip, playhead)));
      expect(overlayTracks(next)[0]!.clips[0]).toMatchObject({ start, duration: 4, whole: false });
    }
    // 影片本來就比 4 秒短：長度不變，只是不再跟著走。
    const short = added(movie([3]), info(), 0, true);
    expect(viewOf(edit(short.doc, ...releaseWholeCommands(viewOf(short.doc), short.clip, 0))).tracks.flatMap((track) => track.clips).find((item) => item.id === short.clip.id)).toMatchObject({ start: 0, duration: 3, whole: false });
  });

  it("換畫面比例：角落的留在同一個角落、大小照短邊；拖過的維持相對位置；鎖住或沒連結的不動", () => {
    const corner = { ...base, ...anchorClipPatch("top-right", base, "circle", source, portrait) };
    const clips: OverlayClip[] = [
      { id: "logo", transform: corner, shape: "circle", source, editable: true },
      { id: "free", transform: { ...base, x: 108, y: 192 }, shape: null, source, editable: true },
      { id: "locked", transform: base, shape: null, source, editable: false },
      { id: "missing", transform: base, shape: null, source: null, editable: true },
    ];
    const commands = reframeOverlays(clips, portrait, wide);
    const patches = new Map(commands.map((command) => (command.type === "update_clip_transform" ? [command.clipId, command.patch] as const : ["", {}] as const)));
    expect([...patches.keys()]).toEqual(["logo", "free"]);
    const logo = { ...corner, ...patches.get("logo") };
    expect(anchorOf(clipBox(logo, "circle", source, wide), wide)).toBe("top-right");
    expect(shareOf(logo, source, wide)).toBeCloseTo(shareOf(corner, source, portrait), 3);
    expect(patches.get("free")).toMatchObject({ x: 192, y: 108 });
  });
});

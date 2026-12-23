import { describe, expect, it } from "vitest";
import { parseEditkinText } from "./format";
import { buildView, fileNameFromUri } from "./view";
import { alignTime, formatClock, formatTimecode, toFrame } from "./time";
import { fixtureText } from "./testing";

function view(name: string) {
  const result = parseEditkinText(fixtureText(name));
  if (!result.ok) throw new Error(result.message);
  return buildView(result.doc);
}

describe("buildView", () => {
  it("澎湖專案：長度、軌道、字幕、可編輯", () => {
    const project = view("penghu-trip.editkin.json");
    expect(project.name).toBe("澎湖旅遊紀錄");
    expect(project.duration).toBe(21);
    expect(project.tracks.map((track) => track.clips.length)).toEqual([3, 1, 0]);
    expect(project.captions.map((caption) => caption.text)).toEqual(["第一天抵達澎湖", "搭船出海去", "七美的夕陽", "明年見！"]);
    expect(project.editable).toMatchObject({ timeline: true, captions: true, captionStyle: true });
    expect(project.assetById.get("asset-beach")?.fileName).toBe("IMG_0001.MOV");
  });

  it("23.976fps 保留原始影格率", () => {
    const project = view("vertical-23976.editkin.json");
    expect(project.fps).toBe(24000 / 1001);
    expect(toFrame(project.tracks[0]!.clips[1]!.start, project.fps)).toBe(241);
    expect(project.assetById.get("asset-b")?.fileName).toBe("B 002.mp4");
  });

  it("片段位置：照原值；缺的、不是數字、縮放不大於 0、不透明度超出 0～1 的用 Editkin 預設（畫面不會整個不見）", () => {
    const result = parseEditkinText(fixtureText("penghu-trip.editkin.json"));
    if (!result.ok) throw new Error(result.message);
    const transforms = [{ x: 12.5, y: -40, scale: 1.78, rotation: 90, opacity: 0.5 }, { x: "1", scale: 0, opacity: 1.5 }, null];
    const doc = {
      ...result.doc,
      tracks: (result.doc.tracks as Record<string, unknown>[]).map((track, index) => index ? track : {
        ...track, clips: (track.clips as Record<string, unknown>[]).map((clip, at) => ({ ...clip, transform: transforms[at] })),
      }),
    } as typeof result.doc;
    expect(buildView(doc).tracks[0]!.clips.map((clip) => clip.transform)).toEqual([
      { x: 12.5, y: -40, scale: 1.78, rotation: 90, opacity: 0.5 },
      { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
      { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
    ]);
  });

  it("在電腦上關掉的圖層、調整與控制圖層標成 hidden；沒有圖層資料的照常顯示", () => {
    const result = parseEditkinText(fixtureText("penghu-trip.editkin.json"));
    if (!result.ok) throw new Error(result.message);
    const hiddenWith = (layer: unknown) => {
      const doc = {
        ...result.doc,
        tracks: (result.doc.tracks as Record<string, unknown>[]).map((track, index) => index ? track : {
          ...track, clips: (track.clips as Record<string, unknown>[]).map((clip) => ({ ...clip, layer })),
        }),
      } as typeof result.doc;
      return buildView(doc).tracks[0]!.clips[0]!.hidden;
    };
    expect([undefined, { enabled: true }, { enabled: true, role: "content" }].map(hiddenWith)).toEqual([false, false, false]);
    expect([{ enabled: false }, { enabled: true, role: "adjustment" }, { enabled: true, role: "controller" }].map(hiddenWith)).toEqual([true, true, true]);
  });
});

describe("time", () => {
  it("alignTime 與 Editkin 公式相同", () => {
    expect(alignTime(1.0166, 30)).toBe(1);
    expect(alignTime(1.02, 30)).toBe(31 / 30);
    expect(alignTime(241 / (24000 / 1001), 24000 / 1001)).toBe(241 / (24000 / 1001));
  });

  it("timecode 顯示", () => {
    expect(formatTimecode(0, 30)).toBe("00:00:00");
    expect(formatTimecode(65.5, 30)).toBe("01:05:15");
    expect(formatTimecode(3725, 30)).toBe("1:02:05:00");
    const fps = 24000 / 1001;
    expect(formatTimecode(24 / fps, fps)).toBe("00:01:00");
    expect(formatTimecode(23 / fps, fps)).toBe("00:00:23");
  });

  it("短格式：先四捨五入再拆成分和秒，差一格滿一分鐘不會變成「0:60.0」", () => {
    expect(formatClock(0)).toBe("0:00.0");
    expect(formatClock(65.34)).toBe("1:05.3");
    expect(formatClock(1799 / 30)).toBe("1:00.0");
    expect(formatClock(119.96)).toBe("2:00.0");
    expect(formatClock(59.94)).toBe("0:59.9");
    expect(formatClock(3725)).toBe("62:05.0");
    expect([formatClock(-3), formatClock(NaN)]).toEqual(["0:00.0", "0:00.0"]);
  });

  it("檔名取法：Windows 路徑、POSIX、file URL", () => {
    expect(fileNameFromUri("D:\\a\\b\\c.MOV")).toBe("c.MOV");
    expect(fileNameFromUri("/x/y.mp4")).toBe("y.mp4");
    expect(fileNameFromUri("file:///Volumes/A/B%20C.mp4")).toBe("B C.mp4");
    expect(fileNameFromUri("plain.mp4")).toBe("plain.mp4");
  });
});

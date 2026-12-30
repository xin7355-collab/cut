import { describe, expect, it } from "vitest";
import type { AssetView } from "@cut/project-adapter";
import { getMedia, linkMedia, forgetMedia, unlinkMedia, matchMedia, type MatchCandidate, type MediaInfo } from "./library";

function asset(id: string, name: string, duration: number | null, kind: AssetView["kind"] = "video"): AssetView {
  return { id, name, kind, duration, fileName: name, width: null, height: null, isComposition: false, role: null, bundled: null, mosaic: null };
}

function file(name: string, duration: number, kind: MediaInfo["kind"] = "video", audioDecodable = true): MatchCandidate {
  return { name, info: { kind, duration, startTime: 0, width: null, height: null, videoCodec: null, videoDecodable: kind === "video", audioCodec: null, audioDecodable } };
}

const assets = [asset("a", "IMG_0001.MOV", 12), asset("b", "IMG_0002.MOV", 8), asset("c", "IMG_0003.MOV", 20), asset("m", "summer.mp3", 60, "audio")];
const all = new Set(assets.map((item) => item.id));

describe("matchMedia", () => {
  it("檔名相同就配（不分大小寫），沒選到的列在 stillMissing", () => {
    const result = matchMedia(assets, [file("img_0002.mov", 8), file("IMG_0001.MOV", 12)], all);
    expect([...result.links]).toEqual([["a", 1], ["b", 0]]);
    expect(result.stillMissing).toEqual(["c", "m"]);
    expect(result.unusedFiles).toEqual([]);
  });

  it("副檔名不同（iPhone 轉成 mp4）也配得上", () => {
    expect([...matchMedia(assets, [file("IMG_0003.mp4", 20)], all).links]).toEqual([["c", 0]]);
  });

  it("檔名被改掉時用長度配，但只有唯一候選才配", () => {
    expect([...matchMedia(assets, [file("trim.ABCD.MOV", 8.01)], all).links]).toEqual([["b", 0]]);
    // 兩個檔案長度都像：不猜。
    const twoFiles = matchMedia(assets, [file("x.mov", 8), file("y.mov", 8.02)], all);
    expect(twoFiles.links.size).toBe(0);
    expect(twoFiles.unusedFiles).toEqual([0, 1]);
    // 兩個素材長度一樣：也不猜。
    const twins = [asset("p", "p.mov", 5), asset("q", "q.mov", 5)];
    expect(matchMedia(twins, [file("z.mov", 5)], new Set(["p", "q"])).links.size).toBe(0);
  });

  it("照片只配照片、只照檔名配（照片長度都一樣，用長度猜會配錯）", () => {
    const photos = [asset("p1", "IMG_0005.JPG", 5, "image"), asset("p2", "IMG_0006.JPG", 5, "image"), asset("v", "IMG_0005.MOV", 5)];
    const wanted = new Set(photos.map((item) => item.id));
    const result = matchMedia(photos, [file("IMG_0005.jpg", 5, "image"), file("renamed.JPG", 5, "image"), file("IMG_0005.MOV", 5)], wanted);
    expect([...result.links]).toEqual([["p1", 0], ["v", 2]]);
    expect(result.stillMissing).toEqual(["p2"]);
    expect(result.unusedFiles).toEqual([1]);
  });

  it("聲音素材可以用聲音檔或有聲音的影片檔；影片素材不能配聲音檔", () => {
    expect([...matchMedia(assets, [file("summer.mp3", 60, "audio")], all).links]).toEqual([["m", 0]]);
    expect(matchMedia(assets, [file("IMG_0001.MOV", 12, "audio")], all).links.size).toBe(0);
    expect([...matchMedia([asset("m", "song.m4a", 30, "audio")], [file("song.mp4", 30, "video", true)], new Set(["m"])).links]).toEqual([["m", 0]]);
  });

  it("只配需要的素材，每個檔案只用一次", () => {
    const result = matchMedia(assets, [file("IMG_0001.MOV", 12), file("IMG_0001.MOV", 12)], new Set(["a", "b"]));
    expect([...result.links]).toEqual([["a", 0]]);
    expect(result.unusedFiles).toEqual([1]);
    expect(result.stillMissing).toEqual(["b"]);
  });
});

describe("linkMedia／forgetMedia", () => {
  it("每個專案各自一份；忘記後回到空的", () => {
    const media = { file: new File(["x"], "a.mov"), info: file("a.mov", 1).info };
    linkMedia("s1", [["a", media]]);
    expect(getMedia("s1").get("a")).toBe(media);
    expect(getMedia("s2").size).toBe(0);
    const before = getMedia("s1");
    linkMedia("s1", [["b", media]]);
    expect(getMedia("s1")).not.toBe(before);
    expect(getMedia("s1").size).toBe(2);
    forgetMedia("s1");
    expect(getMedia("s1").size).toBe(0);
    expect(getMedia(undefined).size).toBe(0);
  });

  it("取消部分素材的連結：只拿掉指定的；沒有變動時不換新的 Map（畫面不必重畫）", () => {
    const media = { file: new File(["x"], "a.mov"), info: file("a.mov", 1).info };
    linkMedia("s3", [["a", media], ["b", media]]);
    const before = getMedia("s3");
    unlinkMedia("s3", ["zzz"]);
    expect(getMedia("s3")).toBe(before);
    unlinkMedia("s3", ["a"]);
    expect([...getMedia("s3").keys()]).toEqual(["b"]);
    forgetMedia("s3");
  });
});

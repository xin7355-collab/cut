import { describe, expect, it } from "vitest";
import { asObjects, DEFAULT_KEYS, type JsonObject } from "@cut/project-adapter";
import type { EditCommand } from "@cut/editor-core";
import { behindChoiceOf, behindFrom, behindOptions, cutMethodCommands, cutMethodOf, FIRST_BEHIND, planBehindPhoto, type CutMethod } from "./cutoutChoice";
import type { PickedMedia } from "./addMedia";
import { edit, movie, viewOf } from "./testing";

const clipOf = (doc: JsonObject, id = "clip-1") => viewOf(doc).tracks.flatMap((track) => track.clips).find((clip) => clip.id === id)!;
const choose = (doc: JsonObject, method: CutMethod, main = true, screenColor: string | null = null) => edit(doc, ...cutMethodCommands(clipOf(doc), method, main, screenColor));
const behind = (doc: JsonObject, value: string) => edit(doc, { type: "set_clip_own", clipId: "clip-1", patch: { behind: behindFrom(value) } });
const photoFile: PickedMedia = { name: "海邊.jpg", info: { kind: "image", duration: 5, width: 4032, height: 3024, startTime: 0, videoCodec: null, videoDecodable: true, audioCodec: null, audioDecodable: false } };

describe("去背的方式", () => {
  it("主畫面：只留人預設把原本的背景弄模糊，綠幕預設放一個顏色；取消後和沒用過一樣", () => {
    const doc = movie([4]);
    const person = choose(doc, "person");
    expect([cutMethodOf(clipOf(person)), clipOf(person).behind]).toEqual(["person", "blur"]);
    const green = choose(person, "green");
    expect([cutMethodOf(clipOf(green)), clipOf(green).behind, clipOf(green).person]).toEqual(["green", FIRST_BEHIND, false]);
    expect(clipOf(green).chroma).toEqual(DEFAULT_KEYS.green);
    expect(choose(green, "none")).toEqual(doc);
  });

  it("疊在上面的畫面：預設什麼都不放，看得到下面", () => {
    const person = choose(movie([4]), "person", false);
    expect(clipOf(person).behind).toBeNull();
    expect(clipOf(choose(person, "blue", false)).behind).toBeNull();
  });

  it("換方式時，原本選的照片、顏色留著", () => {
    const red = behind(choose(movie([4]), "person"), "color");
    expect(clipOf(choose(red, "blue")).behind).toBe(FIRST_BEHIND);
    const plan = planBehindPhoto("clip-1", photoFile, () => "new");
    if (!plan.ok) throw new Error(plan.error);
    const photo = edit(red, plan.command);
    expect(clipOf(choose(photo, "green")).behind).toEqual({ asset: "asset-new" });
  });

  it("抓到的布幕顏色存進去；換回只留人時，綠幕設定整組拿掉", () => {
    const green = choose(movie([4]), "green", true, "#12A050");
    expect(clipOf(green).chroma?.screenColor).toBe("#12A050");
    const person = choose(green, "person");
    expect(asObjects(asObjects(person.tracks)[0]!.clips)[0]).not.toHaveProperty("chromaKey");
  });
});

describe("後面放什麼", () => {
  it("選項和存的值互相對得起來", () => {
    for (const value of [null, "blur", { asset: "p1" }] as const) expect(behindFrom(behindChoiceOf(value))).toEqual(value);
    expect(behindChoiceOf("#112233")).toBe("color");
    expect(behindFrom("color")).toBe(FIRST_BEHIND);
  });

  it("模糊原本的背景只給「只留人」；專案裡的照片都能選，這段自己除外", () => {
    const view = viewOf(movie([4, -3, -3]));
    const values = (method: CutMethod, main: boolean, index = 0) => behindOptions(view.assets, view.tracks[0]!.clips[index]!, method, main).map((option) => option.value);
    expect(values("person", true)).toEqual(["blur", "color", "photo:asset-2", "photo:asset-3", "none"]);
    expect(values("green", true)).toEqual(["color", "photo:asset-2", "photo:asset-3", "none"]);
    expect(values("person", false)).toEqual(["none", "blur", "color", "photo:asset-2", "photo:asset-3"]);
    expect(values("person", true, 1)).toEqual(["blur", "color", "photo:asset-3", "none"]);
  });

  it("從相簿選照片：加進專案、設成背景是同一筆；選到影片會說怎麼做", () => {
    const plan = planBehindPhoto("clip-1", photoFile, () => "new");
    expect(plan).toMatchObject({ ok: true, assetId: "asset-new" });
    const doc = edit(choose(movie([4]), "person"), (plan as { command: EditCommand }).command);
    expect(clipOf(doc).behind).toEqual({ asset: "asset-new" });
    expect(viewOf(doc).assetById.get("asset-new")).toMatchObject({ kind: "image", name: "海邊.jpg", width: 4032, height: 3024 });
    expect(planBehindPhoto("clip-1", { name: "a.mov", info: { ...photoFile.info, kind: "video" } })).toMatchObject({ ok: false });
  });
});

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALL_FORMATS, BufferSource, Input } from "mediabunny";
import { bundledSoundId, bundledSoundUri, SOUND_EFFECT_ROLE } from "@cut/project-adapter";
import { hitOf, SOUND_GROUPS, soundEffect } from "./sounds";
import { edit, movie, soundCommands, viewOf } from "./testing";

const folder = fileURLToPath(new URL("../../public/sounds/", import.meta.url));
const sounds = SOUND_GROUPS.flatMap((group) => group.sounds);

describe("內建音效的清單", () => {
  it("每個代號、同一組裡的名稱都不重複", () => {
    expect(new Set(sounds.map((sound) => sound.id)).size).toBe(sounds.length);
    for (const group of SOUND_GROUPS) expect(new Set(group.sounds.map((sound) => sound.label)).size, group.label).toBe(group.sounds.length);
  });

  it("清單和檔案一對一：不會選了才發現沒有檔案，也沒有白白放著的檔案", () => {
    const files = readdirSync(folder).filter((name) => name.endsWith(".mp3")).map((name) => name.slice(0, -4));
    expect(files.sort()).toEqual(sounds.map((sound) => sound.id).sort());
    expect(readFileSync(`${folder}LICENSE.txt`, "utf8")).toContain("CC0");
  });

  it("長度不超過檔案、對齊點在聲音裡面：片段比素材長，專案會打不開", async () => {
    for (const sound of sounds) {
      const bytes = readFileSync(`${folder}${sound.id}.mp3`);
      const input = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
      const duration = await input.computeDuration();
      input.dispose();
      expect(sound.seconds, `${sound.id} 的檔案長 ${duration}`).toBeLessThanOrEqual(duration + 1e-3);
      expect(sound.hit, sound.id).toBeLessThan(sound.seconds);
      expect(sound.hit, sound.id).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("專案檔裡怎麼記內建音效", () => {
  it("cut-sounds/代號.mp3 來回轉換；使用者自己的檔案不會被當成內建的", () => {
    expect(bundledSoundUri("short-pop")).toBe("cut-sounds/short-pop.mp3");
    expect(bundledSoundId("cut-sounds/short-pop.mp3")).toBe("short-pop");
    for (const uri of ["short-pop.mp3", "/Users/me/cut-sounds/short-pop.mp3", "cut-sounds/short-pop.wav", ""]) expect(bundledSoundId(uri), uri).toBeNull();
    expect([soundEffect("short-pop")?.label, soundEffect("沒有這個"), soundEffect(null)]).toEqual(["啵", undefined, undefined]);
  });

  it("hitOf：剪掉開頭的對齊點跟著往前；變速過、不是內建的就是開頭", () => {
    let doc = movie([10]);
    doc = edit(doc, ...soundCommands(doc, "whoosh", 2, 0.7, { role: SOUND_EFFECT_ROLE, uri: bundledSoundUri("air-whoosh") }), ...soundCommands(doc, "mine", 5, 1, { track: "other", role: SOUND_EFFECT_ROLE }));
    const hit = (from: typeof doc, id: string) => {
      const view = viewOf(from);
      const clip = view.tracks.flatMap((track) => track.clips).find((item) => item.id === id)!;
      return Number(hitOf(view.assetById.get(clip.assetId), clip).toFixed(3));
    };
    expect([hit(doc, "whoosh"), hit(doc, "mine")]).toEqual([0.22, 0]);
    expect(hit(edit(doc, { type: "trim_clip_start", clipId: "whoosh", seconds: 0.1 }), "whoosh")).toBe(0.12);
    expect(hit(edit(doc, { type: "set_clip_speed", clipId: "whoosh", speed: { rate: 2 } }), "whoosh")).toBe(0);
  });
});

import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALL_FORMATS, BufferSource, Input } from "mediabunny";
import { ORDER_MOODS } from "@cut/director-protocol";
import { loopPieces } from "@cut/editor-core";
import { PHONE_PROJECT_FPS, usableFrames } from "@cut/project-adapter";
import { otherSong, SONGS, songById, songChoice, songMegabytes, songToAdd, type Mood, type SongId } from "./songs";
import { soundEffect } from "./sounds";
import { fakeSong } from "./testing";

const folder = fileURLToPath(new URL("../../public/music/", import.meta.url));

/** 每首歌一分鐘幾拍（從聲音量出來的，都是 4/4 拍）。 */
const BPM: Readonly<Record<SongId, number>> = {
  "happy-adventure": 123, "flowerbed-fields": 145, "casual-afternoon": 120, "a-place-i-call-home": 124, "summer-memories": 88, "emotional-piano": 100,
  "power-of-the-beat": 124, "techno-drive": 140, "orchestral-ending": 100, "field-of-dreams": 144, "now-thats-automation": 106, "hot-spring-town": 120,
};

describe("內建配樂的清單", () => {
  it("代號、名稱都不重複，也不和內建音效撞名：專案檔裡都記成 cut-sounds/代號.mp3", () => {
    expect(new Set(SONGS.map(({ id }) => id)).size).toBe(SONGS.length);
    expect(new Set(SONGS.map(({ label }) => label)).size).toBe(SONGS.length);
    for (const { id } of SONGS) expect(soundEffect(id), id).toBeUndefined();
  });

  it("每一種說得出來的感覺至少有一首", () => {
    expect(new Set(SONGS.map(({ mood }) => mood))).toEqual(new Set(Object.keys(ORDER_MOODS)));
  });

  it("清單和檔案一對一，大小一個位元組都不差；每一首的來源、授權都寫在旁邊", () => {
    const files = readdirSync(folder).filter((name) => name.endsWith(".mp3"));
    expect(files.sort()).toEqual(SONGS.map(({ id }) => `${id}.mp3`).sort());
    const license = readFileSync(`${folder}LICENSE.txt`, "utf8");
    expect(license).toContain("CC0 1.0");
    for (const { id, bytes } of SONGS) {
      expect(statSync(`${folder}${id}.mp3`).size, id).toBe(bytes);
      expect(license).toMatch(new RegExp(`${id}\\.mp3 .+ https://soundza\\.com/sound/`));
    }
  });

  it("用到的那一段沒有超過檔案：片段比素材長，專案會打不開", async () => {
    for (const { id, from, to } of SONGS) {
      const input = new Input({ source: new BufferSource(readFileSync(`${folder}${id}.mp3`)), formats: ALL_FORMATS });
      const duration = await input.computeDuration();
      input.dispose();
      expect(to, `${id} 的檔案長 ${duration}`).toBeLessThanOrEqual(duration);
      expect(to - from, id).toBeGreaterThan(30);
    }
  });

  it("影片比歌長、從頭再放的時候接在拍子上：和「整數個四小節」差不到一格", () => {
    for (const song of SONGS) {
      const { info, from } = songToAdd(song, fakeSong(song.id).info);
      const available = usableFrames(info.duration, PHONE_PROJECT_FPS) - usableFrames(from!, PHONE_PROJECT_FPS);
      const again = loopPieces(600 * PHONE_PROJECT_FPS, available, PHONE_PROJECT_FPS)[1]!.at / PHONE_PROJECT_FPS;
      const phrase = (16 * 60) / BPM[song.id];
      expect(Math.abs(again - Math.round(again / phrase) * phrase), song.id).toBeLessThan(0.02);
    }
  });
});

describe("選單與加進專案的資料", () => {
  it("名字看得出是什麼感覺、多大", () => {
    const song = songById("happy-adventure")!;
    expect([songChoice(song), songMegabytes(song)]).toEqual(["輕快：快樂冒險（電玩風，跳跳的）", "0.7 MB"]);
    expect([songById("沒有這首"), songById(null)]).toEqual([undefined, undefined]);
  });

  it("只用 from 到 to 那一段；檔案意外比較短就用到檔案結束", () => {
    const song = songById("casual-afternoon")!;
    expect(songToAdd(song, fakeSong(song.id).info)).toMatchObject({ name: "配樂：悠閒的午後", from: 16, uri: "cut-sounds/casual-afternoon.mp3", info: { duration: 81.202 } });
    expect(songToAdd(song, { ...fakeSong(song.id).info, duration: 50 }).info.duration).toBe(50);
  });
});

describe("otherSong（換一首）", () => {
  it("沒說感覺：照清單輪下去，每一首都輪得到、不會一直是同兩首", () => {
    const heard: string[] = [];
    let playing: string | null = null;
    for (let turn = 0; turn < SONGS.length; turn += 1) {
      playing = otherSong(null, playing)!.id;
      heard.push(playing);
    }
    expect(heard[0]).toBe("casual-afternoon");
    expect(new Set(heard).size).toBe(SONGS.length);
  });

  it("說了感覺：給那一種，而且不是正在放的那首；只有正在放的這首時老實說沒有別首", () => {
    for (const mood of Object.keys(ORDER_MOODS) as Mood[]) {
      const first = otherSong(mood, null)!;
      expect(first.mood).toBe(mood);
      const next = otherSong(mood, first.id);
      if (SONGS.filter((song) => song.mood === mood).length > 1) expect(next).toMatchObject({ mood });
      else expect(next).toBeNull();
      expect(next?.id).not.toBe(first.id);
    }
    // 自己選的歌、已經沒有的代號：當成沒有在放內建的。
    expect(otherSong("epic", "以前有的歌")?.id).toBe("orchestral-ending");
  });
});

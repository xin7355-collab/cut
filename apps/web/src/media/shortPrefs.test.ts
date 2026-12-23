import { describe, expect, it } from "vitest";
import { BACKGROUND_MUSIC_ROLE, bundledSoundUri, NARRATION_ROLE } from "@cut/project-adapter";
import { loadShortPrefs, musicChoice, musicIn, NO_MUSIC, NO_STYLE, saveShortPrefs, shortStyleOf, songChosen, STYLE_MUSIC, type ShortPrefs } from "./shortPrefs";
import { edit, movie, soundCommands } from "./testing";

function memory(text: string | null = null) {
  const store = { text };
  return { store, getItem: () => store.text, setItem: (_key: string, value: string) => void (store.text = value) };
}
const DEFAULTS = loadShortPrefs(null);

describe("上次選了什麼", () => {
  it("存了讀得回來；沒存過、壞掉、選單裡已經沒有的值用預設", () => {
    const storage = memory();
    expect(loadShortPrefs(storage)).toEqual(DEFAULTS);
    const prefs: ShortPrefs = { seconds: 90, style: "food", placing: "blur", by: "scene", byTime: true, music: "techno-drive" };
    for (const music of ["techno-drive", NO_MUSIC, STYLE_MUSIC]) {
      saveShortPrefs({ ...prefs, music }, storage);
      expect(loadShortPrefs(storage)).toEqual({ ...prefs, music });
    }
    expect(loadShortPrefs(memory("{壞掉"))).toEqual(DEFAULTS);
    expect(loadShortPrefs(memory('{"seconds":45,"style":7,"placing":"tile","by":"magic","byTime":"yes","music":"以前有的歌"}'))).toEqual(DEFAULTS);
    // 0.19 存的沒有配樂：其他選擇留著，配樂用預設。
    expect(loadShortPrefs(memory('{"seconds":15,"style":"viral","placing":"blur","by":"talk","byTime":true}'))).toEqual({ seconds: 15, style: "viral", placing: "blur", by: "talk", byTime: true, music: STYLE_MUSIC });
  });

  it("手機不讓網頁存資料：不影響使用", () => {
    expect(() => saveShortPrefs(DEFAULTS, { setItem: () => { throw new Error("QuotaExceededError"); } })).not.toThrow();
    expect(loadShortPrefs({ getItem: () => { throw new Error("SecurityError"); } })).toEqual(DEFAULTS);
  });
});

describe("剪輯風格", () => {
  it("現成的、自己存的都找得到；不套風格、已經刪掉的是 null", () => {
    const mine = { id: "mine-1", name: "我家的", color: { filter: "warm" } } as never;
    expect(shortStyleOf("cinema", [])).toMatchObject({ id: "cinema" });
    expect(shortStyleOf("mine-1", [mine])).toMatchObject({ label: "我家的" });
    expect([shortStyleOf(NO_STYLE, [mine]), shortStyleOf("mine-2", [mine])]).toEqual([null, null]);
  });
});

describe("musicChoice（「配樂」選單現在是哪一個）", () => {
  const prefs = { ...DEFAULTS, music: "techno-drive" };
  const choose = (more: Partial<Parameters<typeof musicChoice>[0]> = {}) => musicChoice({ picked: null, opening: null, history: null, prefs, styled: true, ...more });

  it("還沒剪過：選單上選的 → 影片開頭在放的 → 上次的選擇（第一次是照風格挑）", () => {
    expect(choose({ prefs: DEFAULTS })).toBe(STYLE_MUSIC);
    expect(choose()).toBe("techno-drive");
    expect(choose({ opening: "asset-mine" })).toBe("asset-mine");
    expect(choose({ opening: "asset-mine", picked: NO_MUSIC })).toBe(NO_MUSIC);
  });

  it("剪過了：照現在這一版的音樂。照風格挑的還在放就還是照風格；拿掉了不會自己跑回來", () => {
    const history = { styleSong: "casual-afternoon" };
    expect(choose({ history, opening: "casual-afternoon" })).toBe(STYLE_MUSIC);
    expect(choose({ history })).toBe(NO_MUSIC);
    // 後來自己換過、或說「換一首」換的：留著那一首。
    expect(choose({ history, opening: "happy-adventure" })).toBe("happy-adventure");
    // 同一首，但是使用者自己點名要的：換了風格也不換歌。
    expect(choose({ history: { styleSong: null }, opening: "casual-afternoon" })).toBe("casual-afternoon");
    expect(choose({ history, picked: "techno-drive" })).toBe("techno-drive");
  });

  it("不套風格就沒有風格可以照：不自己加音樂，本來有的留著", () => {
    expect(choose({ prefs: DEFAULTS, styled: false })).toBe(NO_MUSIC);
    expect(choose({ history: { styleSong: "casual-afternoon" }, opening: "casual-afternoon", styled: false })).toBe("casual-afternoon");
  });

  it("songChosen：照風格的是那個風格的歌；自己的歌、不要音樂沒有", () => {
    const cinema = shortStyleOf("cinema", []);
    expect(songChosen(STYLE_MUSIC, cinema)?.id).toBe("orchestral-ending");
    expect(songChosen("techno-drive", cinema)?.id).toBe("techno-drive");
    expect([songChosen(STYLE_MUSIC, null), songChosen(NO_MUSIC, cinema), songChosen("asset-mine", cinema)]).toEqual([undefined, undefined, undefined]);
  });
});

it("當過背景音樂的才列出來（旁白、內建的配樂不算），好幾份專案裡同一首只列一次", () => {
  const doc = movie([10]);
  const first = edit(doc, ...soundCommands(doc, "song", 0, 5, { role: BACKGROUND_MUSIC_ROLE }), ...soundCommands(doc, "voice", 6, 2, { role: NARRATION_ROLE }), ...soundCommands(doc, "own", 8, 2, { role: BACKGROUND_MUSIC_ROLE, uri: bundledSoundUri("happy-adventure") }));
  const second = edit(doc, ...soundCommands(doc, "song", 0, 5, { role: BACKGROUND_MUSIC_ROLE }), ...soundCommands(doc, "other", 6, 2, { role: BACKGROUND_MUSIC_ROLE }));
  expect(musicIn([doc, first, second])).toEqual([{ id: "asset-song", name: "song.mp3" }, { id: "asset-other", name: "other.mp3" }]);
});

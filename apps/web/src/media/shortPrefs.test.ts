import { describe, expect, it } from "vitest";
import { BACKGROUND_MUSIC_ROLE, NARRATION_ROLE } from "@cut/project-adapter";
import { loadShortPrefs, musicIn, NO_STYLE, saveShortPrefs, shortStyleOf, type ShortPrefs } from "./shortPrefs";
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
    const prefs: ShortPrefs = { seconds: 90, style: "food", placing: "blur", by: "scene", byTime: true };
    saveShortPrefs(prefs, storage);
    expect(loadShortPrefs(storage)).toEqual(prefs);
    expect(loadShortPrefs(memory("{壞掉"))).toEqual(DEFAULTS);
    expect(loadShortPrefs(memory('{"seconds":45,"style":7,"placing":"tile","by":"magic","byTime":"yes"}'))).toEqual(DEFAULTS);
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

it("當過背景音樂的才列出來（旁白不算），好幾份專案裡同一首只列一次", () => {
  const doc = movie([10]);
  const first = edit(doc, ...soundCommands(doc, "song", 0, 5, { role: BACKGROUND_MUSIC_ROLE }), ...soundCommands(doc, "voice", 6, 2, { role: NARRATION_ROLE }));
  const second = edit(doc, ...soundCommands(doc, "song", 0, 5, { role: BACKGROUND_MUSIC_ROLE }), ...soundCommands(doc, "other", 6, 2, { role: BACKGROUND_MUSIC_ROLE }));
  expect(musicIn([doc, first, second])).toEqual([{ id: "asset-song", name: "song.mp3" }, { id: "asset-other", name: "other.mp3" }]);
});

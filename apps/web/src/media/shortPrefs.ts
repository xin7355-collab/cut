import { asObjects, BACKGROUND_MUSIC_ROLE, type JsonObject } from "@cut/project-adapter";
import type { PickBy, ShortStyle } from "./autoShort";
import { EDIT_STYLES, partsOfStyle, PLAIN_PACE, titleLookOf } from "./editStyles";
import { PLACINGS, type Placing } from "./formats";
import type { StyleParts } from "./myStyle";
import { TITLE_LOOKS } from "./titleStyles";

/** 剪短影音的選項與上次選了什麼。「一鍵剪成短影音」和「用說的剪」共用：兩邊按「換一版」要剪出同一種東西。 */

export const SHORT_LENGTHS = [
  { value: 15, label: "15 秒" },
  { value: 30, label: "30 秒" },
  { value: 60, label: "60 秒" },
  { value: 90, label: "90 秒" },
  { value: 180, label: "3 分鐘" },
] as const;

export const PICK_WAYS: ReadonlyArray<{ value: PickBy; label: string }> = [
  { value: "auto", label: "自動（看字幕多不多）" },
  { value: "scene", label: "照畫面" },
  { value: "talk", label: "照講的話（要有字幕）" },
  { value: "ai", label: "請 AI 看字幕挑句子" },
];

export const NO_STYLE = "plain";

export interface ShortPrefs {
  seconds: number;
  /** 現成的風格 id、「我的風格」的 id、或 NO_STYLE。 */
  style: string;
  placing: Placing;
  by: PickBy;
  byTime: boolean;
}

const PREFS_KEY = "cut.autoShort";
const DEFAULTS: ShortPrefs = { seconds: 30, style: "vlog", placing: "fill", by: "auto", byTime: false };

/** 值不在選單裡（被改過、舊版）就用預設。 */
export function loadShortPrefs(storage: Pick<Storage, "getItem"> | null = globalThis.localStorage ?? null): ShortPrefs {
  try {
    const saved = JSON.parse(storage?.getItem(PREFS_KEY) ?? "null") as Partial<ShortPrefs> | null;
    return {
      seconds: SHORT_LENGTHS.find(({ value }) => value === saved?.seconds)?.value ?? DEFAULTS.seconds,
      style: typeof saved?.style === "string" ? saved.style : DEFAULTS.style,
      placing: PLACINGS.find(({ value }) => value === saved?.placing)?.value ?? DEFAULTS.placing,
      by: PICK_WAYS.find(({ value }) => value === saved?.by)?.value ?? DEFAULTS.by,
      byTime: saved?.byTime === true,
    };
  } catch {
    return DEFAULTS;
  }
}

export function saveShortPrefs(prefs: ShortPrefs, storage: Pick<Storage, "setItem"> | null = globalThis.localStorage ?? null): void {
  try {
    storage?.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* 私密瀏覽或空間滿：只是下次要重選。 */
  }
}

/** 現成的風格，或自己存的「我的風格」（只有樣子，節奏用一般的）；NO_STYLE、已經刪掉的是 null。 */
export function shortStyleOf(id: string, mine: readonly (StyleParts & { id: string; name: string })[]): ShortStyle | null {
  const style = EDIT_STYLES.find((one) => one.id === id);
  if (style) return { ...style, parts: (size) => partsOfStyle(style, size), title: titleLookOf(style) };
  const own = mine.find((one) => one.id === id);
  return own ? { ...PLAIN_PACE, label: own.name, parts: () => own, title: TITLE_LOOKS[0]! } : null;
}

/** 這幾份專案裡當過背景音樂的素材：換一版時不用重選。 */
export function musicIn(docs: readonly JsonObject[]): Array<{ id: string; name: string }> {
  const songs = new Map<string, { id: string; name: string }>();
  for (const doc of docs) {
    for (const { id, name, role } of asObjects(doc.assets)) if (role === BACKGROUND_MUSIC_ROLE && typeof id === "string") songs.set(id, { id, name: String(name) });
  }
  return [...songs.values()];
}

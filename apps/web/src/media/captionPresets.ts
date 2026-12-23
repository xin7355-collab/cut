import type { EditCommand } from "@cut/editor-core";
import type { CaptionLook, Karaoke, KaraokeMode } from "@cut/project-adapter";

/** 字幕分頁的選項：單句的現成樣式、逐字變色。 */

export interface CaptionPreset {
  id: string;
  label: string;
  look: CaptionLook;
}

/** 只寫和整部片不一樣的地方：整部片之後換了字型、改了大小，這幾種照樣跟著變，也照樣比較顯眼。 */
export const CAPTION_PRESETS: readonly CaptionPreset[] = [
  { id: "key", label: "重點：黃色大字", look: { color: "#FFE14D", scale: 1.35 } },
  { id: "alert", label: "強調：白字紅底", look: { color: "#FFFFFF", backgroundColor: "#E02424FF", outlineWidth: 0, scale: 1.15 } },
  { id: "aside", label: "旁白：小一點、斜體", look: { color: "#DCE8FF", scale: 0.75, italic: true } },
  { id: "center", label: "大字放在畫面中央", look: { alignment: 5, scale: 1.6 } },
];

function sameLook(a: CaptionLook, b: CaptionLook): boolean {
  const keys = Object.keys(a) as Array<keyof CaptionLook>;
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/** 這一句現在是哪一種：same（和整部片一樣）、現成樣式的 id、custom（自己調過的）。 */
export function presetOf(look: CaptionLook | null): string {
  if (!look) return "same";
  return CAPTION_PRESETS.find((preset) => sameLook(preset.look, look))?.id ?? "custom";
}

export const KARAOKE_MODES: ReadonlyArray<{ value: KaraokeMode | "off"; label: string }> = [
  { value: "off", label: "不用" },
  { value: "word", label: "唸到的字變色" },
  { value: "fill", label: "唸過的字都變色" },
  { value: "box", label: "唸到的字加底色" },
  { value: "reveal", label: "唸到才出現" },
];

/** 字用亮的、底色用深的，配白字黑邊都看得清楚。 */
const KARAOKE_COLORS: Readonly<Record<KaraokeMode, Karaoke["color"]>> = { word: "#FFE14D", fill: "#FFE14D", box: "#7C3AED", reveal: "#FFE14D" };

/** 換一種做法：自己選過的顏色留著；還是上一種的預設顏色就換成新的預設（字的顏色拿去當底色會看不清楚）。 */
export function karaokeWith(current: Karaoke | null, mode: KaraokeMode | "off"): Karaoke | null {
  if (mode === "off") return null;
  const chosen = current && current.color.toUpperCase() !== KARAOKE_COLORS[current.mode] ? current.color : null;
  return { mode, color: chosen ?? KARAOKE_COLORS[mode] };
}

export function karaokeCommand(karaoke: Karaoke | null): EditCommand {
  return { type: "batch", label: karaoke ? "逐字變色" : "關掉逐字變色", commands: [{ type: "set_project_own", patch: { karaoke } }] };
}

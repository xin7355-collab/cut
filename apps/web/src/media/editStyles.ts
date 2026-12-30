import type { CaptionStylePatch } from "@cut/editor-core";
import { captionMargin, type KaraokeMode } from "@cut/project-adapter";
import { karaokeWith } from "./captionPresets";
import { FILTER_PRESETS, filterPatch } from "./color";
import type { StyleParts } from "./myStyle";
import type { Size } from "./placement";
import type { SongId } from "./songs";
import { TITLE_LOOKS, type TitleLook } from "./titleStyles";

/**
 * 現成的剪輯風格：一鍵短影音照它決定節奏，「整支 › 剪輯風格」也可以只套用樣子（字幕、濾鏡、轉場）。
 * 只用掌鏡本來就有的濾鏡、轉場、字幕樣式組出來：套完覺得哪裡不合，每一項都能再個別改。
 */

interface CaptionDesign {
  /** 字級：畫面短邊的幾成。 */
  size: number;
  color: string;
  outline: string;
  /** 底色（含透明度）；沒有就是只描邊。 */
  panel?: string;
  serif?: true;
  italic?: true;
  /** 逐字變色怎麼變。 */
  karaoke: KaraokeMode | "off";
}

export interface EditStyle {
  id: string;
  label: string;
  /** 適合什麼影片。 */
  use: string;
  /** 一個畫面大約幾秒。 */
  shot: number;
  /** 最精彩的畫面先放到最前面，吸引人停下來看。 */
  hook?: true;
  /** 同一段剪開的地方一大一小，接起來比較不會跳。 */
  punch?: true;
  /** 字幕的重點字自動放大、變色；自己點過重點字的影片不動。 */
  keyWords?: true;
  /** 有配樂時，沒有人講話的畫面原本的聲音留幾成。 */
  ambience: number;
  filter: string | null;
  transition: { presetId: string; duration: number; every: number } | null;
  caption: CaptionDesign;
  /** 開頭標題的樣式。 */
  title: string;
  /** 沒有自己選音樂時，配哪一首內建的。 */
  song: SongId;
}

export const EDIT_STYLES: readonly EditStyle[] = [
  {
    id: "cinema", label: "電影感", use: "旅遊、風景、紀錄", shot: 3.5, ambience: 0.4, filter: "soft",
    transition: { presetId: "cut.dissolve", duration: 0.5, every: 2 },
    caption: { size: 0.045, color: "#FFFFFF", outline: "#000000", serif: true, karaoke: "off" }, title: "white-plain", song: "orchestral-ending",
  },
  {
    id: "vlog", label: "Vlog", use: "日常生活", shot: 2.5, punch: true, ambience: 0.6, filter: "bright",
    transition: { presetId: "chromatic_whip_cut", duration: 0.35, every: 4 },
    caption: { size: 0.06, color: "#FFFFFF", outline: "#1F2937", karaoke: "off" }, title: "black-on-white", song: "casual-afternoon",
  },
  {
    id: "viral", label: "網紅短影音", use: "TikTok、Reels、Shorts", shot: 1.5, hook: true, punch: true, keyWords: true, ambience: 0.5, filter: "vivid",
    transition: { presetId: "lens_blur_cut", duration: 0.2, every: 3 },
    caption: { size: 0.078, color: "#FFFFFF", outline: "#000000", karaoke: "word" }, title: "yellow-outline", song: "power-of-the-beat",
  },
  {
    id: "ad", label: "商業廣告", use: "商品、店家", shot: 2, hook: true, keyWords: true, ambience: 0.3, filter: "bright",
    transition: { presetId: "cut.push_left", duration: 0.35, every: 2 },
    caption: { size: 0.062, color: "#FFFFFF", outline: "#1D4ED8", panel: "#1D4ED8E6", karaoke: "off" }, title: "white-on-blue", song: "power-of-the-beat",
  },
  {
    id: "food", label: "美食", use: "餐飲", shot: 2, hook: true, keyWords: true, ambience: 0.6, filter: "warm",
    transition: { presetId: "lens_blur_cut", duration: 0.35, every: 3 },
    caption: { size: 0.065, color: "#FFF3C4", outline: "#7C2D12", karaoke: "off" }, title: "black-on-yellow", song: "casual-afternoon",
  },
  {
    id: "family", label: "親子回憶", use: "家庭、旅遊", shot: 3, ambience: 0.6, filter: "warm",
    transition: { presetId: "cut.dissolve", duration: 0.5, every: 2 },
    caption: { size: 0.06, color: "#FFFFFF", outline: "#BE185D", karaoke: "off" }, title: "black-on-white", song: "a-place-i-call-home",
  },
  {
    id: "sport", label: "熱血運動", use: "運動、活動", shot: 1.2, hook: true, punch: true, keyWords: true, ambience: 0.5, filter: "punchy",
    transition: { presetId: "prism_flash_cut", duration: 0.2, every: 2 },
    caption: { size: 0.075, color: "#FFE14D", outline: "#000000", italic: true, karaoke: "off" }, title: "yellow-outline", song: "techno-drive",
  },
  {
    id: "news", label: "新聞紀錄", use: "活動、事件", shot: 3, ambience: 0.8, filter: null,
    transition: null,
    caption: { size: 0.055, color: "#FFFFFF", outline: "#000000", panel: "#000000B3", karaoke: "off" }, title: "white-on-blue", song: "now-thats-automation",
  },
  {
    id: "daily", label: "生活紀錄", use: "日常", shot: 3, ambience: 0.7, filter: "vintage",
    transition: { presetId: "luma_fade", duration: 0.5, every: 4 },
    caption: { size: 0.05, color: "#FFFFFF", outline: "#44403C", karaoke: "off" }, title: "white-plain", song: "summer-memories",
  },
  {
    id: "funny", label: "搞笑娛樂", use: "趣味", shot: 1.8, punch: true, keyWords: true, ambience: 0.8, filter: "vivid",
    transition: { presetId: "cut.spin", duration: 0.35, every: 4 },
    caption: { size: 0.085, color: "#FFFFFF", outline: "#000000", karaoke: "box" }, title: "black-on-yellow", song: "happy-adventure",
  },
];

/** 不套風格、或用自己存的風格時的節奏。 */
export const PLAIN_PACE: Pick<EditStyle, "shot" | "hook" | "punch" | "keyWords" | "ambience"> = { shot: 2.5, ambience: 0.6 };

const round = (value: number) => Number(value.toFixed(1));

function captionPatch({ size, color, outline, panel, serif, italic }: CaptionDesign, canvas: Size): CaptionStylePatch {
  const fontSize = Math.min(160, Math.max(20, Math.round(size * Math.min(canvas.width, canvas.height))));
  return {
    fontFamily: serif ? "Noto Serif TC" : "Noto Sans TC", fontSize, color, outlineColor: outline, outlineWidth: panel ? 0 : round(fontSize * 0.08), backgroundColor: panel ?? "#00000000",
    bold: true, italic: italic ?? false, alignment: 2, marginV: captionMargin(canvas),
    translationFontSize: Math.round(fontSize * 0.66),
  };
}

/** 這個風格在這種畫面大小的字幕、濾鏡、轉場。 */
export function partsOfStyle({ caption, filter, transition }: EditStyle, size: Size): StyleParts {
  return {
    caption: captionPatch(caption, size),
    karaoke: karaokeWith(null, caption.karaoke),
    color: filterPatch(FILTER_PRESETS.find(({ id }) => id === filter) ?? null),
    transition: transition ?? "none",
  };
}

export const titleLookOf = (style: EditStyle): TitleLook => TITLE_LOOKS.find(({ id }) => id === style.title)!;

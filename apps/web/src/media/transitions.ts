import type { TransitionView } from "@cut/project-adapter";

/** 手機畫得出來的四種轉場畫法（對應 Editkin 0.15 的 transition renderer：fade／zoom／whip／flash）。 */
export type TransitionKind = "fade" | "zoom" | "whip" | "flash";

/**
 * Editkin 0.15 社群版內建的轉場樣式（src/creative/haoCorePack.json）：樣式 id → 畫法。
 * 這些樣式都沒有自訂參數，畫法一律用 Editkin 的預設值（見 frameEffectAt）。
 * 不在表上的樣式（電腦版另外裝的素材包、新版 Editkin 的樣式）手機不知道怎麼畫：
 * 輸出時那裡直接切換，並在輸出前提醒（plan.ts 的 warnings），不默默畫成別的樣子。
 */
const PRESET_KINDS = new Map<string, TransitionKind>([
  ["luma_fade", "fade"],
  ["lens_blur_cut", "zoom"],
  ["chromatic_whip_cut", "whip"],
  ["prism_flash_cut", "flash"],
  ["exp26_depth_push", "zoom"],
  ["exp26_laser_slash", "whip"],
  ["exp26_impact_flash", "flash"],
  ["exp26_signal_scan", "whip"],
  ["exp26_data_shutter", "fade"],
  ["exp26_paper_pull", "whip"],
  ["exp26_marker_wipe", "fade"],
  ["exp26_prism_bloom", "flash"],
  ["exp26_glass_orbit", "zoom"],
  ["exp26_editorial_page", "whip"],
  ["exp26_shape_swap", "zoom"],
  ["exp26_clean_hold_cut", "fade"],
]);

/** 樣式 id 的畫法；手機不認得的樣式是 null。 */
export function transitionKind(presetId: string): TransitionKind | null {
  return PRESET_KINDS.get(presetId) ?? null;
}

/** 介面上可選的轉場：四種畫法各一個代表樣式，名稱描述畫面怎麼變（樣式 id 對使用者沒有意義）。 */
export const TRANSITION_CHOICES: readonly { id: string; label: string }[] = [
  { id: "luma_fade", label: "淡出淡入（經過黑畫面）" },
  { id: "lens_blur_cut", label: "推近" },
  { id: "chromatic_whip_cut", label: "甩鏡（畫面往右滑）" },
  { id: "prism_flash_cut", label: "閃白" },
];

/** 長度選項（秒）。0.35 是 Editkin 這些樣式的預設長度。 */
export const TRANSITION_SECONDS: readonly number[] = [0.2, 0.35, 0.5, 1];
export const DEFAULT_TRANSITION_SECONDS = 0.35;

/** 介面顯示用的名稱：選單裡的四種用中文名，其他樣式照實顯示 id。 */
export function transitionLabel(presetId: string): string {
  return TRANSITION_CHOICES.find((choice) => choice.id === presetId)?.label ?? presetId;
}

export interface SegmentTransition {
  kind: TransitionKind;
  /** 秒。 */
  duration: number;
}

/** 一段畫面頭尾的轉場；手機不認得或資料不完整的轉場是 null（輸出時直接切換）。 */
export interface SegmentTransitions {
  in: SegmentTransition | null;
  out: SegmentTransition | null;
}

function drawable(view: TransitionView | null): SegmentTransition | null {
  if (!view) return null;
  const kind = transitionKind(view.presetId);
  // 長度 0 或不是數字時公式會除以 0：當作沒有轉場（這種檔 Editkin 自己也打不開）。
  if (!kind || !Number.isFinite(view.duration) || view.duration <= 0) return null;
  return { kind, duration: view.duration };
}

export function segmentTransitions(clip: { transitionIn: TransitionView | null; transitionOut: TransitionView | null }): SegmentTransitions | undefined {
  const result = { in: drawable(clip.transitionIn), out: drawable(clip.transitionOut) };
  return result.in || result.out ? result : undefined;
}

/** 一格畫面要套的轉場效果。 */
export interface FrameEffect {
  /** 不透明度 0～1：在黑底上淡出淡入。 */
  alpha: number;
  /** 以畫面中心縮放的倍數。 */
  scale: number;
  /** 水平位移，單位是畫面寬度（1 = 整個畫面寬，正數往右）。 */
  offsetX: number;
  /** 加亮的量 0～1：加在 RGB 上（1 = 全白），只加在畫面內容上、不含黑邊。 */
  flash: number;
}

export const NO_EFFECT: Readonly<FrameEffect> = Object.freeze({ alpha: 1, scale: 1, offsetX: 0, flash: 0 });

// Editkin 0.15 的預設參數（render/creativeFilters.ts：fadeCurve 1、zoomAmount 0.08、whip 方向 1 走 100%、flashStrength 0.55）。
const ZOOM_AMOUNT = 0.08;
const FLASH_STRENGTH = 0.55;

/**
 * 片段內第 local 秒（片段長 length 秒）的轉場效果。照 Editkin 0.15 輸出的公式自己實作，
 * 入場在片段開頭 d 秒內、離場在片段結尾 d 秒內，各自從片段自己的時間算（不和相鄰片段重疊）：
 * - 淡出淡入：不透明度 = clamp(local/d) × clamp((length−local)/d)。轉場那一刻是全黑。
 * - 推近：倍數 = (1 + 0.08×max(0, 1−local/d)) × (1 + 0.08×max(0, (local−(length−d))/d))。
 * - 甩鏡：位移 = −max(0, 1−local/d) + max(0, (local−(length−d))/d)：入場從左邊滑進來、離場往右滑出去。
 * - 閃白：加亮 = 0.55×max(0, 1−local/d) + 0.55×max(0, (local−(length−d))/d)。
 */
export function frameEffectAt(transitions: SegmentTransitions | undefined, local: number, length: number): FrameEffect {
  if (!transitions) return NO_EFFECT;
  let alpha = 1;
  let scale = 1;
  let offsetX = 0;
  let flash = 0;
  const entering = transitions.in;
  if (entering) {
    const remaining = Math.max(0, 1 - local / entering.duration);
    if (entering.kind === "fade") alpha *= Math.min(1, Math.max(0, local / entering.duration));
    else if (entering.kind === "zoom") scale *= 1 + ZOOM_AMOUNT * remaining;
    else if (entering.kind === "whip") offsetX -= remaining;
    else flash += FLASH_STRENGTH * remaining;
  }
  const leaving = transitions.out;
  if (leaving) {
    const progress = Math.max(0, (local - (length - leaving.duration)) / leaving.duration);
    if (leaving.kind === "fade") alpha *= Math.min(1, Math.max(0, (length - local) / leaving.duration));
    else if (leaving.kind === "zoom") scale *= 1 + ZOOM_AMOUNT * progress;
    else if (leaving.kind === "whip") offsetX += progress;
    else flash += FLASH_STRENGTH * progress;
  }
  if (alpha === 1 && scale === 1 && offsetX === 0 && flash === 0) return NO_EFFECT;
  return { alpha, scale, offsetX, flash: Math.min(1, flash) };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 等比例縮放、置中放進 box 時佔的範圍（比例不同時另一邊留黑邊）。閃白只加在這個範圍裡。 */
export function containRect(width: number, height: number, box: { width: number; height: number }): Rect {
  if (!(width > 0) || !(height > 0)) return { x: 0, y: 0, width: box.width, height: box.height };
  const scale = Math.min(box.width / width, box.height / height);
  const fitted = { width: width * scale, height: height * scale };
  return { x: (box.width - fitted.width) / 2, y: (box.height - fitted.height) / 2, ...fitted };
}

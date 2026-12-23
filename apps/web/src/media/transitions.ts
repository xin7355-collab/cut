import type { EditCommand, TransitionInput } from "@cut/editor-core";
import type { TransitionView } from "@cut/project-adapter";

/**
 * 只動自己的畫法：前一段的結尾、下一段的開頭各自變化，兩段不會同時出現。
 * fade／zoom／whip／flash 對應 Editkin 0.15 的 transition renderer；後面四種是掌鏡自己的。
 */
export type HalfTransitionKind = "fade" | "zoom" | "whip" | "flash" | "blink" | "spin" | "blur" | "glitch";
/**
 * 前後兩段同時出現的畫法（掌鏡自己的）：在下一段開頭的那幾格，把前一段停住的最後一格和正在播的下一段合在一起。
 * 時間軸上兩段照樣不重疊（Editkin 不准同一軌的片段重疊），所以總長度不變。
 */
export type HeldTransitionKind =
  | "push-left" | "push-right" | "push-up" | "push-down"
  | "wipe-left" | "wipe-right" | "wipe-up" | "wipe-down"
  | "dissolve" | "circle" | "zoom-out";
export type TransitionKind = HalfTransitionKind | HeldTransitionKind;

const HELD: ReadonlySet<TransitionKind> = new Set<HeldTransitionKind>([
  "push-left", "push-right", "push-up", "push-down", "wipe-left", "wipe-right", "wipe-up", "wipe-down", "dissolve", "circle", "zoom-out",
]);

export function isHeldKind(kind: TransitionKind): kind is HeldTransitionKind {
  return HELD.has(kind);
}

export interface TransitionChoice {
  id: string;
  label: string;
  kind: TransitionKind;
}

/**
 * 介面上可選的轉場，照看起來像什麼分組。
 * 前四種存 Editkin 0.15 內建的樣式 id（電腦版也畫得出來）；`cut.` 開頭的是掌鏡自己的：
 * 電腦版 Editkin 打得開、也會保留，但它不認得，那裡會直接切換。
 */
export const TRANSITION_GROUPS: readonly { label: string; choices: readonly TransitionChoice[] }[] = [
  { label: "溶解、淡化", choices: [
    { id: "cut.dissolve", label: "交叉溶解", kind: "dissolve" },
    { id: "luma_fade", label: "淡出淡入（經過黑畫面）", kind: "fade" },
    { id: "cut.blink", label: "閃黑", kind: "blink" },
    { id: "prism_flash_cut", label: "閃白", kind: "flash" },
  ] },
  { label: "滑動", choices: [
    { id: "cut.push_left", label: "往左推", kind: "push-left" },
    { id: "cut.push_right", label: "往右推", kind: "push-right" },
    { id: "cut.push_up", label: "往上推", kind: "push-up" },
    { id: "cut.push_down", label: "往下推", kind: "push-down" },
    { id: "chromatic_whip_cut", label: "甩鏡（畫面往右滑）", kind: "whip" },
  ] },
  { label: "擦除", choices: [
    { id: "cut.wipe_left", label: "往左擦除", kind: "wipe-left" },
    { id: "cut.wipe_right", label: "往右擦除", kind: "wipe-right" },
    { id: "cut.wipe_up", label: "往上擦除", kind: "wipe-up" },
    { id: "cut.wipe_down", label: "往下擦除", kind: "wipe-down" },
    { id: "cut.circle", label: "圓形展開", kind: "circle" },
  ] },
  { label: "鏡頭", choices: [
    { id: "lens_blur_cut", label: "推近", kind: "zoom" },
    { id: "cut.zoom_out", label: "拉遠", kind: "zoom-out" },
    { id: "cut.spin", label: "旋轉", kind: "spin" },
  ] },
  { label: "特效", choices: [
    { id: "cut.blur", label: "模糊", kind: "blur" },
    { id: "cut.glitch", label: "故障感", kind: "glitch" },
  ] },
];

export const TRANSITION_CHOICES: readonly TransitionChoice[] = TRANSITION_GROUPS.flatMap((group) => group.choices);

/**
 * 樣式 id → 畫法：選單上的，加上 Editkin 0.15 社群版內建的其他樣式（src/creative/haoCorePack.json）。
 * Editkin 的樣式都沒有自訂參數，畫法一律用它的預設值（見 frameEffectAt）。
 * 不在表上的樣式（電腦版另外裝的素材包、新版 Editkin 的樣式）手機不知道怎麼畫：
 * 輸出時那裡直接切換，並在輸出前提醒（plan.ts 的 warnings），不默默畫成別的樣子。
 */
const PRESET_KINDS = new Map<string, TransitionKind>([
  ...TRANSITION_CHOICES.map((choice): [string, TransitionKind] => [choice.id, choice.kind]),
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

/** 掌鏡自己的樣式：電腦版 Editkin 畫不出來，介面上要講。 */
export function isOwnTransition(presetId: string): boolean {
  return presetId.startsWith("cut.");
}

/** 長度選項（秒）。0.35 是 Editkin 這些樣式的預設長度。 */
export const TRANSITION_SECONDS: readonly number[] = [0.2, 0.35, 0.5, 1];
export const DEFAULT_TRANSITION_SECONDS = 0.35;

/** 介面顯示用的名稱：選單裡的用中文名，其他樣式照實顯示 id。 */
export function transitionLabel(presetId: string): string {
  return TRANSITION_CHOICES.find((choice) => choice.id === presetId)?.label ?? presetId;
}

/** 兩段緊接著的地方。 */
export interface Joint<T> {
  left: T;
  right: T;
}

/** 主畫面上所有「緊接著」的接點：轉場只能加在這些地方。和剪輯核心同一個容差（半格）。 */
export function joints<T extends { start: number; end: number }>(clips: readonly T[], fps: number): Joint<T>[] {
  const ordered = [...clips].sort((a, b) => a.start - b.start);
  return ordered.slice(1).flatMap((right, index) => (Math.abs(ordered[index]!.end - right.start) <= 0.5 / fps ? [{ left: ordered[index]!, right }] : []));
}

/** 一個接點的轉場要改兩邊：前一段的離場、後一段的入場，同一個樣式與長度；null 是拿掉。 */
export function jointCommands(leftId: string, rightId: string, value: TransitionInput | null): [EditCommand, EditCommand] {
  return [
    { type: "set_clip_creative", clipId: leftId, patch: { transitionOut: value } },
    { type: "set_clip_creative", clipId: rightId, patch: { transitionIn: value } },
  ];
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
  /** 整個畫面順時針轉幾度（會自動放大到不露黑角，見 placement.ts 的 coverScale）。 */
  rotation: number;
  /** 模糊的程度 0～1（1 = 最糊）。 */
  blur: number;
  /** 故障感的程度 0～1。 */
  glitch: number;
}

export const NO_EFFECT: Readonly<FrameEffect> = Object.freeze({ alpha: 1, scale: 1, offsetX: 0, flash: 0, rotation: 0, blur: 0, glitch: 0 });

// Editkin 0.15 的預設參數（render/creativeFilters.ts：fadeCurve 1、zoomAmount 0.08、whip 方向 1 走 100%、flashStrength 0.55）。
const ZOOM_AMOUNT = 0.08;
const FLASH_STRENGTH = 0.55;
/** 旋轉轉場：前一段轉出 90 度、下一段從 −90 度轉正。 */
const SPIN_DEGREES = 90;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/**
 * 片段內第 local 秒（片段長 length 秒）的轉場效果。入場在片段開頭 d 秒內、離場在片段結尾 d 秒內，
 * 各自從片段自己的時間算（不和相鄰片段重疊）。離接點多近用 near 表示：接點上是 1、離 d 秒遠是 0。
 *
 * 照 Editkin 0.15 輸出的公式（自己實作）：
 * - 淡出淡入：不透明度 = clamp(local/d) × clamp((length−local)/d)。轉場那一刻是全黑。
 * - 推近：倍數 = (1 + 0.08×near入) × (1 + 0.08×near離)。
 * - 甩鏡：位移 = −near入 + near離：入場從左邊滑進來、離場往右滑出去。
 * - 閃白：加亮 = 0.55×near入 + 0.55×near離。
 * 掌鏡自己的：
 * - 閃黑：接點前後各半個 d 是全黑，外面半個 d 變暗、變亮。比淡出淡入俐落。
 * - 旋轉：離場加速轉出去、入場減速轉正（平方），像把鏡頭甩了一圈。
 * - 模糊、故障感：越靠近接點越強。
 * 前後兩段同時出現的畫法（isHeldKind）不在這裡：見 heldTransitionAt。
 */
export function frameEffectAt(transitions: SegmentTransitions | undefined, local: number, length: number): FrameEffect {
  if (!transitions) return NO_EFFECT;
  const effect: FrameEffect = { ...NO_EFFECT };
  let changed = false;
  const apply = (transition: SegmentTransition | null, distance: number, direction: -1 | 1) => {
    if (!transition || isHeldKind(transition.kind)) return;
    const near = Math.max(0, 1 - distance / transition.duration);
    if (near <= 0) return;
    changed = true;
    switch (transition.kind) {
      case "fade":
        effect.alpha *= clamp01(distance / transition.duration);
        break;
      case "blink":
        effect.alpha *= clamp01((distance / transition.duration - 0.5) * 2);
        break;
      case "zoom":
        effect.scale *= 1 + ZOOM_AMOUNT * near;
        break;
      case "whip":
        effect.offsetX += direction * near;
        break;
      case "flash":
        effect.flash = Math.min(1, effect.flash + FLASH_STRENGTH * near);
        break;
      case "spin":
        effect.rotation += direction * SPIN_DEGREES * near * near;
        break;
      case "blur":
        effect.blur = Math.max(effect.blur, near);
        break;
      case "glitch":
        effect.glitch = Math.max(effect.glitch, near);
        break;
    }
  };
  apply(transitions.in, local, -1);
  apply(transitions.out, length - local, 1);
  return changed ? effect : NO_EFFECT;
}

export interface HeldTransition {
  kind: HeldTransitionKind;
  /** 進度 0～1（已經加上加減速）：0 = 還是前一段、1 = 完全是這一段。 */
  progress: number;
}

/**
 * 片段內第 local 秒是不是正在和前一段的最後一格合在一起（滑動、擦除、溶解…）；不是就是 null。
 * frame 是一格多長：第一格就要看得出變化（不然會像多停了一格），所以進度從 1/(n+1) 開始、走到 n/(n+1)。
 */
export function heldTransitionAt(transitions: SegmentTransitions | undefined, local: number, frame: number): HeldTransition | null {
  const entering = transitions?.in;
  if (!entering || !isHeldKind(entering.kind) || local < 0 || local >= entering.duration - frame / 2) return null;
  const linear = clamp01((local + frame) / (entering.duration + frame));
  // 溶解用等速（亮度變化才平均）；會動的先加速再減速。
  return { kind: entering.kind, progress: entering.kind === "dissolve" ? linear : linear * linear * (3 - 2 * linear) };
}

/** 這一段開頭要用到前一段的最後一格。 */
export function needsPrevious(transitions: SegmentTransitions | undefined): boolean {
  return Boolean(transitions?.in && isHeldKind(transitions.in.kind));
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

/**
 * 四邊往外對齊到整數。瀏覽器會把影片、畫布的邊對齊到整個像素，可能少掉不到 1 點；
 * 橫的影片在直式畫面裡填滿要再放大 3 倍，少掉的那一點就變成一條看得到的黑邊。
 */
export function outward(rect: Rect): Rect {
  // 差一點點是浮點數誤差，不是真的多出來。
  const x = Math.floor(rect.x + 1e-6);
  const y = Math.floor(rect.y + 1e-6);
  return { x, y, width: Math.ceil(rect.x + rect.width - 1e-6) - x, height: Math.ceil(rect.y + rect.height - 1e-6) - y };
}

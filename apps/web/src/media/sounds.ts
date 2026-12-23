import type { AssetView, ClipView } from "@cut/project-adapter";

/**
 * 掌鏡內建的音效（規則與清單，Node 可測）。
 *
 * 檔案在 apps/web/public/sounds/（CC0，來源與授權見那裡的 LICENSE.txt），用到才下載，下載過就留在手機上（sw.ts）。
 * 專案檔裡只記「cut-sounds/<id>.mp3」，不存進手機的影片空間：打開專案時從網站（或快取）抓回來就好。
 * id 就是檔名，已經有專案在用，不能改名；要換聲音就用新的 id。
 */

export interface SoundEffect {
  id: string;
  label: string;
  /** 聽得到的長度（秒）：檔案後面的靜音不算，不然會佔住軌道、和下一個音效撞在一起。 */
  seconds: number;
  /**
   * 對齊點：從第幾秒開始算是「打在點上」。咻、越來越強的是最大聲的那一刻，其他是聲音真正開始的那一刻
   * （檔案開頭常有零點幾秒的空白）。放在轉場、字卡出現的時間時，對齊的是這裡，不是檔案開頭。
   */
  hit: number;
}

export interface SoundGroup {
  id: string;
  label: string;
  sounds: readonly SoundEffect[];
}

export const SOUND_GROUPS: readonly SoundGroup[] = [
  {
    id: "whoosh",
    label: "咻（換畫面）",
    sounds: [
      { id: "air-whoosh", label: "咻", seconds: 0.71, hit: 0.22 },
      { id: "fast-cloth-whoosh", label: "咻（很快）", seconds: 0.52, hit: 0.07 },
      { id: "reverse-whoosh", label: "咻（由小變大）", seconds: 0.77, hit: 0.52 },
      { id: "big-whoosh-swipe", label: "咻（電影感）", seconds: 2.96, hit: 0.62 },
      { id: "record-rewind-whoosh", label: "倒帶", seconds: 1.42, hit: 0.18 },
    ],
  },
  {
    id: "ding",
    label: "叮（重點、提示）",
    sounds: [
      { id: "bell-chime-synth", label: "叮", seconds: 0.67, hit: 0 },
      { id: "glass-ding", label: "叮（玻璃杯）", seconds: 0.51, hit: 0 },
      { id: "two-tone-hint-chime", label: "叮咚", seconds: 0.21, hit: 0 },
      { id: "success-beep", label: "答對了", seconds: 0.5, hit: 0 },
      { id: "bright-notification-chime", label: "收到通知", seconds: 0.46, hit: 0 },
    ],
  },
  {
    id: "pop",
    label: "啵（彈出來）",
    sounds: [
      { id: "short-pop", label: "啵", seconds: 0.13, hit: 0 },
      { id: "low-bubble-pop", label: "啵（低一點）", seconds: 0.17, hit: 0.07 },
      { id: "bubble-1-2", label: "泡泡", seconds: 0.55, hit: 0.06 },
      { id: "cute-pop-up-zip", label: "可愛彈出", seconds: 0.67, hit: 0 },
      { id: "cartoon-pop-up-appearance", label: "卡通登場", seconds: 0.45, hit: 0 },
    ],
  },
  {
    id: "hit",
    label: "咚（重擊）",
    sounds: [
      { id: "deep-bass-thump", label: "咚", seconds: 1.26, hit: 0.04 },
      { id: "hit-4", label: "啪", seconds: 0.19, hit: 0.06 },
      { id: "distant-bass-boom", label: "轟", seconds: 2.74, hit: 0 },
      { id: "cinematic-braam", label: "震撼登場", seconds: 2.3, hit: 0.1 },
      { id: "short-crash-cymbal", label: "鏘（銅鈸）", seconds: 1.45, hit: 0 },
    ],
  },
  {
    id: "cheer",
    label: "掌聲、慶祝",
    sounds: [
      { id: "stadium-crowd-applause", label: "掌聲（很多人）", seconds: 5.83, hit: 0 },
      { id: "crowd-clapping", label: "掌聲（一群朋友）", seconds: 4.68, hit: 0 },
      { id: "level-up-success-fanfare", label: "過關", seconds: 3.43, hit: 0 },
      { id: "brass-fanfare-stinger", label: "號角", seconds: 4.76, hit: 0.43 },
      { id: "party-popper-pop-with-air-rush", label: "拉炮", seconds: 0.61, hit: 0.08 },
      { id: "champagne-cork-pop", label: "開香檳", seconds: 0.52, hit: 0 },
    ],
  },
  {
    id: "funny",
    label: "搞笑",
    sounds: [
      { id: "bah-dum-tss-sting", label: "咚咚鏘（冷笑話）", seconds: 2.73, hit: 0 },
      { id: "fail-party-horn-wah-wah", label: "失敗喇叭", seconds: 2.97, hit: 0 },
      { id: "vinyl-scratch", label: "唱片刮一下", seconds: 0.8, hit: 0 },
      { id: "incorrect-buzzer", label: "答錯了", seconds: 0.6, hit: 0 },
    ],
  },
  {
    id: "magic",
    label: "閃亮、魔法",
    sounds: [
      { id: "cartoon-wink-sparkle", label: "閃一下", seconds: 0.89, hit: 0 },
      { id: "achievement-sparkle", label: "閃閃發光", seconds: 1.35, hit: 0 },
      { id: "shimmering-harp-arpeggio", label: "豎琴", seconds: 3.84, hit: 0 },
      { id: "magical-appearance-poof", label: "變身", seconds: 4.83, hit: 0.26 },
    ],
  },
  {
    id: "rise",
    label: "鋪陳、倒數",
    sounds: [
      { id: "fast-ascend-riser", label: "往上升", seconds: 0.45, hit: 0.18 },
      { id: "noise-riser-sound-fx", label: "越來越強", seconds: 2.77, hit: 2.52 },
      { id: "reverse-cymbal-crash", label: "倒轉的銅鈸", seconds: 3.07, hit: 3.03 },
      { id: "snare-drumroll", label: "鼓聲滾奏", seconds: 6.24, hit: 0 },
      { id: "countdown-beeper", label: "倒數嗶嗶", seconds: 5.32, hit: 0 },
    ],
  },
  {
    id: "daily",
    label: "生活",
    sounds: [
      { id: "camera-shutter-snap", label: "相機快門", seconds: 0.28, hit: 0.11 },
      { id: "book-page-flip", label: "翻頁", seconds: 1.07, hit: 0.5 },
      { id: "paper-rip", label: "撕紙", seconds: 0.43, hit: 0.11 },
      { id: "mechanical-keyboard-keystroke", label: "鍵盤", seconds: 0.4, hit: 0.01 },
      { id: "mouse-click-crisp", label: "滑鼠", seconds: 0.3, hit: 0.03 },
      { id: "cash-register-closing", label: "收銀機", seconds: 1.88, hit: 0.97 },
      { id: "finger-snap", label: "彈手指", seconds: 0.23, hit: 0.07 },
      { id: "light-switch-click", label: "開關", seconds: 0.18, hit: 0.04 },
      { id: "digital-glitch-hit", label: "訊號不良", seconds: 0.57, hit: 0 },
      { id: "vhs-glitch", label: "老錄影帶", seconds: 1.21, hit: 0 },
    ],
  },
];

const byId = new Map(SOUND_GROUPS.flatMap((group) => group.sounds).map((sound) => [sound.id, sound]));

export function soundEffect(id: string | null | undefined): SoundEffect | undefined {
  return id ? byId.get(id) : undefined;
}

/** 這個片段從開頭算起第幾秒「打在點上」；不是內建的音效，或變速過對不準，就是開頭。 */
export function hitOf(asset: AssetView | undefined, clip: Pick<ClipView, "sourceStart" | "duration" | "timing">): number {
  const sound = soundEffect(asset?.bundled);
  if (!sound || clip.timing) return 0;
  return Math.min(clip.duration, Math.max(0, sound.hit - clip.sourceStart));
}

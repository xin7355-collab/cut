import type {
  Backdrop, Behind, CaptionLook, CaptionStyleView, ClipShape, Emphasis, FollowPath, JsonObject, Karaoke, MosaicData, MosaicStyle, SideData, SlowZoom, SpeedPoint, SteadyData, TimedSound,
  VoiceKind,
} from "@cut/project-adapter";

export interface CaptionInput {
  id?: string;
  text: string;
  start: number;
  duration: number;
}

export interface CaptionPatch {
  text?: string;
  start?: number;
  duration?: number;
  /** null = 移除第二行翻譯 */
  translation?: { text: string; language: string } | null;
}

/** smart_cut_clip 要保留的一段：片段裡的秒數（0 = 片段開頭），不是時間軸、也不是素材的時間（Editkin 的 SmartCutKeepRange）。 */
export interface KeepRange {
  start: number;
  end: number;
}

/** import_asset 的素材：Editkin MediaAsset 的必要欄位（手機只加一般的影片、聲音、照片，不加預合成或圖片序列）。 */
export interface AssetInput {
  id: string;
  name: string;
  kind: "video" | "audio" | "image";
  uri: string;
  duration: number;
  /** 素材的用途：背景音樂是 "background-music"（Editkin 輸出時淡入淡出、被人聲壓低、預覽分開播）。 */
  role?: string;
  width?: number;
  height?: number;
}

/**
 * add_clip 的片段：完整的 Editkin TimelineClip（用 project-adapter 的 newTimelineClip 產生）。
 * 手機只收沒有動畫、特效、版面的片段；時間不會自動對齊影格（Editkin 也不會），呼叫的一方要先算好整數格。
 */
export type ClipInput = JsonObject & { id: string; assetId: string; trackId: string };

/**
 * add_motion_graphic 的字卡：Editkin MotionGraphic 第一版（v1）的完整欄位，用 project-adapter 的 newGraphic 產生。
 * 可以多帶掌鏡自己的 `cut`（對齊、底色、角度…）。
 */
export type GraphicInput = JsonObject & { id: string };

/** update_motion_graphic 的修改：只寫要改的欄位（id、格式版本不能改）；cut 是整組換掉，null = 拿掉。 */
export type GraphicPatch = JsonObject;

/** add_track 的軌道：Editkin 的 TimelineTrack。手機只加空的、沒鎖、沒靜音的畫面軌或聲音軌，放在最後（最上層）。 */
export type TrackInput = JsonObject & { id: string; name: string; kind: "video" | "audio" };

/** 掌鏡自己的片段設定（存在 clip.cut）；null = 拿掉，沒寫 = 不動。 */
export interface ClipOwnPatch {
  /** 鏡頭慢慢推近、拉遠。 */
  motion?: SlowZoom | null;
  /** 疊加畫面的形狀。 */
  shape?: ClipShape | null;
  /** 整支都顯示：開頭與長度跟著主畫面走（只有照片、圖片可以）。 */
  whole?: true | null;
  /** 背景音樂自動接到片尾：自己取一個不重複的代號（同一首的每一段都記這個）；null = 播完就停，只留第一段。 */
  loop?: string | null;
  /** 旁白：這段播的時候，影片本身的聲音剩幾倍（0～1，0 = 關掉）；null = 照原樣。 */
  duck?: number | null;
  /** 變聲（null = 原本的聲音）。只有影片、旁白可以，音樂和音效不行。 */
  voice?: VoiceKind | null;
  /** 只留人（AI 去背）。 */
  cutout?: "person" | null;
  /** 去背之後，後面放什麼（null = 不放）。 */
  behind?: Behind | null;
  /** 畫面跟著人走。 */
  follow?: { path: FollowPath } | null;
  /** 防手震（用 project-adapter 的 steadyJson 產生）。 */
  steady?: SteadyData | null;
  /** 並排：同一段裡一起放的其他畫面（用 project-adapter 的 sideJson 產生），整組換掉。只有主畫面可以。 */
  side?: SideData | null;
}

/** 掌鏡自己的專案設定（存在專案的 cut）；null = 拿掉，沒寫 = 不動。 */
export interface ProjectOwnPatch {
  /** 畫面蓋不滿時後面放什麼（null = 黑色）。 */
  backdrop?: Backdrop | null;
  /** 講到哪個字，哪個字變色。 */
  karaoke?: Karaoke | null;
  /** 字幕的重點字變成什麼顏色、多大（null = 預設）。 */
  emphasis?: Emphasis | null;
  /** 馬賽克遮成什麼樣子、多大（null = 預設）。 */
  mosaic?: MosaicStyle | null;
  /** 錄旁白時要唸的稿子（null = 沒有）。 */
  script?: string | null;
}

/** 掌鏡自己的素材設定（存在 asset.cut）；null = 拿掉，沒寫 = 不動。 */
export interface AssetOwnPatch {
  /** 裡面要遮的臉、車牌（用 project-adapter 的 mosaicPathJson 產生），整組換掉。 */
  mosaic?: MosaicData | null;
}

/** 掌鏡自己的單句字幕設定（存在 caption.cut）；null = 拿掉，沒寫 = 不動。 */
export interface CaptionOwnPatch {
  /** 這一句和整部片不一樣的樣式，整組換掉（null = 和整部片一樣）。 */
  style?: CaptionLook | null;
  /** 這一句要放大、變色的重點字，整組換掉（null 或空的 = 沒有）。 */
  marks?: readonly string[] | null;
}

/** 轉場：Editkin 的 CreativeTransition。presetId 是 Editkin 的轉場樣式（例如 luma_fade），duration 是秒。 */
export interface TransitionInput {
  presetId: string;
  duration: number;
}

/**
 * set_clip_creative 的修改：手機只改轉場（電腦版的濾鏡、特效樣式原封不動）。
 * transitionIn 是片段開頭、transitionOut 是片段結尾；null = 移除，沒寫 = 不動。
 */
export interface CreativePatch {
  transitionIn?: TransitionInput | null;
  transitionOut?: TransitionInput | null;
}

/** Editkin 0.15 片段調色（ColorAdjustments）的欄位。白平衡三個通道是 log2 增益，舊檔可以沒有。 */
export const COLOR_KEYS = [
  "brightness", "contrast", "saturation", "hue", "exposure", "temperature", "tint", "pivot",
  "shadows", "highlights", "blacks", "whites", "whiteBalanceRed", "whiteBalanceGreen", "whiteBalanceBlue",
] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];
export type ColorValues = Record<ColorKey, number>;

/** set_clip_color 的修改：只寫要改的值，沒寫的不動（和 Editkin 一樣是合併，不是整組換掉）。 */
export type ColorPatch = Partial<ColorValues>;

/**
 * Editkin 0.15 片段的平面位置（Transform2D）。輸出時片段先等比例縮放、置中放進畫布（比例不同時留黑邊），
 * 再以畫布中心縮放 scale 倍、順時針轉 rotation 度，最後移動 x、y（專案畫布的像素，往右、往下是正）；opacity 是不透明度 0～1。
 */
export const TRANSFORM_KEYS = ["x", "y", "scale", "rotation", "opacity"] as const;
export type TransformKey = (typeof TRANSFORM_KEYS)[number];
export type TransformValues = Record<TransformKey, number>;

/** update_clip_transform 的修改：只寫要改的值，沒寫的不動（和 Editkin 一樣是合併）。 */
export type TransformPatch = Partial<TransformValues>;

/** set_caption_style 的修改（整部片的字幕樣式）：只寫要改的欄位，沒寫的不動。 */
export type CaptionStylePatch = Partial<CaptionStyleView>;

/**
 * 變速的設定：固定倍數（rate）或曲線（curve，有給就不看 rate），可以倒著播。
 * sound：維持音高（預設）、跟著變快變慢、靜音；倒轉一律沒有聲音。
 */
export interface ClipSpeedInput {
  rate?: number;
  curve?: readonly SpeedPoint[];
  reverse?: boolean;
  sound?: TimedSound;
}

/** 片段的頭或尾。 */
export type ClipEdge = "start" | "end";

/**
 * 指令名稱與參數刻意沿用 Editkin 0.15 的 EditorCommand（src/domain/commandTypes.ts），
 * 讓對照測試能把同一筆指令同時丟給 Editkin 與我們，逐欄比對結果。時間單位一律是秒（Editkin 的存法）。
 * 標「掌鏡自己的」是 Editkin 0.15 沒有的指令（OWN_COMMANDS），不能送進對照測試，也不能交給 Editkin 重播。
 */
export type EditCommand =
  | { type: "split_clip"; clipId: string; at: number; newClipId?: string }
  | { type: "delete_clip"; clipId: string }
  | { type: "ripple_delete_clip"; clipId: string }
  | { type: "move_clip"; clipId: string; timelineStart: number }
  | { type: "trim_clip_start"; clipId: string; seconds: number }
  | { type: "trim_clip_end"; clipId: string; seconds: number }
  | { type: "set_clip_volume"; clipId: string; volume: number }
  /** 只留下 keepRanges，中間剪掉、後面往前補；segmentIds 第一個必須是原片段 id（Editkin 的規則），不給就自動產生。 */
  | { type: "smart_cut_clip"; clipId: string; keepRanges: KeepRange[]; segmentIds?: string[] }
  | { type: "import_asset"; asset: AssetInput }
  | { type: "add_clip"; clip: ClipInput }
  | { type: "set_clip_creative"; clipId: string; patch: CreativePatch }
  | { type: "set_clip_color"; clipId: string; patch: ColorPatch }
  | { type: "update_clip_transform"; clipId: string; patch: TransformPatch }
  /** 綠幕、藍幕去背：整組換掉（project-adapter 的 chromaKeyJson 產生）；不給 settings = 拿掉。 */
  | { type: "set_clip_chroma_key"; clipId: string; settings?: JsonObject }
  | { type: "set_project_resolution"; width: number; height: number }
  | { type: "add_track"; track: TrackInput }
  | { type: "add_motion_graphic"; graphic: GraphicInput }
  | { type: "update_motion_graphic"; graphicId: string; patch: GraphicPatch }
  | { type: "delete_motion_graphic"; graphicId: string }
  /** 掌鏡自己的：變速、倒轉；null = 恢復原速。主畫面軌後面的東西跟著移。 */
  | { type: "set_clip_speed"; clipId: string; speed: ClipSpeedInput | null }
  /** 掌鏡自己的：在時間軸的 at 秒停住 seconds 秒。freezeId 是定格那段、rightId 是切開後右邊那段，不給就自動產生。 */
  | { type: "freeze_frame"; clipId: string; at: number; seconds: number; freezeId?: string; rightId?: string }
  /** 掌鏡自己的：照片、定格停留幾秒，後面跟著移。 */
  | { type: "set_still_duration"; clipId: string; seconds: number }
  /** 掌鏡自己的：把片段的頭（或尾）拉到整段剩 seconds 秒，變短變長都行（範圍見 resizeRange）。主畫面軌後面的東西跟著移。 */
  | { type: "resize_clip"; clipId: string; edge: ClipEdge; seconds: number }
  /** 掌鏡自己的：主畫面片段換順序（order 是全部片段的新順序）；字幕、音效跟著自己那一段走。 */
  | { type: "reorder_clips"; order: string[] }
  /** 掌鏡自己的：在主畫面的接縫空出幾秒，後面往後移（插入素材用）。 */
  | { type: "insert_gap"; at: number; seconds: number }
  /** 掌鏡自己的：主畫面第 at 秒那一段是空的（黑畫面），拿掉它，後面往前補。 */
  | { type: "close_gap"; at: number }
  /** 掌鏡自己的：複製一段接在後面；不給 newClipId 就自動產生。 */
  | { type: "duplicate_clip"; clipId: string; newClipId?: string }
  /**
   * 掌鏡自己的：這一段換成別的影片、照片，從新素材的第 sourceStart 秒開始；位置、長度、濾鏡、轉場、速度都不變。
   * 名稱和參數同 Editkin 的 GPL 開發快照（schemaVersion 9）；0.15 沒有這個指令。expectedAssetId 不對就拒絕：代表畫面上看到的已經不是這一段了。
   */
  | { type: "replace_clip_source"; clipId: string; expectedAssetId: string; assetId: string; sourceStart: number }
  /** 掌鏡自己的：片段、整個專案的設定（慢慢推近、形狀、音樂自動接到片尾、講話時影片變小聲、背景…）。 */
  | { type: "set_clip_own"; clipId: string; patch: ClipOwnPatch }
  | { type: "set_project_own"; patch: ProjectOwnPatch }
  /** 掌鏡自己的：這支影片、這張照片裡要遮的地方。用到它的每一段都會遮。 */
  | { type: "set_asset_own"; assetId: string; patch: AssetOwnPatch }
  /** 掌鏡自己的：這一句字幕用不同的樣式。 */
  | { type: "set_caption_own"; captionId: string; patch: CaptionOwnPatch }
  | { type: "rename_project"; name: string }
  | { type: "add_caption"; caption: CaptionInput }
  | { type: "update_caption"; captionId: string; patch: CaptionPatch }
  | { type: "delete_caption"; captionId: string }
  | { type: "set_caption_style"; patch: CaptionStylePatch }
  | { type: "batch"; label: string; commands: EditCommand[] };

const LABELS: Record<EditCommand["type"], string> = {
  split_clip: "分割片段",
  delete_clip: "刪除片段",
  ripple_delete_clip: "波紋刪除",
  move_clip: "移動片段",
  trim_clip_start: "修剪開頭",
  trim_clip_end: "修剪結尾",
  set_clip_volume: "調整音量",
  smart_cut_clip: "剪掉不要的段落",
  import_asset: "加入素材",
  add_clip: "加入片段",
  set_clip_creative: "轉場",
  set_clip_color: "調色",
  update_clip_transform: "位置與大小",
  set_clip_chroma_key: "綠幕去背",
  set_project_resolution: "畫面比例",
  add_track: "加一層",
  add_motion_graphic: "加字卡",
  update_motion_graphic: "修改字卡",
  delete_motion_graphic: "刪除字卡",
  set_clip_speed: "變速",
  freeze_frame: "定格",
  set_still_duration: "停留時間",
  resize_clip: "調整長短",
  reorder_clips: "換順序",
  insert_gap: "空出位置",
  close_gap: "拿掉黑畫面",
  duplicate_clip: "複製片段",
  replace_clip_source: "換掉畫面",
  set_clip_own: "片段設定",
  set_project_own: "背景",
  set_asset_own: "馬賽克",
  set_caption_own: "這句的樣式",
  rename_project: "改名稱",
  add_caption: "新增字幕",
  update_caption: "修改字幕",
  delete_caption: "刪除字幕",
  set_caption_style: "字幕樣式",
  batch: "多個動作",
};

/** Editkin 0.15 沒有的指令。 */
export const OWN_COMMANDS: ReadonlySet<EditCommand["type"]> = new Set([
  "set_clip_speed", "freeze_frame", "set_still_duration", "resize_clip", "reorder_clips", "insert_gap", "close_gap", "duplicate_clip", "replace_clip_source",
  "set_clip_own", "set_project_own", "set_asset_own", "set_caption_own",
]);

export function commandLabel(command: EditCommand): string {
  return command.type === "batch" ? command.label : LABELS[command.type];
}

export class EditError extends Error {
  /** code：給程式判斷（UI 顯示方式、對照測試分類）；detail：擋下的具體原因，例如 keyframes、locked-track。 */
  constructor(message: string, readonly code: string = "EDIT_REFUSED", readonly detail?: string) {
    super(message);
    this.name = "EditError";
  }
}

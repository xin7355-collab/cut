import { EDITKIN_FORMATTING, LATEST_KNOWN_SCHEMA, serializeEditkin } from "./format";
import type { JsonObject } from "./json";

// Editkin 0.15 新專案、新片段的預設值。這些是「檔案格式的事實」（欄位名稱與預設數值），
// 依公開原始碼的型別定義整理，不是它的程式碼；測試樣本（tools/fixtures）也用同一份，
// 對照測試會用 Editkin 自己的 parseProject 確認手機建立的專案打得開。
export const EDITKIN_DEFAULT_COLOR: JsonObject = {
  brightness: 0, contrast: 1, saturation: 1, hue: 0, exposure: 0, temperature: 0, tint: 0,
  whiteBalanceRed: 0, whiteBalanceGreen: 0, whiteBalanceBlue: 0, pivot: 0.5, shadows: 0, highlights: 0, blacks: 0, whites: 0,
};
export const EDITKIN_DEFAULT_TRANSFORM: JsonObject = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
export const EDITKIN_DEFAULT_CAPTION_STYLE: JsonObject = {
  presetId: "clean_caption", fontFamily: "Noto Sans TC", fontSize: 54, color: "#FFFFFF", outlineColor: "#000000", outlineWidth: 4,
  alignment: 2, marginV: 72, bold: true, italic: false, shadow: 1, backgroundColor: "#00000000", letterSpacing: 0,
  translationFontFamily: "Noto Sans TC", translationFontSize: 36, translationColor: "#DCE8FF", translationBold: true, translationItalic: false,
};
export const EDITKIN_COLOR_MANAGEMENT: JsonObject = {
  mode: "rec709", workingSpace: "ACEScct", outputTransform: "rec709_sdr", configId: "studio-config-v4.0.0_aces-v2.0_ocio-v2.5",
};
export const EDITKIN_DIRECTOR_SCHEMA = "editkin.director-console/v1";
/** 片段圖層的預設值（Editkin 的 DEFAULT_CLIP_LAYER）。 */
export const EDITKIN_DEFAULT_LAYER: JsonObject = { enabled: true, blendMode: "normal", role: "content" };
/** Editkin 在瀏覽器匯入照片時給的長度（秒）：照片片段最長就是這麼長，超過 Editkin 會判定超出素材。 */
export const EDITKIN_IMAGE_SECONDS = 5;

export type MediaAssetKind = "video" | "audio" | "image";

export interface NewAssetFields {
  id: string;
  name: string;
  kind: MediaAssetKind;
  duration: number;
  /** 素材的用途（BACKGROUND_MUSIC_ROLE 等）；一般影片、照片不給。 */
  role?: string;
  /** 檔案在哪裡；不給就用檔名（手機拿不到完整路徑）。 */
  uri?: string;
  width?: number | null;
  height?: number | null;
}

/**
 * Editkin 0.15 認得的背景音樂標記（MediaAsset.role）：輸出時頭尾各淡入淡出 min(1.2 秒, 長度 ÷ 5)、有人講話時被壓低。
 * 電腦版自動配樂、MCP 加的音樂都標這個；沒標的聲音一律當成人聲那一路。
 */
export const BACKGROUND_MUSIC_ROLE = "background-music";
/**
 * 掌鏡自己的用途：音效、旁白。Editkin 不認得這兩個值，照規則當成人聲那一路（音樂會被它們壓低）；
 * 手機多知道一點：音效不降噪、不拿去辨識字幕，有旁白的地方不當成空白剪掉。
 */
export const SOUND_EFFECT_ROLE = "sound-effect";
export const NARRATION_ROLE = "narration";

/** 掌鏡內建的聲音（音效、配樂）：檔案在網站上，不是使用者選的。uri 記成這樣，打開專案時就知道要自己抓回來。 */
const BUNDLED_PREFIX = "cut-sounds/";
const BUNDLED_SUFFIX = ".mp3";
export function bundledSoundUri(id: string): string {
  return `${BUNDLED_PREFIX}${id}${BUNDLED_SUFFIX}`;
}
export function bundledSoundId(uri: string): string | null {
  return uri.startsWith(BUNDLED_PREFIX) && uri.endsWith(BUNDLED_SUFFIX) ? uri.slice(BUNDLED_PREFIX.length, -BUNDLED_SUFFIX.length) : null;
}

/**
 * 一個素材（Editkin MediaAsset 的必要欄位）。uri 只放檔名：手機拿不到完整路徑，之後在電腦上用 Editkin 開時再重新連結。
 * 建立專案和之後再加素材都用這一份，兩邊的欄位與順序才不會漸漸不一樣。
 */
export function newMediaAsset(fields: NewAssetFields): JsonObject {
  const asset: JsonObject = { id: fields.id, name: fields.name, kind: fields.kind, uri: fields.uri ?? fields.name, duration: fields.duration };
  if (fields.role) asset.role = fields.role;
  if (fields.width && fields.height) {
    asset.width = fields.width;
    asset.height = fields.height;
  }
  return asset;
}

export interface NewClipFields {
  id: string;
  assetId: string;
  trackId: string;
  timelineStart: number;
  sourceStart: number;
  duration: number;
  volume: number;
}

/** 一個沒有動畫、沒有特效的片段（Editkin TimelineClip 的必要欄位都帶齊；transform／color 每次新的一份，不共用物件）。 */
export function newTimelineClip(fields: NewClipFields): JsonObject {
  return {
    id: fields.id,
    assetId: fields.assetId,
    trackId: fields.trackId,
    timelineStart: fields.timelineStart,
    sourceStart: fields.sourceStart,
    duration: fields.duration,
    volume: fields.volume,
    transform: { ...EDITKIN_DEFAULT_TRANSFORM },
    color: { ...EDITKIN_DEFAULT_COLOR },
    keyframes: [],
    layer: { ...EDITKIN_DEFAULT_LAYER },
    expressions: {},
  };
}

/** 手機專案固定 30 fps：iPhone 60 fps 的影片也照樣能用，輸出時手機的編碼量少一半，比較不會熱到降速。 */
export const PHONE_PROJECT_FPS = 30;

/** 手機選進來的一支影片。寬高是轉正後畫面上看到的大小（直拍影片是 1080×1920，不是檔案裡的 1920×1080）。 */
export interface PhoneMediaInfo {
  name: string;
  duration: number;
  width: number | null;
  height: number | null;
}

export interface PhoneProjectOptions {
  name: string;
  now?: Date;
  /** 測試用：固定 id，產生的檔案才能逐字比對。 */
  newId?: () => string;
}

export interface PhoneProject {
  doc: JsonObject;
  text: string;
  /** 和輸入影片一一對應：第 i 支影片在專案裡的素材 id。 */
  assetIds: string[];
}

/** 畫布跟第一支影片的方向走：直拍就做直式影片，不讓使用者先懂「解析度」才能開始。 */
export function phoneCanvas(width: number | null, height: number | null): { width: number; height: number } {
  if (!width || !height) return { width: 1920, height: 1080 };
  if (Math.abs(width - height) / Math.max(width, height) < 0.02) return { width: 1080, height: 1080 };
  return width > height ? { width: 1920, height: 1080 } : { width: 1080, height: 1920 };
}

/** 字幕離下緣多遠（專案像素）。直的短影音，畫面下面將近兩成會被 App 的按鈕、說明蓋住，要放高一點。 */
export function captionMargin({ width, height }: { width: number; height: number }): number {
  return Math.round((height > width ? 0.2 : 0.07) * height);
}

/** 一支影片在 30 fps 時間軸上能放幾格：無條件捨去，片段才不會比素材長（Editkin 會判定超出素材而拒收）。 */
export function usableFrames(duration: number, fps = PHONE_PROJECT_FPS): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.floor(duration * fps + 1e-6);
}

/**
 * 用手機裡的影片建立一份 Editkin 0.15（schemaVersion 8）專案：影片依選取順序接在主畫面軌，
 * 聲音軌、字幕軌先留空。素材的 uri 只放檔名：手機拿不到完整路徑，之後在電腦上用 Editkin 開時再重新連結素材。
 */
export function createPhoneProject(media: readonly PhoneMediaInfo[], options: PhoneProjectOptions): PhoneProject {
  const name = options.name.trim();
  if (!name) throw new Error("專案名稱不能是空的。");
  if (!media.length) throw new Error("至少要選一支影片。");
  const fps = PHONE_PROJECT_FPS;
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID());
  const updatedAt = (options.now ?? new Date()).toISOString();
  const first = media[0]!;
  const canvas = phoneCanvas(first.width, first.height);

  const assets: JsonObject[] = [];
  const clips: JsonObject[] = [];
  const assetIds: string[] = [];
  // 用整數格數累加位置：直接加秒數，加幾十段後浮點誤差會讓相鄰片段差 1e-15 秒而被判定重疊。
  let startFrame = 0;
  media.forEach((item, index) => {
    const frames = usableFrames(item.duration, fps);
    if (frames < 1) throw new Error(`第 ${index + 1} 支影片（${item.name}）太短，不到 1 格（1/${fps} 秒）。`);
    const assetId = `asset-${newId()}`;
    assetIds.push(assetId);
    assets.push(newMediaAsset({ id: assetId, name: item.name, kind: "video", duration: item.duration, width: item.width, height: item.height }));
    clips.push(newTimelineClip({
      id: `clip-${newId()}`, assetId, trackId: "video-main", timelineStart: startFrame / fps, sourceStart: 0, duration: frames / fps, volume: 1,
    }));
    startFrame += frames;
  });

  const doc: JsonObject = {
    schemaVersion: LATEST_KNOWN_SCHEMA,
    revision: 0,
    id: `project-${newId()}`,
    name,
    width: canvas.width,
    height: canvas.height,
    fps,
    editorialProfile: "auto",
    colorManagement: { ...EDITKIN_COLOR_MANAGEMENT },
    assets,
    compositions: [],
    tracks: [
      { id: "video-main", name: "主畫面", kind: "video", locked: false, muted: false, clips },
      { id: "audio-main", name: "聲音", kind: "audio", locked: false, muted: false, clips: [] },
      { id: "caption-main", name: "字幕", kind: "caption", locked: false, muted: false, clips: [] },
    ],
    captions: [],
    // Editkin 的預設離下緣 72 像素：橫的剛好，直的會被 App 的按鈕蓋住。
    captionStyle: { ...EDITKIN_DEFAULT_CAPTION_STYLE, ...(canvas.height > canvas.width ? { marginV: captionMargin(canvas) } : {}) },
    motionTracks: [],
    motionGraphics: [],
    director: { schema: EDITKIN_DIRECTOR_SCHEMA, reviewState: "draft", markers: [], updatedAt },
    updatedAt,
  };
  return { doc, text: serializeEditkin(doc, EDITKIN_FORMATTING), assetIds };
}

/** 預設專案名稱：「手機剪輯 12/5 14:30」。用本地時間，使用者在清單裡才認得出是哪一次。 */
export function defaultPhoneProjectName(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `手機剪輯 ${now.getMonth() + 1}/${now.getDate()} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

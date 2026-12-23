import { OWN_KEY } from "./timing";

/**
 * Editkin 公開原始碼 0.15.0-preview.20261029（schemaVersion 8）各層物件的欄位。
 * 出處：Hao0321/Editkin src/domain/types.ts、visualTypes.ts、schema.ts（commit 51b1e31）。
 * 用途只有兩個：①盤點「新版多出來的欄位」②判斷一個片段能不能安全地切。
 * 不在清單上的欄位一律原封保留，絕不刪除。
 */
export const KNOWN_KEYS = {
  project: [
    "schemaVersion", "revision", "id", "name", "width", "height", "fps", "editorialProfile", "aestheticSystem",
    "colorManagement", "scene25d", "particleSimulation", "assets", "compositions", "tracks", "captions",
    "captionStyle", "motionTracks", "motionGraphics", "director", "templateApplication", "updatedAt",
  ],
  asset: [
    "id", "name", "kind", "uri", "duration", "width", "height", "role", "bpm", "license", "provenance",
    "redistributable", "rightsBasis", "distributionScope", "alphaMode", "imageSequence", "color", "derivatives",
    "compositionId",
  ],
  track: ["id", "name", "kind", "locked", "muted", "clips"],
  clip: [
    "id", "assetId", "trackId", "timelineStart", "sourceStart", "duration", "volume", "transform", "transform3d",
    "floatingFrame", "color", "keyframes", "creative", "layout", "masks", "chromaKey", "layer", "expressions",
  ],
  caption: ["id", "text", "start", "duration", "templateOwner", "translation"],
  captionStyle: [
    "presetId", "fontFamily", "fontSize", "color", "outlineColor", "outlineWidth", "alignment", "marginV", "bold",
    "italic", "shadow", "backgroundColor", "letterSpacing", "translationFontFamily", "translationFontSize",
    "translationColor", "translationBold", "translationItalic",
  ],
  creative: ["lookPresetId", "effectPresetIds", "nativeEffectInstances", "transitionIn", "transitionOut"],
  layer: ["enabled", "blendMode", "role", "parentClipId", "trackMatte"],
} as const;

export type KnownEntity = keyof typeof KNOWN_KEYS;

/** 會帶掌鏡自己資料（變速、貼圖…）的物件：那個欄位是我們寫的，當然認得，不能當成「新版 Editkin 的欄位」而擋下剪輯。 */
const OWNED: ReadonlySet<string> = new Set<KnownEntity>(["project", "clip", "caption"]);

const sets = Object.fromEntries(
  Object.entries(KNOWN_KEYS).map(([entity, keys]) => [entity, new Set<string>(OWNED.has(entity) ? [...keys, OWN_KEY] : keys)]),
) as Record<KnownEntity, Set<string>>;

export function isKnownKey(entity: KnownEntity, key: string): boolean {
  return sets[entity].has(key);
}

export function unknownKeysOf(entity: KnownEntity, value: Record<string, unknown>): string[] {
  return Object.keys(value).filter((key) => !sets[entity].has(key));
}

import { isBehind, isFollowPath, type Behind, type FollowPath } from "./cutout";
import { isFiniteNumber, isObject, type JsonObject, type JsonValue } from "./json";
import { mosaicFrom, mosaicStyleFrom, mosaicStyleProblem, type Mosaic, type MosaicStyle } from "./mosaic";
import { sideFrom, sideProblem, type SideBySide } from "./side";
import { steadyPathOf, type SteadyPath } from "./steady";
import { OWN_KEY } from "./timing";

/**
 * 掌鏡自己的畫面設定（變速在 timing.ts、單句字幕樣式在 captionLook.ts）：放在片段、字卡、素材、專案最上層的 `cut` 欄位，Editkin 打得開但不認得。
 *
 * 格式說明：docs/editkin-compatibility/SCHEMA.md §8。壞掉的值一律當作沒有設定（照原樣播），不讓整份專案打不開。
 */

/** 鏡頭慢慢推近、拉遠：片段開頭是 from 倍、結尾是 to 倍，乘在片段原本的大小上。 */
export interface SlowZoom {
  readonly from: number;
  readonly to: number;
}

/** 倍數不能小於 1：填滿的畫面縮到比原本小，邊緣會露出黑底。 */
export const ZOOM_RANGE = { min: 1, max: 3 } as const;

/** 疊在上面的畫面剪成什麼形狀；長方形（原樣）不存。 */
export type ClipShape = "rounded" | "circle";

const SHAPES: ReadonlySet<unknown> = new Set<ClipShape>(["rounded", "circle"]);

/** 畫面蓋不滿時後面放什麼：模糊放大的同一個畫面，或一個顏色；沒設定是黑色（Editkin 只有黑色）。 */
export type Backdrop = "blur" | `#${string}`;

/** 自己選的黑色。畫出來和沒設定一樣，但要存起來：手機上做的專案沒選過會自動放模糊的（session.ts），選了黑色就不能再幫他換掉。 */
export const BLACK_BACKDROP: Backdrop = "#000000";

/** 講到哪個字，哪個字變樣子：變色、唸過的都變色、加底色、唸到才出現。 */
export type KaraokeMode = "word" | "fill" | "box" | "reveal";

/** 字幕跟著聲音走的設定，整部片一組；color 是變成什麼顏色（底色）。 */
export interface Karaoke {
  readonly mode: KaraokeMode;
  readonly color: `#${string}`;
}

/** 字幕的重點字變成什麼顏色、是旁邊的字的幾倍大；整部片一組。color 是 null：照每一句的字和底色挑看得清楚的。 */
export interface Emphasis {
  readonly color: `#${string}` | null;
  readonly scale: number;
}

/** 比旁邊的字小就不叫重點了；超過兩倍，一行放不了幾個字。 */
export const EMPHASIS_SCALE = { min: 1, max: 2 } as const;
export const DEFAULT_EMPHASIS: Emphasis = { color: null, scale: 1.35 };

/**
 * 自動接到片尾的背景音樂切成好幾段：song 是這一首的代號（每一段都一樣），part 是第幾段（從 1 開始）。
 * 要記第幾段：中間的影片刪掉後，後面幾段先往前補，光看時間會認錯哪一段才是開頭。
 */
export interface LoopPart {
  readonly song: string;
  readonly part: number;
}

/** 代號只是用來認出同一首，不會很長。 */
const MAX_LOOP_KEY = 64;

const KARAOKE_MODES: ReadonlySet<unknown> = new Set<KaraokeMode>(["word", "fill", "box", "reveal"]);

/** 變聲：低沉、可愛（變高）、電話、機器人。原本的聲音不存。 */
export type VoiceKind = "deep" | "cute" | "phone" | "robot";

const VOICES: ReadonlySet<unknown> = new Set<VoiceKind>(["deep", "cute", "phone", "robot"]);

/** 旁白稿最多幾個字：照一般速度唸要十幾分鐘，再長的多半是貼錯東西（整份專案檔會跟著變大）。 */
export const MAX_SCRIPT_CHARS = 3000;

const HEX = /^#[0-9a-f]{6}$/i;

function zoomOk(value: unknown): value is number {
  return isFiniteNumber(value) && value >= ZOOM_RANGE.min - 1e-9 && value <= ZOOM_RANGE.max + 1e-9;
}

/** 物件上的掌鏡資料；沒有或格式不對是空的。 */
export function ownOf(target: JsonObject): JsonObject {
  const own = target[OWN_KEY];
  return isObject(own) ? own : {};
}

/** 片段的畫面設定哪裡不合法（null = 沒有設定，或合法）。 */
export function clipOwnProblem(clip: JsonObject): string | null {
  const { motion, shape, whole, loop, duck, voice, cutout, behind, follow, steady, side } = ownOf(clip);
  if (motion !== undefined && (!isObject(motion) || !zoomOk(motion.from) || !zoomOk(motion.to))) return `推近、拉遠的倍數要在 ${ZOOM_RANGE.min}～${ZOOM_RANGE.max} 之間`;
  if (shape !== undefined && !SHAPES.has(shape)) return "畫面的形狀不對";
  if (whole !== undefined && typeof whole !== "boolean") return "「整支都顯示」的設定不對";
  if (loop !== undefined && !isLoopPart(loop)) return "「自動接到片尾」的設定不對";
  if (duck !== undefined && !duckOk(duck)) return "「講話時影片原聲多大聲」要在 0～1 之間";
  if (voice !== undefined && !VOICES.has(voice)) return "變聲的設定不對";
  if (cutout !== undefined && cutout !== "person") return "去背的設定不對";
  if (behind !== undefined && !isBehind(behind)) return "去背之後「後面放什麼」的設定不對";
  if (follow !== undefined && !(isObject(follow) && isFollowPath(follow.path))) return "「畫面跟著人」的資料不對";
  if (steady !== undefined && !steadyPathOf(steady)) return "防手震的資料不對";
  if (side !== undefined) return sideProblem(side);
  return null;
}

export function motionOf(clip: JsonObject): SlowZoom | null {
  const { motion } = ownOf(clip);
  return isObject(motion) && zoomOk(motion.from) && zoomOk(motion.to) ? { from: motion.from, to: motion.to } : null;
}

export function shapeOf(clip: JsonObject): ClipShape | null {
  const { shape } = ownOf(clip);
  return SHAPES.has(shape) ? (shape as ClipShape) : null;
}

/** 整支都顯示：開頭和長度跟著主畫面走（浮水印、頻道名稱）。片段和字卡共用。 */
export function isWhole(target: JsonObject): boolean {
  return ownOf(target).whole === true;
}

function isLoopPart(value: unknown): value is { song: string; part: number } {
  return isObject(value) && typeof value.song === "string" && value.song.length > 0 && value.song.length <= MAX_LOOP_KEY
    && Number.isInteger(value.part) && (value.part as number) >= 1;
}

/** 自動接到片尾的背景音樂：這是哪一首的第幾段（剪輯核心每次修改後照它重新鋪到片尾）；沒開是 null。 */
export function loopOf(clip: JsonObject): LoopPart | null {
  const { loop } = ownOf(clip);
  return isLoopPart(loop) ? { song: loop.song, part: loop.part } : null;
}

function duckOk(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 1;
}

/** 旁白：這段播的時候，影片本身的聲音剩幾倍（0 = 關掉）；沒設定是 null，照原樣。 */
export function duckOf(clip: JsonObject): number | null {
  const { duck } = ownOf(clip);
  return duckOk(duck) ? duck : null;
}

/** 這段的聲音變成哪一種；沒有變是 null。 */
export function voiceOf(clip: JsonObject): VoiceKind | null {
  const { voice } = ownOf(clip);
  return VOICES.has(voice) ? (voice as VoiceKind) : null;
}

/** 只留人（手機上的 AI 去背）。 */
export function isPersonOnly(clip: JsonObject): boolean {
  return ownOf(clip).cutout === "person";
}

/** 去背之後，後面放什麼；沒設定是 null（不放）。 */
export function behindOf(clip: JsonObject): Behind | null {
  const { behind } = ownOf(clip);
  return isBehind(behind) ? behind : null;
}

/** 畫面跟著人走的路徑；沒開是 null。 */
export function followOf(clip: JsonObject): FollowPath | null {
  const { follow } = ownOf(clip);
  return isObject(follow) && isFollowPath(follow.path) ? follow.path : null;
}

/** 防手震：每一格往回移多少；沒開是 null。 */
export function steadyOf(clip: JsonObject): SteadyPath | null {
  return steadyPathOf(ownOf(clip).steady);
}

/** 並排：同一段裡一起放的其他畫面；沒有是 null。 */
export function sideOf(clip: JsonObject): SideBySide | null {
  return sideFrom(ownOf(clip).side);
}

/** 素材的設定哪裡不合法。 */
export function assetOwnProblem(asset: JsonObject): string | null {
  const { mosaic } = ownOf(asset);
  return mosaic === undefined || mosaicFrom(mosaic) ? null : "馬賽克的資料不對";
}

/** 這支影片、這張照片裡要遮的臉、車牌；沒找過、沒框過是 null。 */
export function mosaicOf(asset: JsonObject): Mosaic | null {
  return mosaicFrom(ownOf(asset).mosaic);
}

/** 專案的設定（背景、字幕變色、重點字、馬賽克的樣子、旁白稿）哪裡不合法。 */
export function projectOwnProblem(doc: JsonObject): string | null {
  const { backdrop, karaoke, emphasis, mosaic, script } = ownOf(doc);
  if (backdrop !== undefined && backdrop !== "blur" && !(typeof backdrop === "string" && HEX.test(backdrop))) return "背景的設定不對";
  if (karaoke !== undefined && !isKaraoke(karaoke)) return "字幕跟著聲音變色的設定不對";
  if (emphasis !== undefined && !isEmphasis(emphasis)) return "重點字的顏色或大小不對";
  if (script !== undefined && !isScript(script)) return `旁白稿最多 ${MAX_SCRIPT_CHARS.toLocaleString("en-US")} 個字`;
  return mosaicStyleProblem(mosaic);
}

/** 馬賽克遮成什麼樣子、多大；沒設定是預設。 */
export function mosaicStyleOf(doc: JsonObject): MosaicStyle {
  return mosaicStyleFrom(ownOf(doc).mosaic);
}

function isKaraoke(value: unknown): value is JsonObject {
  return isObject(value) && KARAOKE_MODES.has(value.mode) && typeof value.color === "string" && HEX.test(value.color);
}

export function karaokeOf(doc: JsonObject): Karaoke | null {
  const { karaoke } = ownOf(doc);
  return isKaraoke(karaoke) ? { mode: karaoke.mode as KaraokeMode, color: karaoke.color as Karaoke["color"] } : null;
}

function isEmphasis(value: unknown): value is JsonObject {
  return isObject(value) && (value.color === null || (typeof value.color === "string" && HEX.test(value.color)))
    && isFiniteNumber(value.scale) && value.scale >= EMPHASIS_SCALE.min && value.scale <= EMPHASIS_SCALE.max;
}

/** 重點字的樣子；沒設定是預設（顏色自動、大一點）。 */
export function emphasisOf(doc: JsonObject): Emphasis {
  const { emphasis } = ownOf(doc);
  return isEmphasis(emphasis) ? { color: emphasis.color as Emphasis["color"], scale: emphasis.scale as number } : DEFAULT_EMPHASIS;
}

function isScript(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_SCRIPT_CHARS;
}

/** 錄旁白時要唸的稿子（一句一行也可以，整段也可以）；沒有是空的。 */
export function scriptOf(doc: JsonObject): string {
  const { script } = ownOf(doc);
  return isScript(script) ? script : "";
}

/** 畫面蓋不滿時後面放什麼；null 是黑色（沒設定，或自己選了黑色）。 */
export function backdropOf(doc: JsonObject): Backdrop | null {
  const { backdrop } = ownOf(doc);
  const known = backdrop === "blur" || (typeof backdrop === "string" && HEX.test(backdrop));
  return known && backdrop !== BLACK_BACKDROP ? (backdrop as Backdrop) : null;
}

/** 片段播到比例 u（0～1）時的倍數。用等比變化：放大一倍後再放大，看起來的速度才一樣，不會越後面越慢。 */
export function zoomAt(motion: SlowZoom | null, u: number): number {
  if (!motion) return 1;
  return motion.from * (motion.to / motion.from) ** Math.min(1, Math.max(0, u));
}

/** 整段最大會放大到幾倍（照片要先放大到這個大小再畫，才不會糊）。 */
export function maxZoom(motion: SlowZoom | null): number {
  return motion ? Math.max(motion.from, motion.to) : 1;
}

const roundZoom = (value: number) => Math.round(value * 1e6) / 1e6;

/** 只留片段的 fromU～toU（比例）：切開後畫面照樣連續，不會在刀口跳一下。整段都不動就不用存。 */
export function sliceMotion(motion: SlowZoom | null, fromU: number, toU: number): SlowZoom | null {
  if (!motion) return null;
  const from = roundZoom(zoomAt(motion, fromU));
  const to = roundZoom(zoomAt(motion, toU));
  return from === 1 && to === 1 ? null : { from, to };
}

/** 改掉掌鏡資料裡的幾個欄位（undefined／null = 拿掉）；全部拿掉時連 cut 欄位都不留，檔案才和沒用過一樣。 */
export function withOwn(target: JsonObject, patch: Readonly<Record<string, JsonValue | undefined>>): JsonObject {
  const own: JsonObject = { ...ownOf(target) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === null) delete own[key];
    else own[key] = value;
  }
  const next = { ...target };
  if (Object.keys(own).length) next[OWN_KEY] = own;
  else delete next[OWN_KEY];
  return next;
}

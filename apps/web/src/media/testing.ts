import { applyEdit, type EditCommand, type GraphicInput } from "@cut/editor-core";
import { buildView, createPhoneProject, newGraphic, newMediaAsset, newTimelineClip, type ClipView, type JsonObject, type NewGraphicFields, type ProjectView } from "@cut/project-adapter";
import type { Portrait } from "./alike";
import type { ShortTools } from "./autoShort";
import type { Measure } from "./captions";
import { thumbnailOf } from "./follow";
import type { Footage } from "./footageScan";
import type { LinkedMedia } from "./library";
import type { Look } from "./looks";
import { pyramidOf, type Grey } from "./motion";

/** 單元測試共用的假專案與量字寬（只給 *.test.ts 用）。 */

/** 每個字的寬度 = 字級：中英文一樣寬，方便用手算。 */
export const measure: Measure = (text, font) => [...text].length * Number(/([\d.]+)px/.exec(font)![1]);

/** 主畫面接著放好幾段影片；秒數給負的就是照片。素材、片段 id 依序是 asset-1、clip-1… */
export function movie(seconds: readonly number[] = [4, 6], size: { width: number; height: number } = { width: 1080, height: 1920 }): JsonObject {
  const doc = createPhoneProject([{ name: "base.mov", duration: 1, ...size }], { name: "測試", newId: () => "base", now: new Date("2026-12-23T00:00:00Z") }).doc;
  let start = 0;
  const assets: JsonObject[] = [];
  const clips: JsonObject[] = [];
  seconds.forEach((value, index) => {
    const duration = Math.abs(value);
    const kind = value < 0 ? "image" : "video";
    assets.push(newMediaAsset({ id: `asset-${index + 1}`, name: `${index + 1}.${kind === "image" ? "jpg" : "mov"}`, kind, duration, ...size }));
    clips.push(newTimelineClip({ id: `clip-${index + 1}`, assetId: `asset-${index + 1}`, trackId: "video-main", timelineStart: start, sourceStart: 0, duration, volume: 1 }));
    start += duration;
  });
  return { ...doc, ...size, assets, tracks: (doc.tracks as JsonObject[]).map((track) => ({ ...track, clips: track.id === "video-main" ? clips : [] })) };
}

/** 套用一串指令（指令本身是批次也可以：拆開成同一批）。 */
export function edit(doc: JsonObject, ...commands: EditCommand[]): JsonObject {
  const flat = commands.flatMap((command) => (command.type === "batch" ? command.commands : [command]));
  return flat.length ? applyEdit(doc, { type: "batch", label: "測試", commands: flat }).doc : doc;
}

export const viewOf = (doc: JsonObject): ProjectView => buildView(doc);

/** 聲音軌上放一段聲音（素材 id 是 asset-<id>）；軌道不存在就加一條。role 不給是電腦版放的一般聲音。 */
export function soundCommands(doc: JsonObject, id: string, timelineStart: number, duration: number, more: { track?: string; role?: string; volume?: number; length?: number; uri?: string } = {}): EditCommand[] {
  const trackId = more.track ?? "audio-main";
  const known = (doc.tracks as JsonObject[]).some((track) => track.id === trackId);
  return [
    ...(known ? [] : [{ type: "add_track", track: { id: trackId, name: trackId, kind: "audio", locked: false, muted: false, clips: [] } } satisfies EditCommand]),
    { type: "import_asset", asset: newMediaAsset({ id: `asset-${id}`, name: `${id}.mp3`, kind: "audio", duration: more.length ?? duration, ...(more.role ? { role: more.role } : {}), ...(more.uri ? { uri: more.uri } : {}) }) as never },
    { type: "add_clip", clip: newTimelineClip({ id, assetId: `asset-${id}`, trackId, timelineStart, sourceStart: 0, duration, volume: more.volume ?? 1 }) as never },
  ];
}

/** 一張手機加的字卡（own: null 是電腦版加的那種，沒有 cut 欄位）。 */
export function titleCommand(id: string, timelineStart: number, duration: number, more: Partial<NewGraphicFields> | { own: null } = {}): EditCommand {
  const { own, ...fields } = more as Partial<Omit<NewGraphicFields, "own">> & { own?: NewGraphicFields["own"] | null };
  const { cut, ...graphic } = newGraphic({
    id, name: "標題", kind: "title", text: "你好", timelineStart, duration, x: 0.1, y: 0.1, width: 0.5, fontSize: 80, fontFamily: "Noto Sans TC", fontWeight: 700,
    outlineWidth: 6, shadowDepth: 0, cornerRadius: 10, textColor: "#FFFFFF", backgroundColor: "#000000", accentColor: "#000000", animation: "fade", ...fields, own: own ?? { align: "center" },
  });
  return { type: "add_motion_graphic", graphic: (own === null ? graphic : { ...graphic, cut: cut! }) as GraphicInput };
}

export const GOOD: Look = { sharp: 0.6, light: 120, bright: 220 };
const DARK: Look = { sharp: 0.6, light: 5, bright: 8 };

/** 假的「看過的結果」：lively 說素材的哪幾秒很熱鬧，dark 說哪幾秒太暗，sway 說鏡頭每一格往旁邊晃多少（畫面寬度的幾成）。 */
export function footage(seconds: number, lively: (time: number) => boolean = () => false, dark: (time: number) => boolean = () => false, sway: (time: number) => number = () => 0): Footage {
  const times = Float64Array.from({ length: Math.round(seconds * 10) }, (_, index) => index / 10);
  const zeros = new Float64Array(times.length);
  return {
    camera: { times, x: Float64Array.from(times, sway), y: zeros, angle: zeros, cuts: [], ratio: 1 },
    looks: { times, looks: Array.from(times, (time) => (dark(time) ? DARK : GOOD)) },
    action: { times, values: Float32Array.from(times, (time) => (lively(time) ? 15 : 1)) },
  };
}

export type Seen = Record<string, Footage>;

/** 假裝下載好的內建配樂：檔案比要用的那一段長。 */
export const fakeSong = (id: string) => ({ file: { name: `${id}.mp3` }, info: { kind: "audio", duration: 200, width: null, height: null, videoCodec: null, audioCodec: "mp3" } }) as unknown as LinkedMedia;

/** 不用瀏覽器的一鍵短影音工具：seen 是每個素材看過的結果，沒給的就是平平的、清楚的畫面。 */
export function shortToolsFor(seen: Seen = {}, more: Partial<ShortTools> = {}): ShortTools {
  let next = 0;
  return {
    media: new Map(),
    measure,
    newId: () => `new-${++next}`,
    signal: new AbortController().signal,
    watch: async (clips) => ({
      footage: new Map(clips.filter(({ assetId }) => assetId !== "photo").map((clip) => [clip.id, seen[clip.assetId] ?? footage(clip.sourceStart + clip.sourceDuration)])),
      photos: new Map(), portraits: [],
    }),
    listen: async () => null,
    song: async (id) => fakeSong(id),
    beats: async () => null,
    people: async () => new Map(),
    takenAt: async () => new Map(),
    ask: async () => ({ removed: new Set(), notes: [] }),
    ...more,
  };
}

/** 假裝這些素材都連結好手機裡的檔案了。 */
export function linkedAssets(doc: JsonObject): Map<string, LinkedMedia> {
  return new Map([...viewOf(doc).assetById].map(([id, { name, kind, duration, width, height }]) => [
    id, { file: { name }, info: { kind, duration, width, height, videoCodec: null, audioCodec: null } } as unknown as LinkedMedia,
  ]));
}

/** 每一格格點固定的亂數（0～1）：同一個地方每次都一樣。 */
function speck(x: number, y: number, seed: number): number {
  let value = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1274126177);
  value = Math.imul(value ^ (value >>> 13), 1103515245);
  return ((value ^ (value >>> 16)) >>> 0) / 2 ** 32;
}

/** 假的風景：大大小小的深淺斑塊（0～1），到處都看得出有沒有移動。單位是「小圖的像素」。 */
function scenery(x: number, y: number): number {
  let total = 0;
  for (const [size, weight, seed] of [[34, 0.45, 1], [13, 0.35, 2], [6, 0.2, 3]] as const) {
    const [left, top] = [Math.floor(x / size), Math.floor(y / size)];
    const ease = (value: number) => value * value * (3 - 2 * value);
    const [fx, fy] = [ease(x / size - left), ease(y / size - top)];
    const mix = (a: number, b: number, share: number) => a + (b - a) * share;
    total += weight * mix(mix(speck(left, top, seed), speck(left + 1, top, seed), fx), mix(speck(left, top + 1, seed), speck(left + 1, top + 1, seed), fx), fy);
  }
  return total;
}

/** 鏡頭對著哪裡（小圖的像素）、轉了多少、放大幾倍。 */
export interface FakeShot {
  x?: number;
  y?: number;
  angle?: number;
  zoom?: number;
  /** 整體亮度。 */
  gain?: number;
  /** 沒有花紋的牆：只剩人看得出移動。 */
  plain?: boolean;
  /** 畫面中間有一個人（長方形的花紋），往右移了幾個像素、佔畫面寬度幾成。 */
  person?: { moved: number; share: number };
  /** 完全不同的地方（換鏡頭）。 */
  place?: number;
}

/** 假的一格畫面（灰階小圖）。 */
export function fakeShot({ x = 0, y = 0, angle = 0, zoom = 1, gain = 1, plain = false, person, place = 0 }: FakeShot, width = 320, height = 180): Grey {
  const pixels = new Uint8Array(width * height);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const [u, v] = [(column - (width - 1) / 2) / zoom, (row - (height - 1) / 2) / zoom];
      // 鏡頭轉過去，畫面裡的東西就反方向轉。
      let light = plain ? 0.5 : scenery(cos * u + sin * v + x + place * 5000, -sin * u + cos * v + y);
      if (person && Math.abs(column - (width - 1) / 2 - person.moved) < (person.share * width) / 2 && row > height * 0.15) light = scenery(column - person.moved + 9000, row);
      pixels[row * width + column] = Math.max(0, Math.min(255, Math.round(light * 255 * gain)));
    }
  }
  return { width, height, pixels };
}

/** 一段影片的三張代表畫面。 */
export const portrait = (clip: ClipView, ...shots: FakeShot[]): Portrait => ({
  clip,
  pictures: shots.map((shot) => {
    const grey = fakeShot(shot);
    const rgba = Uint8ClampedArray.from({ length: grey.pixels.length * 4 }, (_, index) => grey.pixels[index >> 2]!);
    return { pyramid: pyramidOf(grey), thumb: thumbnailOf({ pixels: rgba, width: grey.width, height: grey.height }, grey.width) };
  }),
});

/** 假的 <audio>／<video>：時間靠 pass() 往前走。照真的瀏覽器量到的樣子，可以設成各種難搞的播放器。 */
export class FakePlayer extends EventTarget {
  readonly tagName = "AUDIO";
  readonly dataset: Record<string, string> = {};
  paused = true;
  muted = false;
  volume = 1;
  playbackRate = 1;
  preservesPitch = true;
  readyState = 0;
  error: { code: number } | null = null;
  /** 實際放到檔案的第幾秒；跳過幾次、讀過幾次檔。 */
  heard = 0;
  jumps = 0;
  loads = 0;
  private src: string | null = null;
  private loading = 0;
  private jumping = 0;
  private stuck = false;
  private readonly how: { ahead: number; broken: number; wakes: number; jumpTakes: (to: number) => number; damaged: (at: number) => boolean };

  /**
   * ahead：回報的時間比實際快幾秒；broken：接下來幾次一開始就讀不起來；wakes：第一次開始放要多等幾秒；jumpTakes：跳到第幾秒要花多久；
   * damaged：放到第幾秒會讀不出來。
   */
  constructor(how: { ahead?: number; broken?: number; wakes?: number; jumpTakes?: (to: number) => number; damaged?: (at: number) => boolean } = {}) {
    super();
    this.how = { ahead: 0, broken: 0, wakes: 0, jumpTakes: () => 0.08, damaged: () => false, ...how };
  }

  get seeking(): boolean { return this.jumping > 0; }
  get currentTime(): number { return this.heard + (this.paused || this.seeking || this.stuck ? 0 : this.how.ahead); }
  set currentTime(value: number) {
    this.jumps += 1;
    this.heard = value;
    // 讀到檔頭之前設時間，WebKit 會一直停在那一秒。
    this.stuck = this.readyState < 1;
    this.jumping = this.stuck ? 0 : this.how.jumpTakes(value);
  }
  getAttribute() { return this.src; }
  setAttribute(_: string, value: string) { this.src = value; }
  removeAttribute() { this.src = null; }
  load() {
    Object.assign(this, { readyState: 0, error: null, paused: true, heard: 0, loading: 0.15, jumping: 0, stuck: false });
    this.loads += 1;
    this.dispatchEvent(new Event("emptied"));
    this.dispatchEvent(new Event("loadstart"));
  }
  play() {
    if (this.paused) this.dispatchEvent(new Event("play"));
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    if (!this.paused) this.dispatchEvent(new Event("pause"));
    this.paused = true;
  }
  /** 接下來幾次又讀不起來。 */
  breakNext(times: number) { this.how.broken = times; }

  /** 過了 seconds 秒。 */
  pass(seconds: number) {
    if (this.src && this.readyState < 1 && this.loading > 0 && (this.loading -= seconds) <= 0) {
      this.how.broken -= 1;
      this.readyState = this.how.broken >= 0 ? 0 : 4;
      if (this.how.broken >= 0) this.fail(4);
      else this.dispatchEvent(new Event("loadedmetadata"));
    }
    if (this.jumping > 0) this.jumping -= seconds;
    else if (this.readyState && !this.error && !this.paused && !this.stuck && (this.how.wakes -= seconds) < 0) {
      this.heard += seconds * this.playbackRate;
      if (this.how.damaged(this.heard)) this.fail(3);
    }
  }

  private fail(code: number) {
    // Chrome 的順序：先自己暫停（還沒通知），再送 error。
    this.paused = true;
    this.error = { code };
    this.dispatchEvent(new Event("error"));
  }
}

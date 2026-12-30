import type { EditCommand } from "@cut/editor-core";
import {
  mosaicAt, mosaicPathJson, type AssetView, type MosaicData, type MosaicPath, type MosaicSpan, type MosaicTrack, type MosaicTrackData, type ProjectView,
} from "@cut/project-adapter";
import { formatLength } from "../lib/format";
import type { FaceTrace } from "./faceTrace";
import { mergeSpans, type Span } from "./footage";
import { behindPhotoOf, overlaySegments, shownSpanOf, sourceTimeAt, visualSegments, type Segment, type VisualSegment } from "./plan";
import type { PathPoint } from "./spotTrail";

/** 馬賽克的規則：哪些地方要找臉、找到的怎麼存、哪幾張不遮、哪裡要請使用者自己看。純計算，Node 可測。 */

/** 片段前後多看幾秒：剛進畫面、快出畫面的臉也找得到，之後把片段拉長一點也不用重找。 */
const MARGIN = 0.5;
/** 兩段中間只剪掉這麼多秒以內（講話的空白）：一起看過去。分開看的話，同一張臉每剪一刀就多一張。 */
const BRIDGE = 3;
/** 自己框的東西跟久一點：中間剪掉幾秒也接著跟，後面那段不用再框一次。 */
const SPOT_BRIDGE = 10;
/** 不到這麼多秒的零頭不算沒找過：影格的時間會差一點點。 */
const CRUMB = 0.1;
/** 整段都停在同一格的（定格）：前後各算這麼多秒，才不會被當成零頭，那一格的臉就漏掉了。 */
const HELD = 0.15;
/** 路徑的簡化：走直線會差不到臉寬的這麼多倍的點都不用存。遮的範圍比臉大一圈，差這麼多還是全部蓋得住。 */
const SIMPLIFY = 0.03;
/** 轉了多少度算差很多（弧度，對到臉寬的一倍）。 */
const TURN = 1;

/** 看得到的一個畫面。name：在哪裡（同一刻有好幾個畫面時，讓使用者選是哪一個）。 */
interface Picture {
  segment: Segment;
  name: string;
}

/** 影片裡看得到的每一個畫面：主畫面、並排的每一格、疊在上面的、去背後放在後面的照片。 */
function picturesOf(view: ProjectView): Picture[] {
  const [main, over] = [visualSegments(view), overlaySegments(view).flat()];
  const parts = (segment: VisualSegment, name: string): Picture[] => {
    const photo = behindPhotoOf(segment);
    return [
      ...(segment.side ? segment.side.cells.map((cell, index) => ({ segment: cell.segment, name: `並排的第 ${index + 1} 格` })) : [{ segment, name }]),
      ...(photo === null ? [] : [{ segment: { ...segment, assetId: photo }, name: "人後面的照片" }]),
    ];
  };
  return [...main.flatMap((segment) => parts(segment, "主畫面")), ...over.flatMap((segment) => parts(segment, "疊在上面的"))].filter(({ segment }) => {
    const kind = view.assetById.get(segment.assetId)?.kind;
    return kind === "video" || kind === "image";
  });
}

/** 每個素材用到的那幾段（素材的秒數）；照片是 0～0。 */
function usedSpans(view: ProjectView): Map<AssetView, Span[]> {
  const spans = new Map<AssetView, Span[]>();
  for (const { segment } of picturesOf(view)) {
    const asset = view.assetById.get(segment.assetId)!;
    const { from, to } = shownSpanOf(segment, asset);
    const used = asset.kind === "image" ? { from: 0, to: 0 } : to - from > CRUMB ? { from, to } : { from: Math.max(0, from - HELD), to: to + HELD };
    spans.set(asset, [...(spans.get(asset) ?? []), used]);
  }
  return new Map([...spans].map(([asset, list]) => [asset, mergeSpans(list)]));
}

/** 前後多看一點，中間隔不到 gap 秒的接在一起。 */
function widened(spans: readonly Span[], gap: number): Span[] {
  const wide: Span[] = [];
  for (const { from, to } of spans) {
    const last = wide.at(-1);
    if (last && from - (last.to - MARGIN) <= gap) last.to = to + MARGIN;
    else wide.push({ from: Math.max(0, from - MARGIN), to: to + MARGIN });
  }
  return wide;
}

/** spans 裡還沒被 done 蓋到的部分。 */
function remaining(spans: readonly Span[], done: readonly MosaicSpan[]): Span[] {
  let rest = [...spans];
  for (const [from, to] of done) {
    rest = rest.flatMap((span) => (to <= span.from || from >= span.to ? [span] : [{ from: span.from, to: from }, { from: to, to: span.to }].filter((part) => part.to > part.from)));
  }
  return rest.filter((span) => span.to - span.from > CRUMB);
}

export interface FaceJob {
  asset: AssetView;
  spans: Span[];
}

/** 影片裡看得到、還沒找過臉的素材和秒數。 */
export function unseenPictures(view: ProjectView): FaceJob[] {
  return [...usedSpans(view)].flatMap(([asset, spans]) => {
    const seen = asset.mosaic?.seen ?? [];
    const left = asset.kind === "image" ? (seen.length ? [] : spans) : remaining(spans, seen);
    return left.length ? [{ asset, spans: left }] : [];
  });
}

/** 真的要去找的時候看哪幾段：前後多看一點，中間剪掉一小段的一起看過去；看過的不用再看。 */
export function faceJobs(view: ProjectView): FaceJob[] {
  const used = usedSpans(view);
  return unseenPictures(view).flatMap(({ asset, spans }) => {
    if (asset.kind === "image") return [{ asset, spans }];
    const left = remaining(widened(used.get(asset)!, BRIDGE), asset.mosaic?.seen ?? []);
    // 只剩前後多看的那一點點：不是真的漏掉的，不用看。
    return [{ asset, spans: left.filter(({ from, to }) => spans.some((span) => span.from < to && span.to > from)) }];
  });
}

/** 給人看的：多長的影片、幾張照片。 */
export function amountOf(jobs: readonly FaceJob[]): string {
  const seconds = jobs.flatMap(({ asset, spans }) => (asset.kind === "image" ? [] : spans)).reduce((sum, { from, to }) => sum + to - from, 0);
  const photos = jobs.filter(({ asset }) => asset.kind === "image").length;
  return [seconds ? formatLength(seconds) : "", photos ? `${photos} 張照片` : ""].filter(Boolean).join("、");
}

/** 找過臉了：之後又加進來、拉長的部分要提醒還沒找過。只自己框過車牌的不算。 */
export const facesSought = (view: ProjectView): boolean => view.assets.some((asset) => asset.mosaic?.seen.length);
/** 有東西要遮：電腦版看不到馬賽克，存專案檔時要提醒。 */
export const mosaicUsed = (view: ProjectView): boolean => view.assets.some((asset) => asset.mosaic?.tracks.some(({ off }) => !off));

/** 播放頭這一刻看得到的一個畫面，可以在上面框要遮的東西。 */
export interface ShownPicture {
  key: string;
  name: string;
  asset: AssetView;
  /** 素材的第幾秒；照片是 0。 */
  at: number;
}

export function picturesAt(view: ProjectView, time: number): ShownPicture[] {
  const frame = 1 / view.fps;
  // 播放頭在片尾時，畫面上看到的是最後一格。
  const now = Math.min(time, view.duration - frame);
  return picturesOf(view).filter(({ segment: { start, end } }) => start <= now + 1e-6 && now < end - 1e-6).map(({ segment, name }, index) => {
    const asset = view.assetById.get(segment.assetId)!;
    return { key: `${segment.clipId}|${index}`, name: `${name}：${asset.name}`, asset, at: asset.kind === "image" ? 0 : sourceTimeAt(segment, now, frame) };
  });
}

/** 在素材的第 at 秒框了東西：從第幾秒跟到第幾秒。 */
export function spotSpan(view: ProjectView, asset: AssetView, at: number): Span {
  const spans = widened(usedSpans(view).get(asset) ?? [], SPOT_BRIDGE);
  const away = ({ from, to }: Span) => Math.max(0, from - at, at - to);
  const nearest = [...spans].sort((a, b) => away(a) - away(b))[0] ?? { from: at, to: at };
  return { from: Math.min(nearest.from, at), to: Math.max(nearest.to, at) };
}

/** 直線走得到的中間點都拿掉：檔案小很多，看起來一樣。 */
export function pathOf(points: readonly PathPoint[]): MosaicPath {
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const todo: [number, number][] = [[0, points.length - 1]];
  while (todo.length) {
    const [from, to] = todo.pop()!;
    const [a, b] = [points[from]!, points[to]!];
    let [worst, split] = [SIMPLIFY, -1];
    for (let index = from + 1; index < to; index += 1) {
      const point = points[index]!;
      const share = (point.time - a.time) / (b.time - a.time);
      const off = (start: number, end: number, value: number) => Math.abs(value - (start + (end - start) * share));
      const away = Math.max(
        off(a.x, b.x, point.x) / point.width, off(a.y, b.y, point.y) / point.height, off(a.width, b.width, point.width) / point.width, off(a.height, b.height, point.height) / point.height,
        off(a.angle ?? 0, b.angle ?? 0, point.angle ?? 0) / TURN,
      );
      if (away > worst) [worst, split] = [away, index];
    }
    if (split < 0) continue;
    keep[split] = 1;
    todo.push([from, split], [split, to]);
  }
  const kept = points.filter((_, index) => keep[index]);
  const list = (key: "x" | "y" | "width" | "height") => Float32Array.from(kept, (point) => point[key]);
  return { times: Float64Array.from(kept, ({ time }) => time), x: list("x"), y: list("y"), width: list("width"), height: list("height"), angle: Float32Array.from(kept, ({ angle }) => angle ?? 0) };
}

const round = (seconds: number) => Math.round(seconds * 1000) / 1000;
const spanJson = ({ from, to }: Span): MosaicSpan => [round(from), round(to)];
const spansOf = (pairs: readonly MosaicSpan[]): Span[] => pairs.map(([from, to]) => ({ from, to }));

/** 還沒用過的代號：face-1、face-2… */
function namer(asset: AssetView, kind: MosaicTrackData["kind"]): () => string {
  const used = new Set(asset.mosaic?.tracks.map(({ id }) => id));
  let next = 0;
  return () => {
    do next += 1; while (used.has(`${kind}-${next}`));
    return `${kind}-${next}`;
  };
}

function trackData(id: string, kind: MosaicTrackData["kind"], points: readonly PathPoint[], best: number, unsure: readonly MosaicSpan[]): MosaicTrackData {
  const doubts = mergeSpans(spansOf(unsure)).map(spanJson);
  return { id, kind, best: round(best), ...mosaicPathJson(pathOf(points)), ...(doubts.length ? { unsure: doubts } : {}) };
}

const saved = (asset: AssetView): MosaicData => ({ seen: asset.mosaic?.seen ?? [], tracks: asset.mosaic?.tracks.map(({ data }) => data) ?? [] });
const save = (asset: AssetView, mosaic: MosaicData): EditCommand => ({ type: "set_asset_own", assetId: asset.id, patch: { mosaic: mosaic.seen.length || mosaic.tracks.length ? mosaic : null } });

/** 一個素材找過哪幾段、找到哪些臉。 */
export interface FacesFound {
  assetId: string;
  seen: readonly Span[];
  faces: readonly FaceTrace[];
}

/** 找到的臉存進素材；新的一律先遮。 */
export function keepFaces(view: ProjectView, found: readonly FacesFound[]): EditCommand[] {
  return found.flatMap(({ assetId, seen, faces }) => {
    const asset = view.assetById.get(assetId);
    if (!asset) return [];
    const before = saved(asset);
    const name = namer(asset, "face");
    return [save(asset, {
      seen: mergeSpans([...spansOf(before.seen), ...seen]).map(spanJson),
      tracks: [...before.tracks, ...faces.map((face) => trackData(name(), "face", face.points, face.best, face.unsure))],
    })];
  });
}

/** 使用者框起來的東西，跟出來的路徑。 */
export interface SpotFound {
  points: readonly PathPoint[];
  /** 在哪一秒框的：清單上的小圖用。 */
  at: number;
  unsure: readonly MosaicSpan[];
}

export function keepSpot(view: ProjectView, assetId: string, { points, at, unsure }: SpotFound): EditCommand | null {
  const asset = view.assetById.get(assetId);
  if (!asset) return null;
  const before = saved(asset);
  return save(asset, { ...before, tracks: [...before.tracks, trackData(namer(asset, "spot")(), "spot", points, at, unsure)] });
}

/** 一張找到的臉、一個框起來的東西。 */
export interface MosaicItem {
  key: string;
  asset: AssetView;
  track: MosaicTrack;
  /** 佔畫面多高（中位數，0～1）；出現幾秒（照片是 0）。 */
  size: number;
  seconds: number;
}

/** 大小、誰比較大，一條取幾個時間點看就夠了。 */
const SAMPLES = 24;

function samplesOf({ path: { times } }: MosaicTrack): number[] {
  const [from, to] = [times[0]!, times.at(-1)!];
  return Array.from({ length: SAMPLES }, (_, index) => from + ((to - from) * (index + 0.5)) / SAMPLES);
}

const median = (values: readonly number[]) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
const itemKey = (asset: AssetView, track: MosaicTrack) => `${asset.id}|${track.id}`;

/** 影片裡看得到的臉、框起來的東西；剪掉的部分才有的不列。又大又久的在前面。 */
export function mosaicItems(view: ProjectView, kind: MosaicTrack["kind"]): MosaicItem[] {
  return [...usedSpans(view)].flatMap(([asset, spans]) => (asset.mosaic?.tracks ?? []).flatMap((track): MosaicItem[] => {
    if (track.kind !== kind) return [];
    const { times } = track.path;
    const [first, last] = [times[0]!, times.at(-1)!];
    const seconds = spans.reduce((sum, { from, to }) => sum + Math.max(0, Math.min(to, last) - Math.max(from, first)), 0);
    if (asset.kind !== "image" && !(seconds > 0)) return [];
    return [{ key: itemKey(asset, track), asset, track, size: median(samplesOf(track).map((time) => mosaicAt(track.path, time)!.height)), seconds }];
  })).sort((a, b) => b.size * (b.seconds + 1) - a.size * (a.seconds + 1));
}

/** 主角：出現的時候大多是畫面裡最大的那張臉（MAIN_SHARE），而且不比最大的小太多（MAIN_SIZE）——空景裡剛好最大的路人不算。 */
const MAIN_SHARE = 0.6;
const MAIN_SIZE = 0.45;

export function mainFaces(faces: readonly MosaicItem[]): Set<string> {
  const biggest = Math.max(0, ...faces.map(({ size }) => size));
  return new Set(faces.filter(({ asset, track, size }) => {
    if (size < MAIN_SIZE * biggest) return false;
    const { times: mine } = track.path;
    const rivals = faces.filter((other) => other.asset === asset && other.track !== track && other.track.path.times[0]! <= mine.at(-1)! && other.track.path.times.at(-1)! >= mine[0]!);
    const times = samplesOf(track);
    const largest = times.filter((time) => {
      const { height } = mosaicAt(track.path, time)!;
      return rivals.every((other) => (mosaicAt(other.track.path, time)?.height ?? 0) <= height);
    }).length;
    return largest >= MAIN_SHARE * times.length;
  }).map(({ key }) => key));
}

/** 誰的臉要遮：全部、主角以外的、都不遮；自己一張一張點的是 custom。 */
export type Hidden = "all" | "others" | "none" | "custom";

export function hiddenFaces(faces: readonly MosaicItem[]): Hidden {
  const shown = new Set(faces.filter(({ track }) => track.off).map(({ key }) => key));
  if (!shown.size) return "all";
  if (shown.size === faces.length) return "none";
  const main = mainFaces(faces);
  return main.size === shown.size && [...main].every((key) => shown.has(key)) ? "others" : "custom";
}

/** 只有 shown 裡的不遮，其他都遮。沒有變的素材不動。 */
export function showOnly(faces: readonly MosaicItem[], shown: ReadonlySet<string>): EditCommand[] {
  return [...new Set(faces.map(({ asset }) => asset))].flatMap((asset) => {
    const mine = new Map(faces.filter((face) => face.asset === asset).map((face) => [face.track, shown.has(face.key)]));
    if (![...mine].some(([track, off]) => track.off !== off)) return [];
    return [save(asset, {
      seen: asset.mosaic!.seen,
      tracks: asset.mosaic!.tracks.map((track) => {
        const { off: _, ...data } = track.data;
        return (mine.get(track) ?? track.off) ? { ...data, off: true } : data;
      }),
    })];
  });
}

/** 照「誰要遮」一次設好。 */
export function hideFaces(faces: readonly MosaicItem[], who: Exclude<Hidden, "custom">): EditCommand[] {
  return showOnly(faces, who === "all" ? new Set() : who === "none" ? new Set(faces.map(({ key }) => key)) : mainFaces(faces));
}

/** 不要遮這個了（自己框的東西）。 */
export function dropItem({ asset, track }: MosaicItem): EditCommand {
  return save(asset, { seen: asset.mosaic!.seen, tracks: asset.mosaic!.tracks.filter((other) => other !== track).map(({ data }) => data) });
}

/** 素材的第 source 秒在時間軸的第幾秒（這一段沒用到就是最接近的那一頭）。 */
export function timelineAt(segment: Segment, source: number): number {
  let [low, high] = [segment.start, segment.end];
  const rising = sourceTimeAt(segment, high) >= sourceTimeAt(segment, low);
  for (let step = 0; step < 40; step += 1) {
    const middle = (low + high) / 2;
    if ((sourceTimeAt(segment, middle) < source) === rising) low = middle;
    else high = middle;
  }
  return high;
}

/** 素材這幾秒在時間軸上的每一個地方，照時間排。 */
function placesOf(pictures: readonly Picture[], asset: AssetView, { from, to }: Span): Span[] {
  return pictures.filter(({ segment }) => segment.assetId === asset.id).flatMap(({ segment }) => {
    const whole = { from: segment.start, to: segment.end };
    if (asset.kind === "image") return [whole];
    const used = shownSpanOf(segment, asset);
    // 定格、播完停住的：好幾秒都是同一格，那一格有問題就是整段都有問題。
    if (used.from === used.to) return used.from >= from && used.from <= to ? [whole] : [];
    if (Math.min(used.to, to) <= Math.max(used.from, from)) return [];
    const ends = [timelineAt(segment, from), timelineAt(segment, asset.duration !== null && to >= asset.duration ? Infinity : to)].sort((a, b) => a - b);
    return [{ from: ends[0]!, to: ends[1]! }];
  }).sort((a, b) => a.from - b.from);
}

/** 要看這張臉、這個東西的話，播放頭移到哪裡：最清楚的那一刻，那一刻剪掉了就看留下來的第一個地方。 */
export function whereToLook(view: ProjectView, { asset, track }: MosaicItem): number | null {
  const pictures = picturesOf(view);
  const { times } = track.path;
  const best = placesOf(pictures, asset, { from: track.best - 0.01, to: track.best + 0.01 })[0];
  const place = best ?? placesOf(pictures, asset, { from: times[0]!, to: times.at(-1)! })[0];
  return place ? (place.from + place.to) / 2 : null;
}

/** 沒把握的地方：遮的東西在畫面中間跟丟了，附近的臉、字可能露出來。太短的不列，靠近的合成一處。 */
const LEAST_DOUBT = 0.25;
const NEARBY = 1;

/** 要請使用者自己看一眼的地方（時間軸的秒數）。 */
export interface Doubt extends Span {
  /** 是哪幾條路徑的哪幾秒（素材的時間）：看過沒問題，就把它們拿掉。 */
  about: { asset: AssetView; track: MosaicTrack; span: MosaicSpan }[];
}

export function doubtfulPlaces(view: ProjectView): Doubt[] {
  const pictures = picturesOf(view);
  const found = view.assets.flatMap((asset) => (asset.mosaic?.tracks ?? []).filter(({ off }) => !off).flatMap((track) => track.unsure.flatMap((span) =>
    placesOf(pictures, asset, { from: span[0], to: span[1] }).map((place): Doubt => ({ ...place, about: [{ asset, track, span }] })))));
  const places: Doubt[] = [];
  for (const { from, to, about } of found.filter((place) => place.to - place.from >= LEAST_DOUBT).sort((a, b) => a.from - b.from)) {
    const last = places.at(-1);
    if (last && from - last.to < NEARBY) Object.assign(last, { to: Math.max(last.to, to), about: [...last.about, ...about] });
    else places.push({ from, to, about });
  }
  return places;
}

/** 看過了，沒問題：不用再提醒這個地方。 */
export function settleDoubt({ about }: Doubt): EditCommand[] {
  return [...new Set(about.map(({ asset }) => asset))].map((asset) => save(asset, {
    seen: asset.mosaic!.seen,
    tracks: asset.mosaic!.tracks.map((track) => {
      const settled = new Set(about.filter((item) => item.track === track).map(({ span }) => span));
      if (!settled.size) return track.data;
      const { unsure: _, ...data } = track.data;
      const left = track.unsure.filter((span) => !settled.has(span));
      return left.length ? { ...data, unsure: left } : data;
    }),
  }));
}

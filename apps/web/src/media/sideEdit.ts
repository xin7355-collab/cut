import { MAX_STILL_SECONDS, type AssetInput, type ClipInput, type EditCommand } from "@cut/editor-core";
import {
  alignTime, isFrozen, MAX_SIDE_PICTURES, newMediaAsset, newTimelineClip, sideJson, usableFrames, type AssetView, type ClipView, type ProjectView, type SideBySide, type SideCrop, type TransitionView,
} from "@cut/project-adapter";
import { planVisual, type PickedMedia, type Problem } from "./addMedia";
import { gradeKey, gradeOf } from "./color";
import type { Draft } from "./draft";
import type { LinkedMedia } from "./library";
import { framable, mainVideoTrack, sourceSizeOf } from "./plan";
import { framingPatch, isNeutralTransform, overallFitMode, type FramedClip } from "./placement";
import { removeParts } from "./removeParts";
import { groupSizes, mismatched, photosPerGroup } from "./sideBySide";
import { defaultId } from "./silence";
import { joints } from "./transitions";

/**
 * 並排怎麼做出來、怎麼改、怎麼拆回去。純計算，Node 可測；排版在 sideBySide.ts，畫在 sidePicture.ts。
 * 一段並排的還是一個片段：時間、聲音、濾鏡、轉場照「主要的那一格」，其他格跟著它的時間走。
 * 要改好幾步的收一個 Draft（全部做完使用者的專案才換，一筆可以復原）；做不到的丟出使用者看得懂的原因。
 */

type Media = ReadonlyMap<string, LinkedMedia>;

/** 一格：哪個素材、這一段開始時放到它的第幾秒（照片用不到）、露出哪裡。 */
export interface Cell {
  asset: string;
  start: number;
  crop: SideCrop | null;
}

/** 做好了：並排的是哪一段，和要讓使用者知道的事。 */
export interface SideResult {
  clipId: string;
  notes: string[];
}

const EPSILON = 1e-6;

const isPicture = (asset: AssetView | undefined): asset is AssetView => Boolean(asset) && !asset!.isComposition && (asset!.kind === "video" || asset!.kind === "image");
const isVideo = (view: ProjectView, assetId: string) => view.assetById.get(assetId)?.kind === "video";
const nameOf = (view: ProjectView, assetId: string) => view.assetById.get(assetId)?.name ?? assetId;
/** 會停住、會倒著走的片段：旁邊再放一支影片，也會跟著停住、倒著走。 */
const oddly = ({ timing }: ClipView) => timing !== null && (isFrozen(timing) || timing.reverse);

function mainClip(view: ProjectView, clipId: string): ClipView {
  const clip = mainVideoTrack(view)?.clips.find(({ id }) => id === clipId);
  if (!clip) throw new Error("找不到這一段：可能剛被刪掉了，重新選一次。");
  return clip;
}

/** 這一段的每一格，照位置的順序；不是並排的就只有它自己。 */
export function cellsOf(clip: ClipView): Cell[] {
  const cells = (clip.side?.others ?? []).map(({ asset, shift, crop }): Cell => ({ asset, start: clip.sourceStart + shift, crop }));
  cells.splice(clip.side?.at ?? 0, 0, { asset: clip.assetId, start: clip.sourceStart, crop: clip.side?.crop ?? null });
  return cells;
}

type Style = Pick<SideBySide, "layout" | "line" | "labels">;

/** 把這幾格寫成並排的設定；own 是主要的那一格（片段自己的素材）。 */
function sideFor(view: ProjectView, cells: readonly Cell[], own: number, { layout, line, labels }: Style): SideBySide {
  return {
    layout, line, labels, at: own, crop: cells[own]!.crop,
    others: cells.filter((_, index) => index !== own).map(({ asset, start, crop }) => ({
      asset, crop,
      // 照片沒有第幾秒。小數留 6 位：換算好幾次之後不要越來越長。
      shift: isVideo(view, asset) ? Number((start - cells[own]!.start).toFixed(6)) : 0,
    })),
  };
}

const sideCommand = (clipId: string, side: SideBySide): EditCommand => ({ type: "set_clip_own", clipId, patch: { side: sideJson(side) } });

/** 只改並排的樣子：排法、線、標的字。 */
export function styleCommand(clip: ClipView, patch: Partial<Style>): EditCommand {
  return sideCommand(clip.id, { ...clip.side!, ...patch });
}

/** 只改一格：露出哪裡、從第幾秒開始。 */
export function cellCommand(view: ProjectView, clip: ClipView, index: number, patch: Partial<Pick<Cell, "crop" | "start">>): EditCommand {
  return sideCommand(clip.id, sideFor(view, cellsOf(clip).map((cell, place) => (place === index ? { ...cell, ...patch } : cell)), clip.side!.at, clip.side!));
}

/** 兩格對調。標的字留在原位：對調多半是因為「之前、之後」放反了。 */
export function swapCommand(view: ProjectView, clip: ClipView, a: number, b: number): EditCommand {
  const cells = cellsOf(clip);
  [cells[a], cells[b]] = [cells[b]!, cells[a]!];
  const own = clip.side!.at;
  return sideCommand(clip.id, sideFor(view, cells, own === a ? b : own === b ? a : own, clip.side!));
}

/** 這一段不能並排的原因；可以是 null。 */
export function sideableProblem(view: ProjectView, clip: ClipView): string | null {
  if (!framable(clip) || !clip.analysis.canRetime || !clip.analysis.canDelete || clip.hidden) return "這一段鎖住了、在電腦上關掉了，或有電腦版的動畫，手機不能並排。";
  return isPicture(view.assetById.get(clip.assetId)) ? null : "這一段不是影片或照片，不能並排。";
}

/** 這幾段不能排在一起的原因；可以是 null。 */
export function mergeProblem(view: ProjectView, clips: readonly ClipView[]): string | null {
  if (clips.length < 2) return "後面沒有別的片段了。";
  const cells = clips.flatMap(cellsOf);
  if (cells.length > MAX_SIDE_PICTURES) return `一段最多並排 ${MAX_SIDE_PICTURES} 個畫面，已經並排的先拆開。`;
  if (joints(clips, view.fps).length < clips.length - 1) return "中間有空白：先把空白刪掉。";
  const problem = clips.map((clip) => sideableProblem(view, clip)).find((reason) => reason !== null);
  if (problem) return problem;
  return cells.filter(({ asset }) => isVideo(view, asset)).length > 1 && clips.some(oddly) ? "倒著播、定格的影片不能和另一支影片並排：兩支會一起倒著走、一起停住。" : null;
}

/** 並排之後就沒有了的效果。 */
function lostLooks(main: ClipView, others: readonly ClipView[]): string[] {
  const all = [main, ...others];
  const looks = (clip: ClipView) => { const grade = gradeOf(clip.color); return grade ? gradeKey(grade) : ""; };
  return [
    ...(all.some((clip) => clip.person || clip.chroma) ? ["去背"] : []),
    ...(all.some((clip) => clip.follow) ? ["畫面跟著人"] : []),
    ...(all.some((clip) => clip.transform.rotation !== 0 && !clip.side) ? ["轉過的方向"] : []),
    ...(others.some((clip) => clip.steady) ? ["防手震"] : []),
    ...(others.some((clip) => clip.timing) ? ["變速"] : []),
    ...(others.some((clip) => looks(clip) !== looks(main)) ? ["濾鏡"] : []),
  ];
}

const lostNote = (lost: readonly string[]) => (lost.length ? [`沒有帶過來的：${lost.join("、")}。`] : []);

/** 寫成並排：不能一起用的先拿掉；位置回到正中間、剛好蓋滿（原本的大小是對著一個畫面調的）。 */
function dressCommands(clip: ClipView, side: SideBySide): EditCommand[] {
  return [
    ...(clip.chroma ? [{ type: "set_clip_chroma_key", clipId: clip.id } as const] : []),
    ...(clip.side || isNeutralTransform({ ...clip.transform, opacity: 1 }) ? [] : [{ type: "update_clip_transform", clipId: clip.id, patch: { x: 0, y: 0, scale: 1, rotation: 0 } } as const]),
    { type: "set_clip_own", clipId: clip.id, patch: { cutout: null, behind: null, follow: null, side: sideJson(side) } },
  ];
}

interface Outer {
  in: TransitionView | null;
  out: TransitionView | null;
}

/**
 * 連著的兩三段排在一起，變成一段。主要的是第一支影片（聲音、長度照它）；都是照片就是第一張。
 * - 都是照片：照停最久的那張；好幾支影片：照最短的剪，才不會有一支早早停住。
 * - 拿掉的那幾段：字幕一起刪，疊在上面的東西照自動剪輯的規則往前移。
 * outer：並排之後頭尾的轉場；不給就用最前面、最後面那兩段原本的。
 */
export function mergeClips(draft: Draft, ids: readonly string[], outer?: Outer): SideResult {
  const { view } = draft;
  const clips = ids.map((id) => mainClip(view, id)).sort((a, b) => a.start - b.start);
  const problem = mergeProblem(view, clips);
  if (problem) throw new Error(problem);
  const videos = clips.filter(({ assetId }) => isVideo(view, assetId));
  const main = videos[0] ?? clips[0]!;
  const others = clips.filter((clip) => clip !== main);
  const cells = clips.flatMap(cellsOf);
  const own = clips.slice(0, clips.indexOf(main)).flatMap(cellsOf).length + (main.side?.at ?? 0);
  const styled = clips.find(({ side }) => side)?.side;
  const labels = clips.some(({ side }) => side?.labels) ? clips.flatMap((clip) => clip.side?.labels ?? cellsOf(clip).map(() => "")) : null;
  const joined = outer ?? { in: clips[0]!.transitionIn, out: clips.at(-1)!.transitionOut };
  const notes = lostNote(lostLooks(main, others));

  draft.apply(removeParts(view, others.map(({ id, duration }) => ({ clipId: id, from: 0, to: duration }))).commands);
  const captions = view.captions.length - draft.view.captions.length;
  if (captions) notes.push(`併進來的那幾段上的 ${captions} 句字幕拿掉了。`);
  const kept = mainVideoTrack(draft.view)!.clips;
  const next = kept[kept.findIndex(({ id }) => id === main.id) + 1];
  draft.apply([
    ...dressCommands(main, sideFor(view, cells, own, { layout: styled?.layout ?? null, line: styled?.line ?? null, labels })),
    { type: "set_clip_creative", clipId: main.id, patch: { transitionIn: joined.in && { ...joined.in }, transitionOut: joined.out && { ...joined.out } } },
    // 插進來的時候，後面那一段的入場轉場先讓給了插進來的：放回去。
    ...(outer?.out && next ? [{ type: "set_clip_creative", clipId: next.id, patch: { transitionIn: { ...outer.out } } } as const] : []),
  ]);

  const longest = Math.max(...clips.map(({ duration }) => duration));
  const shortest = Math.min(...videos.map(({ sourceDuration }) => sourceDuration));
  if (!videos.length && longest > main.duration + EPSILON) draft.apply({ type: "resize_clip", clipId: main.id, edge: "end", seconds: Math.min(MAX_STILL_SECONDS, longest) });
  if (videos.length > 1) {
    notes.push(`只有「${nameOf(view, main.assetId)}」有聲音，可以改成用另一支的。`);
    if (main.sourceDuration > shortest + 0.5 / view.fps) {
      const seconds = shorten(draft, main, shortest);
      notes.push(`影片不一樣長，照短的那支剪成 ${seconds.toFixed(1)} 秒；拉後面的把手可以拉長，短的那支放完會停在最後一格。`);
    }
  }
  return { clipId: main.id, notes };
}

/** 從後面剪短到只用素材的 source 秒；回傳剪成幾秒。 */
function shorten(draft: Draft, clip: ClipView, source: number): number {
  const { fps } = draft.view;
  const seconds = Math.floor((clip.duration * source * fps) / clip.sourceDuration + EPSILON) / fps;
  if (seconds < 1 / fps - EPSILON) throw new Error(`「${nameOf(draft.view, clip.assetId)}」旁邊的那支從這裡開始已經沒有畫面了：先把它的「從第幾秒開始」往前調。`);
  draft.apply({ type: "resize_clip", clipId: clip.id, edge: "end", seconds });
  return seconds;
}

export interface SideAdded extends SideResult {
  /** 新素材 id → 第幾個選的檔案：加好後用來連結手機上的檔案。 */
  added: { assetId: string; index: number }[];
  problems: Problem[];
}

/** 從手機選的照片、影片放到這一段旁邊。照片旁邊放影片的話，影片變成主要的（才有聲音，長度也照它）。 */
export function addBeside(draft: Draft, clipId: string, picked: readonly PickedMedia[], newId: () => string = defaultId): SideAdded {
  const { view } = draft;
  const clip = mainClip(view, clipId);
  const problem = sideableProblem(view, clip);
  if (problem) throw new Error(problem);
  const cells = cellsOf(clip);
  const problems: Problem[] = [];
  const fits: { item: PickedMedia; index: number }[] = [];
  picked.forEach((item, index) => {
    const { kind, videoDecodable, duration } = item.info;
    const reason = fits.length + cells.length >= MAX_SIDE_PICTURES ? `一段最多並排 ${MAX_SIDE_PICTURES} 個畫面。`
      : kind === "audio" ? "這是聲音檔：請到「聲音」加背景音樂。"
        : kind === "video" && !videoDecodable ? "這個瀏覽器解不開這支影片的格式（請用 iPhone 的 Safari，或把相機格式改成「最相容」）。"
          : kind === "video" && usableFrames(duration, view.fps) < 1 ? "影片太短。"
            : kind === "video" && oddly(clip) ? "倒著播、定格的影片旁邊只能放照片。" : null;
    if (reason) problems.push({ name: item.name, reason });
    else fits.push({ item, index });
  });
  if (!fits.length) return { clipId, notes: [], added: [], problems };

  if (!isVideo(view, clip.assetId) && fits.some(({ item }) => item.info.kind === "video")) {
    const plan = planVisual(view, fits.map(({ item }) => item), { photoSeconds: clip.duration, at: clip.end, newId });
    draft.apply(plan.command);
    const fresh = new Set(plan.added.map(({ assetId }) => assetId));
    const beside = mainVideoTrack(draft.view)!.clips.filter(({ assetId }) => fresh.has(assetId)).map(({ id }) => id);
    return { ...mergeClips(draft, [clip.id, ...beside], { in: clip.transitionIn, out: clip.transitionOut }), added: plan.added.map(({ assetId, index }) => ({ assetId, index: fits[index]!.index })), problems };
  }

  const added = fits.map(({ index }) => ({ assetId: `asset-${newId()}`, index }));
  draft.apply(fits.map(({ item: { name, info } }, place) => ({
    type: "import_asset", asset: newMediaAsset({ id: added[place]!.assetId, name, kind: info.kind, duration: info.duration, width: info.width, height: info.height }) as unknown as AssetInput,
  })));
  const { side } = clip;
  draft.apply(dressCommands(clip, sideFor(draft.view, [...cells, ...added.map(({ assetId }): Cell => ({ asset: assetId, start: 0, crop: null }))], side?.at ?? 0, {
    layout: side?.layout ?? null, line: side?.line ?? null, labels: side?.labels ? [...side.labels, ...added.map(() => "")] : null,
  })));
  const short = fits.filter(({ item: { info } }) => info.kind === "video" && info.duration < clip.sourceDuration - 0.5);
  return {
    clipId, added, problems,
    notes: [...lostNote(lostLooks(clip, [])), ...short.map(({ item: { name, info } }) => `「${name}」只有 ${info.duration.toFixed(1)} 秒，放完會停在最後一格。`)],
  };
}

/** 換成第 index 格當主要的：聲音、長度照它。原本主要的那一支變成旁邊的，畫面的時間都對得上。 */
export function leadWith(draft: Draft, clipId: string, index: number): string[] {
  const { view } = draft;
  const { fps } = view;
  const clip = mainClip(view, clipId);
  const cells = cellsOf(clip);
  const target = cells[index]!;
  if (index === clip.side!.at) return [];
  const video = isVideo(view, target.asset);
  if (video !== isVideo(view, clip.assetId)) throw new Error("主要的那一格是影片時，只能換成另一支影片。");
  // 沒有變速的片段，起點要在整數格上。
  const start = !video ? 0 : clip.timing ? Math.max(0, target.start) : alignTime(Math.max(0, target.start), fps);
  const left = (view.assetById.get(target.asset)?.duration ?? Infinity) - start;
  const notes: string[] = [];
  if (video && left < clip.sourceDuration - EPSILON) notes.push(`「${nameOf(view, target.asset)}」比較短，這一段跟著剪成 ${shorten(draft, clip, Math.max(0, left)).toFixed(1)} 秒。`);
  const next = cells.map((cell, place) => (place === index ? { ...cell, start } : cell));
  draft.apply([
    { type: "replace_clip_source", clipId, expectedAssetId: clip.assetId, assetId: target.asset, sourceStart: start },
    sideCommand(clipId, sideFor(view, next, index, clip.side!)),
  ]);
  return notes;
}

const framed = (view: ProjectView, media: Media, { id, assetId, transform }: Pick<ClipView, "id" | "assetId" | "transform">): FramedClip => ({ id, transform, source: sourceSizeOf(view, media, assetId), editable: true });

/** 變回一般的片段時要多大：影片裡其他段都填滿就填滿，不然完整顯示。 */
function wholeAgain(view: ProjectView, media: Media, clipId: string, assetId: string): EditCommand[] {
  const rest = (mainVideoTrack(view)?.clips ?? []).filter((clip) => clip.id !== clipId && !clip.side);
  const mode = rest.length && overallFitMode(rest.map((clip) => framed(view, media, clip)), view) === "fill" ? "fill" : "fit";
  const patch = framingPatch(framed(view, media, { id: clipId, assetId, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 } }), view, mode);
  return [{ type: "update_clip_transform", clipId, patch: { rotation: 0, ...(patch ?? { x: 0, y: 0, scale: 1 }) } }];
}

/** 拿掉一格；剩一個畫面就變回一般的片段。拿掉主要的那一格時，換另一個同類的（影片換影片）當主要的。 */
export function removeCell(draft: Draft, media: Media, clipId: string, index: number): string[] {
  const clip = mainClip(draft.view, clipId);
  const cells = cellsOf(clip);
  const side = clip.side!;
  if (index === side.at) {
    const next = cells.findIndex(({ asset }, place) => place !== index && isVideo(draft.view, asset) === isVideo(draft.view, clip.assetId));
    if (next < 0) throw new Error("這一格是主要的影片，拿掉就只剩照片了：先按「拆開」，再把影片那一段刪掉。");
    const notes = leadWith(draft, clipId, next);
    return [...notes, ...removeCell(draft, media, clipId, index)];
  }
  const { view } = draft;
  const left = cells.filter((_, place) => place !== index);
  draft.apply(left.length === 1
    ? [{ type: "set_clip_own", clipId, patch: { side: null } }, ...wholeAgain(view, media, clipId, clip.assetId)]
    : sideCommand(clipId, sideFor(view, left, side.at > index ? side.at - 1 : side.at, { ...side, labels: side.labels?.filter((_, place) => place !== index) ?? null })));
  return [];
}

/** 拆開之後的一段。grow：照片要停得比素材記的長，加好後再拉長。 */
interface Piece {
  id: string;
  asset: string;
  start: number;
  frames: number;
  grow: boolean;
}

/** 拆開：每一格變回自己的一段，照格子的順序接著放。 */
export function splitSide(draft: Draft, media: Media, clipId: string, newId: () => string = defaultId): SideResult {
  const { view } = draft;
  const { fps } = view;
  const clip = mainClip(view, clipId);
  const track = mainVideoTrack(view)!;
  const own = clip.side!.at;
  const wanted = Math.round(clip.duration * fps);
  const grade = gradeOf(clip.color);
  const pieces = cellsOf(clip).map((cell, index): Piece | null => {
    if (index === own) return null;
    const { duration } = view.assetById.get(cell.asset)!;
    // 專案裡沒記多長的素材：當作夠長。
    const upTo = (frames: number, from: number) => (duration === null ? frames : Math.min(frames, usableFrames(duration - from, fps)));
    const id = `clip-${newId()}`;
    if (!isVideo(view, cell.asset)) return { id, asset: cell.asset, start: 0, frames: upTo(wanted, 0), grow: upTo(wanted, 0) < wanted };
    const start = alignTime(Math.max(0, cell.start), fps);
    const frames = upTo(Math.round(clip.sourceDuration * fps), start);
    // 這一格早就停在最後一格了：從頭放。
    return frames > 0 ? { id, asset: cell.asset, start, frames, grow: false } : { id, asset: cell.asset, start: 0, frames: upTo(wanted, 0), grow: false };
  });
  const place = (list: readonly Piece[], at: number): EditCommand[] => {
    if (!list.length) return [];
    let frame = Math.round(at * fps);
    return [
      { type: "insert_gap", at, seconds: list.reduce((sum, { frames }) => sum + frames, 0) / fps },
      ...list.map(({ id, asset, start, frames }): EditCommand => {
        const added = newTimelineClip({ id, assetId: asset, trackId: track.id, timelineStart: frame / fps, sourceStart: start, duration: frames / fps, volume: 1 });
        frame += frames;
        return { type: "add_clip", clip: added as ClipInput };
      }),
    ];
  };
  const before = pieces.slice(0, own).filter((piece) => piece !== null);
  const after = pieces.slice(own + 1).filter((piece) => piece !== null);
  const pushed = before.reduce((sum, { frames }) => sum + frames, 0) / fps;
  const creative = (id: string, patch: Extract<EditCommand, { type: "set_clip_creative" }>["patch"]): EditCommand => ({ type: "set_clip_creative", clipId: id, patch });
  draft.apply([
    { type: "set_clip_own", clipId, patch: { side: null } },
    ...wholeAgain(view, media, clipId, clip.assetId),
    ...place(before, clip.start),
    ...place(after, alignTime(clip.end + pushed, fps)),
    // 頭尾的轉場留在最外面。
    ...(before.length && clip.transitionIn ? [creative(clipId, { transitionIn: null }), creative(before[0]!.id, { transitionIn: { ...clip.transitionIn } })] : []),
    ...(after.length && clip.transitionOut ? [creative(clipId, { transitionOut: null }), creative(after.at(-1)!.id, { transitionOut: { ...clip.transitionOut } })] : []),
    ...[...before, ...after].flatMap(({ id, asset, grow }): EditCommand[] => [
      ...wholeAgain(view, media, id, asset),
      ...(grade ? [{ type: "set_clip_color", clipId: id, patch: { ...grade } } as const] : []),
      ...(grow ? [{ type: "set_still_duration", clipId: id, seconds: clip.duration } as const] : []),
    ]),
  ]);
  return { clipId, notes: [] };
}

/** 主畫面上連著的、方向和影片相反的照片（直的放進橫的影片，或相反）：一張一張放兩邊都空著，適合並排。兩張以上才算。 */
export function lonelyPhotos(view: ProjectView, media: Media): ClipView[][] {
  const runs: ClipView[][] = [];
  let previous: ClipView | null = null;
  for (const clip of [...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start)) {
    const fits = view.assetById.get(clip.assetId)?.kind === "image" && !clip.side && !clip.person && !clip.chroma && !clip.follow && clip.transform.rotation === 0
      && !sideableProblem(view, clip) && mismatched(sourceSizeOf(view, media, clip.assetId), view);
    if (fits && previous && joints([previous, clip], view.fps).length) runs.at(-1)!.push(clip);
    else if (fits) runs.push([clip]);
    previous = fits ? clip : null;
  }
  return runs.filter((run) => run.length > 1);
}

/** 好幾段分組並排：每 per 段一組，最後不會剩一段孤零零的。回傳並排成幾組。 */
export function groupClips(draft: Draft, clips: readonly ClipView[], per: 2 | 3): { groups: number; notes: string[] } {
  const notes = new Set<string>();
  let [from, groups] = [0, 0];
  for (const size of groupSizes(clips.length, per)) {
    const group = clips.slice(from, from + size);
    from += size;
    if (group.length < 2) continue;
    for (const note of mergeClips(draft, group.map(({ id }) => id)).notes) notes.add(note);
    groups += 1;
  }
  return { groups, notes: [...notes] };
}

/** 一鍵：整支影片裡方向和影片相反的照片，兩張（或三張）並排。 */
export function pairPhotos(draft: Draft, media: Media): { photos: number; groups: number; notes: string[] } {
  const runs = lonelyPhotos(draft.view, media);
  const notes = new Set<string>();
  let groups = 0;
  for (const run of runs) {
    const made = groupClips(draft, run, photosPerGroup(run.map(({ assetId }) => sourceSizeOf(draft.view, media, assetId)), draft.view));
    groups += made.groups;
    made.notes.forEach((note) => notes.add(note));
  }
  return { photos: runs.flat().length, groups, notes: [...notes] };
}

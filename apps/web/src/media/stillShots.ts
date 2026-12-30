import type { EditCommand } from "@cut/editor-core";
import { formatClock, isFrozen, type ClipView, type ProjectView } from "@cut/project-adapter";
import type { Footage } from "./footageScan";
import { mainVideoTrack, overlayTracks } from "./plan";
import type { Problem } from "./preflight";
import type { TimeRange } from "./silence";
import { DEFAULT_ZOOM, zoomable } from "./slowZoom";

/** 輸出前檢查：同一個畫面停太久（照片、定格、固定鏡頭什麼都沒動）。純計算，Node 可測。 */

const EPSILON = 1e-6;
/** 照片、定格停超過這麼久就列出來；有字幕、字卡在換的話，看的人有東西看，可以久一點。 */
export const LONG_STILL = 6;
const LONG_WITH_TEXT = 10;
/** 影片裡什麼都沒動要更久才列：呼吸、樹葉這些小動作量不出來，寧可漏掉。 */
const LONG_FOOTAGE = 12;
/**
 * 一秒裡最多也只動這麼多（action.ts 的灰階差）就是「什麼都沒動」。量過公開的固定鏡頭影片：
 * 沒事發生的那幾秒 0.5～1.8；轉個頭就有 5～12，車子、行人經過 5～26。
 */
const NOTHING_MOVES = 2;
/** 鏡頭自己走過的範圍不到畫面寬度的這麼多，算沒有動。腳架拍的影片，一格一格加起來的誤差 12 秒頂多 0.5%。 */
const CAMERA_STILL = 0.02;

/** 主畫面上接在一起、看起來是同一個畫面的幾段（切開過的照片、同一次拍的影片）。 */
interface Run extends TimeRange {
  clips: ClipView[];
}

/** 接著的兩段是不是同一個畫面停著：同一張照片、一樣的擺法與顏色。 */
function sameStill(a: ClipView, b: ClipView): boolean {
  const look = ({ assetId, transform, color, side, shape, timing, sourceStart }: ClipView) => JSON.stringify([assetId, transform, color, side, shape, isFrozen(timing) ? sourceStart : null]);
  return look(a) === look(b);
}

/** 接著的兩段是不是同一次拍的（只是在中間切開）。 */
function sameTake(a: ClipView, b: ClipView): boolean {
  return a.assetId === b.assetId && Math.abs(a.sourceStart + a.sourceDuration - b.sourceStart) < 0.05 && JSON.stringify(a.transform) === JSON.stringify(b.transform);
}

function runsOf(clips: readonly ClipView[], same: (a: ClipView, b: ClipView) => boolean): Run[] {
  const runs: Run[] = [];
  for (const clip of clips) {
    const last = runs.at(-1);
    if (last && Math.abs(last.end - clip.start) < 0.01 && same(last.clips.at(-1)!, clip)) {
      last.clips.push(clip);
      last.end = clip.end;
    } else {
      runs.push({ clips: [clip], start: clip.start, end: clip.end });
    }
  }
  return runs;
}

/** 這一段時間裡，有這些東西的時間佔幾成（重疊的只算一次）。 */
export function coverage(items: readonly TimeRange[], { start, end }: TimeRange): number {
  let [covered, cursor] = [0, start];
  for (const item of [...items].sort((a, b) => a.start - b.start)) {
    const from = Math.max(cursor, item.start);
    const to = Math.min(end, item.end);
    if (to <= from) continue;
    covered += to - from;
    cursor = to;
  }
  return end > start ? covered / (end - start) : 0;
}

/** 整段都不動的片段：照片、定格；並排的要每一格都是。已經在慢慢推近的不算。 */
function isStill(view: ProjectView, clip: ClipView): boolean {
  if (clip.motion || clip.hidden) return false;
  const photo = (id: string) => view.assetById.get(id)?.kind === "image";
  return isFrozen(clip.timing) || (photo(clip.assetId) && (clip.side?.others ?? []).every(({ asset }) => photo(asset)));
}

const mainClips = (view: ProjectView) => [...(mainVideoTrack(view)?.clips ?? [])].filter((clip) => clip.duration > EPSILON).sort((a, b) => a.start - b.start);
const textOf = (view: ProjectView): TimeRange[] => [...view.captions.filter(({ text }) => text.trim()), ...view.graphics.filter(({ supported, whole }) => supported && !whole)];

/** 整段慢慢推近（或拉遠）。切成好幾段的接著推：每一段從上一段停下來的大小開始，不會一頓一頓的。 */
function zoomThrough({ clips, start, end }: Run, inward: boolean): EditCommand[] {
  const at = (time: number) => {
    const share = (time - start) / (end - start);
    return Number((1 + (DEFAULT_ZOOM - 1) * (inward ? share : 1 - share)).toFixed(4));
  };
  return clips.map((clip) => ({ type: "set_clip_own", clipId: clip.id, patch: { motion: { from: at(clip.start), to: at(clip.end) } } }));
}

const LOCKED = "這一段在電腦上鎖定了，或加了動畫，手機不能改：請在電腦上處理。";

/** 照片、定格停太久。 */
export function stillProblems(view: ProjectView): Problem[] {
  const playing = overlayTracks(view).filter((track) => !track.muted).flatMap((track) => track.clips)
    .filter((clip) => !clip.hidden && view.assetById.get(clip.assetId)?.kind === "video" && !isFrozen(clip.timing));
  const runs = runsOf(mainClips(view).filter((clip) => isStill(view, clip)), sameStill)
    .filter((run) => run.end - run.start > (coverage(textOf(view), run) >= 0.5 ? LONG_WITH_TEXT : LONG_STILL) + EPSILON && coverage(playing, run) < 0.5);
  return runs.map((run, index): Problem => {
    const commands = zoomThrough(run, index % 2 === 0);
    const able = run.clips.every(zoomable);
    const what = run.clips.some((clip) => isFrozen(clip.timing)) ? "停住的畫面" : run.clips[0]!.side ? "並排的照片" : "同一張照片";
    return {
      id: `still-${run.clips[0]!.id}`,
      title: `${what}停了 ${(run.end - run.start).toFixed(1)} 秒`,
      why: able ? "完全不動，看的人容易滑走：讓鏡頭慢慢推近（或拉遠）。" : LOCKED,
      at: run.start,
      fix: able ? { how: "edit", label: "慢慢推近", run: (draft) => draft.apply(commands) } : null,
      sure: true,
    };
  });
}

/** 鏡頭在這幾秒裡走過多大的範圍（畫面寬度的幾倍）。 */
function wandered({ camera: { times, x, y } }: Pick<Footage, "camera">, from: number, to: number): number {
  let [left, right, top, bottom, atX, atY] = [0, 0, 0, 0, 0, 0];
  times.forEach((time, index) => {
    if (time <= from || time > to) return;
    atX += x[index] || 0;
    atY += y[index] || 0;
    [left, right, top, bottom] = [Math.min(left, atX), Math.max(right, atX), Math.min(top, atY), Math.max(bottom, atY)];
  });
  return Math.max(right - left, bottom - top);
}

/** 每一秒裡動得最多的那一下，全部都很小。沒看到的地方不能說沒動。 */
function nothingMoves({ action: { times, values } }: Pick<Footage, "action">, from: number, to: number): boolean {
  const seconds = new Map<number, number>();
  times.forEach((time, index) => {
    if (time < from || time > to || !Number.isFinite(values[index])) return;
    const second = Math.floor(time - from);
    seconds.set(second, Math.max(seconds.get(second) ?? 0, values[index]!));
  });
  return seconds.size >= Math.floor(to - from) * 0.9 && [...seconds.values()].filter((value) => value >= NOTHING_MOVES).length <= seconds.size * 0.05;
}

/**
 * 影片裡的東西和鏡頭都沒在動。speaking：這段時間裡有幾成聽起來像有人在講話——坐著講話的人動得很少，畫面不換也合理。
 * 沒把握的不幫忙勾：可能就是要大家安靜看著。
 */
export function quietFootageProblems(view: ProjectView, footage: ReadonlyMap<string, Pick<Footage, "camera" | "action">>, speaking: (range: TimeRange) => number): Problem[] {
  const seen = mainClips(view).filter((clip) => footage.has(clip.id) && !clip.hidden && !clip.motion && !clip.follow && !clip.side && !isFrozen(clip.timing));
  return runsOf(seen, sameTake).flatMap((run): Problem[] => {
    const length = run.end - run.start;
    if (length < LONG_FOOTAGE || coverage(textOf(view), run) >= 0.3 || speaking(run) >= 0.3) return [];
    const still = run.clips.every((clip) => {
      const [from, to] = [clip.sourceStart, clip.sourceStart + clip.sourceDuration];
      return nothingMoves(footage.get(clip.id)!, from, to) && wandered(footage.get(clip.id)!, from, to) < CAMERA_STILL;
    });
    if (!still) return [];
    const able = run.clips.every(zoomable);
    return [{
      id: `quiet-${run.clips[0]!.id}`,
      title: `${formatClock(run.start)} 起 ${length.toFixed(0)} 秒，畫面幾乎沒有動`,
      why: able ? "看的人容易滑走：剪短一點，或讓鏡頭慢慢推近。" : LOCKED,
      at: run.start,
      fix: able ? { how: "edit", label: "慢慢推近", run: (draft) => draft.apply(zoomThrough(run, true)) } : null,
      sure: false,
    }];
  });
}

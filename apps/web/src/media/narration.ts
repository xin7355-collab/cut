import { alignTime, NARRATION_ROLE, newMediaAsset, newTimelineClip, usableFrames, type ProjectView, type TrackView } from "@cut/project-adapter";
import type { AssetInput, ClipInput, EditCommand } from "@cut/editor-core";
import { freeTrackId } from "./addMusic";
import { mainEnd } from "./plan";

/** 錄旁白（規則，Node 可測）：錄音檔對到時間軸的哪裡、重錄時蓋掉舊的哪一段。錄音本身在 recorder.ts。 */

/** 講話時，影片本身的聲音剩多少。1（照舊）不存。 */
export const NARRATION_DUCKS = [
  { value: 0.3, label: "變小聲（建議）" },
  { value: 0, label: "關掉" },
  { value: 1, label: "照舊" },
] as const;

/** 錄音開始後第 at 秒，預覽正播到時間軸的第 shown 秒。 */
export interface SyncSample {
  at: number;
  shown: number;
}

/** 檔案比實際錄的時間短這麼多以上，才當成「剛打開麥克風時漏掉的」；更小的是壓縮本來就會有的誤差。 */
const LOST_SECONDS = 0.1;

/**
 * 錄音檔的第 0 秒是時間軸的第幾秒。錄音比預覽早開始（第一個字才不會被吃掉），所以不是「按下去的那一刻」：
 * 錄的時候一路記下「錄到幾秒、畫面播到幾秒」，取相差的中間值；預覽換片段偶爾頓一下不會影響。
 * lost：檔案比實際錄的時間短了多少。
 */
export function recordingOrigin(samples: readonly SyncSample[], lost: number): number | null {
  if (!samples.length) return null;
  const offsets = samples.map(({ at, shown }) => shown - at).sort((a, b) => a - b);
  const middle = offsets.length >> 1;
  const median = offsets.length % 2 ? offsets[middle]! : (offsets[middle - 1]! + offsets[middle]!) / 2;
  return median + (lost > LOST_SECONDS ? lost : 0);
}

export type NarrationPlan =
  | {
    ok: true;
    command: EditCommand;
    assetId: string;
    clipId: string;
    start: number;
    end: number;
    /** 蓋掉了幾段舊的旁白（重疊的部分）。 */
    replaced: number;
  }
  | { ok: false; error: string };

const LANE = "audio-voice";
/** 比這短的多半是按錯。 */
const MIN_SECONDS = 0.3;

/** 放旁白的軌道：只有旁白（或空的）、沒鎖、沒靜音。 */
function laneOf(view: ProjectView): TrackView | undefined {
  return view.tracks.find((track) => track.kind === "audio" && track.id.startsWith(LANE) && !track.locked && !track.muted
    && track.clips.every((clip) => view.assetById.get(clip.assetId)?.role === NARRATION_ROLE));
}

/**
 * 把錄好的旁白放上時間軸。take.seconds 是檔案長度；start 是從時間軸第幾秒開始錄的；origin 是檔案的第 0 秒對到時間軸的第幾秒。
 * 和舊的旁白重疊的部分，舊的讓開（重錄一句就是這樣做）：兩個自己同時講話沒有意義。
 */
export function planNarration(view: ProjectView, take: { name: string; seconds: number }, options: { start: number; origin: number; duck: number; newId?: () => string }): NarrationPlan {
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID());
  const { fps } = view;
  const frameOf = (seconds: number) => Math.round(seconds * fps);
  const filmEnd = frameOf(mainEnd(view));
  // 麥克風比預覽晚打開時（origin 在 start 後面），前面沒有錄到東西，從有聲音的地方開始。
  const from = Math.max(frameOf(options.start), Math.ceil(options.origin * fps - 1e-6), 0);
  const skipped = alignTime(Math.max(0, from / fps - options.origin), fps);
  const frames = Math.min(usableFrames(take.seconds - skipped, fps), filmEnd - from);
  if (frames < MIN_SECONDS * fps) return { ok: false, error: "錄到的聲音太短了：按下錄音後，等倒數完再開始講，講完再按停止。" };
  const to = from + frames;
  const [start, end] = [from / fps, to / fps];

  const assetId = `asset-${newId()}`;
  const clipId = `clip-${newId()}`;
  const commands: EditCommand[] = [];
  const lane = laneOf(view);
  const trackId = lane?.id ?? freeTrackId(view, LANE);
  if (!lane) commands.push({ type: "add_track", track: { id: trackId, name: "旁白", kind: "audio", locked: false, muted: false, clips: [] } });

  const covered = (lane?.clips ?? []).filter((clip) => frameOf(clip.start) < to && from < frameOf(clip.end));
  for (const clip of covered) {
    const [clipStart, clipEnd] = [frameOf(clip.start), frameOf(clip.end)];
    if (clipStart >= from && clipEnd <= to) {
      commands.push({ type: "delete_clip", clipId: clip.id });
      continue;
    }
    // 舊的比較長：前後都露出來的話先切開，留下沒被蓋到的部分。
    let tail = clip.id;
    if (clipStart < from && clipEnd > to) {
      tail = `clip-${newId()}`;
      commands.push({ type: "split_clip", clipId: clip.id, at: start, newClipId: tail });
    } else if (clipStart < from) {
      commands.push({ type: "trim_clip_end", clipId: clip.id, seconds: (clipEnd - from) / fps });
    }
    if (clipEnd > to) {
      const tailStart = Math.max(clipStart, from);
      commands.push({ type: "trim_clip_start", clipId: tail, seconds: (to - tailStart) / fps }, { type: "move_clip", clipId: tail, timelineStart: end });
    }
  }

  const asset = newMediaAsset({ id: assetId, name: take.name, kind: "audio", duration: take.seconds, role: NARRATION_ROLE });
  const clip = newTimelineClip({ id: clipId, assetId, trackId, timelineStart: start, sourceStart: skipped, duration: frames / fps, volume: 1 });
  commands.push({ type: "import_asset", asset: asset as unknown as AssetInput }, { type: "add_clip", clip: clip as ClipInput });
  if (options.duck < 1) commands.push({ type: "set_clip_own", clipId, patch: { duck: options.duck } });
  return { ok: true, command: { type: "batch", label: "錄旁白", commands }, assetId, clipId, start, end, replaced: covered.length };
}

/** 錄音的檔名：用錄的時間，副本不見了要重新選檔時才認得出是哪一段。 */
export function narrationName(now: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `旁白-${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}

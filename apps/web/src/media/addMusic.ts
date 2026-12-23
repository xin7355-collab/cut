import { BACKGROUND_MUSIC_ROLE, bundledSoundId, newMediaAsset, newTimelineClip, usableFrames, type ClipView, type ProjectView, type TrackView } from "@cut/project-adapter";
import { loopPieces, MIN_LOOP_SECONDS, type AssetInput, type ClipInput, type EditCommand } from "@cut/editor-core";
import type { PickedMedia } from "./addMedia";
import { mainEnd, soundRole } from "./plan";

export const MUSIC_VOLUMES = [
  { value: 0.1, label: "10%（很小聲）" },
  { value: 0.2, label: "20%" },
  { value: 0.3, label: "30%（建議：聽得清楚講話）" },
  { value: 0.5, label: "50%" },
  { value: 1, label: "100%（原本的音量）" },
] as const;

/** 要放的音樂：手機裡選的檔案，或內建的（songs.ts）。 */
export interface PickedMusic extends PickedMedia {
  /** 從音樂的第幾秒開始放；不給是從頭。 */
  from?: number;
  /** 內建的配樂是哪一首（bundledSoundUri）；手機裡選的檔案不給。 */
  uri?: string;
}

export interface MusicOptions {
  /** 從時間軸的第幾秒開始放。 */
  start: number;
  volume: number;
  /** 比影片短就從頭再放，一路接到片尾；影片之後改長改短也跟著（剪輯核心的 cut.loop）。 */
  loop: boolean;
  /** 專案裡已經有這首歌的素材（從剪完的短影音拿回來用）：同一個代號，就不用再存一份檔案。 */
  assetId?: string;
  newId?: () => string;
}

export type MusicPlan =
  | {
    ok: true;
    command: EditCommand;
    assetId: string;
    clipId: string;
    start: number;
    /** 最後放到第幾秒。 */
    end: number;
    /** 從頭放了幾次；一次就夠長是 1。 */
    plays: number;
    /** 要自動接，但這個聲音太短、不適合一直重複：只放一次。 */
    tooShort: boolean;
    /** 音樂比影片長，在影片結尾（或下一首開始的地方）切掉。 */
    trimmed: boolean;
    /** 音樂放完之後，影片還有幾秒沒有音樂。 */
    silentTail: number;
    /** 換掉了哪一首（在同一個時間開始的）；沒有是 null。 */
    replaced: string | null;
  }
  | { ok: false; error: string };

/** 只放背景音樂（或空的）、沒鎖、沒靜音的聲音軌：和旁白、音效分開，才不會互相擋到位置。 */
function lanesForMusic(view: ProjectView): TrackView[] {
  const usable = view.tracks.filter((track) => track.kind === "audio" && !track.locked && !track.muted
    && track.clips.every((clip) => soundRole(view.assetById.get(clip.assetId)) === "music"));
  // Editkin 預設的那條排前面：電腦上打開時音樂在熟悉的位置。
  return usable.sort((a, b) => Number(b.id === "audio-main") - Number(a.id === "audio-main"));
}

/** 自動接到片尾的音樂：同一首的每一段，照先後；沒有自動接的就只有它自己。 */
export function songOf(view: ProjectView, clip: ClipView): ClipView[] {
  if (!clip.loop) return [clip];
  return view.tracks.flatMap((track) => track.clips).filter((item) => item.loop?.song === clip.loop!.song).sort((a, b) => a.start - b.start);
}

/** 還沒有人用的軌道代號。 */
export function freeTrackId(view: ProjectView, base: string): string {
  let id = base;
  for (let number = 2; view.tracks.some((track) => track.id === id); number += 1) id = `${base}-${number}`;
  return id;
}

/**
 * 加一首背景音樂。從 start 放到影片結尾；後面已經有另一首就放到那一首開始的地方。
 * - 在同一個時間開始的音樂：換掉（使用者就是想換一首）。
 * - 自動接到片尾的音樂正在放：新的從這裡接手，原本那首由剪輯核心自動縮短。
 * - 自己排好的音樂正在放：不加。疊兩首會打架，要不要切掉原本那首由使用者決定。
 */
export function planMusic(view: ProjectView, picked: PickedMusic, options: MusicOptions): MusicPlan {
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID());
  const { info } = picked;
  if (info.kind === "image" || (info.kind === "video" && !info.audioCodec)) return { ok: false, error: `「${picked.name}」沒有聲音，請選音樂檔（MP3、M4A）。` };
  const { fps } = view;
  const frameOf = (seconds: number) => Math.round(seconds * fps);
  const end = frameOf(mainEnd(view));
  if (end < 1) return { ok: false, error: "先加影片或照片，再加音樂。" };
  const start = Math.max(0, frameOf(options.start));
  if (start >= end) return { ok: false, error: "播放頭已經在影片最後面了：把播放頭移到要開始放音樂的地方。" };
  // 專案裡已經有這首內建的配樂（剪掉了、或剛換掉）：用同一個素材，不要每換一次就多一筆。長度照那一筆，超過的話專案會打不開。
  const bundled = picked.uri ? bundledSoundId(picked.uri) : null;
  const known = view.assetById.get(options.assetId ?? "") ?? (bundled ? view.assets.find((asset) => asset.bundled === bundled && asset.role === BACKGROUND_MUSIC_ROLE) : undefined);
  const skipped = usableFrames(picked.from ?? 0, fps);
  const available = usableFrames(Math.min(info.duration, known?.duration ?? info.duration), fps) - skipped;
  if (available < 1) return { ok: false, error: `「${picked.name}」太短了（不到 1/${Math.round(fps)} 秒）。` };

  const nameOf = (clip: ClipView) => view.assetById.get(clip.assetId)?.name ?? "音樂";
  const songs = view.tracks.filter((track) => track.kind === "audio").flatMap((track) => track.clips
    // 自動接的音樂只看第一段：後面幾段是剪輯核心鋪出來的，會自己讓開。
    .filter((clip) => soundRole(view.assetById.get(clip.assetId)) === "music" && (clip.loop?.part ?? 1) === 1)
    .map((clip) => ({ clip, locked: track.locked, start: frameOf(clip.start), end: frameOf(clip.end) })));
  const replaced = songs.filter((song) => song.start === start);
  const stuck = replaced.find((song) => song.locked || !song.clip.analysis.canDelete);
  if (stuck) return { ok: false, error: `這裡已經有「${nameOf(stuck.clip)}」了，而且它在電腦上鎖定了：請在電腦上用 Editkin 解鎖。` };
  const playing = songs.find((song) => !song.clip.loop && song.start < start && start < song.end);
  if (playing) return { ok: false, error: `這個時間點「${nameOf(playing.clip)}」還在放：點時間軸上那一段把它剪短或刪掉，或把播放頭移到沒有音樂的地方。` };

  const lane = lanesForMusic(view)[0] ?? null;
  const limit = Math.min(end, ...songs.map((song) => song.start).filter((value) => value > start));
  const span = limit - start;
  const tooShort = options.loop && available < MIN_LOOP_SECONDS * fps;
  const loop = options.loop && !tooShort;
  const pieces = loop ? loopPieces(span, available, fps) : [{ at: 0, frames: Math.min(available, span) }];
  const last = pieces.at(-1)!;

  const assetId = known?.id ?? options.assetId ?? `asset-${newId()}`;
  const clipId = `clip-${newId()}`;
  const trackId = lane?.id ?? freeTrackId(view, "audio-music-a");
  const commands: EditCommand[] = replaced.map((song) => ({ type: "delete_clip", clipId: song.clip.id }));
  if (!lane) commands.push({ type: "add_track", track: { id: trackId, name: "配樂 A", kind: "audio", locked: false, muted: false, clips: [] } });
  // 標成背景音樂：輸出時（手機與電腦版 Editkin 都一樣）頭尾淡入淡出、有人講話時自動壓低。
  const asset = newMediaAsset({ id: assetId, name: picked.name, kind: info.kind as "video" | "audio", duration: info.duration, role: BACKGROUND_MUSIC_ROLE, uri: picked.uri, width: info.width, height: info.height });
  const clip = newTimelineClip({ id: clipId, assetId, trackId, timelineStart: start / fps, sourceStart: skipped / fps, duration: pieces[0]!.frames / fps, volume: options.volume });
  if (!known) commands.push({ type: "import_asset", asset: asset as unknown as AssetInput });
  commands.push({ type: "add_clip", clip: clip as ClipInput });
  // 這首歌的代號要另外取，不能和片段 id 一樣：一樣的字串會被當成「電腦版的東西指到這個片段」，之後就刪不掉。
  if (loop) commands.push({ type: "set_clip_own", clipId, patch: { loop: `song-${newId()}` } });
  const finish = start + last.at + last.frames;
  return {
    ok: true,
    command: { type: "batch", label: replaced.length ? "換背景音樂" : "加入背景音樂", commands },
    assetId,
    clipId,
    start: start / fps,
    end: finish / fps,
    plays: pieces.length,
    tooShort,
    trimmed: last.frames < available,
    silentTail: limit === end ? (end - finish) / fps : 0,
    replaced: replaced.length ? nameOf(replaced[0]!.clip) : null,
  };
}

const seconds = (value: number) => `${Number(value.toFixed(1))} 秒`;

/** 加好之後告訴使用者的話：放在哪、接了幾次、哪裡沒有音樂。 */
export function musicSummary(plan: MusicPlan & { ok: true }, volume: number): string {
  const parts = [`${plan.replaced === null ? "已加入背景音樂" : `已把「${plan.replaced}」換掉`}（${seconds(plan.start)}起、放到 ${seconds(plan.end)}，音量 ${Math.round(volume * 100)}%）。`];
  if (plan.tooShort) parts.push(`這個聲音不到 ${MIN_LOOP_SECONDS} 秒，不適合一直重複，只放一次。`);
  else if (plan.plays > 1) parts.push(`音樂比影片短，自動從頭接了 ${plan.plays - 1} 次。`);
  if (plan.silentTail > 0.05) parts.push(`最後 ${seconds(plan.silentTail)}沒有音樂。`);
  else if (plan.plays === 1 && plan.trimmed) parts.push("比影片長的部分切掉了。");
  return parts.join("");
}

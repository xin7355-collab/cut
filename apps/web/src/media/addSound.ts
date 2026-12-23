import { bundledSoundUri, newMediaAsset, newTimelineClip, SOUND_EFFECT_ROLE, usableFrames, type AssetView, type ProjectView, type TrackView } from "@cut/project-adapter";
import type { AssetInput, ClipInput, EditCommand } from "@cut/editor-core";
import { mainEnd, mainVideoTrack } from "./plan";
import { songById } from "./songs";
import { hitOf, soundEffect, type SoundEffect } from "./sounds";
import { joints } from "./transitions";

/** 加音效（規則，Node 可測）：算好每一個要從第幾格開始，才會剛好「打在點上」。 */

export const SOUND_VOLUMES = [
  { value: 0.3, label: "30%（輕輕的）" },
  { value: 0.6, label: "60%（建議）" },
  { value: 1, label: "100%（很明顯）" },
] as const;

const LANE = "audio-sfx";
/** 音效最多佔幾條軌：同一時間疊更多已經聽不出是什麼，時間軸也會被擠出畫面。 */
const MAX_LANES = 4;

export type SoundPlace = "playhead" | "transitions" | "titles";

/** 音效要對準的時間點（秒），照時間先後、同一格只算一次。 */
export function soundTimes(view: ProjectView, place: SoundPlace, playhead: number): number[] {
  const { fps } = view;
  const times = place === "playhead"
    ? [playhead]
    : place === "transitions"
      ? joints(mainVideoTrack(view)?.clips ?? [], fps).filter(({ left, right }) => left.transitionOut || right.transitionIn).map(({ right }) => right.start)
      // 整支都顯示的（浮水印）不是「出現」，不算。
      : view.graphics.filter((graphic) => graphic.supported && !graphic.whole).map((graphic) => graphic.start);
  return [...new Set(times.map((time) => Math.round(time * fps)))].sort((a, b) => a - b).map((frame) => frame / fps);
}

export interface SoundPlan {
  /** null：一個都沒有加（原因看下面的數字）。 */
  command: EditCommand | null;
  assetId: string;
  clipIds: string[];
  /** 這個時間點已經有同一個音效了。 */
  already: number;
  /** 同一時間的音效太多，放不下。 */
  crowded: number;
  /** 影片已經結束了。 */
  outside: number;
}

/** 專案裡已經有這個音效的檔案：重複用，不要每加一次就多一筆素材。 */
function existingAsset(view: ProjectView, id: string): AssetView | undefined {
  return view.assets.find((asset) => asset.bundled === id && asset.role === SOUND_EFFECT_ROLE);
}

/**
 * 在每一個時間點放一個音效。對準的是「打在點上」的那一刻（sounds.ts 的 hit）：咻的一聲最大聲時剛好換畫面。
 * 前面不夠放時從聲音中間開始，仍然對準；影片結尾切掉。fileSeconds 是檔案實際的長度。
 */
export function planSound(view: ProjectView, sound: SoundEffect, options: { times: readonly number[]; volume: number; fileSeconds: number; newId?: () => string }): SoundPlan {
  const newId = options.newId ?? (() => globalThis.crypto.randomUUID());
  const { fps } = view;
  const frameOf = (seconds: number) => Math.round(seconds * fps);
  const end = frameOf(mainEnd(view));
  const known = existingAsset(view, sound.id);
  const assetId = known?.id ?? `asset-${newId()}`;
  const plan: SoundPlan = { command: null, assetId, clipIds: [], already: 0, crowded: 0, outside: 0 };
  // 檔案後面的靜音不放進來，不然會佔住軌道、和下一個音效撞在一起。
  const length = Math.min(usableFrames(options.fileSeconds, fps), Math.ceil(sound.seconds * fps));

  interface Lane { id: string; isNew: boolean; taken: Array<{ start: number; end: number }> }
  const lanes: Lane[] = view.tracks.filter((track: TrackView) => track.kind === "audio" && track.id.startsWith(LANE) && !track.locked && !track.muted)
    .map((track) => ({ id: track.id, isNew: false, taken: track.clips.map((clip) => ({ start: frameOf(clip.start), end: frameOf(clip.end) })) }));
  const used = new Set(view.tracks.map((track) => track.id));
  /** 這個音效現在打在哪幾格上。 */
  const hits = known ? view.tracks.flatMap((track) => track.clips).filter((clip) => clip.assetId === known.id).map((clip) => frameOf(clip.start + hitOf(known, clip))) : [];

  const commands: EditCommand[] = [];
  const clips: EditCommand[] = [];
  for (const time of options.times) {
    const target = frameOf(time);
    if (hits.some((hit) => Math.abs(hit - target) <= 1)) {
      plan.already += 1;
      continue;
    }
    const ideal = frameOf(time - sound.hit);
    const skipped = Math.max(0, -ideal);
    const start = ideal + skipped;
    const frames = Math.min(length - skipped, end - start);
    if (target >= end || frames < 1) {
      plan.outside += 1;
      continue;
    }
    let lane = lanes.find((item) => item.taken.every((clip) => clip.end <= start || start + frames <= clip.start));
    if (!lane && lanes.length < MAX_LANES) {
      let number = 1;
      let id = LANE;
      while (used.has(id)) id = `${LANE}-${(number += 1)}`;
      used.add(id);
      lane = { id, isNew: true, taken: [] };
      lanes.push(lane);
      commands.push({ type: "add_track", track: { id, name: number > 1 ? `音效 ${number}` : "音效", kind: "audio", locked: false, muted: false, clips: [] } });
    }
    if (!lane) {
      plan.crowded += 1;
      continue;
    }
    lane.taken.push({ start, end: start + frames });
    hits.push(target);
    const clipId = `clip-${newId()}`;
    plan.clipIds.push(clipId);
    clips.push({
      type: "add_clip",
      clip: newTimelineClip({ id: clipId, assetId, trackId: lane.id, timelineStart: start / fps, sourceStart: skipped / fps, duration: frames / fps, volume: options.volume }) as ClipInput,
    });
  }
  if (!clips.length) return plan;
  if (!known) {
    const asset = newMediaAsset({ id: assetId, name: `音效：${sound.label}`, kind: "audio", duration: options.fileSeconds, role: SOUND_EFFECT_ROLE, uri: bundledSoundUri(sound.id) });
    commands.push({ type: "import_asset", asset: asset as unknown as AssetInput });
  }
  plan.command = { type: "batch", label: `音效：${sound.label}`, commands: [...commands, ...clips] };
  return plan;
}

/** 時間軸上用到的內建聲音（音效、配樂）：素材 id → 哪一個。打開專案時照這份從網站抓檔案（bundledSounds.ts）。 */
export function bundledAssets(view: ProjectView): Array<{ assetId: string; sound: string }> {
  const used = new Set(view.tracks.flatMap((track) => track.clips.map((clip) => clip.assetId)));
  return view.assets.flatMap(({ id, bundled }) => (used.has(id) && (soundEffect(bundled) ?? songById(bundled)) ? [{ assetId: id, sound: bundled! }] : []));
}

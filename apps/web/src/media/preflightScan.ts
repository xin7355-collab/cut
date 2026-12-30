import type { ClipView, JsonObject, ProjectView } from "@cut/project-adapter";
import { watchForBadTakes } from "./badTakesScan";
import type { OpenedAsset } from "./decode";
import { Denoiser } from "./denoise";
import { measureSound } from "./exportAudio";
import { audibleSegments, encodableAudio, NO_AUDIO_SUPPORT, openAssets } from "./exportFile";
import { secondsToWatch, type ScanProgressOptions } from "./footageScan";
import type { LinkedMedia } from "./library";
import { buildRenderPlan, type RenderPlan } from "./plan";
import type { Inspected } from "./preflight";
import { SOUND_STEP, type HeardSound } from "./soundCheck";

/** 輸出前檢查：把影片看一遍、聽一遍。只在這支手機上，不輸出、不上傳。 */

export interface Inspection extends Inspected {
  media: ReadonlyMap<string, LinkedMedia>;
  /** 聽的是什麼：沒變的話，再檢查一次不用重聽。 */
  soundKey: string;
  /** 輸出之後會少的聲音（沒連結、解不開）：先講，不要等輸出完才發現。 */
  notes: readonly string[];
}

/** 看影片比聽聲音久得多；都看過了就只剩比對代表畫面。 */
const WATCHING = { all: 0.85, again: 0.15 };
/** 一秒有幾次「像不像在講話」（denoise.ts：每 10 毫秒一次）。 */
const VOICE_PER_STEP = SOUND_STEP * 100;

const soundKeyOf = (plan: RenderPlan, media: ReadonlyMap<string, LinkedMedia>) => JSON.stringify([plan.duration, plan.audio.map((segment) => {
  const file = media.get(segment.assetId)?.file;
  return [segment, file ? [file.name, file.size, file.lastModified] : null];
})]);

/** clips：要看的主畫面片段。before：上一次的結果，沒變的不用再看、再聽一次。 */
export async function inspect(doc: JsonObject, view: ProjectView, clips: readonly ClipView[], media: ReadonlyMap<string, LinkedMedia>, { signal, onProgress }: ScanProgressOptions, before: Inspection | null): Promise<Inspection> {
  const plan = buildRenderPlan(doc, view, new Set(media.keys()));
  const soundKey = soundKeyOf(plan, media);
  const same = before?.soundKey === soundKey ? before : null;
  const listening = plan.audio.length > 0 && !same;
  const watching = !listening ? 1 : secondsToWatch(clips, media) > 0 ? WATCHING.all : WATCHING.again;

  const { footage, photos, portraits } = await watchForBadTakes(clips, media, { signal, onProgress: (fraction) => onProgress(fraction * watching) }, { before: before && { ...before.findings, media: before.media } });
  signal.throwIfAborted();
  const { heard, notes } = listening
    ? await listen(plan, media, { signal, onProgress: (fraction) => onProgress(watching + (1 - watching) * fraction) })
    : { heard: same?.heard ?? null, notes: same?.notes ?? [] };
  return { clips: clips.filter(({ id }) => footage.has(id) || photos.has(id)), findings: { footage, photos, portraits }, heard, media, soundKey, notes };
}

async function listen(plan: RenderPlan, media: ReadonlyMap<string, LinkedMedia>, { signal, onProgress }: ScanProgressOptions): Promise<Pick<Inspection, "heard" | "notes">> {
  const opened = new Map<string, OpenedAsset>();
  let detector: ReturnType<Denoiser["createProcessor"]> | null = null;
  try {
    await openAssets(new Set(plan.audio.map(({ assetId }) => assetId)), media, signal, opened, { video: false });
    const notes: string[] = [];
    const { segments, hasSound } = audibleSegments(plan, opened, notes);
    if (hasSound && !(segments.length && (await encodableAudio(["aac", "opus"])))) notes.push(`${NO_AUDIO_SUPPORT}，輸出的影片會沒有聲音。更新 iOS 後再輸出就會有。`);
    const heard = new Set(segments.map(({ clipId }) => clipId));
    // 檔案打得開、裡面沒有聲音軌的，是真的沒有聲音；沒連結、解不開的才是「沒聽到」。
    const unheard = plan.audio.filter(({ clipId, assetId }) => !heard.has(clipId) && opened.get(assetId)?.hasAudio !== false);
    const chances: number[] = [];
    // 聽得出像不像在講話的模組載不下來：照樣檢查音量，只是不判斷影片本身有沒有人在講話。
    const denoiser = segments.some(({ role }) => role === "voice") ? await Denoiser.create().catch(() => null) : null;
    detector = denoiser?.createProcessor((chance) => chances.push(chance)) ?? null;
    const levels = await measureSound({
      segments, assetOf: ({ assetId }) => opened.get(assetId)!, duration: plan.duration, signal, onProgress,
      ...(detector ? { onVoice: (channels) => void detector!.process(channels) } : {}),
    });
    const voice = detector && Float32Array.from(levels.front, (_, index) => {
      const part = chances.slice(index * VOICE_PER_STEP, (index + 1) * VOICE_PER_STEP);
      return part.reduce((sum, chance) => sum + chance, 0) / Math.max(1, part.length);
    });
    return { heard: { ...levels, voice, unheard: unheard.map(({ start, end }) => ({ start, end })) }, notes };
  } finally {
    detector?.close();
    for (const asset of opened.values()) asset.input.dispose();
  }
}

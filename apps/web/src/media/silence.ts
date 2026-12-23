import { asObjects, isObject, NARRATION_ROLE, type ClipView, type JsonObject, type ProjectView, type TransitionView } from "@cut/project-adapter";
import type { CreativePatch, EditCommand, KeepRange } from "@cut/editor-core";
import { cutBatch, stepsAside, type Cut } from "./cutShift";
import { isSilentTiming, mainVideoTrack, trackSounds } from "./plan";

/**
 * 自動剪掉沒講話的空白：規則部分（Node 可測）。量聲音的部分在 silenceLevels.ts（要瀏覽器的解碼器）。
 *
 * 演算法參考 auto-editor（Unlicense，只借做法、程式自己寫，見 docs/DECISIONS.md）：
 * 1. 每一格（1/fps 秒）取聲音的最大振幅，低於門檻算安靜。
 * 2. 太短的聲音（碰到手機、咔嗒聲）不算講話。
 * 3. 講話的前後各多留一點：剪得太貼，字的開頭、尾音會被吃掉。
 * 4. 扣掉保留的部分後，夠長的安靜才剪：剪得太碎畫面會一直跳，片段也會多到很難再改。
 * 剪的動作是 Editkin 的 smart_cut_clip（一個片段一個指令，包成一次可以復原的批次）。
 * 有轉場的片段：先拿掉轉場、剪、再把入場轉場放回第一小段、離場轉場放回最後一小段
 * （smart_cut_clip 會把轉場複製到每一小段，變成每一刀都有轉場，所以剪輯核心不讓有轉場的片段直接剪）。
 * 疊在上面的東西（旁白、音效、子母畫面、字卡）：同一批裡先讓開、剪完再照內容放回來（cutShift.ts）。
 */

export interface SilenceSettings {
  /** 振幅門檻（滿刻度 = 1）：一格裡最大的振幅比這小就算安靜。 */
  threshold: number;
  /** 講話前後各留幾秒。 */
  margin: number;
}

export const SILENCE_THRESHOLDS = [
  { value: 0.02, label: "很安靜才算（講話小聲）" },
  { value: 0.04, label: "一般（建議）" },
  { value: 0.08, label: "有點吵也算（背景比較吵）" },
] as const;

export const SILENCE_MARGINS = [
  { value: 0.1, label: "0.1 秒（節奏快）" },
  { value: 0.2, label: "0.2 秒（建議）" },
  { value: 0.4, label: "0.4 秒（比較自然）" },
] as const;

/** auto-editor 的預設值：門檻 0.04、前後各留 0.2 秒。 */
export const DEFAULT_SILENCE_SETTINGS: SilenceSettings = { threshold: 0.04, margin: 0.2 };

/** 比這短的聲音不算講話。 */
export const MIN_SOUND_SECONDS = 0.1;
/** 扣掉前後保留後，比這短的安靜不剪。 */
export const MIN_CUT_SECONDS = 0.3;

const EPSILON = 1e-6;

export interface TimeRange {
  start: number;
  end: number;
}

/**
 * 把一段混好的聲音（從第 windowStart 個取樣開始）每一格的最大振幅記進 peaks（時間軸的第幾格）。
 * 每格的範圍用取樣編號換算，不是固定幾個取樣：29.97 fps 這種除不盡的影格率才不會越後面誤差越大。
 */
export function accumulatePeaks(peaks: Float32Array, channels: readonly Float32Array[], windowStart: number, fps: number, sampleRate: number): void {
  const length = channels[0]?.length ?? 0;
  let index = 0;
  while (index < length) {
    const frame = Math.floor(((windowStart + index) * fps) / sampleRate);
    if (frame >= peaks.length) break;
    const nextFrameStart = Math.ceil(((frame + 1) * sampleRate) / fps);
    // 至少前進一個取樣：浮點誤差讓 nextFrameStart 算成和現在同一格時，不會卡在原地無限迴圈。
    const end = Math.min(length, Math.max(index + 1, nextFrameStart - windowStart));
    let peak = peaks[frame]!;
    for (const channel of channels) {
      for (let sample = index; sample < end; sample += 1) {
        const value = Math.abs(channel[sample]!);
        if (value > peak) peak = value;
      }
    }
    peaks[frame] = peak;
    index = end;
  }
}

/** 連續一樣的值：回傳 [開始, 結束) 的格數範圍。 */
function runsOf(flags: Uint8Array, value: 0 | 1): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  let from = -1;
  for (let index = 0; index <= flags.length; index += 1) {
    const matches = index < flags.length && flags[index] === value;
    if (matches && from < 0) from = index;
    if (!matches && from >= 0) {
      runs.push([from, index]);
      from = -1;
    }
  }
  return runs;
}

/**
 * 一個片段每格的最大振幅（片段裡的第 0 格起）→ 要保留的範圍（片段裡的秒數，給 smart_cut_clip）。
 * 回傳 null：整段都安靜。這種多半是沒講話的空景，整段刪掉太武斷，交給使用者自己決定。
 * spared：一定要留的範圍（片段裡的秒數）。
 */
export function keepRangesOf(peaks: ArrayLike<number>, fps: number, settings: SilenceSettings, duration = peaks.length / fps, spared: readonly TimeRange[] = []): KeepRange[] | null {
  const count = peaks.length;
  const sound = new Uint8Array(count);
  for (let index = 0; index < count; index += 1) sound[index] = peaks[index]! >= settings.threshold ? 1 : 0;

  const minSound = Math.max(1, Math.round(MIN_SOUND_SECONDS * fps));
  for (const [from, to] of runsOf(sound, 1)) if (to - from < minSound) sound.fill(0, from, to);

  const margin = Math.max(0, Math.round(settings.margin * fps));
  const keep = new Uint8Array(count);
  for (const [from, to] of runsOf(sound, 1)) keep.fill(1, Math.max(0, from - margin), Math.min(count, to + margin));
  if (!keep.includes(1)) return null;
  for (const range of spared) keep.fill(1, Math.max(0, Math.floor(range.start * fps + EPSILON)), Math.max(0, Math.ceil(range.end * fps - EPSILON)));

  const minCut = Math.max(1, Math.round(MIN_CUT_SECONDS * fps));
  for (const [from, to] of runsOf(keep, 0)) if (to - from < minCut) keep.fill(1, from, to);

  // 留到最後一格的那段直接到片段結尾：長度不是整數格（電腦專案）時，不會為了不到一格的尾巴多剪一刀。
  return runsOf(keep, 1).map(([from, to]) => ({ start: from / fps, end: to >= count ? duration : Math.min(duration, to / fps) }));
}

export type SkipReason = "no-audio" | "muted" | "timed" | "blocked" | "transitions" | "overlap" | "missing" | "undecodable" | "silent";

/** 沒剪的片段要讓使用者知道為什麼，不是默默略過。 */
export const SKIP_TEXT: Record<SkipReason, string> = {
  "no-audio": "沒有聲音（照片，或影片本身沒錄到聲音）",
  muted: "設成靜音、音量 0，或在電腦上設成不顯示",
  timed: "倒轉、定格或變速後靜音（沒有聲音可以判斷）",
  blocked: "在電腦上加了動畫等效果或軌道鎖定，手機不能剪",
  transitions: "轉場資料不完整，剪了沒辦法把轉場放回去（請在電腦上檢查轉場）",
  overlap: "同一段時間有鎖定的軌道，或電腦版做了動畫的片段（剪了會對不上）",
  missing: "影片還沒連結",
  undecodable: "這個瀏覽器解不開它的聲音",
  silent: "整段都很安靜（可能是沒講話的畫面），保留沒動",
};

export interface SilenceTarget {
  clip: ClipView;
  /** 不用量聲音就知道不能剪的原因。 */
  skip: SkipReason | null;
}

export interface CutTarget {
  clip: ClipView;
  /** 手機剪不了的原因。 */
  skip: "blocked" | "transitions" | "overlap" | null;
}

/** 主畫面軌上的片段，依時間排序，並標出手機剪不了的。不管有沒有聲音：照字幕剪、卡點，照片和靜音的片段一樣可以剪。 */
export function cutTargets(view: ProjectView): CutTarget[] {
  const track = mainVideoTrack(view);
  if (!track) return [];
  // 和剪的片段同一段時間、又不能先讓開的東西：剪完會對不上，整段不剪。
  const fixed = view.tracks.filter((item) => item !== track).flatMap((item) => item.clips).filter((clip) => !stepsAside(clip));
  return track.clips
    .filter((clip) => clip.duration > EPSILON)
    .sort((a, b) => a.start - b.start)
    .map((clip): CutTarget => {
      const skip = !clip.analysis.canRetime ? "blocked"
        : ![clip.transitionIn, clip.transitionOut].every(restorable) ? "transitions"
          : fixed.some((other) => other.start < clip.end - EPSILON && clip.start < other.end - EPSILON) ? "overlap" : null;
      return { clip, skip };
    });
}

/** 自動剪空白的片段：要有聲音可以判斷。 */
export function silenceTargets(view: ProjectView): SilenceTarget[] {
  const muted = mainVideoTrack(view)?.muted;
  return cutTargets(view).map(({ clip, skip }): SilenceTarget => {
    const asset = view.assetById.get(clip.assetId);
    if (!asset || asset.kind !== "video" || asset.isComposition) return { clip, skip: "no-audio" };
    if (muted || clip.hidden || clip.volume <= 0) return { clip, skip: "muted" };
    return { clip, skip: isSilentTiming(clip.timing) ? "timed" : skip };
  });
}

export interface SilenceLevels {
  fps: number;
  /** 時間軸每一格的最大振幅：只有主畫面軌、不管片段音量（門檻是對原始錄音說的）。 */
  peaks: Float32Array;
  /** 量不到聲音的片段與原因。 */
  unmeasured: ReadonlyMap<string, SkipReason>;
}

export interface ClipCut {
  clipId: string;
  keepRanges: KeepRange[];
  /** 剪掉幾秒。 */
  removed: number;
  /** 時間軸上會被剪掉的範圍（剪之前的時間）：畫在時間軸上讓使用者先看。 */
  removedRanges: TimeRange[];
}

export interface SilencePlan {
  cuts: ClipCut[];
  /** 剪掉的總秒數。 */
  removed: number;
  /** 剪掉幾段空白（時間軸上的紅色區塊數）。 */
  gaps: number;
  skipped: Array<{ reason: SkipReason; count: number }>;
  command: EditCommand | null;
}

/** 剪完放得回去的轉場：有樣式、長度是正數（不合法的轉場放回去會被拒絕，整批都剪不了）。 */
function restorable(transition: TransitionView | null): boolean {
  return transition === null || (transition.presetId.trim().length > 0 && Number.isFinite(transition.duration) && transition.duration > 0);
}

export function defaultId(): string {
  return globalThis.crypto.randomUUID();
}

/**
 * 剪一個片段的指令。有轉場時新小段的 id 先決定好，才能在同一批裡把離場轉場放回最後一小段。
 * AI 導演（director.ts）也用這一個，兩邊剪法才會一致。
 */
export function cutCommands(clip: ClipView, keepRanges: KeepRange[], newId: () => string): EditCommand[] {
  const { transitionIn, transitionOut } = clip;
  if (!transitionIn && !transitionOut) return [{ type: "smart_cut_clip", clipId: clip.id, keepRanges }];
  const segmentIds = keepRanges.map((_, index) => (index === 0 ? clip.id : `clip-${newId()}`));
  const removal: CreativePatch = {};
  if (transitionIn) removal.transitionIn = null;
  if (transitionOut) removal.transitionOut = null;
  const commands: EditCommand[] = [
    { type: "set_clip_creative", clipId: clip.id, patch: removal },
    { type: "smart_cut_clip", clipId: clip.id, keepRanges, segmentIds },
  ];
  // 第一小段從原片段的開頭開始、最後一小段後面的東西會往前補上，所以兩頭還是和原本的鄰居緊接著。
  if (transitionIn) commands.push({ type: "set_clip_creative", clipId: clip.id, patch: { transitionIn: { ...transitionIn } } });
  if (transitionOut) commands.push({ type: "set_clip_creative", clipId: segmentIds.at(-1)!, patch: { transitionOut: { ...transitionOut } } });
  return commands;
}

/** 時間軸上會被剪掉的範圍（剪之前的時間）。 */
export function cutsOf(clip: ClipView, keepRanges: readonly KeepRange[]): TimeRange[] {
  const removed: TimeRange[] = [];
  let cursor = 0;
  for (const range of [...keepRanges, { start: clip.duration, end: clip.duration }]) {
    if (range.start - cursor > EPSILON) removed.push({ start: clip.start + cursor, end: clip.start + range.start });
    cursor = Math.max(cursor, range.end);
  }
  return removed;
}

/** 片段只留這幾段；一段都不留就整個刪掉，它的字幕一起刪——留在原地的話，會壓到後面補上來的那一段。 */
export function cutDownTo(view: ProjectView, clip: ClipView, keepRanges: KeepRange[], newId: () => string): Cut {
  if (keepRanges.length) return { clip, removed: cutsOf(clip, keepRanges), commands: cutCommands(clip, keepRanges, newId) };
  const captions = view.captions.filter((caption) => Math.min(caption.end, clip.end) - Math.max(caption.start, clip.start) > (caption.end - caption.start) / 2);
  return {
    clip,
    removed: [{ start: clip.start, end: clip.end }],
    commands: [...captions.map((caption): EditCommand => ({ type: "delete_caption", captionId: caption.id })), { type: "ripple_delete_clip", clipId: clip.id }],
  };
}

/**
 * 依設定算出每個片段要剪哪裡。量聲音很慢、這裡很快：使用者改設定時不用重新量，畫面立刻更新。
 * newId：有轉場的片段剪開後新小段的 id（測試時給固定的）。
 */
export function planSilenceCuts(view: ProjectView, targets: readonly SilenceTarget[], levels: SilenceLevels, settings: SilenceSettings, newId: () => string = defaultId): SilencePlan {
  const { fps, peaks } = levels;
  const cuts: ClipCut[] = [];
  const batch: Cut[] = [];
  // 有旁白的地方要留著：影片本身沒聲音，但旁白正在講，剪掉就沒有畫面可以配。
  const narration = trackSounds(view).filter((segment) => view.assetById.get(segment.assetId)?.role === NARRATION_ROLE);
  const skipped = new Map<SkipReason, number>();
  const skip = (reason: SkipReason) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
  for (const { clip, skip: reason } of targets) {
    const unmeasured = reason ?? levels.unmeasured.get(clip.id);
    if (unmeasured) {
      skip(unmeasured);
      continue;
    }
    const first = Math.round(clip.start * fps);
    const frames = Math.max(1, Math.round(clip.duration * fps));
    const spared = narration.map((segment) => ({ start: segment.start - clip.start, end: segment.end - clip.start }));
    const keepRanges = keepRangesOf(peaks.subarray(first, first + frames), fps, settings, clip.duration, spared);
    if (!keepRanges) {
      skip("silent");
      continue;
    }
    const removedRanges = cutsOf(clip, keepRanges);
    if (!removedRanges.length) continue;
    const removed = removedRanges.reduce((sum, range) => sum + range.end - range.start, 0);
    cuts.push({ clipId: clip.id, keepRanges, removed, removedRanges });
    batch.push({ clip, removed: removedRanges, commands: cutCommands(clip, keepRanges, newId) });
  }
  const commands = cutBatch(view, batch);
  const order: SkipReason[] = ["silent", "overlap", "transitions", "blocked", "muted", "timed", "no-audio", "missing", "undecodable"];
  return {
    cuts,
    removed: cuts.reduce((sum, cut) => sum + cut.removed, 0),
    gaps: cuts.reduce((sum, cut) => sum + cut.removedRanges.length, 0),
    skipped: order.filter((reason) => skipped.has(reason)).map((reason) => ({ reason, count: skipped.get(reason)! })),
    command: commands.length ? { type: "batch", label: "自動剪掉空白", commands } : null,
  };
}

/** 電腦版的導演台註記不會跟著移（手機沒有可以改它的指令）：要先講，讓使用者剪完到電腦上檢查。 */
export function hasDirectorMarkers(doc: JsonObject): boolean {
  return isObject(doc.director) && asObjects(doc.director.markers).length > 0;
}

const SETTINGS_KEY = "cut.silenceSettings";

/** 上次選的設定：同一個人的錄音環境差不多，不用每次重選。值不在選單裡（被改過、舊版）就用預設。 */
export function loadSilenceSettings(storage: Pick<Storage, "getItem"> | null = globalThis.localStorage ?? null): SilenceSettings {
  try {
    const saved = JSON.parse(storage?.getItem(SETTINGS_KEY) ?? "null") as Partial<SilenceSettings> | null;
    const threshold = SILENCE_THRESHOLDS.find((option) => option.value === saved?.threshold)?.value ?? DEFAULT_SILENCE_SETTINGS.threshold;
    const margin = SILENCE_MARGINS.find((option) => option.value === saved?.margin)?.value ?? DEFAULT_SILENCE_SETTINGS.margin;
    return { threshold, margin };
  } catch {
    return DEFAULT_SILENCE_SETTINGS;
  }
}

export function saveSilenceSettings(settings: SilenceSettings, storage: Pick<Storage, "setItem"> | null = globalThis.localStorage ?? null): void {
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    /* 私密瀏覽或空間滿：只是下次要重選，不影響剪輯。 */
  }
}

import { MIN_LOOP_SECONDS } from "@cut/editor-core";
import { formatClock, NARRATION_ROLE, type ClipView, type JsonObject, type ProjectView } from "@cut/project-adapter";
import { songOf } from "./addMusic";
import { gapsOf, tailOf } from "./blankSpots";
import { tryOut } from "./draft";
import type { SoundMode } from "./exportAudio";
import { loudnessOf, programLoudness } from "./mastering";
import { soundRole, soundSegments } from "./plan";
import type { Problem } from "./preflight";
import type { TimeRange } from "./silence";
import { coverage } from "./stillShots";

/** 輸出前檢查：沒聲音、太小聲、音樂蓋過講話。量聲音在 preflightScan.ts；這裡只看數字，Node 可測。 */

/** 每一格多久（mastering.ts 的 LoudnessMeter：100 毫秒）。 */
export const SOUND_STEP = 0.1;

/** 整支聽過一遍的結果，每 100 毫秒一個數字。 */
export interface HeardSound {
  /** 影片本身的聲音、旁白、音效合在一起（K 加權能量）。 */
  front: ArrayLike<number>;
  /** 背景音樂：和輸出一樣，已經照講話自動壓低過。 */
  music: ArrayLike<number>;
  /** 有多像有人在講話（0～1）；判斷的模組載入失敗是 null。 */
  voice: ArrayLike<number> | null;
  /** 有聲音、但沒聽到的地方（檔案沒連結、這支手機解不開）：不能說那裡沒有聲音。 */
  unheard: readonly TimeRange[];
}

/** 比這還小聲就是沒聲音（LUFS）：響度標準（BS.1770）也是用這個門檻。放得很低：很安靜的環境聲不能說成沒有聲音。 */
const SILENT = -70;
/** 沒聲音至少這麼久才列（秒）。 */
const LONG_SILENCE = 3;
/** 選「原音」時，整支比這小聲就太小聲了：比拉平的目標（−18）還小 12 以上。 */
const QUIET = -30;
/** 錄到的聲音比這小：拉平時要放大 22 dB 以上，雜音也會跟著變大。 */
const FAINT = -40;
/** 講話至少比音樂大這麼多才聽得清楚（LU）；調小音樂時留到 CLEAR。一項聽力測試建議講評比配樂大 10 以上，一般人喜歡再多約 4。 */
const CLOSE = 7;
const CLEAR = 12;
/** 講話比這還小聲的那一刻（換氣、停頓）不拿來比。 */
const TALKING = -45;
/** 聽起來像不像講話：這個模組分不清雨聲、拍手和講話，所以只有「有字幕、又多半像講話」才算，而且不自動幫忙改。 */
const LIKELY = 0.5;
const MOSTLY = 0.4;

const goAddSound = { how: "go", tool: "sound", label: "去加聲音" } as const;

export function soundProblems(view: ProjectView, doc: JsonObject, heard: HeardSound | null, mode: SoundMode): Problem[] {
  if (!soundSegments(view).length) return [noSound];
  if (!heard) return [];
  const total = Float64Array.from(heard.front, (energy, index) => energy + (heard.music[index] ?? 0));
  return [...silenceProblems(view, doc, total, heard.unheard), ...levelProblems(view, total, heard, mode), ...drownedProblems(view, heard)];
}

const noSound: Problem = {
  id: "no-sound", title: "整支都沒有聲音", why: "看的人常常以為壞掉了：加背景音樂，或錄旁白。", at: null, fix: goAddSound, sure: false,
};

/** 連續好幾秒完全沒聲音的地方。沒有畫面的地方不重複列；沒聽到的地方不能算。 */
function silencesOf(view: ProjectView, total: ArrayLike<number>, unheard: readonly TimeRange[]): TimeRange[] {
  const tail = tailOf(view);
  const skipped = [...unheard, ...gapsOf(view), ...(tail ? [tail] : [])];
  const runs: TimeRange[] = [];
  for (let index = 0; index < total.length; index += 1) {
    const [start, end] = [index * SOUND_STEP, (index + 1) * SOUND_STEP];
    if (loudnessOf(total[index]!) > SILENT || skipped.some((range) => range.start < end - 1e-6 && start < range.end - 1e-6)) continue;
    const last = runs.at(-1);
    if (last && start - last.end < 1e-6) last.end = end;
    else runs.push({ start, end });
  }
  return runs.filter(({ start, end }) => end - start >= LONG_SILENCE - 1e-6);
}

const musicClips = (view: ProjectView) => view.tracks.filter((track) => track.kind === "audio" && !track.muted).flatMap((track) => track.clips)
  .filter((clip) => soundRole(view.assetById.get(clip.assetId)) === "music").sort((a, b) => a.start - b.start);

function silenceProblems(view: ProjectView, doc: JsonObject, total: ArrayLike<number>, unheard: readonly TimeRange[]): Problem[] {
  let silences = silencesOf(view, total, unheard);
  const problems: Problem[] = [];
  // 音樂比影片短、播完就停了：接到片尾，後面就有聲音了。
  for (const clip of musicClips(view)) {
    const after = silences.find(({ start }) => start >= clip.end - 1);
    if (!after || clip.loop || clip.duration < MIN_LOOP_SECONDS) continue;
    const loop = { type: "set_clip_own", clipId: clip.id, patch: { loop: `song-${globalThis.crypto.randomUUID()}` } } as const;
    const { draft, blocked } = tryOut(doc, (copy) => copy.apply(loop));
    const filled = blocked ? [] : silences.filter((silence) => coverage(musicClips(draft.view), silence) > 0.8);
    if (!filled.length) continue;
    silences = silences.filter((silence) => !filled.includes(silence));
    const seconds = filled.reduce((sum, { start, end }) => sum + end - start, 0);
    problems.push({
      id: `music-ends-${clip.id}`, title: `音樂播完之後，有 ${seconds.toFixed(1)} 秒沒有聲音`, why: `音樂在 ${formatClock(clip.end)} 就停了：從頭再放，一路接到片尾。`,
      at: filled[0]!.start, fix: { how: "edit", label: "音樂接到片尾", run: (copy) => copy.apply(loop) }, sure: true,
    });
  }
  if (!silences.length) return problems;
  const seconds = silences.reduce((sum, { start, end }) => sum + end - start, 0);
  if (seconds > total.length * SOUND_STEP * 0.95) return [...problems, noSound];
  problems.push({
    id: "silence",
    title: silences.length > 1 ? `有 ${silences.length} 個地方完全沒有聲音，一共 ${seconds.toFixed(1)} 秒` : `${formatClock(silences[0]!.start)} 起有 ${seconds.toFixed(1)} 秒完全沒有聲音`,
    why: "忽然沒聲音，看的人會以為壞掉了：加背景音樂、音效，或錄旁白。", at: silences[0]!.start, fix: goAddSound, sure: false,
  });
  return problems;
}

function levelProblems(view: ProjectView, total: ArrayLike<number>, { front, unheard }: HeardSound, mode: SoundMode): Problem[] {
  if (unheard.length) return [];
  const overall = programLoudness(total);
  if (mode === "original") {
    return overall < QUIET && Number.isFinite(overall) ? [{
      id: "quiet", title: "整支很小聲", why: "「聲音」選了「原音」，放到網路上會比別人的影片小聲很多：改成拉平音量。", at: null,
      fix: { how: "sound", label: "改成拉平音量", mode: "level" }, sure: true,
    }] : [];
  }
  const recorded = programLoudness(front);
  return mode === "level" && recorded < FAINT && Number.isFinite(recorded) && soundSegments(view).some(({ role }) => role === "voice") ? [{
    id: "faint", title: "錄到的聲音很小", why: "輸出時會自動拉大，沙沙的雜音也會跟著變大。以講話為主的影片，可以加上人聲降噪。", at: null,
    fix: { how: "sound", label: "加上人聲降噪", mode: "level-denoise" }, sure: false,
  }] : [];
}

/** 這一段時間有幾成聽起來像有人在講話。判斷不了的時候看大小聲：寧可當成有人在講。 */
export function speakingShare({ front, voice }: Pick<HeardSound, "front" | "voice">, { start, end }: TimeRange): number {
  let [count, talking] = [0, 0];
  for (let index = Math.round(start / SOUND_STEP); index < Math.min(front.length, Math.round(end / SOUND_STEP)); index += 1) {
    count += 1;
    if (loudnessOf(front[index]!) > TALKING && (voice?.[index] ?? 1) >= LIKELY) talking += 1;
  }
  return count ? talking / count : 0;
}

/** 有人在講話的時候，音樂幾乎一樣大聲。旁白一定是講話；影片本身的聲音要有字幕、聽起來又像講話才算。 */
function drownedProblems(view: ProjectView, heard: HeardSound): Problem[] {
  const { front, music } = heard;
  const narration = view.tracks.filter((track) => track.kind === "audio" && !track.muted).flatMap((track) => track.clips)
    .filter((clip) => view.assetById.get(clip.assetId)?.role === NARRATION_ROLE && clip.volume > 0 && !clip.hidden);
  const captions = view.captions.filter(({ text }) => text.trim());
  const songs = musicClips(view).filter((clip) => !clip.hidden && clip.volume > 0 && (clip.loop?.part ?? 1) === 1).map((clip) => ({ clip, pieces: songOf(view, clip) }));
  return songs.flatMap(({ clip, pieces }): Problem[] => {
    const compare = (spoken: readonly TimeRange[], certain: boolean) => {
      let [voice, bed, count, first] = [0, 0, 0, -1];
      const within = (ranges: readonly TimeRange[], time: number) => ranges.some(({ start, end }) => time >= start && time < end);
      for (let index = 0; index < front.length; index += 1) {
        const time = (index + 0.5) * SOUND_STEP;
        if (loudnessOf(front[index]!) <= TALKING || !within(spoken, time) || !within(pieces, time)) continue;
        if (!certain && (heard.voice?.[index] ?? 0) < LIKELY) continue;
        voice += front[index]!;
        bed += music[index] ?? 0;
        count += 1;
        if (first < 0) first = index * SOUND_STEP;
      }
      return { difference: loudnessOf(voice) - loudnessOf(bed), seconds: count * SOUND_STEP, first };
    };
    const own = compare(narration, true);
    const likely = captions.some((caption) => speakingShare(heard, caption) >= MOSTLY) ? compare(captions.filter((caption) => speakingShare(heard, caption) >= MOSTLY), false) : null;
    const sure = own.seconds >= 1 && own.difference < CLOSE;
    const { difference, seconds, first } = sure || !likely ? own : likely;
    const volume = Math.max(0.01, Math.round(clip.volume * 10 ** ((difference - CLEAR) / 20) * 100) / 100);
    if (seconds < 1 || !(difference < CLOSE) || volume >= clip.volume) return [];
    const name = songs.length > 1 ? `「${view.assetById.get(clip.assetId)?.name ?? "音樂"}」` : "音樂";
    return [{
      id: `drowned-${clip.id}`, title: `${name}蓋過講話`, why: `${difference < 0 ? "音樂比講話還大聲" : "音樂和講話差不多大聲"}，聽不清楚在說什麼：音量從 ${percent(clip)} 調到 ${Math.round(volume * 100)}%。`,
      at: first, fix: { how: "edit", label: "音樂調小", run: (draft) => draft.apply({ type: "set_clip_volume", clipId: clip.id, volume }) }, sure,
    }];
  });
}

const percent = ({ volume }: ClipView) => `${Math.round(volume * 100)}%`;

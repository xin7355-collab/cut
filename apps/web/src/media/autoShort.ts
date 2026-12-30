import type { EditCommand } from "@cut/editor-core";
import { buildView, type ClipView, type JsonObject, type ProjectView } from "@cut/project-adapter";
import { planMusic, type MusicOptions, type PickedMusic } from "./addMusic";
import { badParts } from "./badTakes";
import type { Watched } from "./badTakesScan";
import { musicOf, songsIn, timelineBeats, type Song } from "./beatCuts";
import { CLEAR_BEAT, type SongBeats } from "./beats";
import type { Measure } from "./captions";
import { cutBatch, type Cut } from "./cutShift";
import { localVerdicts, transcriptOf, type Line } from "./director";
import { Draft } from "./draft";
import { PLAIN_PACE, type EditStyle } from "./editStyles";
import type { Sighting } from "./follow";
import { changeFormat, clipsToFollow, type CanvasFormat, type Placing } from "./formats";
import { keySentences, sentenceShots, sentencesOf } from "./keyLines";
import { markedCaptions, pickCommand } from "./keyWordEdit";
import type { LinkedMedia } from "./library";
import { styleCommands, type StyleParts } from "./myStyle";
import type { Size } from "./placement";
import { mainEnd, mainVideoTrack, soundRole, trackSounds } from "./plan";
import { punchCommands } from "./punch";
import { lostCommands } from "./removeParts";
import { chooseShots, paceOf, partsOf, phrasesIn, STEP, timeShots, worthOf, type Shot, type Worth } from "./shots";
import { cutDownTo, cutTargets, type SilenceLevels, type TimeRange } from "./silence";
import { planSkim, type SkimPlan } from "./skim";
import { DEFAULT_ZOOM, planSlowZoom } from "./slowZoom";
import { songToAdd, type BundledSong } from "./songs";
import { orderByTime } from "./takenAt";
import { headline, type TitleLook } from "./titleStyles";
import { formatLength } from "../lib/format";

/**
 * 一鍵短影音：把拍好的一堆影片剪成想要的長度。
 * 順序：配樂 → 照時間排 → 挑畫面（或挑句子）→ 剪 → 換比例 → 套風格 → 標題。
 * 要瀏覽器才做得到的事（看影片、聽聲音、找人）由呼叫的一方給，流程本身 Node 可測。
 * 結果是一份照樣可以改的專案，不是一支 MP4：使用者看過之後，哪裡不滿意就改哪裡。
 */

/** 做不出來的原因：訊息直接給使用者看，要說能做什麼。 */
export class ShortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShortError";
  }
}

/** auto：字幕夠多就照講的話，不然照畫面。ai：請雲端 AI 看字幕挑句子。 */
export type PickBy = "auto" | "scene" | "talk" | "ai";

export interface ShortStyle extends Pick<EditStyle, "shot" | "hook" | "punch" | "keyWords" | "ambience" | "song"> {
  label: string;
  parts: (size: Size) => StyleParts;
  title: TitleLook;
}

export interface ShortOptions {
  /** 剪成幾秒。 */
  seconds: number;
  by: PickBy;
  /** null 是不套風格：只剪短，樣子不動。 */
  style: ShortStyle | null;
  /** null 是維持現在的比例。 */
  format: CanvasFormat | null;
  placing: Placing;
  /** 從影片開頭放的音樂：內建的哪一首（用到才下載），或使用者自己的歌（assetId 是專案裡的代號）；null 是不要音樂，keep 是原本的音樂都不動。 */
  music: BundledSong | { assetId: string; picked: PickedMusic } | "keep" | null;
  /** 先照拍攝時間排。 */
  byTime: boolean;
  /** 開頭的標題；空的就不加。 */
  title: string;
  /** 之前剪好的幾版：這次盡量挑不一樣的。 */
  takes: readonly JsonObject[];
}

export interface ShortTools {
  media: ReadonlyMap<string, LinkedMedia>;
  measure: Measure;
  newId: () => string;
  /** 使用者按了取消。 */
  signal: AbortSignal;
  /** 一格一格看過這些片段。給 skim 就是不必看完：影片很長時照它的順序看，看夠了就停。 */
  watch: (clips: readonly ClipView[], skim?: SkimPlan) => Promise<Watched>;
  /** 時間軸每一格多大聲；這支手機量不到、影片沒有聲音是 null。 */
  listen: (view: ProjectView) => Promise<SilenceLevels | null>;
  beats: (song: Song) => Promise<SongBeats | null>;
  /** 拿內建的配樂（songs.ts），第一次要下載。 */
  song: (id: string) => Promise<LinkedMedia>;
  people: (clips: readonly ClipView[], fps: number) => Promise<ReadonlyMap<string, readonly Sighting[]>>;
  /** 主畫面每個素材的拍攝時間。 */
  takenAt: (clips: readonly ClipView[]) => Promise<ReadonlyMap<string, number | null>>;
  /** 雲端 AI 看完字幕，要剪掉哪幾句；沒看完的段落說清楚。 */
  ask: (lines: readonly Line[], seconds: number) => Promise<{ removed: ReadonlySet<string>; notes: readonly string[] }>;
}

export interface ShortResult {
  doc: JsonObject;
  by: "scene" | "talk";
  /** 剪完幾秒。 */
  seconds: number;
  /** 剪完有幾段。 */
  clips: number;
  /** 避開了幾個拍壞的地方。 */
  avoided: number;
  /** 換畫面的地方幾個、幾個在拍子上；沒有音樂可以對是 null。 */
  beat: { joints: number; aligned: number } | null;
  /** 要讓使用者知道的事。 */
  notes: string[];
}

/** 剪成什麼樣子，一句話。 */
export function describeShort({ seconds, clips, by, avoided, beat }: ShortResult): string {
  return [
    `${formatLength(seconds)}、${clips} 段，${by === "talk" ? "照講的話挑" : "照畫面挑"}`,
    avoided ? `避開 ${avoided} 個拍壞的地方` : "",
    beat ? `${beat.joints} 次換畫面，${beat.aligned} 次在音樂的拍子上` : "",
  ].filter(Boolean).join("；");
}

const EPSILON = 1e-6;
/** 至少這麼多句、而且佔影片這麼多時間，才算「在講話的影片」。 */
const TALK_LINES = 5;
const TALK_SHARE = 0.35;
/** 音樂放多大聲：有人講話時墊在底下；只有畫面時音樂是主角。 */
export const MUSIC_VOLUME = { talk: 0.3, scene: 0.6 } as const;

const clipsOf = (view: ProjectView) => [...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start);
const lengthOf = (shots: readonly Shot[]) => shots.reduce((sum, { from, to }) => sum + to - from, 0);

/** 這支影片主要是不是有人在講話（照字幕看）。 */
export function talksALot(view: ProjectView, lines: readonly Line[] = transcriptOf(view)): boolean {
  return lines.length >= TALK_LINES && lines.reduce((sum, { start, end }) => sum + end - start, 0) >= TALK_SHARE * mainEnd(view);
}

/** 從影片一開始就在放的音樂。 */
export function openingSong(view: ProjectView): Song | null {
  return songsIn(view).find(({ segments }) => segments[0]!.start < 0.5 / view.fps) ?? null;
}

/** 背景音樂全部換成這一首，一路接到片尾；null 是全部拿掉。 */
export function swapMusic(draft: Draft, picked: PickedMusic | null, options: Omit<MusicOptions, "loop">): void {
  draft.apply(musicOf(draft.view).map(({ clipId }) => ({ type: "delete_clip", clipId })));
  if (!picked) return;
  const plan = planMusic(draft.view, picked, { ...options, loop: true });
  if (!plan.ok) throw new ShortError(plan.error);
  draft.apply(plan.command);
}

/** 配樂換成 music 這一首（null 是不要）；開頭本來就在放這一首就不動。 */
async function settleMusic(draft: Draft, music: ShortOptions["music"], volume: number, { song, signal, newId }: Pick<ShortTools, "song" | "signal" | "newId">): Promise<void> {
  if (music === "keep") return;
  const playing = openingSong(draft.view);
  if (!music || "picked" in music) {
    if (!music || playing?.assetId !== music.assetId) swapMusic(draft, music?.picked ?? null, { start: 0, volume, assetId: music?.assetId, newId });
    return;
  }
  if (playing?.bundled === music.id) return;
  const linked = await song(music.id).catch((error: unknown) => {
    signal.throwIfAborted();
    throw new ShortError(`${reasonOf(error)}不想等的話，把「配樂」改成「不要音樂」。`);
  });
  swapMusic(draft, songToAdd(music, linked.info), { start: 0, volume, newId });
}

/** 原本的轉場先拿掉：換畫面的地方會全部重來，風格也會放上自己的；轉場資料不完整的片段這樣也剪得動。 */
function clearTransitions(view: ProjectView): EditCommand[] {
  return clipsOf(view).filter(({ analysis, transitionIn, transitionOut }) => analysis.canMove && (transitionIn || transitionOut))
    .map(({ id }) => ({ type: "set_clip_creative", clipId: id, patch: { transitionIn: null, transitionOut: null } }));
}

/**
 * 主畫面只留 shots。hook 是要排到最前面的那個：先照原本的順序剪好，再把它移過去（字幕、音效會跟著走）。
 */
function cutTo(draft: Draft, shots: readonly Shot[], hook: Shot | null, newId: () => string): void {
  const { view } = draft;
  const kept: Array<{ range: TimeRange; hook: boolean }> = [];
  const cuts: Cut[] = [];
  for (const { clip } of cutTargets(view)) {
    const mine: typeof kept = [];
    for (const shot of shots.filter((one) => one.clipId === clip.id).sort((a, b) => a.from - b.from)) {
      const last = mine.at(-1);
      // 緊接著的兩個畫面併成一段，不要多切一刀；要搬走的那個除外。
      if (last && !last.hook && shot !== hook && shot.from - last.range.end < 0.5 / view.fps) last.range.end = shot.to;
      else mine.push({ range: { start: shot.from, end: shot.to }, hook: shot === hook });
    }
    kept.push(...mine);
    const ranges = mine.map(({ range }) => range);
    if (ranges.length !== 1 || ranges[0]!.start > EPSILON || ranges[0]!.end < clip.duration - EPSILON) cuts.push(cutDownTo(view, clip, ranges, newId));
  }
  draft.apply(lostCommands(view, cuts.flatMap(({ removed }) => removed)));
  draft.apply(cutBatch(draft.view, cuts, { cutVoices: true, newId }));
  const front = kept.findIndex((one) => one.hook);
  if (front > 0) {
    const order = clipsOf(draft.view).map(({ id }) => id);
    draft.apply([{ type: "reorder_clips", order: [...order.splice(front, 1), ...order] }]);
  }
}

/** 放進說明裡的原因。我們自己寫的訊息是中文的，直接用；其他的是瀏覽器或程式的錯誤。 */
export function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (/\p{Script=Han}/u.test(message) ? message : `出了錯（${message}）`).replace(/。?$/, "。");
}

/** 主畫面照拍攝時間排。moved：順序有沒有變；notes 是要讓使用者知道的事（沒有照著排的原因）。 */
export async function sortByTime(draft: Draft, { takenAt }: Pick<ShortTools, "takenAt">): Promise<{ moved: boolean; notes: string[] }> {
  const all = clipsOf(draft.view);
  if (!all.every(({ analysis }) => analysis.canMove)) return { moved: false, notes: ["有片段在電腦上鎖住了，沒辦法照拍攝時間排。"] };
  const taken = await takenAt(all);
  const { order, undated } = orderByTime(all, taken);
  if (undated.length === taken.size) return { moved: false, notes: ["沒有一個檔案讀得到拍攝時間，照原本的順序。"] };
  const moved = order.some((id, index) => id !== all[index]!.id);
  if (moved) draft.apply([{ type: "reorder_clips", order }]);
  return { moved, notes: undated.length ? [`${undated.length} 個檔案裡沒有拍攝時間，排在最後面。`] : [] };
}

/** 換成 format 這種比例。要對著人的先找人，找不成就先對著中間。回傳要讓使用者知道的事。 */
export async function reshape(draft: Draft, format: CanvasFormat, placing: Placing, { media, measure, people, signal }: Pick<ShortTools, "media" | "measure" | "people" | "signal">): Promise<string[]> {
  const notes: string[] = [];
  const clips = placing === "follow" ? clipsToFollow(draft.view, media, [format]) : [];
  let sightings: Awaited<ReturnType<ShortTools["people"]>> | undefined;
  if (clips.length) {
    try {
      sightings = await people(clips, draft.view.fps);
    } catch (error) {
      signal.throwIfAborted();
      notes.push(`${reasonOf(error)}畫面先對著中間。`);
    }
  }
  return [...notes, ...changeFormat(draft, format, { media, measure, placing, ...(sightings ? { sightings } : {}) })];
}

const inSeconds = (value: number) => `${Number(value.toFixed(1))} 秒`;

/** 照畫面剪還是照講的話剪；做不了就說該怎麼辦。 */
function wayOf(view: ProjectView, by: PickBy): "scene" | "talk" {
  const lines = transcriptOf(view);
  if (by === "talk" || by === "ai" || (by === "auto" && talksALot(view, lines))) {
    if (!lines.length) throw new ShortError("還沒有字幕，不知道講了什麼：先到「字幕」用自動字幕，做好再回來剪。");
    return "talk";
  }
  if (!lines.length && trackSounds(view).some(({ assetId }) => soundRole(view.assetById.get(assetId)) === "voice")) {
    throw new ShortError("這支影片有旁白，照畫面剪會把旁白剪斷：先到「字幕」用自動字幕，做好再回來，會照旁白講的話剪。");
  }
  return "scene";
}

export async function makeShort(base: JsonObject, options: ShortOptions, tools: ShortTools): Promise<ShortResult> {
  const { style, title, takes } = options;
  const pace = style ?? PLAIN_PACE;
  const take = takes.length;
  const notes: string[] = [];
  /** 做不到也不影響其他步驟的事（對拍子、找人）：記下原因，其他照做。按了取消就真的停。 */
  const attempt = async <Result>(work: Promise<Result>, instead: Result, because: (why: string) => string): Promise<Result> => {
    try {
      return await work;
    } catch (error) {
      tools.signal.throwIfAborted();
      notes.push(because(reasonOf(error)));
      return instead;
    }
  };
  const draft = new Draft(base);
  if (!clipsOf(draft.view).length) throw new ShortError("主畫面還沒有影片：先到「加入」加影片或照片。");
  const by = wayOf(draft.view, options.by);

  await settleMusic(draft, options.music, MUSIC_VOLUME[by], tools);
  const transitions = clearTransitions(draft.view);
  draft.apply(transitions);
  if (transitions.length && !style) notes.push("換畫面的地方都重來了，原本的轉場已經拿掉；要的話再到「轉場」加。");
  if (options.byTime) notes.push(...(await sortByTime(draft, tools)).notes);

  const { view } = draft;
  const { fps } = view;
  const lines = transcriptOf(view);
  const targets = cutTargets(view);
  const clips = targets.map(({ clip }) => clip);
  const fixed = new Set(targets.filter(({ skip }) => skip).map(({ clip }) => clip.id));
  if (fixed.size === clips.length) throw new ShortError("每一段都在電腦上鎖住了，或有電腦版的動畫，手機不能剪：請在電腦上用 Editkin 解鎖。");

  const used = takes.flatMap((doc) => partsOf(buildView(doc)));
  /** 照時間軸的先後。 */
  const inOrder = (shots: readonly Shot[]) => [...shots].sort((a, b) => clips.findIndex(({ id }) => id === a.clipId) - clips.findIndex(({ id }) => id === b.clipId) || a.from - b.from);
  const whole = clips.filter(({ id }) => fixed.has(id)).map((clip): Shot => ({ clipId: clip.id, from: 0, to: clip.duration }));
  let shots: Shot[];
  let hook: Shot | null = null;
  let avoided = 0;
  let beat: ShortResult["beat"] = null;
  if (by === "talk") {
    const answer = options.by === "ai"
      ? await attempt(tools.ask(lines, options.seconds), { removed: new Set<string>(), notes: [] }, (why) => `AI 沒有挑成，這一版是手機自己挑的：${why}`)
      : null;
    notes.push(...(answer?.notes ?? []));
    const removed = new Set([...localVerdicts(lines).keys(), ...(answer?.removed ?? [])]);
    const worths = clips.map((clip): Worth => ({
      clip, still: false, whole: fixed.has(clip.id), values: new Float32Array(Math.max(1, Math.round(clip.duration / STEP))).fill(1), phrases: phrasesIn(lines, clip),
    }));
    const sentences = sentencesOf(worths.filter((worth) => !worth.whole), lines).filter(({ ids }) => ids.some((id) => !removed.has(id)));
    const chosen = keySentences(sentences, { target: options.seconds - lengthOf(whole), take, used });
    if (!chosen.length && !whole.length) throw new ShortError(sentences.length ? `最短的一句話也超過 ${options.seconds} 秒：選長一點的。` : "字幕裡沒有可以留的句子（只有語助詞，或都被挑掉了）。");
    shots = timeShots(inOrder([...whole, ...sentenceShots(chosen)]), worths, { target: options.seconds, fps, length: pace.shot, beats: [] });
    notes.push("只留了有講話的地方；沒講話的畫面都剪掉了。");
  } else {
    // 先聽再看：影片很長時不會每一格都看，大聲的地方先看。
    const levels = await tools.listen(view);
    const findings = await tools.watch(clips, planSkim(view, clips.filter(({ id }) => !fixed.has(id)), levels, { seconds: options.seconds, take }));
    const bad = badParts(view, clips, findings);
    const worths = worthOf(view, clips, { findings, bad, levels, fixed, lines });
    avoided = bad.length;
    const { partly } = findings;
    if (partly) notes.push(`影片很長，只挑了 ${formatLength(partly.seconds)} 來看（全部 ${formatLength(partly.total)}），可能漏掉精彩的。想從哪一段挑，先把其他的剪掉再剪一次。`);
    const unseen = clips.filter(({ id }) => !fixed.has(id) && !findings.footage.has(id) && !findings.photos.has(id) && !partly?.missed.has(id)).length;
    if (unseen) notes.push(`${unseen} 段看不到畫面（影片還沒連結，或這支手機解不開），沒有用到。`);
    const wish = { target: options.seconds, length: pace.shot, take, used };
    const chosen = chooseShots(worths, wish);
    if (!chosen.length) throw new ShortError("沒有找到可以用的畫面：影片都太短、太暗或太模糊。可以改成自己剪。");
    const ordered = inOrder(chosen);
    // 最精彩的先放最前面：至少要有四個畫面，不然只是把順序弄亂。
    const best = pace.hook && chosen.length >= 4 ? chosen.find((shot) => !fixed.has(shot.clipId)) : undefined;
    const song = openingSong(view);
    const heard = song ? await attempt(tools.beats(song), undefined, (why) => `換畫面沒有對拍子：${why}`) : undefined;
    const beats = song && heard && heard.strength >= CLEAR_BEAT ? timelineBeats(song, heard).map(({ time }) => time) : [];
    shots = timeShots(best ? [best, ...ordered.filter((shot) => shot !== best)] : ordered, worths, { target: options.seconds, fps, length: paceOf(wish), beats });
    if (best) hook = shots[0]!;
    if (heard !== undefined && !beats.length) notes.push("這首音樂沒有明顯的拍子，換畫面沒有對拍子。");
    if (beats.length) {
      let now = 0;
      const joints = shots.slice(0, -1).map((shot) => (now += shot.to - shot.from));
      beat = { joints: joints.length, aligned: joints.filter((time) => beats.some((one) => Math.abs(one - time) < 1 / fps)).length };
    }
  }
  if (fixed.size) notes.push(`${fixed.size} 段在電腦上鎖住了，或有電腦版的動畫，手機不能剪，整段留著。`);
  cutTo(draft, shots, hook, tools.newId);

  // 有音樂的時候，沒人講話的畫面小聲一點；從同一份專案再剪一次也不會越來越小聲。
  if (songsIn(draft.view).length) {
    draft.apply(clipsOf(draft.view).filter((clip) => (
      clip.volume > pace.ambience && clip.analysis.canMove && draft.view.assetById.get(clip.assetId)?.kind === "video"
      && !draft.view.captions.some((caption) => caption.start < clip.end - EPSILON && clip.start < caption.end - EPSILON)
    )).map(({ id }) => ({ type: "set_clip_volume", clipId: id, volume: pace.ambience })));
  }
  const { format, placing } = options;
  if (format && (format.width !== view.width || format.height !== view.height)) notes.push(...await reshape(draft, format, placing, tools));
  if (style) {
    draft.apply(styleCommands(draft.view, style.label, style.parts(draft.view), new Set(["caption", "color", "transition"])).command);
    draft.apply(planSlowZoom(draft.view, "photos", "turns", DEFAULT_ZOOM).commands);
    if (style.punch) draft.apply(punchCommands(draft.view));
    const words = style.keyWords && draft.view.captionStyle && !markedCaptions(draft.view).length ? pickCommand(draft.view) : null;
    if (words) {
      draft.apply(words.command);
      notes.push(`${words.captions.length} 句字幕的重點字放大、變色了：要改、要拿掉，到「字幕」的「樣式」。`);
    }
  }
  if (title.trim()) draft.apply(headline(draft.view, title.trim(), style?.title ?? null, tools)?.command ?? null);

  const result = clipsOf(draft.view);
  const length = mainEnd(draft.view);
  const blank = length - result.reduce((sum, { duration }) => sum + duration, 0);
  if (blank > 0.1) notes.unshift(`片段之間原本就有空白（黑畫面），一共 ${inSeconds(blank)}，留著沒動。`);
  else if (length > options.seconds + 0.5) notes.unshift(`有些片段不能剪短，剪出來 ${inSeconds(length)}，比 ${options.seconds} 秒長。`);
  if (length < options.seconds - 1) notes.unshift(`能用的內容不夠 ${options.seconds} 秒，剪出來 ${inSeconds(length)}。`);
  return { doc: draft.doc, by, seconds: length, clips: result.length, avoided, beat, notes };
}

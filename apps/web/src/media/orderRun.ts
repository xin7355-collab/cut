import { BAD_SHOTS, ORDER_COLORS, ORDER_MOODS, type FilmFacts, type Order } from "@cut/director-protocol";
import type { CaptionStylePatch, EditCommand } from "@cut/editor-core";
import { buildView, EMPHASIS_SCALE, formatClock, isFrozen, isObject, OWN_KEY, withOwn, type CaptionStyleView, type ClipView, type JsonObject, type ProjectView } from "@cut/project-adapter";
import { formatLength } from "../lib/format";
import type { AutoColorPlan } from "./autoColor";
import {
  describeShort, makeShort, MUSIC_VOLUME, openingSong, reasonOf, reshape, sortByTime, swapMusic, talksALot, type ShortResult, type ShortStyle, type ShortTools,
} from "./autoShort";
import { badParts, surelyBad } from "./badTakes";
import { musicOf } from "./beatCuts";
import { karaokeCommand, karaokeWith } from "./captionPresets";
import { FILTER_PRESETS, filterPatch } from "./color";
import { Draft } from "./draft";
import { followCommands, worthFollowing } from "./followEdit";
import { clipsToFollow } from "./formats";
import { clearCommand, markedCaptions, pickCommand } from "./keyWordEdit";
import { faceJobs, hideFaces, keepFaces, mainFaces, mosaicItems, type FaceJob } from "./mosaicEdit";
import type { FaceScan } from "./mosaicScan";
import { styleCommands } from "./myStyle";
import { orderText } from "./orders";
import { CANVAS_FORMATS } from "./placement";
import { framable, isAnimated, mainEnd, mainVideoTrack, sourceSizeOf } from "./plan";
import { lostCommands, removeParts, type ClipPart } from "./removeParts";
import { mergeClips, pairPhotos } from "./sideEdit";
import { NO_STYLE, SHORT_LENGTHS, type ShortPrefs } from "./shortPrefs";
import { cutTargets, loadSilenceSettings, planSilenceCuts, silenceTargets, SKIP_TEXT } from "./silence";
import { DEFAULT_ZOOM, planSlowZoom } from "./slowZoom";
import { otherSong, songById, songToAdd } from "./songs";
import { DEFAULT_STEADY_ZOOM } from "./steady";
import { STEADY_WHY, steadyCommands } from "./steadyEdit";
import { addTitle, headline, TITLE_TEMPLATES } from "./titleStyles";
import { DEFAULT_TRANSITION_SECONDS, jointCommands, joints } from "./transitions";
import { changeVoices, hasVoice, voicedClips } from "./voices";

/**
 * 照使用者說的一件一件做（聽懂句子在 orders.ts）。全部做完才換掉使用者的專案，復原一次就全部回來。
 * 順序是固定的，不是照說的先後：先剪、再換比例、再套風格、最後放字。照說的先後做的話，
 * 「套電影風格，剪成 30 秒」的轉場會被後面的剪接弄掉。
 * 一件做不成，其他照做，並說清楚是哪一件、為什麼。Node 可測；要瀏覽器才做得到的事由呼叫的一方給。
 */

export interface OrderTools extends ShortTools {
  /** 量畫面，算出亮度、顏色怎麼調自然。 */
  brighten: (view: ProjectView, clips: readonly ClipView[]) => Promise<AutoColorPlan>;
  /** 一格一格找臉。 */
  faces: (jobs: readonly FaceJob[]) => Promise<FaceScan>;
}

export interface OrderScene {
  view: ProjectView;
  /** 剪短影音之前的樣子、剪過的每一版（舊的在前）；沒剪過是 null。 */
  history: { before: JsonObject; takes: readonly JsonObject[] } | null;
}

export interface OrderOptions {
  history: OrderScene["history"];
  /** 上次剪短影音的選項：「換一版」照它。 */
  prefs: ShortPrefs;
  styleOf: (id: string) => ShortStyle | null;
}

export interface OrderOutcome {
  /** 做完的專案；一件都沒做成（done 是空的）就是原本那一份。 */
  doc: JsonObject;
  /** 這次有剪短（或換一版）的話：剪成什麼樣子、用了什麼選項。 */
  short: { result: ShortResult; prefs: ShortPrefs } | null;
  /** 做好的事，照做的順序。 */
  done: string[];
  /** 沒做成的，和其他要讓使用者知道的事。 */
  notes: string[];
}

/** 名字是 Name 的動作。好幾個名字共用一種寫法的（標題、片尾）也找得到，Extract 找不到。 */
type Kind<Name extends Order["do"], One = Order> = One extends { do: infer Do } ? ([Name & Do] extends [never] ? never : One & { do: Name }) : never;

/** 不到半格不算。 */
const HALF_FRAME = 0.5;
/** 音量：大聲一點、小聲一點各是幾倍；最大 2 倍（剪輯核心的上限）。 */
const VOLUME = { louder: 1.5, softer: 0.6, most: 2 } as const;
/** 本來關掉的聲音說「大聲一點」：影片回到原本的音量，音樂墊在底下。 */
const UNMUTED = { clip: 1, music: 0.3 } as const;
const CAPTION_SIZE = { bigger: 1.25, smaller: 0.8, min: 20, max: 160 } as const;
/** 重點字大一點、小一點：旁邊的字的幾倍，加減多少。 */
const KEY_WORD_STEP = { bigger: 0.2, smaller: -0.2 } as const;
/** 字幕往上、往下一點：畫面高度的幾成。離邊緣最多 600（樣式面板的範圍）。 */
const CAPTION_STEP = 0.06;
const CAPTION_MARGIN = 600;
const INKS: Readonly<Record<Kind<"caption_color">["color"], `#${string}`>> = {
  white: "#FFFFFF", yellow: "#FFE14D", orange: "#FB923C", red: "#EF4444", pink: "#F472B6", purple: "#A78BFA", blue: "#60A5FA", green: "#4ADE80", black: "#111827",
};

const clipsOf = (view: ProjectView) => [...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start);
const colorable = (clip: ClipView) => clip.analysis.canMove && !isAnimated(clip);
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const canvasOf = (id: string) => CANVAS_FORMATS.find((format) => format.id === id)!;
const sizedLike = (view: ProjectView) => CANVAS_FORMATS.find(({ width, height }) => width === view.width && height === view.height) ?? null;
/** 有聲音的影片（照片沒有）。 */
const sounding = (view: ProjectView) => (clip: ClipView) => view.assetById.get(clip.assetId)?.kind === "video";
const aboutTime = (order: Order) => order.do === "cut" || order.do === "delete_clip" || order.do === "move_clip" || ("clip" in order && order.clip !== undefined);

/** 聽懂句子要知道的：影片多長、幾段、有沒有字幕和音樂。 */
export const filmFacts = (view: ProjectView): FilmFacts => ({ seconds: mainEnd(view), clips: clipsOf(view).length, captions: view.captions.length > 0, music: musicOf(view).length > 0 });

/** 做完會從一段變成好幾段的。 */
const CUTTING: ReadonlySet<Order["do"]> = new Set(["shorten", "cut", "remove_bad", "remove_silence"]);

/** 要從剪之前的完整影片重來：換一版，或要比現在長（現在這一版已經剪短了，不夠用）。 */
function startsOver(orders: readonly Order[], { view, history }: OrderScene): boolean {
  return history !== null && orders.some((order) => order.do === "again" || (order.do === "shorten" && order.seconds > mainEnd(view) + 0.5));
}

/** 現在做不了的原因（先告訴使用者，不要按了才說）；可以做是 null。orders 是這次要一起做的。 */
export function orderProblem(order: Order, orders: readonly Order[], scene: OrderScene): string | null {
  const { view, history } = scene;
  const count = clipsOf(view).length;
  if (aboutTime(order) && startsOver(orders, scene)) return "重新剪過之後每一段都不一樣：先看新的一版，再說要改哪裡。";
  if ("clip" in order && order.clip !== undefined && order.clip > count) return `現在只有 ${count} 段。`;
  switch (order.do) {
    case "again":
      return history ? null : "還沒剪過短影音：先說要剪成幾秒，例如「剪成 30 秒」。";
    case "shorten":
      return order.seconds > mainEnd(view) + 0.5 && !startsOver(orders, scene) ? `影片只有 ${formatLength(mainEnd(view))}，本來就比較短。` : null;
    case "cut":
      return order.from >= mainEnd(view) ? `影片只到 ${formatClock(mainEnd(view))}。` : null;
    case "move_clip":
      return order.to > count ? `現在只有 ${count} 段。` : null;
    case "side_by_side":
      return order.clip === count ? `第 ${count} 段後面沒有別的片段了。` : null;
    case "sort_by_time":
      return count < 2 ? "只有一段，不用排。" : null;
    case "transitions":
      return count < 2 && !orders.some((other) => CUTTING.has(other.do)) ? "只有一段，沒有換畫面的地方。" : null;
    case "caption_size": case "caption_place": case "caption_color": case "word_by_word": case "key_words": case "remove_captions":
      return !view.captions.length ? "還沒有字幕：到「字幕」用「自動字幕」產生。" : view.editable.captionStyle || order.do === "remove_captions" ? null : "這份專案的字幕樣式只能檢視。";
    case "hide_faces":
      return order.who === "none" && !mosaicItems(view, "face").some(({ track }) => !track.off) ? "現在沒有遮臉。" : null;
    case "music":
      return musicOf(view).length || orders.some((other) => other.do === "song") ? null : "還沒有背景音樂：說「加一首輕快的音樂」，或到「聲音」的「背景音樂」加。";
    default:
      return null;
  }
}

const NUMBER = "number";
/** 主畫面每一段的 JSON 換成 change 的結果。 */
function mapClips(doc: JsonObject, change: (clip: JsonObject) => JsonObject): JsonObject {
  if (!Array.isArray(doc.tracks)) return doc;
  return { ...doc, tracks: doc.tracks.map((track) => (isObject(track) && Array.isArray(track.clips) ? { ...track, clips: track.clips.map((clip) => (isObject(clip) ? change(clip) : clip)) } : track)) };
}

/** 每一段先記下是第幾段，跟著片段走：剪開、搬移之後，說「第 3 段」還是使用者看到的那一段。 */
function withNumbers(doc: JsonObject): JsonObject {
  const numbers = new Map(clipsOf(buildView(doc)).map(({ id }, index) => [id, index + 1]));
  return mapClips(doc, (clip) => (typeof clip.id === "string" && numbers.has(clip.id) ? withOwn(clip, { [NUMBER]: numbers.get(clip.id)! }) : clip));
}

const withoutNumbers = (doc: JsonObject) => mapClips(doc, (clip) => (isObject(clip[OWN_KEY]) && NUMBER in clip[OWN_KEY] ? withOwn(clip, { [NUMBER]: null }) : clip));

function numbersIn(doc: JsonObject): Map<string, number> {
  const numbers = new Map<string, number>();
  mapClips(doc, (clip) => {
    if (typeof clip.id === "string" && isObject(clip[OWN_KEY]) && typeof clip[OWN_KEY][NUMBER] === "number") numbers.set(clip.id, clip[OWN_KEY][NUMBER]);
    return clip;
  });
  return numbers;
}

/** 上一版剪成幾秒：常用的長度剪不滿時會差一點點（177.5 秒 → 3 分鐘），不能越換越短。 */
function lastLength(takes: readonly JsonObject[]): number {
  const length = mainEnd(buildView(takes.at(-1)!));
  return SHORT_LENGTHS.find(({ value }) => Math.abs(value - length) <= 3)?.value ?? Math.max(1, Math.round(length));
}

function captionPatch({ fontSize, translationFontSize, alignment, marginV, outlineColor }: CaptionStyleView, order: Kind<"caption_size" | "caption_place" | "caption_color">, height: number): CaptionStylePatch {
  if (order.do === "caption_size") {
    const scaled = (size: number) => clamp(Math.round(size * CAPTION_SIZE[order.change]), CAPTION_SIZE.min, CAPTION_SIZE.max);
    const size = scaled(fontSize);
    if (size === fontSize) throw new Error(`字已經是最${order.change === "bigger" ? "大" : "小"}了。`);
    return { fontSize: size, translationFontSize: scaled(translationFontSize) };
  }
  if (order.do === "caption_color") {
    const color = INKS[order.color];
    // 黑字配黑框會糊成一團：外框和字一深一淺。
    const outline = order.color === "black" ? "#FFFFFF" : isDark(outlineColor) ? outlineColor : "#000000";
    return { color, ...(outline === outlineColor ? {} : { outlineColor: outline }) };
  }
  // 九宮格數字鍵：1～3 下面、4～6 中間、7～9 上面；左中右不變。
  const column = (alignment - 1) % 3;
  const at = (row: 0 | 1 | 2) => row * 3 + column + 1;
  const row = Math.floor((alignment - 1) / 3);
  if (order.place === "top") return { alignment: at(2) };
  if (order.place === "middle") return { alignment: at(1) };
  if (order.place === "bottom") return { alignment: at(0) };
  const up = order.place === "higher";
  // 正中間沒有「離邊緣多遠」：改成離上緣（或下緣）三成，看起來就是往上（往下）一點。
  if (row === 1) return { alignment: at(up ? 2 : 0), marginV: Math.min(CAPTION_MARGIN, Math.round(height * 0.3)) };
  const margin = clamp(Math.round(marginV + (up === (row === 0) ? 1 : -1) * CAPTION_STEP * height), 0, CAPTION_MARGIN);
  if (margin === marginV) throw new Error(`字幕已經不能再往${up ? "上" : "下"}了：到「字幕」的「樣式」換位置。`);
  return { marginV: margin };
}

/** 重點字：挑出來放大、變色，或全部拿掉。seen 是使用者現在看到的影片；recut 是同一次有沒有重新剪過（風格可能已經挑好了）。回傳做了什麼。 */
function keyWords(draft: Draft, { on, color, size }: Kind<"key_words">, seen: ProjectView, recut: boolean): string | void {
  const { view } = draft;
  const { emphasis } = view;
  if (!on) {
    const command = clearCommand(view);
    if (!command && !recut) throw new Error("本來就沒有重點字。");
    draft.apply(command);
    return;
  }
  const marked = markedCaptions(view).length;
  const shown = markedCaptions(seen).length > 0;
  // 只是要改顏色、大小：不要再幫其他句子挑，沒有重點字的可能是使用者自己拿掉的。
  const picked = marked && (color || size) ? null : pickCommand(view);
  if (!picked && !marked) throw new Error("字幕裡沒有價錢、數字、「免費」這類的字。到「字幕」的「逐句」點一句，可以自己選要放大的詞。");
  // 剛挑出來的本來就比旁邊大，「大一點」說的就是這個；已經看得到的才是要再大一點。
  const step = size && (shown || size === "smaller") ? KEY_WORD_STEP[size] : 0;
  const scale = Number(clamp(emphasis.scale + step, EMPHASIS_SCALE.min, EMPHASIS_SCALE.max).toFixed(2));
  if (step && scale === emphasis.scale && !color) throw new Error(`重點字已經是最${size === "bigger" ? "大" : "小"}了。`);
  const next = { color: color ? INKS[color] : emphasis.color, scale };
  const restyled = next.color !== emphasis.color || next.scale !== emphasis.scale;
  if (!picked && !restyled && shown) throw new Error("本來就是這樣了。可以說「重點字大一點」「重點字變紅色」。");
  draft.apply(picked?.command ?? null);
  if (restyled) draft.apply({ type: "set_project_own", patch: { emphasis: next } });
  if (picked || !shown) return `${picked?.captions.length ?? marked} 句字幕的重點字放大、變${color ? ORDER_COLORS[color] : "色"}`;
}

function isDark(color: string): boolean {
  const [red, green, blue] = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
  return 0.299 * red! + 0.587 * green! + 0.114 * blue! < 128;
}

function louder(volume: number, change: "louder" | "softer", unmuted: number): number {
  return volume <= 0 && change === "louder" ? unmuted : Math.min(VOLUME.most, Number((volume * VOLUME[change]).toFixed(3)));
}

/** doc 是使用者現在的專案。 */
export async function runOrders(doc: JsonObject, orders: readonly Order[], { history, prefs, styleOf }: OrderOptions, tools: OrderTools): Promise<OrderOutcome> {
  const { media, newId } = tools;
  const current = buildView(doc);
  const over = startsOver(orders, { view: current, history });
  let draft = new Draft(over ? history!.before : withNumbers(doc));
  const done: string[] = [];
  const notes: string[] = [];
  /** 剪短時一起做掉的（風格、比例、標題）。 */
  const settled = new Set<Order>();
  const of = <Name extends Order["do"]>(...names: Name[]) => orders.filter((order): order is Kind<Name> => (names as string[]).includes(order.do) && !settled.has(order));

  /** 做一件事：做不成就當作沒做過，記下原因，其他照做；按了取消就真的停。work 可以回傳比原本說的更清楚的結果。回傳有沒有做成。 */
  type Result = string | readonly string[] | void;
  const attempt = async (asked: readonly Order[], work: () => Result | Promise<Result>): Promise<boolean> => {
    if (!asked.length) return false;
    const before = draft.doc;
    const said = asked.map(orderText);
    const problem = asked.map((order) => orderProblem(order, orders, { view: current, history })).find(Boolean);
    try {
      if (problem) throw new Error(problem);
      const result = await work();
      tools.signal.throwIfAborted();
      done.push(...(result ? [result].flat() : said));
      return true;
    } catch (error) {
      tools.signal.throwIfAborted();
      draft = new Draft(before);
      notes.push(`沒有做「${said.join("、")}」：${reasonOf(error)}`);
      return false;
    }
  };
  /** 第幾段（剪開了就是它的每一小段）；沒說第幾段是主畫面全部。 */
  const clipsFor = ({ clip }: { clip?: number }): ClipView[] => {
    const all = clipsOf(draft.view);
    if (clip === undefined) return all;
    const numbers = numbersIn(draft.doc);
    const mine = all.filter(({ id }) => numbers.get(id) === clip);
    if (!mine.length) throw new Error(`第 ${clip} 段已經剪掉了。`);
    return mine;
  };
  const skip = (count: number, why: string) => {
    if (count) notes.push(`${count} 段${why}。`);
  };

  // 一、剪。說的秒數、第幾段都是現在看到的影片：全部一次剪，才不會剪了前面、後面的時間就對不上。
  await attempt([...of("cut"), ...of("delete_clip")], () => {
    const { view } = draft;
    const numbers = numbersIn(draft.doc);
    const parts: ClipPart[] = [];
    const blocked: string[] = [];
    for (const { clip, skip: why } of cutTargets(view)) {
      const wanted = of("delete_clip").some((order) => order.clip === numbers.get(clip.id)) ? [{ from: 0, to: clip.duration }] : of("cut").map(({ from, to }) => ({
        from: Math.max(0, from - clip.start), to: Math.min(clip.duration, to - clip.start),
      })).filter(({ from, to }) => to - from > HALF_FRAME / view.fps);
      if (wanted.length && why) blocked.push(`第 ${numbers.get(clip.id)} 段${SKIP_TEXT[why]}`);
      else parts.push(...wanted.map((part) => ({ clipId: clip.id, ...part })));
    }
    if (!parts.length) throw new Error(blocked[0] ?? "那幾秒沒有畫面。");
    const { ranges, nothingLeft } = removeParts(view, parts);
    if (nothingLeft) throw new Error("這樣整支影片都剪掉了。");
    const lost = lostCommands(view, ranges);
    draft.apply(lost);
    draft.apply(removeParts(draft.view, parts, { cutVoices: true, newId }).commands);
    if (blocked.length) notes.push(`${blocked.join("；")}：這幾段沒有剪。`);
    if (lost.length) notes.push(`疊在剪掉的畫面上的字卡、貼圖、音效也一起拿掉了（${lost.length} 個）。`);
  });
  for (const order of of("move_clip")) {
    await attempt([order], () => {
      const numbers = numbersIn(draft.doc);
      const block = clipsFor(order);
      const all = clipsOf(draft.view);
      const rest = all.filter((clip) => !block.includes(clip));
      // 使用者說的「第幾個」是照段數算，不是照剪開的小段。
      const heads = rest.filter((clip, index) => numbers.get(clip.id) !== numbers.get(rest[index - 1]?.id ?? ""));
      const next = heads[order.to - 1];
      const at = next ? rest.indexOf(next) : rest.length;
      const ordered = [...rest.slice(0, at), ...block, ...rest.slice(at)].map(({ id }) => id);
      if (ordered.every((id, index) => id === all[index]!.id)) throw new Error("本來就在那裡。");
      draft.apply([{ type: "reorder_clips", order: ordered }]);
    });
  }
  for (const order of of("speed")) {
    await attempt([order], () => {
      const clips = clipsFor(order);
      const open = clips.filter((clip) => draft.view.assetById.get(clip.assetId)?.kind === "video" && !isFrozen(clip.timing));
      const targets = open.filter(({ analysis }) => analysis.canRetime);
      if (!targets.length) throw new Error(open.length ? "在電腦上鎖住了或有動畫，手機不能變速。" : "照片、定格沒有速度：點那一段，到「速度」改停留幾秒。");
      draft.apply(targets.map(({ id, timing }): EditCommand => {
        const { reverse = false, sound = "keep" } = timing ?? {};
        return { type: "set_clip_speed", clipId: id, speed: order.rate === 1 && !reverse ? null : { rate: order.rate, reverse, sound } };
      }));
      skip(open.length - targets.length, "鎖住了或有動畫，速度沒有改");
    });
  }
  await attempt(of("sort_by_time"), async () => {
    const { moved, notes: why } = await sortByTime(draft, tools);
    if (!moved) throw new Error(why[0] ?? "本來就是照拍攝時間排的。");
    notes.push(...why);
  });
  await attempt(of("remove_bad"), async () => {
    const targets = cutTargets(draft.view).filter(({ clip, skip: why }) => !why && !clip.hidden && media.has(clip.assetId)).map(({ clip }) => clip);
    const findings = await tools.watch(targets);
    const seen = targets.filter(({ id }) => findings.footage.has(id) || findings.photos.has(id));
    if (!seen.length) throw new Error("看不到畫面：影片還沒連結，或這支手機解不開。");
    // 只說了「晃的剪掉」就只剪晃的；說了「太暗的調亮」，暗的要留著。
    const wanted = of("remove_bad");
    const kinds = new Set(wanted.every((order) => order.kinds) ? wanted.flatMap((order) => order.kinds!) : (Object.keys(BAD_SHOTS) as (keyof typeof BAD_SHOTS)[]).filter((kind) => kind !== "dark" || !of("brighten").length));
    const parts = badParts(draft.view, seen, findings).filter(({ reasons }) => reasons.some((reason) => reason === "same" || kinds.has(reason)));
    const alike = parts.filter(({ reasons }) => reasons.includes("same")).length;
    const spoken = parts.filter((part) => part.spoken && !part.reasons.includes("same")).length;
    const left = [
      alike ? `有 ${alike} 段看起來拍重複，沒有動：要不要剪，到「找出拍壞的畫面」自己勾。` : "",
      spoken ? `有 ${spoken} 處拍壞，但那時候正在講話，沒有剪。` : "",
    ].filter(Boolean);
    const sure = parts.filter(surelyBad);
    if (!sure.length) throw new Error(left.length ? left.join("") : `沒有找到${[...kinds].map((kind) => BAD_SHOTS[kind]).join("、")}的畫面。`);
    const { commands, ranges, seconds, nothingLeft } = removeParts(draft.view, sure, { newId });
    if (nothingLeft) throw new Error("整支都拍壞了，全部剪掉就沒有影片了。");
    draft.apply(commands);
    notes.push(...left);
    return `剪掉 ${ranges.length} 處拍壞的畫面，共 ${formatLength(seconds)}`;
  });
  await attempt(of("remove_silence"), async () => {
    const levels = await tools.listen(draft.view);
    if (!levels) throw new Error("聽不到聲音：影片沒有聲音，或這支手機的瀏覽器還不能處理聲音（iOS 26 起才可以）。");
    const { command, gaps, removed } = planSilenceCuts(draft.view, silenceTargets(draft.view), levels, loadSilenceSettings(), newId);
    if (!command) throw new Error("沒有找到夠長的空白。");
    draft.apply(command);
    return `剪掉 ${gaps} 段空白，共 ${formatLength(removed)}`;
  });
  // 音樂先拿掉：剪短的時候才不會去對它的拍子。
  await attempt(of("music").filter(({ change }) => change === "remove"), () => {
    draft.apply(musicOf(draft.view).map(({ clipId }) => ({ type: "delete_clip", clipId })));
  });
  // 換歌也在剪短之前：換畫面要對的是新的這一首。
  const swapped = await attempt(of("song"), async () => {
    const { mood = null } = of("song").at(-1)!;
    // 要從剪之前的影片重來時，正在放哪一首、多大聲，看的是現在這一版。
    const { view } = over ? { view: current } : draft;
    const songs = musicOf(view);
    const [playing] = songs;
    const song = otherSong(mood, playing?.bundled ?? null);
    if (!song) throw new Error(`內建的「${ORDER_MOODS[mood!]}」只有現在這一首：換一種感覺說說看，或到「聲音」的「背景音樂」選自己的歌。`);
    const { info } = await tools.song(song.id);
    const volume = view.tracks.flatMap(({ clips }) => clips).find(({ id }) => id === playing?.clipId)?.volume ?? MUSIC_VOLUME[talksALot(draft.view) ? "talk" : "scene"];
    swapMusic(draft, songToAdd(song, info), { start: over ? 0 : playing?.segments[0]!.start ?? 0, volume, newId });
    if (songs.length > 1) notes.push(`原本的 ${songs.length} 首音樂都換掉了。`);
    return `配樂${playing ? "換成" : "放上"}「${song.label}」（${ORDER_MOODS[song.mood]}）`;
  });

  let short: OrderOutcome["short"] = null;
  const [shorten, again] = [of("shorten").at(-1), of("again").at(-1)];
  await attempt([shorten, again].filter((order) => order !== undefined), async () => {
    const [style, format, title] = [of("style").at(-1), of("format").at(-1), of("title").at(-1)];
    const follow = of("follow");
    // 換一版：樣子、比例、音樂都和現在這一版一樣，只有挑的畫面不一樣。
    const styleId = style?.style ?? (over ? prefs.style : "");
    const shape = format ? canvasOf(format.format) : over ? sizedLike(current) : null;
    const song = over && !swapped && !of("music").some(({ change }) => change === "remove") ? openingSong(current) : null;
    const linked = song && media.get(song.assetId);
    const seconds = shorten?.seconds ?? lastLength(history!.takes);
    const look = styleOf(styleId);
    // 說了「不要重點字」：風格也不要自己挑。
    const plain = of("key_words").at(-1)?.on === false;
    const reshaped = shape !== null && (shape.width !== draft.view.width || shape.height !== draft.view.height);
    const by = over ? prefs.by : "auto";
    const placing = follow.length ? "follow" : prefs.placing;
    const result = await makeShort(draft.doc, {
      seconds, by, style: look && plain ? { ...look, keyWords: undefined } : look, format: shape, placing, byTime: over && prefs.byTime, title: title?.text ?? "", takes: over ? history!.takes : [],
      music: song ? songById(song.bundled) ?? (linked ? { assetId: song.assetId, picked: { name: linked.file.name, info: linked.info } } : "keep") : over && !swapped ? null : "keep",
    }, tools);
    draft = new Draft(result.doc);
    short = { result, prefs: { seconds: SHORT_LENGTHS.find(({ value }) => value === seconds)?.value ?? prefs.seconds, style: styleId || NO_STYLE, placing, by, byTime: prefs.byTime, music: prefs.music } };
    const together = [style, format, title, ...(reshaped ? follow : [])].filter((order) => order !== undefined);
    together.forEach((order) => settled.add(order));
    notes.push(...result.notes);
    return [`剪成 ${describeShort(result)}`, ...together.map(orderText)];
  });

  // 二、畫面的樣子。
  const reshaping = of("format").at(-1);
  if (reshaping && sizedLike(draft.view)?.id === reshaping.format) {
    settled.add(reshaping);
    notes.push(`畫面本來就是 ${reshaping.format}。`);
  }
  await attempt([...of("format"), ...(of("format").length ? of("follow") : [])], async () => {
    const follow = of("follow");
    const format = canvasOf(of("format").at(-1)!.format);
    const placing = follow.length ? "follow" : prefs.placing;
    const cropped = placing === "fill" && clipsToFollow(draft.view, media, [format]).length > 0;
    notes.push(...await reshape(draft, format, placing, tools));
    if (cropped) notes.push("畫面放不下的地方裁掉了，留中間。要對著人，就說「畫面對著人」。");
    follow.forEach((order) => settled.add(order));
  });
  // 換好比例才知道哪些照片放進來兩邊會空著。
  for (const order of of("side_by_side")) {
    await attempt([order], () => {
      if (order.clip === undefined) {
        const { photos, groups, notes: told } = pairPhotos(draft, media);
        if (!groups) throw new Error("沒有連著放、方向和影片相反的照片（例如直的照片放進橫的影片）。別的要並排，點那一段，到「並排」選。");
        notes.push(...told);
        return `${photos} 張照片並排成 ${groups} 組`;
      }
      const last = clipsFor(order).at(-1)!;
      const all = clipsOf(draft.view);
      const next = all[all.findIndex(({ id }) => id === last.id) + 1];
      if (!next) throw new Error("後面沒有別的片段了。");
      notes.push(...mergeClips(draft, [last.id, next.id]).notes);
    });
  }
  await attempt(of("follow"), async () => {
    const { view } = draft;
    const sized = clipsOf(view).filter((clip) => framable(clip) && !clip.side).flatMap((clip) => {
      const source = sourceSizeOf(view, media, clip.assetId);
      return source && media.has(clip.assetId) ? [{ clip, source }] : [];
    });
    if (!sized.length) throw new Error("影片還沒連結，或每一段都鎖住了、有動畫。");
    const worth = sized.filter(({ clip, source }) => worthFollowing(clip, source, view));
    if (!worth.length) throw new Error("影片和畫面的比例一樣，沒有被裁掉的地方，不用跟。要做直式的話一起說，例如「做成直式，人放中間」。");
    const targets = worth.filter(({ clip }) => !clip.follow);
    if (!targets.length) throw new Error("本來就跟著人了。要換一個人跟，點那一段，到「畫面」。");
    const seen = await tools.people(targets.map(({ clip }) => clip), view.fps);
    const edits = targets.map(({ clip, source }) => followCommands(clip, source, view, seen.get(clip.id) ?? []));
    const nobody = edits.filter((edit) => edit === null).length;
    if (nobody === targets.length) throw new Error("沒有看到人（或貓、狗）。");
    draft.apply(edits.flatMap((edit) => edit ?? []));
    skip(nobody, "沒看到人，沒有跟");
  });
  await attempt(of("hide_faces"), async () => {
    const { who, look } = of("hide_faces").at(-1)!;
    const jobs = who === "none" ? [] : faceJobs(draft.view);
    const { found, unlinked, unreadable } = await (jobs.length ? tools.faces(jobs) : { found: [], unlinked: [], unreadable: [] });
    draft.apply(keepFaces(draft.view, found));
    const faces = mosaicItems(draft.view, "face");
    const unseen = [...unlinked, ...unreadable];
    if (!faces.length) throw new Error(unseen.length ? `看不到畫面：影片還沒連結，或這支手機解不開（${unseen.join("、")}）。` : "沒有找到臉。背對鏡頭、很暗的常常找不到：到「整支」的「馬賽克」自己框起來。");
    const main = who === "others" ? mainFaces(faces) : null;
    if (main?.size === faces.length) throw new Error("只有主角的臉，沒有找到別人的。");
    draft.apply(hideFaces(faces, who));
    if (look) draft.apply({ type: "set_project_own", patch: { mosaic: { ...draft.view.mosaicStyle, face: look } } });
    if (who === "none") {
      if (mosaicItems(draft.view, "spot").length) notes.push("自己框起來遮住的東西還在：要拿掉，到「整支」的「馬賽克」。");
      return;
    }
    if (unseen.length) notes.push(`${unseen.length} 個檔案沒有找臉（還沒連結，或這支手機解不開）：${unseen.join("、")}。`);
    if (main) notes.push(main.size ? "最大、最常出現的那張臉當成主角，沒有遮。不對的話，到「整支」的「馬賽克」點一下換。" : "看不出誰是主角，先全部遮起來：到「整支」的「馬賽克」點不用遮的那張臉。");
    notes.push("找臉會漏：上傳前整支看一遍，漏掉的到「整支」的「馬賽克」框起來。");
    return `遮住 ${faces.length - (main?.size ?? 0)} 張臉${main?.size ? `，留 ${main.size} 張` : ""}`;
  });
  const styled = of("style").at(-1);
  await attempt(of("style"), () => {
    const style = styleOf(styled!.style)!;
    const { command, skipped } = styleCommands(draft.view, style.label, style.parts(draft.view), new Set(["caption", "color", "transition"]));
    if (!command) throw new Error("每一段都鎖住了，或有電腦版的動畫。");
    draft.apply(command);
    skip(skipped, "鎖住了或有動畫，沒有套到");
  });
  // 整支的先、單獨那一段的後：「整支暖色，第 2 段黑白」。
  for (const order of of("filter").sort((a, b) => (a.clip ?? 0) - (b.clip ?? 0))) {
    await attempt([order], () => {
      const clips = clipsFor(order);
      const targets = clips.filter(colorable);
      if (!targets.length) throw new Error("鎖住了或有電腦版的動畫，手機不能調色。");
      const patch = filterPatch(FILTER_PRESETS.find(({ id }) => id === order.filter) ?? null);
      draft.apply(targets.map(({ id }) => ({ type: "set_clip_color", clipId: id, patch: { ...patch } })));
      skip(clips.length - targets.length, "鎖住了或有動畫，濾鏡沒有改");
    });
  }
  await attempt(of("transitions"), () => {
    const { transition } = of("transitions").at(-1)!;
    const all = joints(clipsOf(draft.view), draft.view.fps);
    const targets = all.filter(({ left, right }) => left.analysis.canMove && right.analysis.canMove);
    if (!targets.length) throw new Error(all.length ? "每一段都在電腦上鎖住了。" : "沒有緊接著的兩段，不能放轉場。");
    const value = transition === "none" ? null : { presetId: transition, duration: DEFAULT_TRANSITION_SECONDS };
    draft.apply(targets.flatMap(({ left, right }) => jointCommands(left.id, right.id, value)));
  });
  await attempt(of("brighten"), async () => {
    const clips = clipsOf(draft.view).filter(colorable);
    if (!clips.length) throw new Error("鎖住了或有電腦版的動畫，手機不能調色。");
    const { commands, dark, unlinked } = await tools.brighten(draft.view, clips);
    if (!commands.length) throw new Error(unlinked ? "影片還沒連結。" : dark ? "畫面幾乎全黑，調不出來。" : "亮度、顏色本來就很自然，不用調。");
    draft.apply(commands);
    skip(dark, "幾乎全黑，沒有調");
    skip(unlinked, "還沒連結影片，沒有調");
  });
  await attempt(of("steady"), async () => {
    const videos = clipsOf(draft.view).filter((clip) => sounding(draft.view)(clip) && clip.analysis.canMove && media.has(clip.assetId));
    const targets = videos.filter(({ steady }) => !steady);
    if (!targets.length) throw new Error(videos.length ? "每一段都已經開了防手震。" : "沒有可以防手震的影片：都是照片、還沒連結，或鎖住了。");
    const { footage } = await tools.watch(targets);
    const { commands, results } = steadyCommands(targets, new Map([...footage].map(([id, { camera }]) => [id, camera])), DEFAULT_STEADY_ZOOM);
    const count = (key: string) => [...results.values()].filter((result) => result === key).length;
    const left = (["still", "unclear", "long"] as const).flatMap((key) => (count(key) ? [`${count(key)} 段${STEADY_WHY[key]}`] : []));
    if (!count("done")) throw new Error(left.join("；") || "這支手機解不開影片，看不到畫面。");
    draft.apply(commands);
    if (left.length) notes.push(`${left.join("；")}。`);
    return `${count("done")} 段加上防手震（畫面四周裁掉一點點）`;
  });
  await attempt(of("slow_zoom"), () => {
    const { move, photos } = of("slow_zoom").at(-1)!;
    const { commands, skipped } = planSlowZoom(draft.view, photos ? "photos" : "all", move, DEFAULT_ZOOM);
    if (!commands.length) throw new Error(photos && !clipsOf(draft.view).some((clip) => !sounding(draft.view)(clip)) ? "主畫面沒有照片。" : "本來就是這樣，或都鎖住了。");
    draft.apply(commands);
    skip(skipped, "鎖住了或有動畫，沒有改");
  });

  // 三、字幕、標題、聲音。
  for (const order of of("caption_size", "caption_place", "caption_color")) {
    await attempt([order], () => {
      const { captionStyle, height } = draft.view;
      draft.apply({ type: "set_caption_style", patch: captionPatch(captionStyle!, order, height) });
    });
  }
  await attempt(of("word_by_word"), () => {
    const { on } = of("word_by_word").at(-1)!;
    const { karaoke } = draft.view;
    if (on === Boolean(karaoke) && on === Boolean(current.karaoke)) throw new Error(on ? "本來就開著。" : "本來就沒有開。");
    // 同一句說的風格已經打開（關掉）了：不用再改一次，也不要說「本來就開著」。
    if (on !== Boolean(karaoke)) draft.apply(karaokeCommand(karaokeWith(null, on ? "word" : "off")));
  });
  await attempt(of("key_words"), () => keyWords(draft, of("key_words").at(-1)!, current, short !== null));
  await attempt(of("remove_captions"), () => {
    draft.apply(draft.view.captions.map(({ id }) => ({ type: "delete_caption", captionId: id })));
  });
  await attempt(of("title"), () => {
    const { text } = of("title").at(-1)!;
    const change = headline(draft.view, text, styled ? styleOf(styled.style)?.title ?? null : null, tools);
    if (!change) throw new Error("開頭已經有這個標題了。");
    draft.apply(change.command);
    if (change.was !== null) return `開頭的標題「${change.was}」換成「${text}」`;
  });
  await attempt(of("ending"), () => {
    const { text } = of("ending").at(-1)!;
    const { view } = draft;
    if (view.graphics.some((graphic) => graphic.text === text && graphic.end > mainEnd(view) - 0.5)) throw new Error("片尾已經有這行字了。");
    draft.apply(addTitle(view, TITLE_TEMPLATES.find(({ id }) => id === "thanks")!, text, { playhead: 0, measure: tools.measure, newId }).command);
  });
  await attempt(of("music").filter(({ change }) => change !== "remove"), () => {
    const { change } = of("music").at(-1)! as { change: "louder" | "softer" };
    const clips = new Map(draft.view.tracks.flatMap((track) => track.clips.map((clip) => [clip.id, clip] as const)));
    const songs = musicOf(draft.view);
    if (!songs.length) throw new Error("沒有背景音樂。");
    draft.apply(songs.map(({ clipId }) => ({ type: "set_clip_volume", clipId, volume: louder(clips.get(clipId)!.volume, change, UNMUTED.music) })));
  });
  for (const order of of("sound").sort((a, b) => (a.clip ?? 0) - (b.clip ?? 0))) {
    await attempt([order], () => {
      const clips = clipsFor(order).filter(sounding(draft.view));
      if (!clips.length) throw new Error("照片沒有聲音。");
      const targets = clips.filter(({ analysis }) => analysis.canMove);
      if (!targets.length) throw new Error("在電腦上鎖住了。");
      const { change } = order;
      draft.apply(targets.map(({ id, volume }) => ({ type: "set_clip_volume", clipId: id, volume: change === "mute" ? 0 : louder(volume, change, UNMUTED.clip) })));
      skip(clips.length - targets.length, "鎖住了，聲音沒有改");
    });
  }

  for (const order of of("voice").sort((a, b) => (a.clip ?? 0) - (b.clip ?? 0))) {
    await attempt([order], () => {
      const clips = order.clip ? clipsFor(order).filter((clip) => hasVoice(draft.view, clip)) : voicedClips(draft.view);
      if (!clips.length) throw new Error(order.clip ? "照片沒有聲音。" : "沒有影片、旁白，沒有聲音可以變。");
      const silent = clips.every(({ volume }) => volume <= 0);
      const { commands, locked } = changeVoices(clips, order.voice === "none" ? null : order.voice);
      if (!commands.length) throw new Error(locked === clips.length ? "在電腦上鎖住了。" : silent && order.voice === "none" ? "沒有變聲，是聲音關掉了：說「影片大聲一點」就會打開。" : "本來就是這樣。");
      draft.apply(commands);
      skip(locked, "鎖住了，聲音沒有變");
      if (silent) notes.push("影片的聲音是關掉的，聽不到變聲：說「影片大聲一點」就會打開。");
    });
  }

  // 好幾段都鎖住了：同一句說一次就好。
  const told = [...new Set(notes)];
  return done.length ? { doc: withoutNumbers(draft.doc), short, done, notes: told } : { doc, short: null, done, notes: told };
}

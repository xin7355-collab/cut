import { asObjects, graphicOwnJson, newGraphic, type GraphicAlign, type GraphicAnimation, type GraphicOwn, type GraphicView, type JsonObject, type NewGraphicFields, type ProjectView } from "@cut/project-adapter";
import type { EditCommand, GraphicInput, GraphicPatch } from "@cut/editor-core";
import type { Span } from "../state/selection";
import type { Measure } from "./captions";
import { BARELY_HIDDEN, hiddenShare, hidingSpot, WELL_HIDDEN, type Cover } from "./hideTitle";
import { anchorCentre, anchorOf, overlaps, regrowTitle, titleBox, titleSpot, type Anchor, type PlacedBox } from "./overlayPlace";
import type { Size } from "./placement";
import { mainEnd } from "./plan";
import { layoutTitle, type TitleText } from "./titles";

/** 字卡、貼圖、文字浮水印的樣式與範本，以及「改一個設定」要送出的修改（位置跟著重新量）。 */

const EPSILON = 1e-6;

/** 描邊、陰影、圓角都是字級的幾倍：改大小時整個一起放大，樣子不變。 */
export interface TitleLook {
  id: string;
  label: string;
  textColor: string;
  backgroundColor: string;
  accentColor: string;
  /** 文字後面墊一塊底色；沒有的話 backgroundColor 是描邊的顏色。 */
  panel: boolean;
  outline: number;
  shadow: number;
  corner: number;
}

/** 有底色的字卡手機不畫描邊；存著是因為電腦版 Editkin 沒有底色，會用同色的粗描邊畫出接近的樣子。 */
const PANEL = { panel: true, outline: 0.15, shadow: 0, corner: 0.18, accentColor: "#000000" } as const;
const OUTLINED = { panel: false, outline: 0.075, shadow: 0.03, corner: 0, accentColor: "#000000" } as const;

export const TITLE_LOOKS: readonly TitleLook[] = [
  { id: "white-outline", label: "白字黑邊", textColor: "#FFFFFF", backgroundColor: "#000000", ...OUTLINED },
  { id: "yellow-outline", label: "黃字黑邊", textColor: "#FFE14A", backgroundColor: "#000000", ...OUTLINED },
  { id: "white-on-red", label: "白字紅底", textColor: "#FFFFFF", backgroundColor: "#E02424", ...PANEL },
  { id: "black-on-yellow", label: "黑字黃底", textColor: "#111111", backgroundColor: "#FFD83D", ...PANEL },
  { id: "black-on-white", label: "黑字白底", textColor: "#111111", backgroundColor: "#FFFFFF", ...PANEL },
  { id: "white-on-blue", label: "白字藍底", textColor: "#FFFFFF", backgroundColor: "#1D4ED8", ...PANEL },
  { id: "white-on-dark", label: "白字、半透明黑底", textColor: "#FFFFFF", backgroundColor: "#000000A6", ...PANEL },
  { id: "white-plain", label: "白字、淡淡的陰影", textColor: "#FFFFFF", backgroundColor: "#000000", panel: false, outline: 0, shadow: 0.04, corner: 0, accentColor: "#00000099" },
];

const MARK: TitleLook = { id: "mark", label: "淡淡的白字", textColor: "#FFFFFFB3", backgroundColor: "#000000", panel: false, outline: 0, shadow: 0.04, corner: 0, accentColor: "#00000066" };
const STICKER: TitleLook = { id: "sticker", label: "貼圖", textColor: "#FFFFFF", backgroundColor: "#000000", panel: false, outline: 0, shadow: 0, corner: 0, accentColor: "#000000" };

export const TITLE_ANIMATIONS: ReadonlyArray<{ value: GraphicAnimation | "none"; label: string }> = [
  { value: "fade", label: "淡入" },
  { value: "slide_up", label: "由下往上滑入" },
  { value: "pop", label: "彈出" },
  { value: "spring_soft", label: "彈跳" },
  { value: "none", label: "直接出現（不要動畫）" },
];

const look = (id: string) => TITLE_LOOKS.find((item) => item.id === id)!;

export interface TitleTemplate {
  id: string;
  label: string;
  text: string;
  look: TitleLook;
  /** 字級：畫面短邊的幾成。 */
  size: number;
  anchor: Anchor;
  animation: GraphicAnimation;
  seconds: number;
  /** 放在哪個時間：播放頭、影片最後、整支都顯示。 */
  when: "playhead" | "ending" | "whole";
  /** 躲在人後面。 */
  under?: true;
}

export const TITLE_TEMPLATES: readonly TitleTemplate[] = [
  { id: "headline", label: "大標題", text: "大標題", look: look("yellow-outline"), size: 0.12, anchor: "top-center", animation: "pop", seconds: 3, when: "playhead" },
  { id: "behind", label: "大字躲在人後面", text: "夏天", look: look("white-plain"), size: 0.3, anchor: "top-center", animation: "fade", seconds: 4, when: "playhead", under: true },
  { id: "text", label: "一般文字", text: "輸入文字", look: look("white-outline"), size: 0.07, anchor: "middle-center", animation: "fade", seconds: 3, when: "playhead" },
  { id: "price", label: "價格", text: "只要 $199", look: look("white-on-red"), size: 0.12, anchor: "bottom-center", animation: "spring_soft", seconds: 4, when: "playhead" },
  { id: "contact", label: "聯絡資訊", text: "電話：\n地址：", look: look("white-on-dark"), size: 0.055, anchor: "bottom-center", animation: "slide_up", seconds: 5, when: "playhead" },
  { id: "thanks", label: "謝謝觀看（放在最後）", text: "謝謝觀看", look: look("white-outline"), size: 0.13, anchor: "middle-center", animation: "fade", seconds: 3, when: "ending" },
  { id: "mark", label: "文字浮水印（整支都顯示）", text: "@我的頻道", look: MARK, size: 0.045, anchor: "top-right", animation: "fade", seconds: 3, when: "whole" },
];

export const STICKERS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "👍", label: "👍 讚" }, { value: "❤️", label: "❤️ 愛心" }, { value: "😂", label: "😂 笑哭了" }, { value: "😍", label: "😍 好喜歡" },
  { value: "😮", label: "😮 驚訝" }, { value: "🔥", label: "🔥 火" }, { value: "🎉", label: "🎉 慶祝" }, { value: "⭐", label: "⭐ 星星" },
  { value: "👇", label: "👇 往下看" }, { value: "👉", label: "👉 往右看" }, { value: "✅", label: "✅ 打勾" }, { value: "❌", label: "❌ 打叉" }, { value: "💰", label: "💰 錢" },
];

/** 貼圖也是字卡（只有表情符號的那種）：畫面上要叫對名字。 */
export const titleNoun = (title: Pick<GraphicView, "kind">): string => (title.kind === "tag" ? "貼圖" : "字卡");

const DEFAULT_FONT = "Noto Sans TC";

const round = (value: number, digits = 2) => Number(value.toFixed(digits));

/** 套上樣式要寫的欄位：描邊最粗 30、陰影最深 40（Editkin 的上限）。 */
function lookFields(style: TitleLook, fontSize: number) {
  return {
    textColor: style.textColor,
    backgroundColor: style.backgroundColor,
    accentColor: style.accentColor,
    outlineWidth: Math.min(30, round(style.outline * fontSize)),
    shadowDepth: Math.min(40, round(style.shadow * fontSize)),
    cornerRadius: round(style.corner * fontSize),
  };
}

const sameColor = (a: string, b: string) => a.toUpperCase().replace(/FF$/, (alpha, at: number) => (at === 7 ? "" : alpha)) === b.toUpperCase();

/** 字卡現在是哪一種樣式；自己調過顏色的、貼圖、浮水印是 null。 */
export function lookOf(title: GraphicView): string | null {
  const panel = title.own?.panel ?? false;
  return TITLE_LOOKS.find((item) => item.panel === panel && sameColor(title.textColor, item.textColor) && sameColor(title.backgroundColor, item.backgroundColor)
    && (panel || (title.outlineWidth > 0) === (item.outline > 0)))?.id ?? null;
}

/** 從 at 開始放 seconds 秒，超出影片結尾的往前挪、再不夠就縮短；對齊到影格。 */
export function spanWithin(view: ProjectView, at: number, seconds: number): { timelineStart: number; duration: number } {
  const { fps } = view;
  const last = Math.max(1, Math.round(mainEnd(view) * fps));
  const frames = Math.min(last, Math.max(1, Math.round(seconds * fps)));
  const start = Math.min(Math.max(0, Math.round(at * fps)), last - frames);
  return { timelineStart: start / fps, duration: frames / fps };
}

export interface AddedTitle {
  command: EditCommand;
  id: string;
  span: Span;
  /** 放在畫面的哪裡。 */
  box: PlacedBox;
}

interface AddOptions {
  playhead: number;
  measure: Measure;
  /** 播放頭那一格人擋到哪裡：要躲在人後面的字照它擺。沒有人、還不知道就照範本的位置。 */
  cover?: Cover | null;
  newId?: () => string;
}

const defaultId = () => globalThis.crypto.randomUUID();

/**
 * 新字卡放哪裡：那段時間在預設的位置已經有別的字卡時讓開，疊在一起兩張都看不清楚。
 * 上面、中間的往下讓，下面的往上讓；整支都顯示的浮水印要留在角落，改找沒有字的角落。都沒有位置就照預設，讓使用者自己拖。
 */
function freeSpot(view: ProjectView, size: Size, anchor: Anchor, time: { timelineStart: number; duration: number }, whole: boolean, measure: Measure): { cx: number; cy: number } {
  const others = view.graphics
    .filter((title) => title.supported && title.start < time.timelineStart + time.duration - EPSILON && title.end > time.timelineStart + EPSILON)
    .map((title) => titleBox(title, view, measure));
  const at = (place: Anchor) => ({ width: size.width, height: size.height, rotation: 0, ...anchorCentre(place, size, 0, view) });
  const taken = (box: PlacedBox) => others.filter((other) => overlaps(box, other));
  if (whole) return [anchor, "bottom-right", "top-left", "bottom-left"].map((place) => at(place as Anchor)).find((box) => !taken(box).length) ?? at(anchor);
  const gap = 0.02 * shortSide(view);
  const upward = anchor.startsWith("bottom");
  let box = at(anchor);
  for (let hit = taken(box); hit.length; hit = taken(box)) {
    const cy = upward
      ? Math.min(...hit.map((other) => other.cy - other.height / 2)) - gap - size.height / 2
      : Math.max(...hit.map((other) => other.cy + other.height / 2)) + gap + size.height / 2;
    if (cy < size.height / 2 || cy > view.height - size.height / 2) return at(anchor);
    box = { ...box, cy };
  }
  return box;
}

function added(view: ProjectView, label: string, base: Omit<NewGraphicFields, "id" | "x" | "y" | "width" | "timelineStart" | "duration">, anchor: Anchor, time: { timelineStart: number; duration: number }, { measure, cover, newId = defaultId }: AddOptions): AddedTitle {
  const id = `graphic-${newId()}`;
  const text: TitleText = { ...base, x: 0, y: 0, width: 1, letterSpacing: 0, own: { align: base.own.align ?? "center", panel: base.own.panel ?? false, rotation: 0 } };
  const size = layoutTitle(text, view, measure);
  const { cx, cy } = (base.own.under && cover && hidingSpot(cover, size, view)) || freeSpot(view, size, anchor, time, base.own.whole === true, measure);
  const graphic = newGraphic({ ...base, id, ...time, ...titleSpot(size, cx, cy, view) });
  return { id, span: { start: time.timelineStart, duration: time.duration }, box: { cx, cy, width: size.width, height: size.height, rotation: 0 }, command: { type: "batch", label, commands: [{ type: "add_motion_graphic", graphic: graphic as GraphicInput }] } };
}

const alignFor = (anchor: Anchor): GraphicAlign => (anchor.endsWith("left") ? "left" : anchor.endsWith("right") ? "right" : "center");

const shortSide = (project: Size) => Math.min(project.width, project.height);

/** 大字最多排幾行、最小縮到畫面短邊的幾成：AI 寫的、用講的標題常有二三十個字，照原本的大小會蓋掉半個直式畫面。躲在人後面的盡量排成一行：兩行就有一行整個被擋住。 */
const BIG_LINES = 3;
const SMALLEST_BIG = 0.07;

/** 從 size（畫面短邊的幾成）往下找排得進 most 行的字級（專案像素）；使用者自己換的行照算。本來就不大的字不動。 */
function fittingSize(view: Size, words: string, panel: boolean, size: number, measure: Measure, most = BIG_LINES): number {
  const lines = (fontSize: number) => layoutTitle({
    text: words, x: 0, y: 0, width: 1, fontSize, fontFamily: DEFAULT_FONT, fontWeight: 700, letterSpacing: 0, outlineWidth: 0, shadowDepth: 0, cornerRadius: 0,
    textColor: "", backgroundColor: "", accentColor: "", own: { align: "center", panel, rotation: 0 },
  }, view, measure).lines.length;
  const allowed = Math.max(most, words.split("\n").length);
  const pixels = (share: number) => Math.round(share * shortSide(view));
  let share = size;
  while (share > SMALLEST_BIG + EPSILON && lines(pixels(share)) > allowed) share = Math.max(SMALLEST_BIG, share - 0.005);
  return pixels(share);
}

export function addTitle(view: ProjectView, template: TitleTemplate, words: string, options: AddOptions): AddedTitle {
  const fontSize = fittingSize(view, words, template.look.panel, template.size, options.measure, template.under ? 1 : BIG_LINES);
  const time = template.when === "playhead" ? spanWithin(view, options.playhead, template.seconds)
    : template.when === "ending" ? spanWithin(view, mainEnd(view), template.seconds)
      : { timelineStart: 0, duration: mainEnd(view) };
  const whole = template.when === "whole";
  return added(view, `加字卡：${template.label.replace(/（.*）/, "")}`, {
    name: template.label.replace(/（.*）/, ""),
    kind: "title",
    text: words.trim() ? words : template.text,
    fontSize,
    fontFamily: DEFAULT_FONT,
    fontWeight: 700,
    ...lookFields(template.look, fontSize),
    animation: template.animation,
    own: { align: alignFor(template.anchor), panel: template.look.panel, still: whole, under: template.under === true, whole },
  }, template.anchor, time, options);
}

const HEADLINE = TITLE_TEMPLATES.find(({ id }) => id === "headline")!;

/**
 * 影片開頭的大標題。開頭已經有一個就換掉它的字（位置照舊），不會兩個標題疊在一起；was 是被換掉的字。
 * 本來就是這幾個字時是 null。look：剪輯風格要的樣式，沒有就照範本（或原本）的。
 */
export function headline(view: ProjectView, words: string, look: TitleLook | null, options: Omit<AddOptions, "playhead">): { command: EditCommand; was: string | null } | null {
  const opening = view.graphics.filter(({ start }) => start < 0.5);
  if (opening.some(({ text }) => text === words)) return null;
  const old = opening.find((title) => title.supported && title.own && !title.whole && title.name === HEADLINE.label);
  if (!old) return { command: addTitle(view, look ? { ...HEADLINE, look } : HEADLINE, words, { playhead: 0, ...options }).command, was: null };
  const panel = look?.panel ?? old.own!.panel;
  // 大小沒有自己調過（跟著字數自動決定的）就重新決定；調過的照舊，新的字太長才縮小。
  const untouched = old.fontSize === fittingSize(view, old.text, old.own!.panel, HEADLINE.size, options.measure);
  const fontSize = fittingSize(view, words, panel, untouched ? HEADLINE.size : old.fontSize / shortSide(view), options.measure);
  const patch = titlePatch(old, { text: words, fontSize, ...(look ? { look } : {}) }, view, options.measure);
  return { command: { type: "batch", label: "改開頭的標題", commands: [{ type: "update_motion_graphic", graphicId: old.id, patch }] }, was: old.text };
}

/** 表情符號貼圖：就是一張只有表情符號、沒有描邊的字卡。 */
export function addSticker(view: ProjectView, emoji: string, options: AddOptions): AddedTitle {
  const fontSize = Math.round(0.22 * shortSide(view));
  return added(view, `加貼圖：${emoji}`, {
    name: "貼圖",
    kind: "tag",
    text: emoji,
    fontSize,
    fontFamily: DEFAULT_FONT,
    fontWeight: 700,
    ...lookFields(STICKER, fontSize),
    animation: "spring_soft",
    own: { align: "center" },
  }, "middle-center", spanWithin(view, options.playhead, 2), options);
}

/** 複製一張：時間、樣式都一樣，放在原本那張的下面（放不下就放上面），才看得出多了一張。 */
export function duplicateTitle(doc: JsonObject, view: Size, title: GraphicView, measure: Measure, newId: () => string = defaultId): AddedTitle | null {
  const original = asObjects(doc.motionGraphics)[title.index];
  if (!original) return null;
  const id = `graphic-${newId()}`;
  const box = titleBox(title, view, measure);
  const step = box.height + 0.15 * title.fontSize;
  const below = box.cy + step + box.height / 2 <= view.height;
  const cy = box.cy + (below ? step : -step);
  const graphic = { ...original, id, ...titleSpot(box, box.cx, cy, view) };
  return { id, span: title, box: { ...box, cy }, command: { type: "batch", label: `複製${titleNoun(title)}`, commands: [{ type: "add_motion_graphic", graphic: graphic as GraphicInput }] } };
}

/** 字卡面板上可以改的東西；沒寫的不動。 */
export interface TitleChange {
  text?: string;
  look?: TitleLook;
  /** 字級（專案像素）。 */
  fontSize?: number;
  fontFamily?: string;
  textColor?: string;
  backgroundColor?: string;
  rotation?: number;
  animation?: GraphicAnimation | "none";
  /** 躲在人後面。 */
  under?: boolean;
}

/** 還沒有手機設定的字卡（電腦加的）現在的樣子。 */
const PLAIN_OWN: GraphicOwn = { align: "left", panel: false, rotation: 0, still: false, under: false };

/** 改字、字級、樣式：連同重新量好的位置一起送，字卡才不會跑出畫面。沒有變的欄位不寫，什麼都沒變就是空的。 */
export function titlePatch(title: GraphicView, change: TitleChange, view: Size, measure: Measure): GraphicPatch {
  const fontSize = change.fontSize ?? title.fontSize;
  const k = fontSize / title.fontSize;
  const fields: Partial<GraphicView> = {
    text: change.text ?? title.text,
    fontSize,
    fontFamily: change.fontFamily ?? title.fontFamily,
    ...(k !== 1 ? { outlineWidth: Math.min(30, round(title.outlineWidth * k)), shadowDepth: Math.min(40, round(title.shadowDepth * k)), cornerRadius: round(title.cornerRadius * k) } : {}),
    ...(change.look ? lookFields(change.look, fontSize) : {}),
    ...(change.textColor ? { textColor: change.textColor } : {}),
    ...(change.backgroundColor ? { backgroundColor: change.backgroundColor } : {}),
    ...(change.animation && change.animation !== "none" ? { animation: change.animation } : {}),
  };
  const before = title.own ?? PLAIN_OWN;
  const own: GraphicOwn = {
    align: before.align,
    panel: change.look ? change.look.panel : before.panel,
    rotation: change.rotation ?? before.rotation,
    still: change.animation ? change.animation === "none" : before.still,
    under: change.under ?? before.under,
  };
  // 電腦版建立的字卡沒有 cut：只改字、字級時不要幫它加上，電腦版才會照原本的方式排。
  const needsOwn = title.own !== null || own.panel || own.rotation !== 0 || own.still || own.under;
  const next: GraphicView = { ...title, ...fields, own: needsOwn ? own : null };
  const patch: GraphicPatch = { ...regrowTitle(title, next, view, measure) };
  for (const [key, value] of Object.entries(fields)) if (value !== title[key as keyof GraphicView]) patch[key] = value as string | number;
  const cut = graphicOwnJson({ ...own, whole: title.whole });
  if (needsOwn && !(title.own && JSON.stringify(cut) === JSON.stringify(graphicOwnJson({ ...title.own, whole: title.whole })))) patch.cut = cut;
  for (const key of ["x", "y", "width"] as const) if (patch[key] === title[key]) delete patch[key];
  return patch;
}

/**
 * 打開「躲在人後面」。cover：播放頭這一格人擋到哪裡；沒有人、還不知道是 null。
 * 現在的位置剛好擋住一點就不動；碰不到人、被擋住太多才搬到頭頂的高度——搬過去反而擋住更多的話也不搬。
 */
export function hideTitlePatch(title: GraphicView, cover: Cover | null, view: Size, measure: Measure): GraphicPatch {
  const patch = titlePatch(title, { under: true }, view, measure);
  if (!cover) return patch;
  // 電腦版加的字卡打開之後改成手機的排法，要用改過的來量。
  const block = layoutTitle({ ...title, own: title.own ?? PLAIN_OWN }, view, measure);
  const spot = hidingSpot(cover, block, view);
  if (!spot) return patch;
  const now = titleBox(title, view, measure);
  const hidden = hiddenShare(cover, now, view);
  const there = hiddenShare(cover, { ...now, width: block.width, height: block.height, ...spot }, view);
  return hidden >= BARELY_HIDDEN && hidden <= Math.max(WELL_HIDDEN, there) ? patch : { ...patch, ...titleSpot(block, spot.cx, spot.cy, view) };
}

/** 放到九宮格的某一格；多行字的對齊跟著左、中、右。 */
export function anchorTitlePatch(title: GraphicView, anchor: Anchor, view: Size, measure: Measure): GraphicPatch {
  const own = title.own && { ...title.own, align: alignFor(anchor) };
  const box = titleBox({ ...title, own }, view, measure);
  const { cx, cy } = anchorCentre(anchor, box, box.rotation, view);
  return { ...titleSpot(box, cx, cy, view), ...(own ? { cut: graphicOwnJson({ ...own, whole: title.whole }) } : {}) };
}

export function moveTitlePatch(title: GraphicView, dx: number, dy: number, view: Size, measure: Measure): GraphicPatch {
  const box = titleBox(title, view, measure);
  return { ...titleSpot(box, box.cx + dx, box.cy + dy, view) };
}

/** 整支都顯示：時間由指令自己對齊主畫面；取消時從播放頭起放 3 秒。 */
export function wholeTitlePatch(view: ProjectView, title: GraphicView, whole: boolean, playhead: number): GraphicPatch {
  const own = title.own ?? PLAIN_OWN;
  return whole
    ? { timelineStart: 0, duration: mainEnd(view), cut: graphicOwnJson({ ...own, whole: true }) }
    : { ...spanWithin(view, playhead, 3), cut: graphicOwnJson(own) };
}

/**
 * 換畫面比例後，手機加的字卡要跟著改（接在 set_project_resolution 後面）：那個指令照「高度」縮放，
 * 直式換橫式會只剩一半多一點，這裡改成照短邊；在九宮格上的維持同一格，自己拖過的維持相對位置。
 * 電腦版加的字卡不動，照 Editkin 自己的規則。
 */
export function reframeTitles(view: ProjectView, next: Size, measure: Measure): EditCommand[] {
  const k = shortSide(next) / shortSide(view);
  return view.graphics.filter((title) => title.supported && title.own).map((title): EditCommand => {
    const box = titleBox(title, view, measure);
    const scaled: GraphicView = {
      ...title,
      fontSize: Math.max(1, Math.round(title.fontSize * k)),
      letterSpacing: round(title.letterSpacing * k),
      outlineWidth: Math.min(30, round(title.outlineWidth * k)),
      shadowDepth: Math.min(40, round(title.shadowDepth * k)),
      cornerRadius: round(title.cornerRadius * k),
    };
    const size = layoutTitle(scaled, next, measure);
    const anchor = anchorOf(box, view);
    const { cx, cy } = anchor ? anchorCentre(anchor, size, box.rotation, next) : { cx: (box.cx / view.width) * next.width, cy: (box.cy / view.height) * next.height };
    const { fontSize, letterSpacing, outlineWidth, shadowDepth, cornerRadius } = scaled;
    return { type: "update_motion_graphic", graphicId: title.id, patch: { fontSize, letterSpacing, outlineWidth, shadowDepth, cornerRadius, ...titleSpot(size, cx, cy, next) } };
  });
}

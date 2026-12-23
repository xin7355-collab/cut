import type { ProjectView } from "@cut/project-adapter";
import type { EditCommand, KeepRange } from "@cut/editor-core";
import {
  MAX_LINE_CHARS, MAX_LINES, MAX_PART_CHARS, PROTOCOL_VERSION, TARGET_SECONDS, charCount, truncateChars,
  type DirectorStyle, type PlanReply, type PlanRequest,
} from "@cut/director-protocol";
import { graphicShiftCommands } from "./cutShift";
import { SKIP_TEXT, cutCommands, cutsOf, silenceTargets, type SilenceTarget, type TimeRange } from "./silence";

/**
 * AI 剪輯導演：規則部分（Node 可測）。
 *
 * 流程：字幕當逐字稿 → 本機規則（重講、只有語助詞）＋（選用）雲端 AI 挑段落 → 使用者逐句勾選 → 換算成剪輯指令。
 * - AI 只回「剪掉第幾句」：剪哪裡由這裡用字幕時間算，AI 寫錯也剪不到別的地方。
 * - 剪的動作和「自動剪掉空白」一樣是 smart_cut_clip（共用 silence.ts 的 cutCommands，轉場的處理也一樣），
 *   整批包成一次可以復原的動作；整個片段都要剪掉時改成刪字幕＋波紋刪除（smart_cut_clip 至少要留一段）。
 * - 能不能剪的規則和自動剪空白相同（疊了背景音樂、有動畫、轉場不完整的不剪），不能剪的句子列出原因，不默默略過。
 */

export interface Line {
  id: string;
  start: number;
  end: number;
  text: string;
}

export type VerdictSource = "local" | "ai";

export interface Verdict {
  reason: string;
  source: VerdictSource;
}

const EPSILON = 1e-6;
/** 剪掉的句子和留下的句子之間，各留多少停頓：太貼會吃掉字頭字尾，太鬆節奏拖。 */
export const PAUSE_SECONDS = 0.25;
/** 剪掉的句子前後的空檔最多往外多剪幾秒：句子之間的長空檔可能是沒講話的畫面（風景），不要整段吃掉（那是「剪空白」的工作）。 */
export const MAX_EXTEND_SECONDS = 1;
/** 重講通常緊接著講：隔太久的相似句子比較可能是刻意的重複（例如結尾再強調一次）。 */
export const RETAKE_GAP_SECONDS = 8;
/** 隔這麼近、用字又有六成一樣，才算重講；不然要七成一樣。 */
const RETAKE_CLOSE_SECONDS = 2;

export const LOCAL_REASONS = {
  filler: "只有語助詞",
  empty: "沒有文字內容",
  retake: "重講：留下後面那次",
} as const;

/** 字幕就是逐字稿：照時間排好，沒有文字或長度是 0 的不算。 */
export function transcriptOf(view: ProjectView): Line[] {
  return view.captions
    .filter((caption) => caption.text.trim().length > 0 && caption.end - caption.start > EPSILON)
    .map((caption) => ({ id: caption.id, start: caption.start, end: caption.end, text: caption.text.trim() }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
}

/** 比對用：全形轉半形、英文轉小寫，只留文字與數字（去掉標點、空白、emoji）。 */
export function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * 語助詞：整句只有這些就建議剪掉。「這個」「好」「對」不算（可能是在指東西、在回答），寧可少剪。
 * 由長到短比對，「那個那個」也算。
 */
const FILLERS = ["那個", "然後", "就是", "嗯", "呃", "額", "啊", "欸", "誒", "唉", "哎", "喔", "哦", "噢", "呀", "呣"].sort((a, b) => b.length - a.length);

export function fillerReason(text: string): string | null {
  let rest = normalize(text);
  if (!rest) return LOCAL_REASONS.empty;
  while (rest) {
    const filler = FILLERS.find((item) => rest.startsWith(item));
    if (!filler) return null;
    rest = rest.slice(filler.length);
  }
  return LOCAL_REASONS.filler;
}

function bigrams(text: string): Map<string, number> {
  const chars = Array.from(text);
  const counts = new Map<string, number>();
  for (let index = 0; index + 1 < chars.length; index += 1) {
    const pair = chars[index]! + chars[index + 1]!;
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return counts;
}

/** 兩句用字有多像（0～1）：相鄰兩字的組合重疊多少（Dice 係數），中文不用斷詞也能比。 */
export function similarity(a: string, b: string): number {
  const left = bigrams(a);
  const right = bigrams(b);
  const total = [...left.values()].reduce((sum, count) => sum + count, 0) + [...right.values()].reduce((sum, count) => sum + count, 0);
  if (!total) return a === b ? 1 : 0;
  let shared = 0;
  for (const [pair, count] of left) shared += Math.min(count, right.get(pair) ?? 0);
  return (2 * shared) / total;
}

const NUMERALS = /[0-9零一二三四五六七八九十百千兩]/u;

/** 兩句不一樣的字裡有數字：多半是「第一個重點」「第二個重點」這種列舉，不是重講。 */
function differsByNumber(a: string, b: string): boolean {
  const left = new Set(Array.from(a));
  const right = new Set(Array.from(b));
  return [...left].some((char) => !right.has(char) && NUMERALS.test(char)) || [...right].some((char) => !left.has(char) && NUMERALS.test(char));
}

/** 前一句是不是後一句的重講：講到一半停下來重講（前一句是後一句的開頭），或整句幾乎一樣地再講一次。 */
export function isRetake(earlier: string, later: string, gapSeconds: number): boolean {
  const a = normalize(earlier);
  const b = normalize(later);
  const lengthA = charCount(a);
  const lengthB = charCount(b);
  if (lengthA < 2 || gapSeconds > RETAKE_GAP_SECONDS) return false;
  if (lengthB >= lengthA + 2 && b.startsWith(a)) return true;
  if (Math.min(lengthA, lengthB) < 4 || Math.min(lengthA, lengthB) / Math.max(lengthA, lengthB) < 0.6) return false;
  if (differsByNumber(a, b)) return false;
  const score = similarity(a, b);
  return score >= 0.7 || (score >= 0.6 && gapSeconds <= RETAKE_CLOSE_SECONDS);
}

/** 本機規則（不用網路、不花額度）：只有語助詞的句子、講錯重講的前一次。 */
export function localVerdicts(lines: readonly Line[]): Map<string, Verdict> {
  const verdicts = new Map<string, Verdict>();
  lines.forEach((line, index) => {
    const filler = fillerReason(line.text);
    if (filler) {
      verdicts.set(line.id, { reason: filler, source: "local" });
      return;
    }
    // 跟下一句有內容的比（中間夾著「嗯」也算緊接著重講）。
    for (const next of lines.slice(index + 1)) {
      const gap = next.start - line.end;
      if (gap > RETAKE_GAP_SECONDS) break;
      if (fillerReason(next.text)) continue;
      if (isRetake(line.text, next.text, gap)) verdicts.set(line.id, { reason: LOCAL_REASONS.retake, source: "local" });
      break;
    }
  });
  return verdicts;
}

/** 合併幾份建議：同一句都被建議剪掉時，用前面那份的原因（介面把本機規則放前面：「重講：留下後面那次」比 AI 的一句話具體）。 */
export function mergeVerdicts(...sources: ReadonlyArray<ReadonlyMap<string, Verdict>>): Map<string, Verdict> {
  const merged = new Map<string, Verdict>();
  for (const source of sources) for (const [id, verdict] of source) if (!merged.has(id)) merged.set(id, verdict);
  return merged;
}

export interface PlanPart {
  lines: Line[];
  request: PlanRequest;
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * 切成要送給 AI 的幾段：每段的句數、字數不超過約定的上限（Groq 免費方案每分鐘 8K tokens）。
 * 有目標長度時，按每段講話的長度分配，例如 60 秒的目標、兩段各講 3 分鐘與 1 分鐘 → 45 秒與 15 秒。
 */
export function planParts(lines: readonly Line[], style: DirectorStyle, targetSeconds: number | null): PlanPart[] {
  const groups: Line[][] = [];
  let current: Line[] = [];
  let chars = 0;
  for (const line of lines) {
    const length = charCount(truncateChars(line.text, MAX_LINE_CHARS));
    if (current.length && (current.length >= MAX_LINES || chars + length > MAX_PART_CHARS)) {
      groups.push(current);
      current = [];
      chars = 0;
    }
    current.push(line);
    chars += length;
  }
  if (current.length) groups.push(current);
  const spoken = (group: readonly Line[]) => group.reduce((sum, line) => sum + (line.end - line.start), 0);
  const total = spoken(lines);
  return groups.map((group, index) => {
    const share = targetSeconds === null || total <= 0 ? null : (targetSeconds * spoken(group)) / total;
    return {
      lines: group,
      request: {
        v: PROTOCOL_VERSION,
        style,
        target: share === null ? null : Math.min(TARGET_SECONDS.max, Math.max(TARGET_SECONDS.min, roundTenth(share))),
        part: { index: index + 1, count: groups.length },
        lines: group.map((line, lineIndex) => ({ n: lineIndex + 1, d: roundTenth(line.end - line.start), t: truncateChars(line.text, MAX_LINE_CHARS) })),
      },
    };
  });
}

/** AI 回的「剪掉第幾句到第幾句」換回字幕 id。編號已在 parsePlanReply 檢查過；這裡再防一次超出範圍。 */
export function aiVerdicts(part: PlanPart, reply: PlanReply): Map<string, Verdict> {
  const verdicts = new Map<string, Verdict>();
  for (const range of reply.remove) {
    for (let n = range.from; n <= range.to; n += 1) {
      const line = part.lines[n - 1];
      if (line) verdicts.set(line.id, { reason: range.why || "AI 建議剪掉", source: "ai" });
    }
  }
  return verdicts;
}

export interface BlockedLine {
  line: Line;
  reason: string;
}

export interface DirectorCut {
  /** 會剪掉的句子（照時間排）。 */
  lines: Line[];
  /** 勾了但剪不了的句子與原因。 */
  blocked: BlockedLine[];
  /** 時間軸上會被剪掉的範圍（剪之前的時間）：畫在時間軸上讓使用者先看。 */
  removedRanges: TimeRange[];
  removedSeconds: number;
  command: EditCommand | null;
}

/** 能不能剪：和自動剪空白同一套規則。靜音的片段一樣可以照字幕剪（剪空白要聽聲音才跳過它）。 */
function cutTargets(view: ProjectView): SilenceTarget[] {
  return silenceTargets(view).map((target) => (target.skip === "muted" ? { ...target, skip: null } : target));
}

function defaultId(): string {
  return globalThis.crypto.randomUUID();
}

/** 一段連續要剪的句子，往前後的停頓多剪一點（各留 PAUSE_SECONDS），但不碰到留下的句子。 */
function cutRange(lines: readonly Line[], first: number, last: number, duration: number): TimeRange {
  const a = lines[first]!;
  const b = lines[last]!;
  const lower = first > 0 ? lines[first - 1]!.end : 0;
  const upper = last + 1 < lines.length ? lines[last + 1]!.start : duration;
  const extend = (gap: number) => Math.min(MAX_EXTEND_SECONDS, Math.max(0, gap - PAUSE_SECONDS));
  return {
    start: Math.max(lower, a.start - extend(a.start - lower)),
    end: Math.min(upper, b.end + extend(upper - b.end)),
  };
}

function complement(removals: readonly TimeRange[], duration: number, minimum: number): KeepRange[] {
  const keep: KeepRange[] = [];
  let cursor = 0;
  for (const removal of [...removals].sort((a, b) => a.start - b.start)) {
    if (removal.start - cursor >= minimum) keep.push({ start: cursor, end: removal.start });
    cursor = Math.max(cursor, removal.end);
  }
  if (duration - cursor >= minimum) keep.push({ start: cursor, end: duration });
  return keep;
}

/**
 * 勾選的句子換算成剪輯指令。label：復原按鈕上顯示的名稱。
 * newId：有轉場的片段剪開後新小段的 id（測試時給固定的）。
 */
export function planDirectorCuts(view: ProjectView, lines: readonly Line[], removeIds: ReadonlySet<string>, label: string, newId: () => string = defaultId): DirectorCut {
  const fps = view.fps;
  const minimum = 1 / fps;
  const targets = cutTargets(view);
  const blocked: BlockedLine[] = [];
  const applied: Line[] = [];
  const removedRanges: TimeRange[] = [];
  const removalsByClip = new Map<string, TimeRange[]>();

  for (let first = 0; first < lines.length; first += 1) {
    if (!removeIds.has(lines[first]!.id)) continue;
    let last = first;
    while (last + 1 < lines.length && removeIds.has(lines[last + 1]!.id)) last += 1;
    const run = lines.slice(first, last + 1);
    const range = cutRange(lines, first, last, view.duration);
    first = last;
    const overlapping = targets.filter(({ clip }) => clip.start < range.end - EPSILON && range.start < clip.end - EPSILON);
    const skip = overlapping.find((target) => target.skip)?.skip;
    const reason = range.end - range.start < minimum ? "和前後的字幕重疊，剪不出來"
      : !overlapping.length ? "這段時間主畫面軌上沒有片段"
        : skip ? SKIP_TEXT[skip] : null;
    if (reason) {
      blocked.push(...run.map((line) => ({ line, reason })));
      continue;
    }
    for (const { clip } of overlapping) {
      const start = Math.max(range.start, clip.start) - clip.start;
      const end = Math.min(range.end, clip.end) - clip.start;
      removalsByClip.set(clip.id, [...(removalsByClip.get(clip.id) ?? []), { start, end }]);
    }
    applied.push(...run);
    removedRanges.push(range);
  }

  const commands: EditCommand[] = [];
  const cuts: TimeRange[] = [];
  const deletedCaptions = new Set<string>();
  let removedSeconds = 0;
  for (const { clip } of targets) {
    const removals = removalsByClip.get(clip.id);
    if (!removals) continue;
    const keepRanges = complement(removals, clip.duration, minimum);
    removedSeconds += clip.duration - keepRanges.reduce((sum, range) => sum + range.end - range.start, 0);
    if (keepRanges.length) {
      commands.push(...cutCommands(clip, keepRanges, newId));
      cuts.push(...cutsOf(clip, keepRanges));
      continue;
    }
    cuts.push({ start: clip.start, end: clip.end });
    // 整個片段都剪掉：smart_cut_clip 至少要留一段，改成先刪掉片段上要剪的字幕、再波紋刪除（後面的片段與字幕往前補）。
    for (const line of applied) {
      if (line.start < clip.end - EPSILON && clip.start < line.end - EPSILON && !deletedCaptions.has(line.id)) {
        deletedCaptions.add(line.id);
        commands.push({ type: "delete_caption", captionId: line.id });
      }
    }
    commands.push({ type: "ripple_delete_clip", clipId: clip.id });
  }
  commands.push(...graphicShiftCommands(view, cuts));

  return {
    lines: applied,
    blocked,
    removedRanges,
    removedSeconds,
    command: commands.length ? { type: "batch", label, commands } : null,
  };
}

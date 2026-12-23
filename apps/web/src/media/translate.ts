import type { EditCommand } from "@cut/editor-core";
import {
  charCount, MAX_PARTS, MAX_TRANSLATE_CHARS, MAX_TRANSLATE_LINES, MAX_TRANSLATE_PART_CHARS, parseTranslateReply, PROTOCOL_VERSION, TRANSLATE_LANGUAGES,
  type TranslateLanguage, type TranslateRequest,
} from "@cut/director-protocol";
import type { CaptionView, ProjectView } from "@cut/project-adapter";
import { askInParts, groupLines, type AskOptions, type AskSummary, type ServiceSettings } from "./aiService";

/** AI 翻譯成雙語字幕：翻譯放在字幕的第二行（Editkin 本來就有的 caption.translation）。 */

export const LANGUAGE_CHOICES = Object.entries(TRANSLATE_LANGUAGES).map(([value, { label }]) => ({ value: value as TranslateLanguage, label }));

/** 專案裡的語言代號 → 中文名稱；不認得的照原樣。 */
export function languageLabel(code: string): string {
  return LANGUAGE_CHOICES.find((language) => language.value === code)?.label ?? code;
}

type Line = Pick<CaptionView, "id" | "text" | "start" | "end">;

export interface TranslatePart {
  lines: Line[];
  request: TranslateRequest;
}

/** 還沒有這種語言的翻譯。 */
export function needsTranslation(caption: Pick<CaptionView, "translation">, to: TranslateLanguage): boolean {
  return !caption.translation?.text.trim() || caption.translation.language !== to;
}

export interface TranslateJob {
  parts: TranslatePart[];
  /** 太長、沒辦法送的句數。 */
  tooLong: number;
  /** 這次的上限以外、下次再翻的句數。 */
  left: number;
}

/** 照時間排好、分成一段一段。同一句話常常斷在好幾行字幕，照順序送 AI 才看得懂前後文。 */
export function translateJob(captions: readonly CaptionView[], to: TranslateLanguage): TranslateJob {
  const lines = captions.map(({ id, text, start, end }): Line => ({ id, text: text.trim(), start, end })).filter((line) => line.text).sort((a, b) => a.start - b.start);
  const sendable = lines.filter((line) => charCount(line.text) <= MAX_TRANSLATE_CHARS);
  const groups = groupLines(sendable, MAX_TRANSLATE_LINES, MAX_TRANSLATE_PART_CHARS, (line) => line.text);
  const now = groups.slice(0, MAX_PARTS);
  return {
    parts: now.map((group, index) => ({
      lines: group,
      request: { v: PROTOCOL_VERSION, to, part: { index: index + 1, count: now.length }, lines: group.map((line, position) => ({ n: position + 1, t: line.text })) },
    })),
    tooLong: lines.length - sendable.length,
    left: groups.slice(MAX_PARTS).reduce((sum, group) => sum + group.length, 0),
  };
}

/** 翻好的一句；source 是送出去時的字幕，用來確認翻的時候沒有被改掉。 */
export interface Translated {
  id: string;
  source: string;
  text: string;
}

/** 一段一段請 AI 翻；翻好的一段馬上給 onLines，取消或斷線時前面翻好的還在。 */
export function askTranslation(
  settings: ServiceSettings, to: TranslateLanguage, parts: readonly TranslatePart[], onLines: (lines: Translated[]) => void, options: AskOptions = {},
): Promise<AskSummary> {
  return askInParts(settings, {
    path: "/translate",
    result: "翻譯",
    read: (reply, part: TranslatePart) => parseTranslateReply(JSON.stringify(reply), to, part.lines.length),
    onReply: (part, { lines }) => onLines(lines.map(({ n, t }) => ({ id: part.lines[n - 1]!.id, source: part.lines[n - 1]!.text, text: t }))),
  }, parts, options);
}

export interface TranslationPlan {
  command: EditCommand | null;
  applied: number;
  /** 翻的時候被刪掉或改過字的句數：翻譯對不上了，不套。 */
  changed: number;
}

/** 翻好的放進第二行，一筆可以復原的修改。 */
export function translationPlan(view: ProjectView, to: TranslateLanguage, translated: readonly Translated[]): TranslationPlan {
  const current = new Map(view.captions.map((caption) => [caption.id, caption.text.trim()]));
  const usable = translated.filter((line) => current.get(line.id) === line.source);
  const commands = usable.map((line): EditCommand => ({ type: "update_caption", captionId: line.id, patch: { translation: { text: line.text, language: to } } }));
  return { command: commands.length ? { type: "batch", label: `翻譯成${languageLabel(to)}`, commands } : null, applied: usable.length, changed: translated.length - usable.length };
}

/** 拿掉全部的第二行。 */
export function clearTranslations(view: ProjectView): EditCommand | null {
  const commands = view.captions.filter((caption) => caption.translation).map((caption): EditCommand => ({ type: "update_caption", captionId: caption.id, patch: { translation: null } }));
  return commands.length ? { type: "batch", label: "拿掉全部翻譯", commands } : null;
}

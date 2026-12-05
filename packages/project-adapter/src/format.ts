import { isFiniteNumber, isObject, utf8ByteLength, type JsonObject, type JsonValue } from "./json";

export const EDITKIN_FILE_SUFFIX = ".editkin.json";
export const EDITKIN_LEGACY_SUFFIX = ".haoedit.json";
/** Editkin 0.15 projectFiles.ts 的 PROJECT_MAX_BYTES；超過它 Editkin 自己也拒讀，手機更不該硬吞。 */
export const PROJECT_MAX_BYTES = 64 * 1024 * 1024;
/** 公開原始碼（0.15.0-preview.20261029）認得的最新 schemaVersion。 */
export const LATEST_KNOWN_SCHEMA = 8;

/**
 * legacy：1–7，Editkin 開檔時會自己升級。
 * known：8，公開原始碼完整認得。
 * newer：大於 8，0.31 之後的閉源版可能產生；只改確定看得懂的欄位。
 * unknown：沒有數字 schemaVersion 但結構像 Editkin；只給看不給改。
 */
export type SchemaStatus = "legacy" | "known" | "newer" | "unknown";

export interface TextFormatting {
  indent: number | string;
  eol: "\n" | "\r\n";
  trailingNewline: boolean;
  bom: boolean;
}

/** Editkin 0.15 寫檔：`${JSON.stringify(saved, null, 2)}\n`（projectFiles.ts writeProjectFileAtomic）。 */
export const EDITKIN_FORMATTING: TextFormatting = { indent: 2, eol: "\n", trailingNewline: true, bom: false };

export interface ParsedEditkin {
  ok: true;
  doc: JsonObject;
  formatting: TextFormatting;
  schemaVersion: number | null;
  schemaStatus: SchemaStatus;
  /** 原樣解析後再輸出是否與原檔逐位元組相同；不同代表檔案不是 0.15 的寫法產生的（可能是新版或被其他工具改過）。 */
  roundTripExact: boolean;
  roundTripDifference?: LineDifference;
  byteLength: number;
  warnings: string[];
}

export interface ParseFailure {
  ok: false;
  code: "TOO_LARGE" | "NOT_JSON" | "NOT_OBJECT" | "NOT_EDITKIN";
  message: string;
}

export interface LineDifference {
  line: number;
  original: string;
  ours: string;
}

export function detectFormatting(text: string): TextFormatting {
  const bom = text.charCodeAt(0) === 0xfeff;
  const body = bom ? text.slice(1) : text;
  const eol: "\n" | "\r\n" = body.includes("\r\n") ? "\r\n" : "\n";
  const trailingNewline = body.endsWith("\n");
  const match = /^[{[]\r?\n([ \t]+)\S/.exec(body);
  let indent: number | string = 0;
  if (match?.[1]) indent = /^ +$/.test(match[1]) ? match[1].length : match[1];
  return { indent, eol, trailingNewline, bom };
}

export function serializeEditkin(doc: JsonValue, formatting: TextFormatting = EDITKIN_FORMATTING): string {
  let output = JSON.stringify(doc, null, formatting.indent);
  // JSON.stringify 會把字串內的換行跳脫成 \n，所以這裡換掉的只會是排版用的換行。
  if (formatting.eol === "\r\n") output = output.replace(/\n/g, "\r\n");
  if (formatting.trailingNewline) output += formatting.eol;
  if (formatting.bom) output = `﻿${output}`;
  return output;
}

export function firstLineDifference(original: string, ours: string): LineDifference | undefined {
  if (original === ours) return undefined;
  const left = original.split("\n");
  const right = ours.split("\n");
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) {
      const clip = (value: string | undefined) => (value === undefined ? "（檔案結尾）" : value.length > 160 ? `${value.slice(0, 160)}…` : value);
      return { line: index + 1, original: clip(left[index]), ours: clip(right[index]) };
    }
  }
  return { line: length, original: "", ours: "" };
}

export function schemaStatusOf(value: JsonValue | undefined): { schemaVersion: number | null; status: SchemaStatus } {
  if (!isFiniteNumber(value) || !Number.isInteger(value)) return { schemaVersion: null, status: "unknown" };
  if (value >= 1 && value < LATEST_KNOWN_SCHEMA) return { schemaVersion: value, status: "legacy" };
  if (value === LATEST_KNOWN_SCHEMA) return { schemaVersion: value, status: "known" };
  if (value > LATEST_KNOWN_SCHEMA) return { schemaVersion: value, status: "newer" };
  return { schemaVersion: value, status: "unknown" };
}

export function parseEditkinText(text: string, maxBytes = PROJECT_MAX_BYTES): ParsedEditkin | ParseFailure {
  // 先用字元數擋：每個字元至少 1 位元組，超過上限就不必再算。
  if (text.length > maxBytes) return tooLarge(maxBytes);
  const byteLength = utf8ByteLength(text);
  if (byteLength > maxBytes) return tooLarge(maxBytes);
  let doc: unknown;
  try {
    doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    return {
      ok: false,
      code: "NOT_JSON",
      message: `這不是有效的 JSON 檔（${error instanceof Error ? error.message : String(error)}）。請確認選的是 Editkin 存的 .editkin.json，而不是影片或其他檔案。`,
    };
  }
  if (!isObject(doc)) {
    return { ok: false, code: "NOT_OBJECT", message: "檔案內容不是專案物件。請選 Editkin 存的 .editkin.json。" };
  }
  const missing: string[] = [];
  if (!Array.isArray(doc.tracks)) missing.push("tracks（軌道）");
  if (!Array.isArray(doc.assets)) missing.push("assets（素材）");
  if (!isFiniteNumber(doc.fps)) missing.push("fps（影格率）");
  if (missing.length) {
    return {
      ok: false,
      code: "NOT_EDITKIN",
      message: `看起來不是 Editkin 專案：缺少 ${missing.join("、")}。若這是 Editkin 新版存的檔，請按「複製格式報告」傳給開發者（報告不含任何內容）。`,
    };
  }
  const { schemaVersion, status } = schemaStatusOf(doc.schemaVersion);
  const formatting = detectFormatting(text);
  const again = serializeEditkin(doc, formatting);
  const roundTripExact = again === text;
  const warnings: string[] = [];
  if (status === "newer") warnings.push(`schemaVersion ${schemaVersion} 比公開原始碼認得的 ${LATEST_KNOWN_SCHEMA} 新：只改看得懂的欄位，其他原封保留。`);
  if (status === "unknown") warnings.push("找不到數字 schemaVersion：先只提供檢視，不提供修改。");
  if (status === "legacy") warnings.push(`schemaVersion ${schemaVersion} 是舊格式：Editkin 開檔時會自動升級；建議先用 Editkin 開啟並另存一次再接力。`);
  if (!roundTripExact) warnings.push("原檔排版與標準寫法不同：匯出時會沿用原檔縮排與換行，但仍可能有少量排版差異（內容不變）。");
  const result: ParsedEditkin = { ok: true, doc, formatting, schemaVersion, schemaStatus: status, roundTripExact, byteLength, warnings };
  if (!roundTripExact) {
    const difference = firstLineDifference(text, again);
    if (difference) result.roundTripDifference = difference;
  }
  return result;
}

function tooLarge(maxBytes: number): ParseFailure {
  return {
    ok: false,
    code: "TOO_LARGE",
    message: `專案檔超過 ${Math.floor(maxBytes / 1024 / 1024)} MiB（Editkin 自己的上限）。請確認選的是 .editkin.json 專案檔，不是影片。`,
  };
}

/** 檔名主幹：拿掉 Windows／macOS 不允許的字元（專案名稱常有「12/5」這種斜線），太長截斷，空的給預設名。 */
export function safeFileStem(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").trim().slice(0, 80) || "未命名影片";
}

/** 匯出檔名：沿用 Editkin 0.33「名稱（找回的舊版 年月日-時分）.editkin.json」的命名習慣，避免蓋掉電腦上的原檔。 */
export function relayFileName(projectName: string, at: Date): string {
  const safe = safeFileStem(projectName);
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  return `${safe}（接力 ${stamp}）${EDITKIN_FILE_SUFFIX}`;
}

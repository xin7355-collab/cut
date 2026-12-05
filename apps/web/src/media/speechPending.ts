/**
 * 自動字幕「跑到哪裡」與上次的設定，記在手機上（localStorage）。
 *
 * 為什麼要記「跑到哪裡」：iPhone 記憶體不夠時，系統會直接把網頁關掉（Safari 重新載入網頁），
 * 網頁自己來不及說什麼。辨識中每換一段就記一筆，做完、失敗、取消都清掉；
 * 下次打開時還在，就代表上次在那一段被關掉了——拿來說明原因、自動換成比較省記憶體的設定。
 */
import {
  ASR_MODELS, SPEECH_LANGUAGES, type AsrDevice, type AsrDeviceChoice, type AsrModelId, type CrashRecord, type SpeechLanguage, type SpeechStage,
} from "./speech";

export const PENDING_KEY = "cut.autoCaptions.pending";
export const SETTINGS_KEY = "cut.autoCaptions.settings";

export interface PendingRun extends CrashRecord {
  v: 2;
  /** 開始辨識時的網站版本（回報用：網站可能已經更新）。 */
  version: string;
  startedAt: number;
  updatedAt: number;
  /** 下載到第幾個檔。 */
  file?: { index: number; count: number };
  /** 使用者自己離開網頁（重新整理、關掉分頁）：不是被系統關掉。 */
  left: boolean;
  /** 已經依這筆紀錄自動調整過設定：切到別的分頁再回來時不要再調一次（使用者可能已經自己改過）。 */
  applied: boolean;
}

export interface CaptionSettings {
  model: AsrModelId;
  language: SpeechLanguage;
  device: AsrDeviceChoice;
}

export const DEFAULT_SETTINGS: CaptionSettings = { model: "base", language: "zh", device: "auto" };

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const STAGES: readonly SpeechStage[] = ["audio", "download", "load", "warmup", "recognize"];
const isModel = (value: unknown): value is AsrModelId => ASR_MODELS.some((model) => model.id === value);
const isChoice = (value: unknown): value is AsrDeviceChoice => value === "auto" || value === "wasm";
const isDevice = (value: unknown): value is AsrDevice => value === "webgpu" || value === "wasm";
const isLanguage = (value: unknown): value is SpeechLanguage => SPEECH_LANGUAGES.some(([code]) => code === value);

/** 0.3.x 記的是一句話（例如「下載模型（WebGPU（顯示晶片））」），從字面認出階段與運算方式。 */
function fromLegacy(data: Record<string, unknown>): PendingRun | null {
  if (!isModel(data.model) || !isChoice(data.device) || typeof data.stage !== "string") return null;
  const text = data.stage;
  const stage: SpeechStage = text.startsWith("讀取聲音") ? "audio" : text.startsWith("準備顯示晶片") ? "warmup" : text.startsWith("辨識") ? "recognize" : "load";
  const device: AsrDevice | null = text.includes("WebGPU") ? "webgpu" : text.includes("CPU") ? "wasm" : null;
  const at = typeof data.at === "number" ? data.at : 0;
  return { v: 2, version: "0.3.x", model: data.model, choice: data.device, device, stage, hidden: false, startedAt: at, updatedAt: at, left: false, applied: false };
}

/** 讀不懂（壞掉、別的版本亂寫）就當沒有：寧可少一次提醒，也不要因為一筆紀錄讓字幕分頁打不開。 */
export function parsePending(raw: string | null): PendingRun | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (record.v !== 2) return fromLegacy(record);
  if (!isModel(record.model) || !isChoice(record.choice) || !(record.device === null || isDevice(record.device))) return null;
  if (!STAGES.includes(record.stage as SpeechStage)) return null;
  return {
    v: 2,
    version: typeof record.version === "string" ? record.version : "?",
    model: record.model,
    choice: record.choice,
    device: record.device,
    stage: record.stage as SpeechStage,
    hidden: record.hidden === true,
    startedAt: typeof record.startedAt === "number" ? record.startedAt : 0,
    updatedAt: typeof record.updatedAt === "number" ? record.updatedAt : 0,
    ...(record.file && typeof record.file === "object" ? { file: record.file as PendingRun["file"] } : {}),
    left: record.left === true,
    applied: record.applied === true,
  };
}

export function parseSettings(raw: string | null): CaptionSettings {
  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object") data = parsed as Record<string, unknown>;
  } catch {
    // 壞掉的設定用預設值。
  }
  return {
    model: isModel(data.model) ? data.model : DEFAULT_SETTINGS.model,
    language: isLanguage(data.language) ? data.language : DEFAULT_SETTINGS.language,
    device: isChoice(data.device) ? data.device : DEFAULT_SETTINGS.device,
  };
}

function browserStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 寫不進去（私密瀏覽、空間不足）只是少了提醒，不影響辨識：不丟錯。 */
function write(key: string, value: string | null, storage: StorageLike | null): void {
  try {
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch {
    // 見上
  }
}

function read(key: string, storage: StorageLike | null): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export const loadPending = (storage = browserStorage()) => parsePending(read(PENDING_KEY, storage));
export const savePending = (value: PendingRun | null, storage = browserStorage()) => write(PENDING_KEY, value ? JSON.stringify(value) : null, storage);
export const loadSettings = (storage = browserStorage()) => parseSettings(read(SETTINGS_KEY, storage));
export const saveSettings = (value: CaptionSettings, storage = browserStorage()) => write(SETTINGS_KEY, JSON.stringify(value), storage);

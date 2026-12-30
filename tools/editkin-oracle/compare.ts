// 對照測試本體（由 run.mjs 啟動）：同一串剪輯動作，同時丟給 Editkin 0.15 真程式與我們的剪輯核心，
// 確認①結果相同 ②我們的輸出 Editkin 打得開 ③我們只在「刻意保守」的情況拒絕 Editkin 允許的動作。
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  asObjects, BACKGROUND_MUSIC_ROLE, chromaKeyJson, createPhoneProject, DEFAULT_KEYS, EDITKIN_FORMATTING, mosaicPathJson, newGraphic, newMediaAsset, newTimelineClip, OWN_KEY,
  parseEditkinText, serializeEditkin, type JsonObject, type MediaAssetKind, type NewGraphicFields,
} from "@cut/project-adapter";
import { fixtureText } from "@cut/project-adapter/testing";
import {
  applyEdit, COLOR_KEYS, COLOR_RANGES, EditError, NEUTRAL_COLOR, TRANSFORM_KEYS, type AssetInput, type ClipInput, type ColorPatch, type CreativePatch,
  type EditCommand, type GraphicInput, type GraphicPatch, type TrackInput, type TransformPatch, type TransitionInput,
} from "@cut/editor-core";

const editkinDir = process.env.ORACLE_EDITKIN_DIR;
if (!editkinDir) throw new Error("請用 `npm run oracle` 執行（它會先準備好 Editkin 原始碼）");
const commit = (process.env.ORACLE_EDITKIN_COMMIT ?? "").slice(0, 7);
const label = process.env.ORACLE_EDITKIN_LABEL ?? "Editkin 0.15.0-preview";

async function load<T>(relative: string): Promise<T> {
  return (await import(pathToFileURL(join(editkinDir!, relative)).href)) as T;
}
const { applyCommand } = await load<{ applyCommand: (project: unknown, command: unknown) => unknown }>("src/domain/commands.ts");
const { migrateProject, validateProject } = await load<{ migrateProject: (raw: unknown) => unknown; validateProject: (project: unknown) => unknown }>("src/domain/editGraph.ts");
type SafeParse = { success: true; data: unknown } | { success: false; error: { issues: { path: (string | number)[]; message: string }[] } };
const { projectSchema, editorCommandSchema } = await load<{
  projectSchema: { parse: (raw: unknown) => unknown };
  editorCommandSchema: { safeParse: (raw: unknown) => SafeParse };
}>("src/domain/schema.ts");
const { parseProject } = await load<{ parseProject: (raw: unknown) => unknown }>("src/application/projectFiles.ts");

const args = new Map(process.argv.slice(2).map((arg) => arg.replace(/^--/, "").split("=") as [string, string]));
const SEEDS = Number(args.get("seeds") ?? 100);
const STEPS = Number(args.get("steps") ?? 15);
/**
 * --start=editkin：手機這邊改從「Editkin 自己存出來的檔」開始（它開檔正規化後、照它的寫法存成文字）。
 * 預設（ours）是手機自己的檔，測的是「手機存的檔，Editkin 打得開」；這個模式測反方向「電腦上 Editkin 存過的檔，手機改完它還收」。
 * 配 --snapshot=dev 時起始檔就是 schemaVersion 9，手機會進入「比 0.15 新」的保守模式。
 */
const START = args.get("start") ?? "ours";
if (START !== "ours" && START !== "editkin") throw new Error(`--start 只能是 ours 或 editkin，收到「${START}」`);

/** 我們刻意比 Editkin 保守的拒絕：片段有動畫／鎖定／新版欄位／被參照，或看不懂的新版結構。 */
const INTENTIONAL = new Set(["BLOCKED", "READ_ONLY", "UNKNOWN_TIMED_CONTENT"]);

// ───────────── 比對工具 ─────────────

/** Editkin 開檔時的正規化（不含補美感標準：那是開檔預設值，不是剪輯結果）。兩邊都過同一道，才能只比「剪輯造成的差異」。 */
function editkinNormalize(value: unknown): unknown {
  return validateProject(projectSchema.parse(migrateProject(JSON.parse(JSON.stringify(value)))));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).sort().filter((key) => object[key] !== undefined).map((key) => [key, sortKeys(object[key])]));
  }
  return value;
}

function comparable(value: unknown): unknown {
  const normalized = editkinNormalize(value) as Record<string, unknown>;
  const { updatedAt: _ignored, ...rest } = normalized;
  return sortKeys(rest);
}

function firstDifference(a: unknown, b: unknown, path = ""): string | null {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path || "(根)"}：長度 ${a.length} ≠ ${b.length}`;
    for (let index = 0; index < a.length; index += 1) {
      const found = firstDifference(a[index], b[index], `${path}[${index}]`);
      if (found) return found;
    }
  }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      const found = firstDifference((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}.${key}`);
      if (found) return found;
    }
  }
  return `${path || "(根)"}：Editkin=${JSON.stringify(a)?.slice(0, 120)} 我們=${JSON.stringify(b)?.slice(0, 120)}`;
}

// ───────────── 起始專案 ─────────────

function fixture(name: string): JsonObject {
  const parsed = parseEditkinText(fixtureText(`${name}.editkin.json`));
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.doc;
}

/** 澎湖樣本加上「每個接點都有轉場」、導演台註記與動態圖卡，專門測波紋刪除與轉場整理。 */
function busyPenghu(): JsonObject {
  const doc = fixture("penghu-trip");
  const dissolve = (duration: number) => ({ presetId: "cross_dissolve", duration });
  const tracks = asObjects(doc.tracks).map((track): JsonObject => {
    if (track.id !== "video-main") return track;
    return {
      ...track,
      clips: asObjects(track.clips).map((clip): JsonObject => {
        if (clip.id === "clip-beach") return { ...clip, creative: { effectPresetIds: [], transitionOut: dissolve(1) } };
        if (clip.id === "clip-boat") return { ...clip, creative: { effectPresetIds: [], transitionIn: dissolve(0.75), transitionOut: dissolve(0.5) } };
        return clip;
      }),
    };
  });
  const marker = (id: string, time: number) => ({ id, time, title: "註記", note: "", kind: "beat", status: "open", createdAt: "2026-12-04T09:00:00.000Z" });
  return {
    ...doc,
    tracks,
    motionGraphics: [{
      schema: "hao.motion-composition/v1", id: "mg-1", name: "標題", kind: "title", text: "澎湖", timelineStart: 15, duration: 2,
      x: 0.5, y: 0.2, width: 0.6, fontSize: 72, textColor: "#FFFFFF", backgroundColor: "#00000000", accentColor: "#FFCC00",
      animation: "fade", offsetX: 0, offsetY: 0,
    }],
    director: { ...(doc.director as JsonObject), markers: [marker("m-early", 3), marker("m-late", 12)] },
  };
}

/** 手機「用影片建立」的專案：確認 Editkin 打得開，而且之後的剪輯兩邊結果相同。id 與時間固定，報告才能重現。 */
function phoneMade(): JsonObject {
  let next = 0;
  return createPhoneProject([
    { name: "IMG_0201.MOV", duration: 4.27, width: 1080, height: 1920 },
    { name: "IMG_0202.MOV", duration: 7.5, width: 1080, height: 1920 },
    { name: "IMG_0203.MP4", duration: 3.03, width: 1920, height: 1080 },
  ], { name: "手機剪輯 12/5 14:30", now: new Date("2026-12-05T06:30:00.000Z"), newId: () => `p${++next}` }).doc;
}

/** 手機專案加上掌鏡自己的字幕設定（單句樣式、逐字變色）：Editkin 開檔會略過，剪輯的結果要和沒有這些設定時一樣。 */
function phoneCaptions(): JsonObject {
  const doc = phoneMade();
  const caption = (id: string, text: string, start: number, duration: number, own: JsonObject = {}) => ({ id, text, start, duration, ...own });
  return {
    ...doc,
    [OWN_KEY]: { karaoke: { mode: "word", color: "#FFE14D" } },
    captions: [
      caption("caption-1", "第一句", 0.5, 2),
      caption("caption-2", "重點", 3, 2.5, { [OWN_KEY]: { style: { color: "#FFE14D", scale: 1.6, alignment: 5 } } }),
      caption("caption-3", "第三句", 6, 3, { translation: { text: "Third", language: "en" }, [OWN_KEY]: { style: { bold: false } } }),
      caption("caption-4", "最後一句", 12, 1.5),
    ],
  };
}

/** 手機專案加上馬賽克（素材、專案的 cut）、變聲（片段的 cut）、重點字（字幕、專案的 cut）、旁白稿（專案的 cut）。Editkin 開檔會略過，剪輯的結果要和沒有這些時一樣。 */
function phoneOwn(): JsonObject {
  const doc = phoneMade();
  const flat = (value: number) => Float32Array.of(value, value);
  const path = mosaicPathJson({ times: Float64Array.of(0.5, 3), x: Float32Array.of(0.3, 0.6), y: flat(0.4), width: flat(0.1), height: flat(0.12), angle: flat(0) });
  const mosaic: JsonObject = { seen: [[0, 4.27]], tracks: [{ id: "face-1", kind: "face", best: 1.5, ...path, unsure: [[2, 2.5]] }] };
  return {
    ...doc,
    [OWN_KEY]: { mosaic: { face: "blur", spot: "solid", grow: 1.5 }, emphasis: { color: null, scale: 1.6 }, script: "今天去澎湖。\n海水很清。" },
    assets: asObjects(doc.assets).map((asset, index) => (index === 0 ? { ...asset, [OWN_KEY]: { mosaic } } : asset)),
    tracks: asObjects(doc.tracks).map((track) => ({ ...track, clips: asObjects(track.clips).map((clip) => ({ ...clip, [OWN_KEY]: { voice: "deep" } })) })),
    captions: [{ id: "caption-1", text: "一球只要三十五塊", start: 0.5, duration: 2, [OWN_KEY]: { marks: ["三十五塊"] } }],
  };
}

/**
 * 比 0.15 新的檔：Editkin 存的澎湖樣本升成 schemaVersion 10，帶 10 版才有的欄位（空清單是合法值）和素材的新欄位。
 * 測手機進入「比 0.15 新」的保守模式時，改完的檔新版還收、看不懂的欄位原封保留。只有認得 10 版的快照（--snapshot=dev）才加進來。
 */
function newerFormat(): JsonObject {
  const saved = parseProject(JSON.parse(serializeEditkin(fixture("penghu-trip")))) as JsonObject;
  const assets = asObjects(saved.assets).map((asset, index) => (index === 0 ? { ...asset, displayAspectRatio: 16 / 9 } : asset));
  const parsed = parseEditkinText(`${JSON.stringify({ ...saved, schemaVersion: 10, assets, motionScenes: [], referenceMotionInstances: [] }, null, 2)}\n`);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.doc;
}

const BASES: Record<string, () => JsonObject> = {
  "penghu-trip": () => fixture("penghu-trip"),
  "penghu-busy": busyPenghu,
  "vertical-23976": () => fixture("vertical-23976"),
  advanced: () => fixture("advanced"),
  "phone-made": phoneMade,
  "phone-captions": phoneCaptions,
  "phone-own": phoneOwn,
};
try {
  parseProject(JSON.parse(serializeEditkin(newerFormat())));
  BASES["penghu-v10"] = newerFormat;
} catch {
  // 0.15 不認得 10 版（會拒開），這個樣本只對開發快照有意義。
}

// ───────────── 執行一步 ─────────────

type Outcome =
  | { kind: "same" }
  | { kind: "both-refuse" }
  | { kind: "ours-stricter"; reason: string }
  | { kind: "mismatch"; detail: string };

interface State {
  editkin: unknown;
  ours: JsonObject;
}

/** Editkin 在哪一關拒絕：只用來統計，讓報告看得出「兩邊都拒絕」裡 Editkin 是被哪道檢查擋下。 */
type EditkinStage = "command-schema" | "edit-rule" | "save-check";
const editkinRefusals: Record<EditkinStage, number> = { "command-schema": 0, "edit-rule": 0, "save-check": 0 };

class EditkinRefusal extends Error {
  constructor(readonly stage: EditkinStage, message: string) {
    super(message);
  }
}

/**
 * 照 Editkin 對外的真實入口執行（MCP apply_edit_commands：src/mcp/server.ts 先用 editorCommandSchema 檢查指令，
 * src/mcp/storage.ts 再逐一 applyCommand，存檔時 projectFiles.ts 的 writeProjectFileAtomic 會 parseProject 再驗一次）。
 * 為什麼不能直接呼叫 applyCommand：它假設指令已經檢查過。第一次對照時直接呼叫，「字幕對齊 10」被 Editkin
 * 照單全收（42 個不一致全是這種），但 Editkin 的指令檢查只收 1–9，存出來的檔它自己也打不開。
 * 將來 Phase 6 用 MCP 重播手機的剪輯，走的正是這條路，所以以它為準。
 */
function editkinApply(project: unknown, command: EditCommand): unknown {
  const parsed = editorCommandSchema.safeParse(command);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new EditkinRefusal("command-schema", `指令檢查不收（${issue?.path.join(".") || "(根)"}：${issue?.message ?? "未知原因"}）`);
  }
  let result: unknown;
  try {
    result = applyCommand(project, parsed.data);
  } catch (error) {
    throw new EditkinRefusal("edit-rule", (error as Error).message);
  }
  try {
    parseProject(JSON.parse(JSON.stringify(result)));
  } catch (error) {
    throw new EditkinRefusal("save-check", `存檔前檢查不收：${(error as Error).message}`);
  }
  return result;
}

function step(state: State, command: EditCommand): { outcome: Outcome; next: State } {
  let editkinResult: unknown;
  let editkinError: unknown;
  try {
    editkinResult = editkinApply(state.editkin, command);
  } catch (error) {
    if (!(error instanceof EditkinRefusal)) throw error;
    editkinError = error;
    editkinRefusals[error.stage] += 1;
  }
  let oursResult: JsonObject | undefined;
  let oursError: unknown;
  try {
    oursResult = applyEdit(state.ours, command, { idFactory: () => { throw new Error("對照測試的指令必須自帶 id"); } }).doc;
  } catch (error) {
    oursError = error;
  }

  if (oursError && editkinError) return { outcome: { kind: "both-refuse" }, next: state };
  if (oursError) {
    if (oursError instanceof EditError && INTENTIONAL.has(oursError.code)) {
      return { outcome: { kind: "ours-stricter", reason: oursError.detail ?? oursError.code }, next: state };
    }
    return { outcome: { kind: "mismatch", detail: `我們拒絕、Editkin 接受：${(oursError as Error).message}` }, next: state };
  }
  if (editkinError) {
    return { outcome: { kind: "mismatch", detail: `我們接受、Editkin 拒絕：${(editkinError as Error).message}` }, next: state };
  }
  const text = serializeEditkin(oursResult!, EDITKIN_FORMATTING);
  try {
    parseProject(JSON.parse(text));
  } catch (error) {
    return { outcome: { kind: "mismatch", detail: `Editkin 打不開我們的輸出：${(error as Error).message}` }, next: state };
  }
  const difference = firstDifference(comparable(editkinResult), comparable(JSON.parse(text)));
  if (difference) return { outcome: { kind: "mismatch", detail: `結果不同 ${difference}` }, next: state };
  return { outcome: { kind: "same" }, next: { editkin: editkinResult, ours: oursResult! } };
}

/** Editkin 存檔的寫法（src/application/projectFiles.ts writeProjectFileAtomic）：開檔檢查後的內容、兩格縮排、結尾換行。 */
function savedByEditkin(doc: JsonObject): JsonObject {
  const saved = parseProject(JSON.parse(serializeEditkin(doc)));
  const parsed = parseEditkinText(`${JSON.stringify(saved, null, 2)}\n`);
  if (!parsed.ok) throw new Error(`手機讀不了 Editkin 存的檔：${parsed.message}`);
  return parsed.doc;
}

function start(base: string): State {
  const ours = START === "editkin" ? savedByEditkin(BASES[base]!()) : BASES[base]!();
  // Editkin 那邊從「它自己開檔後的樣子」開始；起始專案若 Editkin 不收，對照本身就無效，直接停。
  parseProject(JSON.parse(serializeEditkin(ours)));
  return { editkin: editkinNormalize(ours), ours };
}

// ───────────── 固定情境 ─────────────

/** 手機專案（phoneMade）主軌結束的時間。 */
const PHONE_END = 443 / 30;

function assetInput(id: string, kind: MediaAssetKind, duration: number, extra: JsonObject = {}): AssetInput {
  const visual = kind !== "audio";
  // 介面加的背景音樂帶 Editkin 的用途標記（role），電腦版輸出時才會淡入淡出、被人聲壓低。
  const asset = newMediaAsset({
    id, name: `${id}.${kind === "audio" ? "m4a" : kind === "image" ? "JPG" : "MOV"}`, kind, duration,
    ...(kind === "audio" ? { role: BACKGROUND_MUSIC_ROLE } : {}), width: visual ? 1080 : null, height: visual ? 1920 : null,
  });
  return { ...asset, ...extra } as unknown as AssetInput;
}

function clipInput(id: string, assetId: string, trackId: string, timelineStart: number, duration: number, extra: JsonObject = {}): ClipInput {
  return { ...newTimelineClip({ id, assetId, trackId, timelineStart, sourceStart: 0, duration, volume: 1 }), ...extra } as ClipInput;
}

/** 介面「加影片／照片／音樂」送出的形狀：匯入素材＋加片段，一次可以復原。 */
function importAndAdd(kind: MediaAssetKind, assetDuration: number, trackId: string, timelineStart: number, duration: number, extra: JsonObject = {}, id = "add"): EditCommand {
  return {
    type: "batch", label: "加入素材", commands: [
      { type: "import_asset", asset: assetInput(`asset-${id}`, kind, assetDuration) },
      { type: "add_clip", clip: clipInput(`clip-${id}`, `asset-${id}`, trackId, timelineStart, duration, extra) },
    ],
  };
}

/** 介面「兩段之間加轉場」送出的形狀：前一段的離場＋後一段的入場，同一個樣式與長度、一次可以復原。null = 拿掉。 */
function transitionBetween(left: string, right: string, transition: TransitionInput | null): EditCommand {
  return {
    type: "batch", label: "轉場", commands: [
      { type: "set_clip_creative", clipId: left, patch: { transitionOut: transition } },
      { type: "set_clip_creative", clipId: right, patch: { transitionIn: transition } },
    ],
  };
}

const creativeOf = (clipId: string, patch: CreativePatch): EditCommand => ({ type: "set_clip_creative", clipId, patch });
const colorOf = (clipId: string, patch: ColorPatch): EditCommand => ({ type: "set_clip_color", clipId, patch });
const keyOf = (clipId: string, patch: JsonObject | null = {}, screen: "green" | "blue" = "green"): EditCommand => ({
  type: "set_clip_chroma_key", clipId, ...(patch ? { settings: { ...chromaKeyJson(DEFAULT_KEYS[screen]), ...patch } } : {}),
});
const placeOf = (clipId: string, patch: TransformPatch): EditCommand => ({ type: "update_clip_transform", clipId, patch });
const resolution = (width: number, height: number): EditCommand => ({ type: "set_project_resolution", width, height });

/** 介面加的字卡（帶掌鏡自己的 cut；Editkin 開檔會略過它）。plain 是去掉 cut 的樣子。 */
function graphicInput(id: string, timelineStart: number, duration: number, more: Partial<NewGraphicFields> = {}, plain = false): GraphicInput {
  const graphic = newGraphic({
    id, name: "大標題", kind: "title", text: "澎湖三天兩夜", timelineStart, duration, x: 0.1, y: 0.4, width: 0.8, fontSize: 120, fontFamily: "Noto Sans TC", fontWeight: 700,
    outlineWidth: 8, shadowDepth: 0, cornerRadius: 10, textColor: "#FFFFFF", backgroundColor: "#000000", accentColor: "#000000", animation: "pop", own: { align: "center" }, ...more,
  });
  if (plain) delete graphic[OWN_KEY];
  return graphic as GraphicInput;
}
const addGraphic = (graphic: GraphicInput): EditCommand => ({ type: "add_motion_graphic", graphic });
const editGraphic = (graphicId: string, patch: GraphicPatch): EditCommand => ({ type: "update_motion_graphic", graphicId, patch });
const addTrack = (id: string, more: Partial<TrackInput> = {}): EditCommand => ({ type: "add_track", track: { id, name: "疊加畫面", kind: "video", locked: false, muted: false, clips: [], ...more } as TrackInput });

interface Scenario {
  name: string;
  base: keyof typeof BASES;
  commands: EditCommand[];
  expect: Outcome["kind"];
}

const SCENARIOS: Scenario[] = [
  { name: "分割（含未對齊時間）", base: "penghu-trip", commands: [{ type: "split_clip", clipId: "clip-boat", at: 7.01, newClipId: "s-1" }], expect: "same" },
  { name: "23.976 fps 分割", base: "vertical-23976", commands: [{ type: "split_clip", clipId: "clip-b", at: 341 * 1001 / 24000 + 0.01, newClipId: "s-1" }], expect: "same" },
  { name: "分割有轉場的片段", base: "penghu-busy", commands: [{ type: "split_clip", clipId: "clip-boat", at: 5.2, newClipId: "s-1" }], expect: "same" },
  { name: "刪除", base: "penghu-trip", commands: [{ type: "delete_clip", clipId: "clip-boat" }], expect: "same" },
  { name: "刪除父圖層", base: "advanced", commands: [{ type: "delete_clip", clipId: "clip-plain" }], expect: "same" },
  { name: "主軌波紋刪除（字幕、圖卡、註記一起移）", base: "penghu-busy", commands: [{ type: "ripple_delete_clip", clipId: "clip-boat" }], expect: "same" },
  { name: "音訊軌波紋刪除", base: "penghu-trip", commands: [{ type: "ripple_delete_clip", clipId: "clip-music" }], expect: "same" },
  { name: "移動拉開距離", base: "penghu-busy", commands: [{ type: "move_clip", clipId: "clip-sunset", timelineStart: 12.01 }], expect: "same" },
  { name: "修剪開頭", base: "penghu-trip", commands: [{ type: "trim_clip_start", clipId: "clip-sunset", seconds: 2 }], expect: "same" },
  { name: "修剪結尾", base: "penghu-busy", commands: [{ type: "trim_clip_end", clipId: "clip-boat", seconds: 1 }], expect: "same" },
  { name: "修剪到比轉場短", base: "penghu-trip", commands: [{ type: "trim_clip_end", clipId: "clip-sunset", seconds: 9.6 }], expect: "same" },
  {
    name: "批次：修剪開頭＋往後移", base: "penghu-busy", expect: "same", commands: [{
      type: "batch", label: "剪掉開頭", commands: [
        { type: "trim_clip_start", clipId: "clip-boat", seconds: 1 },
        { type: "move_clip", clipId: "clip-boat", timelineStart: 6 },
      ],
    }],
  },
  {
    name: "批次：分割後刪掉右半", base: "penghu-busy", expect: "same", commands: [{
      type: "batch", label: "剪掉結尾", commands: [
        { type: "split_clip", clipId: "clip-boat", at: 9, newClipId: "s-1" },
        { type: "delete_clip", clipId: "s-1" },
      ],
    }],
  },
  { name: "音量", base: "penghu-trip", commands: [{ type: "set_clip_volume", clipId: "clip-music", volume: 0.3 }], expect: "same" },
  { name: "新增字幕", base: "penghu-trip", commands: [{ type: "add_caption", caption: { id: "c-new", text: "新字幕", start: 3, duration: 2 } }], expect: "same" },
  {
    name: "字幕加翻譯再移除、改時間", base: "penghu-trip", expect: "same", commands: [
      { type: "update_caption", captionId: "caption-2", patch: { text: "坐船出海", translation: { text: "Boat trip", language: "en" } } },
      { type: "update_caption", captionId: "caption-2", patch: { translation: null } },
      { type: "update_caption", captionId: "caption-4", patch: { start: 0.1 } },
    ],
  },
  { name: "單句樣式的字幕：改字、改時間、刪除", base: "phone-captions", expect: "same", commands: [
    { type: "update_caption", captionId: "caption-2", patch: { text: "真的是重點", start: 3.5 } },
    { type: "update_caption", captionId: "caption-3", patch: { translation: null } },
    { type: "delete_caption", captionId: "caption-1" },
    { type: "set_caption_style", patch: { fontSize: 72 } },
  ] },
  { name: "單句樣式的字幕：剪掉中間、刪掉前面的片段，字幕一起往前移", base: "phone-captions", expect: "same", commands: [
    { type: "smart_cut_clip", clipId: "clip-p4", keepRanges: [{ start: 0, end: 2 }, { start: 4, end: 7.5 }], segmentIds: ["clip-p4", "clip-p4b"] },
    { type: "ripple_delete_clip", clipId: "clip-p2" },
  ] },
  { name: "刪除字幕", base: "penghu-trip", commands: [{ type: "delete_caption", captionId: "caption-3" }], expect: "same" },
  { name: "字幕樣式", base: "penghu-trip", commands: [{ type: "set_caption_style", patch: { fontSize: 60, color: "#FFEE00", bold: false } }], expect: "same" },
  { name: "改專案名稱（去掉頭尾空白）", base: "penghu-trip", commands: [{ type: "rename_project", name: "  澎湖 v2 " }], expect: "same" },
  { name: "專案名稱空白", base: "penghu-trip", commands: [{ type: "rename_project", name: "  " }], expect: "both-refuse" },
  { name: "有關鍵影格的片段不在手機切", base: "advanced", commands: [{ type: "split_clip", clipId: "clip-animated", at: 6, newClipId: "s-1" }], expect: "ours-stricter" },
  { name: "鎖定軌不在手機改", base: "advanced", commands: [{ type: "delete_clip", clipId: "clip-locked" }], expect: "ours-stricter" },
  { name: "移動造成重疊", base: "penghu-trip", commands: [{ type: "move_clip", clipId: "clip-sunset", timelineStart: 10 }], expect: "both-refuse" },
  { name: "在片段邊界分割", base: "penghu-trip", commands: [{ type: "split_clip", clipId: "clip-boat", at: 5, newClipId: "s-1" }], expect: "both-refuse" },
  { name: "空白字幕", base: "penghu-trip", commands: [{ type: "update_caption", captionId: "caption-1", patch: { text: " " } }], expect: "both-refuse" },
  // 自動剪掉空白（smart_cut_clip）：手機專案第二支 clip-p4 在 4.2667～11.7667 秒，前後各有一支、字幕跨在剪掉的地方。
  {
    name: "自動剪空白：後面的片段與字幕往前補", base: "phone-made", commands: [
      { type: "add_caption", caption: { id: "c-a", text: "剪掉前", start: 3, duration: 2 } },
      { type: "add_caption", caption: { id: "c-b", text: "跨過剪掉的地方", start: 6, duration: 2 } },
      { type: "add_caption", caption: { id: "c-c", text: "整句在剪掉的範圍", start: 6.9, duration: 0.3 } },
      { type: "add_caption", caption: { id: "c-d", text: "後面那支", start: 12, duration: 1 } },
      { type: "smart_cut_clip", clipId: "clip-p4", keepRanges: [{ start: 0.5, end: 2.01 }, { start: 3, end: 7 }], segmentIds: ["clip-p4", "cut-2"] },
    ], expect: "same",
  },
  { name: "自動剪空白：只留中間一段（頭尾都剪）", base: "phone-made", commands: [{ type: "smart_cut_clip", clipId: "clip-p6", keepRanges: [{ start: 0.4, end: 2.5 }], segmentIds: ["clip-p6"] }], expect: "same" },
  { name: "自動剪空白：同時段有背景音樂", base: "penghu-trip", commands: [{ type: "smart_cut_clip", clipId: "clip-boat", keepRanges: [{ start: 0, end: 1 }, { start: 2, end: 3 }], segmentIds: ["clip-boat", "cut-2"] }], expect: "both-refuse" },
  { name: "自動剪空白：範圍超出片段", base: "phone-made", commands: [{ type: "smart_cut_clip", clipId: "clip-p2", keepRanges: [{ start: 1, end: 9 }], segmentIds: ["clip-p2"] }], expect: "both-refuse" },
  { name: "自動剪空白：第一段 id 不是原片段", base: "phone-made", commands: [{ type: "smart_cut_clip", clipId: "clip-p2", keepRanges: [{ start: 1, end: 2 }], segmentIds: ["other"] }], expect: "both-refuse" },
  { name: "自動剪空白：範圍重疊", base: "phone-made", commands: [{ type: "smart_cut_clip", clipId: "clip-p2", keepRanges: [{ start: 0, end: 2 }, { start: 1, end: 3 }], segmentIds: ["clip-p2", "cut-2"] }], expect: "both-refuse" },
  // 建好後再加影片、照片、背景音樂（import_asset＋add_clip）。手機專案主軌到 443/30 秒為止（128＋225＋90 格）。
  { name: "加影片接在最後（匯入＋加片段一起）", base: "phone-made", commands: [importAndAdd("video", 2.5, "video-main", PHONE_END, 2.5)], expect: "same" },
  { name: "加照片（素材 5 秒、片段 3 秒）", base: "phone-made", commands: [importAndAdd("image", 5, "video-main", PHONE_END, 3)], expect: "same" },
  { name: "加背景音樂（聲音軌、音量 30%）", base: "phone-made", commands: [importAndAdd("audio", 60, "audio-main", 0, PHONE_END, { volume: 0.3 })], expect: "same" },
  {
    name: "先匯入、再分開加片段（素材中間開始）", base: "phone-made", expect: "same", commands: [
      { type: "import_asset", asset: assetInput("asset-solo", "video", 9) },
      { type: "add_clip", clip: clipInput("clip-solo", "asset-solo", "video-main", PHONE_END + 1, 3, { sourceStart: 2 }) },
    ],
  },
  { name: "加片段：超過素材長度", base: "phone-made", commands: [importAndAdd("image", 5, "video-main", PHONE_END, 5.5)], expect: "both-refuse" },
  { name: "加片段：和現有片段重疊", base: "phone-made", commands: [importAndAdd("video", 3, "video-main", 14, 3)], expect: "both-refuse" },
  { name: "加片段：照片放聲音軌", base: "phone-made", commands: [importAndAdd("image", 5, "audio-main", 0, 2)], expect: "both-refuse" },
  { name: "加片段：音樂放畫面軌", base: "phone-made", commands: [importAndAdd("audio", 30, "video-main", PHONE_END, 2)], expect: "both-refuse" },
  { name: "加片段：找不到軌道", base: "phone-made", commands: [importAndAdd("video", 3, "video-none", 0, 2)], expect: "both-refuse" },
  { name: "匯入素材：id 重複", base: "phone-made", commands: [{ type: "import_asset", asset: assetInput("asset-p1", "video", 3) }], expect: "both-refuse" },
  { name: "匯入素材：用途是空白（兩邊都照存）", base: "phone-made", commands: [{ type: "import_asset", asset: assetInput("asset-blank", "audio", 3, { role: " " }) }], expect: "same" },
  { name: "匯入素材：用途不是文字", base: "phone-made", commands: [{ type: "import_asset", asset: assetInput("asset-odd", "audio", 3, { role: 5 }) }], expect: "both-refuse" },
  { name: "加片段：縮放為 0", base: "phone-made", commands: [importAndAdd("video", 3, "video-main", PHONE_END, 2, { transform: { x: 0, y: 0, scale: 0, rotation: 0, opacity: 1 } })], expect: "both-refuse" },
  { name: "加片段到鎖定軌不在手機做", base: "advanced", commands: [{ type: "add_clip", clip: clipInput("clip-new", "asset-main", "video-locked", 30, 1) }], expect: "ours-stricter" },
  // Editkin 的 applyCommand 本身不檢查樣式值，是入口的指令檢查只收 1–9；這條確保對照一直走真實入口。
  { name: "字幕對齊值超出 1–9", base: "penghu-trip", commands: [{ type: "set_caption_style", patch: { alignment: 10 } }], expect: "both-refuse" },
  // 轉場（set_clip_creative）
  { name: "轉場：兩段之間淡入淡出", base: "phone-made", commands: [transitionBetween("clip-p2", "clip-p4", { presetId: "luma_fade", duration: 0.35 })], expect: "same" },
  {
    name: "轉場：同一段入場甩鏡、離場閃白", base: "phone-made", expect: "same", commands: [
      creativeOf("clip-p4", { transitionIn: { presetId: "chromatic_whip_cut", duration: 0.5 }, transitionOut: { presetId: "prism_flash_cut", duration: 1 } }),
      creativeOf("clip-p2", { transitionOut: { presetId: "chromatic_whip_cut", duration: 0.5 } }),
    ],
  },
  {
    name: "轉場：加了再拿掉（留下空的 creative）", base: "phone-made", expect: "same", commands: [
      transitionBetween("clip-p4", "clip-p6", { presetId: "lens_blur_cut", duration: 2 }),
      transitionBetween("clip-p4", "clip-p6", null),
    ],
  },
  { name: "轉場：換掉電腦版設的交叉溶解，保留濾鏡", base: "penghu-trip", commands: [transitionBetween("clip-boat", "clip-sunset", { presetId: "prism_flash_cut", duration: 0.8 })], expect: "same" },
  { name: "轉場：比片段長，夾到片段長度", base: "phone-made", expect: "same", commands: [{ type: "trim_clip_end", clipId: "clip-p6", seconds: 2 }, creativeOf("clip-p6", { transitionIn: { presetId: "luma_fade", duration: 1.5 } })] },
  { name: "轉場：之後修剪到比轉場短", base: "phone-made", expect: "same", commands: [creativeOf("clip-p6", { transitionIn: { presetId: "luma_fade", duration: 1.5 } }), { type: "trim_clip_end", clipId: "clip-p6", seconds: 2 }] },
  { name: "轉場：沒寫樣式與長度以外的鍵（Editkin 指令檢查會濾掉）", base: "phone-made", commands: [creativeOf("clip-p4", {})], expect: "same" },
  { name: "轉場：超過 2 秒", base: "phone-made", commands: [transitionBetween("clip-p2", "clip-p4", { presetId: "luma_fade", duration: 2.5 })], expect: "both-refuse" },
  { name: "轉場：不到 1 格", base: "phone-made", commands: [transitionBetween("clip-p2", "clip-p4", { presetId: "luma_fade", duration: 0.01 })], expect: "both-refuse" },
  { name: "轉場：第一段沒有前一段", base: "phone-made", commands: [creativeOf("clip-p2", { transitionIn: { presetId: "luma_fade", duration: 0.35 } })], expect: "both-refuse" },
  { name: "轉場：最後一段沒有下一段", base: "phone-made", commands: [creativeOf("clip-p6", { transitionOut: { presetId: "luma_fade", duration: 0.35 } })], expect: "both-refuse" },
  {
    name: "轉場：中間有空隙", base: "phone-made", expect: "both-refuse", commands: [{
      type: "batch", label: "移開再加轉場", commands: [
        { type: "move_clip", clipId: "clip-p6", timelineStart: 16 },
        creativeOf("clip-p6", { transitionIn: { presetId: "luma_fade", duration: 0.35 } }),
      ],
    }],
  },
  { name: "轉場：樣式空白", base: "phone-made", commands: [transitionBetween("clip-p2", "clip-p4", { presetId: " ", duration: 0.35 })], expect: "both-refuse" },
  { name: "鎖定軌不在手機改轉場", base: "advanced", commands: [creativeOf("clip-locked", { transitionIn: null })], expect: "ours-stricter" },
  {
    // 介面「自動剪掉空白」遇到有轉場的片段時送出的形狀（silence.ts cutCommands）。
    name: "自動剪空白：有轉場的片段先拿掉、剪完放回頭尾", base: "phone-made", expect: "same", commands: [
      transitionBetween("clip-p2", "clip-p4", { presetId: "luma_fade", duration: 0.5 }),
      transitionBetween("clip-p4", "clip-p6", { presetId: "prism_flash_cut", duration: 1 }),
      {
        type: "batch", label: "自動剪掉空白", commands: [
          creativeOf("clip-p4", { transitionIn: null, transitionOut: null }),
          { type: "smart_cut_clip", clipId: "clip-p4", keepRanges: [{ start: 0.4, end: 3 }, { start: 4, end: 7 }], segmentIds: ["clip-p4", "seg-2"] },
          creativeOf("clip-p4", { transitionIn: { presetId: "luma_fade", duration: 0.5 } }),
          creativeOf("seg-2", { transitionOut: { presetId: "prism_flash_cut", duration: 1 } }),
        ],
      },
    ],
  },
  {
    name: "自動剪空白：有轉場的片段直接剪", base: "phone-made", expect: "ours-stricter", commands: [{
      type: "batch", label: "加轉場後直接剪", commands: [
        creativeOf("clip-p4", { transitionOut: { presetId: "luma_fade", duration: 0.5 } }),
        { type: "smart_cut_clip", clipId: "clip-p4", keepRanges: [{ start: 0.4, end: 3 }, { start: 4, end: 7 }], segmentIds: ["clip-p4", "seg-2"] },
      ],
    }],
  },
  { name: "調色：鮮豔（飽和度、對比）", base: "phone-made", commands: [colorOf("clip-p2", { saturation: 1.35, contrast: 1.08 })], expect: "same" },
  {
    name: "調色：黑白、加暖色，再改回原色", base: "phone-made", expect: "same", commands: [
      colorOf("clip-p4", { saturation: 0, contrast: 1.15 }),
      colorOf("clip-p4", { temperature: 0.45 }),
      colorOf("clip-p4", { saturation: 1, contrast: 1, temperature: 0 }),
    ],
  },
  {
    name: "調色：套用到全部片段（一次復原）", base: "phone-made", expect: "same", commands: [{
      type: "batch", label: "套用到全部片段", commands: ["clip-p2", "clip-p4", "clip-p6"].map((clipId) => colorOf(clipId, { saturation: 0.75, temperature: 0.3, contrast: 0.9, blacks: 0.5, highlights: -0.25 })),
    }],
  },
  { name: "調色：每個值的邊界", base: "phone-made", commands: [colorOf("clip-p6", { contrast: 0.1, saturation: 3, hue: 180, exposure: -5, pivot: 0.1, shadows: -1, whites: 1, whiteBalanceRed: 4, whiteBalanceBlue: -4 })], expect: "same" },
  { name: "調色：有轉場的片段，轉場不動", base: "penghu-busy", commands: [colorOf("clip-boat", { temperature: -0.3, tint: 0.2 })], expect: "same" },
  { name: "調色：聲音片段（Editkin 也收，只是看不到）", base: "penghu-trip", commands: [colorOf("clip-music", { saturation: 0 })], expect: "same" },
  { name: "調色：對比超出範圍", base: "phone-made", commands: [colorOf("clip-p2", { contrast: 3.5 })], expect: "both-refuse" },
  { name: "調色：飽和度負數", base: "phone-made", commands: [colorOf("clip-p2", { saturation: -0.2 })], expect: "both-refuse" },
  { name: "調色：白平衡超出 ±4", base: "phone-made", commands: [colorOf("clip-p2", { whiteBalanceGreen: -4.5 })], expect: "both-refuse" },
  { name: "調色：不是數字", base: "phone-made", commands: [colorOf("clip-p2", { brightness: Number.NaN })], expect: "both-refuse" },
  { name: "調色：批次裡有一個超出範圍，整批不生效", base: "phone-made", commands: [{ type: "batch", label: "套用到全部片段", commands: [colorOf("clip-p2", { saturation: 0 }), colorOf("clip-p4", { hue: 200 })] }], expect: "both-refuse" },
  { name: "鎖定軌不在手機調色", base: "advanced", commands: [colorOf("clip-locked", { saturation: 0 })], expect: "ours-stricter" },
  { name: "有關鍵影格的片段不在手機調色", base: "advanced", commands: [colorOf("clip-animated", { saturation: 0 })], expect: "ours-stricter" },
  // 綠幕、藍幕去背（set_clip_chroma_key）。
  { name: "綠幕：預設值，再換成藍幕，再拿掉", base: "phone-made", commands: [keyOf("clip-p2"), keyOf("clip-p2", {}, "blue"), keyOf("clip-p2", null)], expect: "same" },
  { name: "綠幕：每個值的邊界", base: "phone-made", commands: [keyOf("clip-p4", { similarity: 0.5, softness: 0.005, edgeBias: -0.1, despill: 1, screenColor: "#648064" })], expect: "same" },
  { name: "綠幕：有轉場的片段，轉場不動；去背後再切開", base: "penghu-busy", commands: [keyOf("clip-boat"), { type: "split_clip", clipId: "clip-boat", at: 8, newClipId: "boat-right" }], expect: "same" },
  { name: "綠幕：關掉但留著設定", base: "phone-made", commands: [keyOf("clip-p2", { enabled: false })], expect: "same" },
  { name: "綠幕：柔和度太小", base: "phone-made", commands: [keyOf("clip-p2", { softness: 0.004 })], expect: "both-refuse" },
  { name: "綠幕：布幕顏色不夠綠", base: "phone-made", commands: [keyOf("clip-p2", { screenColor: "#707F70" })], expect: "both-refuse" },
  { name: "綠幕：顏色格式不對", base: "phone-made", commands: [keyOf("clip-p2", { screenColor: "green" })], expect: "both-refuse" },
  { name: "綠幕：不認得的版本", base: "phone-made", commands: [keyOf("clip-p2", { engine: "editkin-chroma-distance-keyer/v2" })], expect: "both-refuse" },
  { name: "綠幕：聲音片段不在手機設（Editkin 收，只是沒有意義）", base: "penghu-trip", commands: [keyOf("clip-music")], expect: "ours-stricter" },
  { name: "鎖定軌不在手機去背", base: "advanced", commands: [keyOf("clip-locked")], expect: "ours-stricter" },
  // 位置與大小（update_clip_transform）、畫面比例（set_project_resolution）。手機專案是 1080×1920，三支影片接在主軌。
  { name: "位置：放大 1.78 倍、往左移", base: "phone-made", commands: [placeOf("clip-p4", { scale: 1.78, x: -120.5 })], expect: "same" },
  { name: "位置：轉 90 度、半透明，再改回原樣", base: "phone-made", commands: [placeOf("clip-p2", { rotation: 90, opacity: 0.5 }), placeOf("clip-p2", { rotation: 0, opacity: 1 })], expect: "same" },
  {
    name: "位置：套用到全部片段（一次復原）", base: "phone-made", expect: "same", commands: [{
      type: "batch", label: "全部填滿畫面", commands: ["clip-p2", "clip-p4", "clip-p6"].map((clipId) => placeOf(clipId, { scale: 3.160494, x: 0, y: 0 })),
    }],
  },
  { name: "位置：有轉場的片段，轉場不動", base: "penghu-busy", commands: [placeOf("clip-boat", { y: -48, scale: 1.2 })], expect: "same" },
  { name: "位置：聲音片段（Editkin 也收，只是看不到）", base: "penghu-trip", commands: [placeOf("clip-music", { x: 10 })], expect: "same" },
  { name: "位置：子圖層（Editkin 輸出時會疊上父圖層的位置）", base: "advanced", commands: [placeOf("clip-logo", { scale: 0.5 })], expect: "same" },
  { name: "位置：縮放 0", base: "phone-made", commands: [placeOf("clip-p2", { scale: 0 })], expect: "both-refuse" },
  { name: "位置：不透明度超過 1", base: "phone-made", commands: [placeOf("clip-p2", { opacity: 1.2 })], expect: "both-refuse" },
  { name: "位置：不是數字", base: "phone-made", commands: [placeOf("clip-p2", { rotation: Number.NaN })], expect: "both-refuse" },
  { name: "鎖定軌不在手機改位置", base: "advanced", commands: [placeOf("clip-locked", { scale: 2 })], expect: "ours-stricter" },
  { name: "有關鍵影格的片段不在手機改位置", base: "advanced", commands: [placeOf("clip-animated", { x: 20 })], expect: "ours-stricter" },
  { name: "畫面比例：直式改橫式 16:9", base: "phone-made", commands: [resolution(1920, 1080)], expect: "same" },
  { name: "畫面比例：改方形，再改回直式", base: "phone-made", commands: [resolution(1080, 1080), resolution(1080, 1920)], expect: "same" },
  { name: "畫面比例：動態圖卡跟著放大（橫式改直式）", base: "penghu-busy", commands: [resolution(1080, 1920)], expect: "same" },
  { name: "畫面比例：動態圖卡跟著縮小（1080p 改 720p）", base: "penghu-busy", commands: [resolution(1280, 720)], expect: "same" },
  {
    name: "畫面比例：改直式後全部填滿（一次復原）", base: "penghu-trip", expect: "same", commands: [{
      type: "batch", label: "畫面比例", commands: [resolution(1080, 1920), placeOf("clip-beach", { scale: 3.160494 }), placeOf("clip-boat", { scale: 3.160494 })],
    }],
  },
  { name: "畫面比例：寬高不是整數", base: "phone-made", commands: [resolution(1080.5, 1920)], expect: "both-refuse" },
  { name: "畫面比例：寬度 0", base: "phone-made", commands: [resolution(0, 1080)], expect: "both-refuse" },
  // 字卡（motion graphic v1）：加、改、刪，還有剪掉片段後一起往前移。
  { name: "字卡：加在開頭（介面的做法，帶 cut）", base: "phone-made", commands: [addGraphic(graphicInput("title-1", 0, 3))], expect: "same" },
  {
    name: "字卡：加兩張、改文字與位置、刪一張", base: "phone-made", expect: "same", commands: [
      addGraphic(graphicInput("title-1", 0, 3)), addGraphic(graphicInput("tag-1", 5.2, 1.5, { kind: "tag", text: "🎉", outlineWidth: 0, animation: "spring_soft" }, true)),
      editGraphic("title-1", { text: "謝謝觀看", x: 0.05, y: 0.8, width: 0.9, fontSize: 90.5, animation: "slide_up", timelineStart: 1.234, duration: 2.5, cut: { align: "right", panel: true } }),
      { type: "delete_motion_graphic", graphicId: "tag-1" },
    ],
  },
  { name: "字卡：電腦版建立的，手機改文字和顏色", base: "penghu-busy", commands: [editGraphic("mg-1", { text: "改過", textColor: "#FFEE00", outlineWidth: 30, shadowDepth: 40 })], expect: "same" },
  { name: "字卡：刪掉前面的片段，後面的字卡往前移", base: "phone-made", commands: [addGraphic(graphicInput("title-1", 6, 2)), { type: "ripple_delete_clip", clipId: "clip-p2" }], expect: "same" },
  { name: "字卡：剪空白不動字卡（Editkin 也不動）", base: "phone-made", expect: "same", commands: [
    addGraphic(graphicInput("title-1", 6, 2)), { type: "smart_cut_clip", clipId: "clip-p4", keepRanges: [{ start: 1, end: 3 }], segmentIds: ["clip-p4"] },
  ] },
  { name: "字卡：id 重複", base: "phone-made", commands: [{ type: "batch", label: "加兩次", commands: [addGraphic(graphicInput("title-1", 0, 3)), addGraphic(graphicInput("title-1", 4, 3))] }], expect: "both-refuse" },
  { name: "字卡：描邊超過 30", base: "phone-made", commands: [addGraphic(graphicInput("title-1", 0, 3, { outlineWidth: 30.5 }))], expect: "both-refuse" },
  { name: "字卡：陰影超過 40", base: "phone-made", commands: [addGraphic(graphicInput("title-1", 0, 3, { shadowDepth: 41 }))], expect: "both-refuse" },
  { name: "字卡：位置超出畫面", base: "phone-made", commands: [addGraphic(graphicInput("title-1", 0, 3, { y: 1.01 }))], expect: "both-refuse" },
  { name: "字卡：文字空白", base: "phone-made", commands: [addGraphic(graphicInput("title-1", 0, 3, { text: "" }))], expect: "both-refuse" },
  { name: "字卡：顏色不是色碼", base: "phone-made", commands: [addGraphic(graphicInput("title-1", 0, 3, { textColor: "white" }))], expect: "both-refuse" },
  { name: "字卡：改成長度 0", base: "penghu-busy", commands: [editGraphic("mg-1", { duration: 0 })], expect: "both-refuse" },
  { name: "字卡：改、刪不存在的", base: "phone-made", commands: [editGraphic("沒有", { text: "x" })], expect: "both-refuse" },
  { name: "字卡：刪不存在的", base: "phone-made", commands: [{ type: "delete_motion_graphic", graphicId: "沒有" }], expect: "both-refuse" },
  // 疊加的畫面：加一層，再把圖片、影片放上去。
  { name: "疊加：加一層放照片（子母畫面、浮水印的做法）", base: "phone-made", commands: [addTrack("overlay-1"), importAndAdd("image", 5, "overlay-1", 2, 3)], expect: "same" },
  { name: "疊加：一次復原（加軌、匯入、放上去、縮小）", base: "phone-made", expect: "same", commands: [{
    type: "batch", label: "加子母畫面", commands: [
      addTrack("overlay-1"), { type: "import_asset", asset: assetInput("pip", "video", 6) }, { type: "add_clip", clip: clipInput("pip-clip", "pip", "overlay-1", 1, 4) },
      placeOf("pip-clip", { scale: 0.35, x: 300, y: -500 }),
    ],
  }] },
  { name: "疊加：聲音軌", base: "phone-made", commands: [addTrack("sound-2", { kind: "audio", name: "音效" })], expect: "same" },
  { name: "疊加：軌道 id 重複", base: "phone-made", commands: [addTrack("video-main")], expect: "both-refuse" },
  { name: "疊加：手機不加鎖住的軌道", base: "phone-made", commands: [addTrack("overlay-1", { locked: true })], expect: "ours-stricter" },
];

// ───────────── 隨機情境 ─────────────

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface ClipRef {
  clip: JsonObject;
  siblings: JsonObject[];
}

function clipsOf(doc: JsonObject): ClipRef[] {
  return asObjects(doc.tracks).flatMap((track) => {
    const siblings = asObjects(track.clips);
    return siblings.map((clip) => ({ clip, siblings }));
  });
}

function makeRandomCommand(random: () => number, doc: JsonObject, id: string): EditCommand {
  const fps = doc.fps as number;
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const clips = clipsOf(doc);
  const captions = asObjects(doc.captions);
  const maxEnd = Math.max(1, ...clips.map(({ clip }) => (clip.timelineStart as number) + (clip.duration as number)));
  const frames = (seconds: number) => Math.round(seconds * fps);

  const timeIn = (startTime: number, endTime: number): number => {
    const roll = random();
    if (roll < 0.35) return startTime + (endTime - startTime) * random();
    if (roll < 0.65) return (frames(startTime) + int(1, Math.max(1, frames(endTime - startTime) - 1))) / fps;
    if (roll < 0.75) return startTime;
    if (roll < 0.85) return endTime;
    if (roll < 0.92) return startTime + 0.4 / fps;
    return startTime - 1 + random() * (endTime - startTime + 2);
  };
  const trimSeconds = (duration: number): number => pick([
    () => duration * random(),
    () => int(1, Math.max(1, frames(duration) - 1)) / fps,
    () => 0.3 / fps,
    () => duration,
    () => duration + 0.5,
    () => -0.1,
  ])();

  const roll = random();
  if (clips.length && roll < 0.62) {
    const { clip, siblings } = pick(clips);
    const clipId = clip.id as string;
    const startTime = clip.timelineStart as number;
    const duration = clip.duration as number;
    const op = random();
    if (op < 0.22) return { type: "split_clip", clipId, at: timeIn(startTime, startTime + duration), newClipId: `${id}-split` };
    if (op < 0.30) return { type: "delete_clip", clipId };
    if (op < 0.38) return { type: "ripple_delete_clip", clipId };
    if (op < 0.56) {
      const ordered = [...siblings].sort((a, b) => (a.timelineStart as number) - (b.timelineStart as number));
      const index = ordered.indexOf(clip);
      const previous = ordered[index - 1];
      const next = ordered[index + 1];
      const target = pick([
        () => random() * (maxEnd + 3) - 1,
        () => (previous ? (previous.timelineStart as number) + (previous.duration as number) : 0),
        () => (next ? (next.timelineStart as number) - duration : startTime + 1),
        () => startTime + int(-3, 3) / fps,
        () => startTime + (random() - 0.5) * 0.2,
      ])();
      return { type: "move_clip", clipId, timelineStart: target };
    }
    if (op < 0.68) return { type: "trim_clip_start", clipId, seconds: trimSeconds(duration) };
    if (op < 0.80) return { type: "trim_clip_end", clipId, seconds: trimSeconds(duration) };
    if (op < 0.85) return { type: "set_clip_volume", clipId, volume: pick([0, 0.25, 1, 1.5, 2, 2.2, -0.1]) };
    if (op < 0.93) {
      const seconds = int(1, Math.max(1, frames(duration) - 1)) / fps;
      return {
        type: "batch", label: "剪掉開頭", commands: [
          { type: "trim_clip_start", clipId, seconds },
          { type: "move_clip", clipId, timelineStart: startTime + seconds },
        ],
      };
    }
    return {
      type: "batch", label: "剪掉結尾", commands: [
        { type: "split_clip", clipId, at: timeIn(startTime, startTime + duration), newClipId: `${id}-tail` },
        { type: "delete_clip", clipId: `${id}-tail` },
      ],
    };
  }

  if (clips.length && roll < 0.69) {
    // 自動剪掉空白：1～3 段要保留的範圍，偶爾故意給超出片段、負數、重複點或錯的 id，確認兩邊拒絕的情況一致。
    const { clip } = pick(clips);
    const clipId = clip.id as string;
    const duration = clip.duration as number;
    const point = () => pick([() => random() * duration, () => int(0, frames(duration)) / fps, () => duration + 0.3, () => -0.1, () => duration])();
    const points = Array.from({ length: int(1, 3) * 2 }, point).sort((a, b) => a - b);
    const keepRanges = [];
    for (let index = 0; index < points.length; index += 2) keepRanges.push({ start: points[index]!, end: points[index + 1]! });
    const segmentIds = keepRanges.map((_, index) => (index === 0 ? (random() < 0.95 ? clipId : `${id}-wrong`) : `${id}-keep-${index}`));
    return { type: "smart_cut_clip", clipId, keepRanges, segmentIds };
  }

  if (roll < 0.75) {
    // 加影片／照片／音樂：多半接在某一軌最後（介面的做法），偶爾故意重疊、超過素材、放錯軌、用不存在的素材或軌道。
    const tracks = asObjects(doc.tracks);
    const trackId = random() < 0.95 && tracks.length ? (pick(tracks).id as string) : "track-missing";
    const trackClips = asObjects(tracks.find((item) => item.id === trackId)?.clips);
    const trackEnd = Math.max(0, ...trackClips.map((item) => (item.timelineStart as number) + (item.duration as number)));
    const timelineStart = pick([() => trackEnd, () => trackEnd, () => int(0, frames(maxEnd + 2)) / fps, () => trackEnd - 0.5, () => -0.2])();
    const kind = pick<MediaAssetKind>(["video", "audio", "image"]);
    const assetDuration = kind === "image" ? 5 : int(1, frames(20)) / fps;
    const duration = pick([() => int(1, frames(assetDuration)) / fps, () => assetDuration, () => assetDuration + 0.5, () => 0])();
    const extra: JsonObject = random() < 0.1 ? pick<JsonObject>([{ volume: 2.5 }, { creative: { effectPresetIds: [] } }, { transform: { x: 0.1, y: -0.2, scale: 1.5, rotation: 30, opacity: 0.8 } }]) : {};
    const existing = asObjects(doc.assets);
    if (existing.length && random() < 0.3) {
      const reused = pick(existing);
      const reusedDuration = typeof reused.duration === "number" ? reused.duration : 1;
      return { type: "add_clip", clip: clipInput(`${id}-clip`, reused.id as string, trackId, timelineStart, Math.min(duration, reusedDuration), extra) };
    }
    return importAndAdd(kind, assetDuration, trackId, timelineStart, duration, extra, id);
  }

  if (clips.length && roll < 0.81) {
    // 轉場：多半是介面的做法（相鄰兩段一起加或一起拿掉），偶爾故意給不相鄰、太長、不到 1 格、空白樣式或不存在的片段。
    const { clip, siblings } = pick(clips);
    const clipId = random() < 0.97 ? (clip.id as string) : "clip-missing";
    const clipDuration = clip.duration as number;
    const transition = (): TransitionInput | null => (random() < 0.15 ? null : {
      presetId: random() < 0.92 ? pick(["luma_fade", "lens_blur_cut", "chromatic_whip_cut", "prism_flash_cut", "exp26_depth_push"]) : " ",
      duration: pick([() => 0.35, () => 0.2, () => 1, () => 2, () => 2.5, () => 0.4 / fps, () => 1 / fps, () => int(1, 60) / fps, () => clipDuration + 0.3])(),
    });
    if (random() < 0.5) {
      const ordered = [...siblings].sort((a, b) => (a.timelineStart as number) - (b.timelineStart as number));
      const next = ordered[ordered.indexOf(clip) + 1];
      if (next) return transitionBetween(clipId, next.id as string, transition());
    }
    const side = random();
    const patch: CreativePatch = {};
    if (side < 0.8) patch.transitionIn = transition();
    if (side >= 0.4) patch.transitionOut = transition();
    return creativeOf(clipId, patch);
  }

  if (clips.length && roll < 0.86) {
    // 位置與大小：多半是介面的值（填滿畫面的倍數、轉 90 度、半透明），偶爾給 0、負數、超過 1 的不透明度、不是數字，或不存在的片段。
    const { clip } = pick(clips);
    const clipId = random() < 0.97 ? (clip.id as string) : "clip-missing";
    const patch: TransformPatch = {};
    for (let count = int(1, 3); count > 0; count -= 1) {
      const key = pick(TRANSFORM_KEYS);
      if (key === "scale") patch.scale = pick([() => 0.1 + random() * 3, () => 1, () => 1.78, () => 3.160494, () => 0, () => -0.5, () => Number.NaN])();
      else if (key === "opacity") patch.opacity = pick([() => random(), () => 0, () => 1, () => 1.2, () => -0.1])();
      else if (key === "rotation") patch.rotation = pick([() => random() * 720 - 360, () => 90, () => -90, () => 0, () => Number.POSITIVE_INFINITY])();
      else patch[key] = pick([() => random() * 2000 - 1000, () => 0, () => int(-540, 540), () => Number.NaN])();
    }
    if (random() < 0.4) {
      const siblings = asObjects(asObjects(doc.tracks).find((item) => asObjects(item.clips).includes(clip))?.clips);
      return { type: "batch", label: "套用到全部片段", commands: siblings.map((item) => placeOf(item.id as string, patch)) };
    }
    return placeOf(clipId, patch);
  }

  if (roll < 0.87) {
    // 字卡與疊加軌：多半是介面的做法，偶爾給超出範圍、重複或不存在的 id。
    const graphics = asObjects(doc.motionGraphics);
    const graphicId = () => (graphics.length && random() < 0.9 ? (pick(graphics).id as string) : "graphic-missing");
    const time = () => int(-2, frames(maxEnd)) / fps;
    const op = random();
    if (op < 0.2) return addTrack(random() < 0.9 ? `${id}-track` : (pick(asObjects(doc.tracks)).id as string));
    if (op < 0.55 || !graphics.length) {
      return addGraphic(graphicInput(random() < 0.95 ? `${id}-graphic` : graphicId(), time(), int(0, 120) / fps, {
        x: random() * 1.05, y: random() * 1.05, width: pick([0.3, 0.8, 1, 0]), fontSize: pick([24, 60.5, 120, 0]), outlineWidth: pick([0, 8, 30, 31]), shadowDepth: pick([0, 12, 40]),
        animation: pick(["fade", "slide_up", "pop", "spring_soft"] as const), kind: pick(["title", "tag"] as const),
      }, random() < 0.5));
    }
    if (op < 0.85) {
      const patch: GraphicPatch = {};
      if (random() < 0.5) patch.timelineStart = time();
      if (random() < 0.4) patch.duration = int(0, 150) / fps;
      if (random() < 0.4) patch.text = pick(["改過", "", "第二行\n文字"]);
      if (random() < 0.3) patch.x = random() * 1.1;
      if (random() < 0.2) patch.textColor = pick(["#12ab34", "red"]);
      return editGraphic(graphicId(), patch);
    }
    return { type: "delete_motion_graphic", graphicId: graphicId() };
  }

  if (clips.length && roll < 0.878) {
    // 綠幕：多半是合法的值，偶爾超出範圍、顏色不夠綠、不存在的片段，或拿掉。
    const { clip } = pick(clips);
    const clipId = random() < 0.95 ? (clip.id as string) : "clip-missing";
    if (random() < 0.2) return keyOf(clipId, null);
    const patch: JsonObject = {};
    if (random() < 0.5) patch.similarity = pick([0, 0.03, 0.2, 0.5, 0.52, -0.01]);
    if (random() < 0.5) patch.softness = pick([0.005, 0.1, 0.5, 0.004, 0.6]);
    if (random() < 0.4) patch.edgeBias = pick([-0.1, 0.05, 0.1, 0.2]);
    if (random() < 0.4) patch.despill = pick([0, 0.5, 1, 1.1]);
    if (random() < 0.4) patch.screenColor = pick(["#00FF00", "#1A7F3B", "#0047bb", "#808080", "#12"]);
    if (random() < 0.1) patch.enabled = false;
    return keyOf(clipId, patch, random() < 0.8 ? "green" : "blue");
  }

  if (roll < 0.885) {
    // 畫面比例：介面的五種＋720p、4K，偶爾故意給不是整數、0 或負數。
    const [width, height] = pick<readonly [number, number]>([[1920, 1080], [1080, 1920], [1080, 1080], [1080, 1350], [1440, 1080], [1280, 720], [3840, 2160], [1080.5, 1920], [0, 1080], [1080, -1920]]);
    return resolution(width, height);
  }

  if (clips.length && roll < 0.93) {
    // 濾鏡／調色：多半是範圍內的值（介面的做法），偶爾給剛好在邊界、超出一點、不是數字，或不存在的片段。
    const { clip } = pick(clips);
    const clipId = random() < 0.97 ? (clip.id as string) : "clip-missing";
    const patch: ColorPatch = {};
    for (let count = int(1, 3); count > 0; count -= 1) {
      const key = pick(COLOR_KEYS);
      const [min, max] = COLOR_RANGES[key];
      patch[key] = pick([
        () => min + (max - min) * random(),
        () => min + (max - min) * random(),
        () => Math.round((min + (max - min) * random()) * 100) / 100,
        () => pick([min, max]),
        () => NEUTRAL_COLOR[key],
        () => pick([min - 0.01, max + 0.01]),
        () => Number.NaN,
      ])();
    }
    if (random() < 0.5) {
      // 「套用到全部片段」：同一組值給同一軌的每一段。
      const siblings = asObjects(asObjects(doc.tracks).find((item) => asObjects(item.clips).includes(clip))?.clips);
      return { type: "batch", label: "套用到全部片段", commands: siblings.map((item) => colorOf(item.id as string, patch)) };
    }
    return colorOf(clipId, patch);
  }

  const op = random();
  const captionId = () => (captions.length && random() < 0.9 ? (pick(captions).id as string) : "caption-missing");
  if (op < 0.3 || !captions.length) {
    return {
      type: "add_caption",
      // 我們新增字幕時會對齊影格（Editkin 不會）；對照時給已對齊的時間，只比兩邊共同的語意。
      caption: { id: `${id}-cap`, text: pick(["新字幕", "第二句", "Hello 世界", "😀 表情", "  "]), start: int(-3, frames(maxEnd)) / fps, duration: int(0, 120) / fps },
    };
  }
  if (op < 0.7) {
    const patch: Record<string, unknown> = {};
    if (random() < 0.6) patch.text = pick(["改過", "Edited 字幕", "", "長長長長長長長長長長的一句"]);
    if (random() < 0.3) patch.start = random() * maxEnd - 0.2;
    if (random() < 0.3) patch.duration = pick([random() * 4, 0, 1 / fps, 0.4 / fps]);
    if (random() < 0.3) patch.translation = pick([{ text: "Hi", language: "en" }, null, { text: "", language: "en" }, { text: "やあ", language: "ja" }]);
    return { type: "update_caption", captionId: captionId(), patch };
  }
  if (op < 0.85) return { type: "delete_caption", captionId: captionId() };
  const patch: Record<string, unknown> = {};
  if (random() < 0.5) patch.fontSize = pick([24, 54, 72, 120, -1]);
  if (random() < 0.4) patch.color = pick(["#FFFFFF", "#FFEE00", "#000000AA"]);
  if (random() < 0.3) patch.outlineWidth = int(0, 8);
  if (random() < 0.3) patch.alignment = pick([1, 2, 5, 8, 9, 10]);
  if (random() < 0.3) patch.marginV = int(0, 300);
  if (random() < 0.3) patch.bold = random() < 0.5;
  if (random() < 0.3) patch.italic = random() < 0.5;
  if (random() < 0.2) patch.backgroundColor = pick(["#00000000", "#00000080"]);
  if (random() < 0.2) patch.fontFamily = pick(["Noto Sans TC", "Noto Serif TC"]);
  if (random() < 0.2) patch.translationFontSize = pick([20, 36, 60, 0]);
  if (random() < 0.2) patch.translationColor = pick(["#DCE8FF", "#00FF00"]);
  if (!Object.keys(patch).length) patch.fontSize = 48;
  return { type: "set_caption_style", patch };
}

// ───────────── 主程式 ─────────────

const counts = { same: 0, "both-refuse": 0, "ours-stricter": 0, mismatch: 0 };
const stricterReasons = new Map<string, number>();
const mismatches: string[] = [];
const categories = new Map<string, { count: number; example: string }>();

/**
 * 不一致歸類（拿掉數字與陣列位置），每類只印一個例子。
 * 為什麼：只印前 10 個時，第一次跑的前 10 個全是同一種，其他種類完全看不到。
 */
function mismatchCategory(command: EditCommand, detail: string): string {
  const type = command.type === "batch" ? `batch(${command.commands.map((inner) => inner.type).join("+")})` : command.type;
  const shape = detail.replace(/Editkin=.*$/, "").replace(/\[\d+\]/g, "[]").replace(/-?\d+(\.\d+)?(e-?\d+)?/g, "#").slice(0, 120);
  return `${type}｜${shape}`;
}

function noteMismatch(where: string, command: EditCommand, detail: string): void {
  const text = `${where}\n    指令：${JSON.stringify(command)}\n    ${detail}`;
  mismatches.push(text);
  const key = mismatchCategory(command, detail);
  const entry = categories.get(key);
  if (entry) entry.count += 1;
  else categories.set(key, { count: 1, example: text });
}

function record(outcome: Outcome, where: string, command: EditCommand): void {
  counts[outcome.kind] += 1;
  if (outcome.kind === "ours-stricter") stricterReasons.set(outcome.reason, (stricterReasons.get(outcome.reason) ?? 0) + 1);
  if (outcome.kind === "mismatch") noteMismatch(where, command, outcome.detail);
}

let scenarioFailures = 0;
for (const scenario of SCENARIOS) {
  let state = start(scenario.base);
  const kinds: Outcome["kind"][] = [];
  for (const command of scenario.commands) {
    const { outcome, next } = step(state, command);
    kinds.push(outcome.kind);
    if (outcome.kind === "mismatch") noteMismatch(`固定情境「${scenario.name}」`, command, outcome.detail);
    state = next;
  }
  // 從 Editkin 存的較新版檔開始時，手機刻意更保守（例如有新版欄位的片段不給切）是設計，不算不符；不一致仍然算。
  const ok = kinds.every((kind) => kind === scenario.expect || (START === "editkin" && scenario.expect === "same" && kind === "ours-stricter"));
  if (!ok) {
    scenarioFailures += 1;
    console.log(`✗ ${scenario.name}：預期 ${scenario.expect}，實際 ${kinds.join("、")}`);
  }
}

const startedAt = Date.now();
for (const base of Object.keys(BASES)) {
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const random = mulberry32(seed * 7919 + base.length);
    let state = start(base);
    for (let index = 0; index < STEPS; index += 1) {
      const command = makeRandomCommand(random, state.ours, `r${seed}-${index}`);
      const { outcome, next } = step(state, command);
      record(outcome, `隨機 ${base} seed=${seed} 第 ${index + 1} 步`, command);
      state = next;
    }
  }
}
const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
const total = counts.same + counts["both-refuse"] + counts["ours-stricter"] + counts.mismatch;
const reasonText = [...stricterReasons.entries()].sort((a, b) => b[1] - a[1]).map(([reason, count]) => `${reason} ${count}`).join("、") || "無";

const lines = [
  `Editkin 對照測試（${label}，commit ${commit}；起始檔：${START === "editkin" ? "Editkin 存過的檔" : "手機的檔"}）`,
  `固定情境：${SCENARIOS.length} 個，${scenarioFailures ? `${scenarioFailures} 個不符預期` : "全部符合預期"}`,
  `隨機情境：${total} 步（${Object.keys(BASES).length} 份專案 × ${SEEDS} 組 × ${STEPS} 步，${seconds} 秒）`,
  `  兩邊結果相同、且 Editkin 打得開：${counts.same}`,
  `  兩邊都拒絕：${counts["both-refuse"]}`,
  `  （Editkin 拒絕的關卡：指令檢查 ${editkinRefusals["command-schema"]}、剪輯規則 ${editkinRefusals["edit-rule"]}、存檔前檢查 ${editkinRefusals["save-check"]}；含固定情境）`,
  `  手機刻意更保守（Editkin 允許、手機拒絕）：${counts["ours-stricter"]}（${reasonText}）`,
  `  不一致：${mismatches.length}`,
];
const sortedCategories = [...categories.entries()].sort((a, b) => b[1].count - a[1].count);
const categoryLines = sortedCategories.map(([key, { count }]) => `【${count} 次】${key}`);
console.log(lines.join("\n"));
if (sortedCategories.length) {
  console.log(`\n不一致分 ${sortedCategories.length} 類（每類一個例子）：`);
  for (const [index, [key, { count, example }]] of sortedCategories.slice(0, 30).entries()) {
    console.log(`  ${index + 1}.【${count} 次】${key}\n    例：${example}`);
  }
  if (sortedCategories.length > 30) console.log(`  …另外 ${sortedCategories.length - 30} 類沒列出`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const categoryText = categoryLines.length ? `\n**不一致分類**\n\n${categoryLines.map((line) => `- ${line}`).join("\n")}\n` : "";
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Editkin 對照測試\n\n${lines.map((line) => `- ${line.trim()}`).join("\n")}\n${categoryText}`);
}
// 刻意保守的比例過高代表隨機情境大多被擋下、沒測到東西，也算失敗。
const meaningful = counts.same >= total * 0.3;
if (!meaningful) console.log(`\n相同結果只佔 ${counts.same}/${total}，隨機情境沒有測到足夠的成功案例。`);
process.exit(mismatches.length || scenarioFailures || !meaningful ? 1 : 0);

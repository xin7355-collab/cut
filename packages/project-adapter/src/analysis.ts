import { asObjects, isObject, type JsonObject, type JsonValue } from "./json";
import { unknownKeysOf } from "./known";
import { schemaStatusOf } from "./format";

export type PathSegment = string | number;
export type JsonPath = PathSegment[];

export type ClipBlockerCode =
  | "locked-track"
  | "keyframes"
  | "masks"
  | "motion-tracking"
  | "expressions"
  | "unknown-fields"
  | "external-reference"
  | "read-only-schema";

export interface ClipBlocker {
  code: ClipBlockerCode;
  message: string;
}

export interface ClipAnalysis {
  clipId: string;
  trackIndex: number;
  clipIndex: number;
  /** 分割、修剪：會改變片段長度或素材起點。 */
  canRetime: boolean;
  /** 刪除、波紋刪除。 */
  canDelete: boolean;
  /** 移動、改音量。 */
  canMove: boolean;
  blockers: ClipBlocker[];
  templateBound: boolean;
}

export interface ReferenceIndex {
  /** id → 文件裡「其他地方」出現這個字串的路徑（不含自己的 id 欄位）。 */
  references: Map<string, JsonPath[]>;
}

const referenceCache = new WeakMap<JsonObject, ReferenceIndex>();

/**
 * 掃整份文件，找出每個片段／字幕／字卡 id 在哪些地方被參照。
 * 新版 Editkin 可能加了我們不認識、但會指向片段 id 的欄位（例如 0.31 起的去背、MV 標題）；
 * 刪掉被參照的片段會留下斷掉的參照，Editkin 可能直接拒開。所以未知位置的參照一律擋下刪除與分割。
 */
export function buildReferenceIndex(doc: JsonObject): ReferenceIndex {
  const cached = referenceCache.get(doc);
  if (cached) return cached;
  const ids = new Set<string>();
  for (const track of asObjects(doc.tracks)) for (const clip of asObjects(track.clips)) if (typeof clip.id === "string") ids.add(clip.id);
  for (const caption of asObjects(doc.captions)) if (typeof caption.id === "string") ids.add(caption.id);
  for (const graphic of asObjects(doc.motionGraphics)) if (typeof graphic.id === "string") ids.add(graphic.id);
  const references = new Map<string, JsonPath[]>();
  const path: PathSegment[] = [];
  const visit = (value: JsonValue) => {
    if (typeof value === "string") {
      if (ids.has(value) && !isOwnIdPath(path)) {
        const list = references.get(value) ?? [];
        list.push([...path]);
        references.set(value, list);
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        path.push(index);
        visit(item);
        path.pop();
      });
      return;
    }
    if (isObject(value)) {
      for (const [key, item] of Object.entries(value)) {
        path.push(key);
        visit(item);
        path.pop();
      }
    }
  };
  visit(doc);
  const index = { references };
  referenceCache.set(doc, index);
  return index;
}

function isOwnIdPath(path: readonly PathSegment[]): boolean {
  // tracks[i].clips[j].id、captions[k].id、motionGraphics[k].id 是物件自己的 id，不算參照。
  if (path.length === 5 && path[0] === "tracks" && path[2] === "clips" && path[4] === "id") return true;
  return path.length === 3 && (path[0] === "captions" || path[0] === "motionGraphics") && path[2] === "id";
}

export type ReferenceKind = "layer" | "motion" | "template" | "external";

export function classifyReference(path: readonly PathSegment[]): ReferenceKind {
  const [first, , third, , fifth, sixth, seventh] = path;
  if (first === "tracks" && third === "clips" && fifth === "layer" && (sixth === "parentClipId" || (sixth === "trackMatte" && seventh === "sourceClipId"))) return "layer";
  if (first === "motionTracks" && path.length === 3 && path[2] === "clipId") return "motion";
  if (first === "templateApplication" && (path[1] === "before" || path[1] === "applied") && path[2] === "clips" && path[4] === "clipId" && path.length === 5) return "template";
  return "external";
}

export function formatPath(path: readonly PathSegment[]): string {
  return path.map((segment) => (typeof segment === "number" ? `[${segment}]` : `.${segment}`)).join("").replace(/^\./, "");
}

export function analyzeClip(doc: JsonObject, trackIndex: number, clipIndex: number): ClipAnalysis {
  const track = asObjects(doc.tracks)[trackIndex];
  const clip = track ? asObjects(track.clips)[clipIndex] : undefined;
  if (!track || !clip) throw new Error(`找不到片段位置 ${trackIndex}/${clipIndex}`);
  const clipId = typeof clip.id === "string" ? clip.id : "";
  const blockers: ClipBlocker[] = [];
  const status = schemaStatusOf(doc.schemaVersion).status;
  if (status === "unknown") blockers.push({ code: "read-only-schema", message: "專案格式無法辨識版本，只能檢視。" });
  if (track.locked === true) blockers.push({ code: "locked-track", message: "所在軌道已鎖定（在 Editkin 解鎖後才能改）。" });
  if (Array.isArray(clip.keyframes) && clip.keyframes.length > 0) blockers.push({ code: "keyframes", message: "片段有關鍵影格動畫；切開時要重算動畫，請在電腦上用 Editkin 處理。" });
  if (Array.isArray(clip.masks) && clip.masks.length > 0) blockers.push({ code: "masks", message: "片段有遮罩；切開時要重算遮罩，請在電腦上處理。" });
  if (isObject(clip.expressions) && Object.keys(clip.expressions).length > 0) blockers.push({ code: "expressions", message: "片段有表達式動畫，請在電腦上處理。" });
  const unknown = [
    ...unknownKeysOf("clip", clip),
    ...(isObject(clip.creative) ? unknownKeysOf("creative", clip.creative).map((key) => `creative.${key}`) : []),
    ...(isObject(clip.layer) ? unknownKeysOf("layer", clip.layer).map((key) => `layer.${key}`) : []),
  ];
  if (unknown.length) blockers.push({ code: "unknown-fields", message: `片段有新版欄位（${unknown.join("、")}），可能影響時間計算（例如變速），不在手機上切或修剪。` });
  const references = buildReferenceIndex(doc).references.get(clipId) ?? [];
  const kinds = references.map(classifyReference);
  if (kinds.includes("motion")) blockers.push({ code: "motion-tracking", message: "片段有動態追蹤資料，請在電腦上處理。" });
  const external = references.filter((_, index) => kinds[index] === "external");
  if (external.length) blockers.push({ code: "external-reference", message: `片段被其他元素參照（${external.slice(0, 3).map(formatPath).join("、")}${external.length > 3 ? "…" : ""}），刪除或切開可能讓那些元素失效。` });
  const has = (code: ClipBlockerCode) => blockers.some((blocker) => blocker.code === code);
  const readOnly = has("read-only-schema") || has("locked-track");
  return {
    clipId,
    trackIndex,
    clipIndex,
    canRetime: blockers.length === 0,
    canDelete: !readOnly && !has("motion-tracking") && !has("external-reference"),
    canMove: !readOnly,
    blockers,
    templateBound: kinds.includes("template"),
  };
}

/** 這個片段／字幕／字卡 id 在哪些「手機不認得的地方」被指著：有的話刪掉它會留下斷掉的參照。 */
export function externalReferences(doc: JsonObject, id: string): JsonPath[] {
  return (buildReferenceIndex(doc).references.get(id) ?? []).filter((path) => classifyReference(path) === "external");
}

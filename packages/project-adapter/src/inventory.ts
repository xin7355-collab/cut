import { asObjects, isObject, type JsonObject, type JsonValue } from "./json";
import { KNOWN_KEYS, isKnownKey, type KnownEntity } from "./known";
import type { ParsedEditkin } from "./format";

export type ValueType = "string" | "number" | "boolean" | "null" | "array" | "object";

export interface KeyStat {
  key: string;
  count: number;
  types: Partial<Record<ValueType, number>>;
  /** 只對「不認識的欄位」填：值是物件或物件陣列時，下一層有哪些欄位名稱（不含值）。 */
  childKeys?: Record<string, number>;
}

export interface EntityInventory {
  entity: KnownEntity;
  total: number;
  known: KeyStat[];
  unknown: KeyStat[];
}

export interface ProjectCounts {
  assets: Record<string, number>;
  tracks: Record<string, number>;
  clips: number;
  captions: number;
  compositions: number;
  motionTracks: number;
  motionGraphics: number;
}

export interface Inventory {
  entities: EntityInventory[];
  counts: ProjectCounts;
  unknownTotal: number;
}

export function valueType(value: JsonValue | undefined): ValueType {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "object") return "object";
  return typeof value as "string" | "number" | "boolean";
}

function collect(entity: KnownEntity, items: JsonObject[]): EntityInventory {
  const stats = new Map<string, KeyStat>();
  for (const item of items) {
    for (const [key, value] of Object.entries(item)) {
      const stat = stats.get(key) ?? { key, count: 0, types: {} };
      stat.count += 1;
      const type = valueType(value);
      stat.types[type] = (stat.types[type] ?? 0) + 1;
      if (!isKnownKey(entity, key)) {
        const children = isObject(value) ? [value] : asObjects(Array.isArray(value) ? value : undefined);
        if (children.length) {
          stat.childKeys ??= {};
          for (const child of children) for (const childKey of Object.keys(child)) stat.childKeys[childKey] = (stat.childKeys[childKey] ?? 0) + 1;
        }
      }
      stats.set(key, stat);
    }
  }
  const order = new Map<string, number>(KNOWN_KEYS[entity].map((key, index) => [key, index]));
  const all = [...stats.values()];
  return {
    entity,
    total: items.length,
    // 掌鏡自己的欄位（isKnownKey 認得、但不在 Editkin 的清單上）排在最後。
    known: all.filter((stat) => isKnownKey(entity, stat.key)).sort((a, b) => (order.get(a.key) ?? order.size) - (order.get(b.key) ?? order.size)),
    unknown: all.filter((stat) => !isKnownKey(entity, stat.key)).sort((a, b) => a.key.localeCompare(b.key, "en")),
  };
}

export function buildInventory(doc: JsonObject): Inventory {
  const assets = asObjects(doc.assets);
  const tracks = asObjects(doc.tracks);
  const clips = tracks.flatMap((track) => asObjects(track.clips));
  const captions = asObjects(doc.captions);
  const captionStyle = isObject(doc.captionStyle) ? [doc.captionStyle] : [];
  const creatives = clips.flatMap((clip) => (isObject(clip.creative) ? [clip.creative] : []));
  const layers = clips.flatMap((clip) => (isObject(clip.layer) ? [clip.layer] : []));
  const entities = [
    collect("project", [doc]),
    collect("asset", assets),
    collect("track", tracks),
    collect("clip", clips),
    collect("caption", captions),
    collect("captionStyle", captionStyle),
    collect("creative", creatives),
    collect("layer", layers),
  ];
  const countBy = (items: JsonObject[], key: string) => {
    const result: Record<string, number> = {};
    for (const item of items) {
      const value = typeof item[key] === "string" ? (item[key] as string) : "（未知）";
      result[value] = (result[value] ?? 0) + 1;
    }
    return result;
  };
  return {
    entities,
    counts: {
      assets: countBy(assets, "kind"),
      tracks: countBy(tracks, "kind"),
      clips: clips.length,
      captions: captions.length,
      compositions: asObjects(doc.compositions).length,
      motionTracks: asObjects(doc.motionTracks).length,
      motionGraphics: asObjects(doc.motionGraphics).length,
    },
    unknownTotal: entities.reduce((sum, entity) => sum + entity.unknown.length, 0),
  };
}

const ENTITY_LABEL: Record<KnownEntity, string> = {
  project: "專案",
  asset: "素材",
  track: "軌道",
  clip: "片段",
  caption: "字幕",
  captionStyle: "字幕樣式",
  creative: "片段效果",
  layer: "圖層",
};

export function entityLabel(entity: KnownEntity): string {
  return ENTITY_LABEL[entity];
}

function describeTypes(types: KeyStat["types"]): string {
  return Object.entries(types).map(([type, count]) => `${type}×${count}`).join("/");
}

/**
 * 隱私安全的格式報告：只列欄位「名稱、型別、數量」，不含任何字幕文字、檔名、路徑或數值內容，
 * 可以直接貼到公開的地方請人幫忙對格式。
 */
export function shapeReport(parsed: ParsedEditkin, inventory: Inventory = buildInventory(parsed.doc)): string {
  const doc = parsed.doc;
  const lines: string[] = [];
  lines.push("掌鏡 格式報告 v1（只含欄位名稱與數量，不含內容）");
  lines.push(`schemaVersion=${parsed.schemaVersion ?? "無"}（${parsed.schemaStatus}） revision型別=${valueType(doc.revision)} fps=${typeof doc.fps === "number" ? doc.fps : "?"} 畫面=${typeof doc.width === "number" ? doc.width : "?"}x${typeof doc.height === "number" ? doc.height : "?"}`);
  lines.push(`排版：縮排=${JSON.stringify(parsed.formatting.indent)} 換行=${parsed.formatting.eol === "\r\n" ? "CRLF" : "LF"} 結尾換行=${parsed.formatting.trailingNewline ? "有" : "無"} 逐位元組還原=${parsed.roundTripExact ? "一致" : "不一致"} 大小=${parsed.byteLength}B`);
  const c = inventory.counts;
  const fmt = (record: Record<string, number>) => Object.entries(record).map(([key, value]) => `${key}=${value}`).join(" ") || "0";
  lines.push(`數量：素材[${fmt(c.assets)}] 軌道[${fmt(c.tracks)}] 片段=${c.clips} 字幕=${c.captions} 預合成=${c.compositions} 追蹤=${c.motionTracks} 動態圖卡=${c.motionGraphics}`);
  for (const entity of inventory.entities) {
    if (entity.total === 0) continue;
    const unknown = entity.unknown.map((stat) => {
      const children = stat.childKeys ? ` {${Object.entries(stat.childKeys).map(([key, count]) => `${key}×${count}`).join(",")}}` : "";
      return `${stat.key}:${describeTypes(stat.types)}${children}`;
    });
    lines.push(`${ENTITY_LABEL[entity.entity]}（${entity.total}）新版欄位：${unknown.length ? unknown.join("；") : "無"}`);
    const missingKnown = KNOWN_KEYS[entity.entity].filter((key) => !entity.known.some((stat) => stat.key === key));
    if (entity.entity !== "captionStyle" && missingKnown.length && missingKnown.length < KNOWN_KEYS[entity.entity].length) {
      lines.push(`  └ 這次沒出現的已知欄位：${missingKnown.join(",")}`);
    }
  }
  return lines.join("\n");
}

const JSON_SHAPE_MAX_LINES = 400;

/**
 * 認不出是 Editkin 專案時（例如新版大改結構）用的通用格式報告：
 * 把整份 JSON 的「路徑→型別×次數」列出來，陣列索引合併成 []，不含任何值。
 */
export function jsonShapeReport(value: JsonValue): string {
  const stats = new Map<string, Partial<Record<ValueType, number>>>();
  const visit = (node: JsonValue, path: string, depth: number) => {
    const type = valueType(node);
    const entry = stats.get(path) ?? {};
    entry[type] = (entry[type] ?? 0) + 1;
    stats.set(path, entry);
    if (depth >= 8) return;
    if (Array.isArray(node)) for (const item of node) visit(item, `${path}[]`, depth + 1);
    else if (isObject(node)) for (const [key, item] of Object.entries(node)) visit(item, `${path}.${key}`, depth + 1);
  };
  visit(value, "$", 0);
  const lines = [...stats.entries()].map(([path, types]) => `${path} ${describeTypes(types)}`);
  const header = "掌鏡 通用格式報告 v1（只含欄位路徑、型別與次數，不含內容）";
  const clipped = lines.length > JSON_SHAPE_MAX_LINES ? [...lines.slice(0, JSON_SHAPE_MAX_LINES), `…另有 ${lines.length - JSON_SHAPE_MAX_LINES} 行`] : lines;
  return [header, ...clipped].join("\n");
}

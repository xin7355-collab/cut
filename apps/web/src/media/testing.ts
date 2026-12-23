import { applyEdit, type EditCommand, type GraphicInput } from "@cut/editor-core";
import { buildView, createPhoneProject, newGraphic, newMediaAsset, newTimelineClip, type JsonObject, type NewGraphicFields, type ProjectView } from "@cut/project-adapter";
import type { Measure } from "./captions";

/** 單元測試共用的假專案與量字寬（只給 *.test.ts 用）。 */

/** 每個字的寬度 = 字級：中英文一樣寬，方便用手算。 */
export const measure: Measure = (text, font) => [...text].length * Number(/([\d.]+)px/.exec(font)![1]);

/** 主畫面接著放好幾段影片；秒數給負的就是照片。素材、片段 id 依序是 asset-1、clip-1… */
export function movie(seconds: readonly number[] = [4, 6], size: { width: number; height: number } = { width: 1080, height: 1920 }): JsonObject {
  const doc = createPhoneProject([{ name: "base.mov", duration: 1, ...size }], { name: "測試", newId: () => "base", now: new Date("2026-12-23T00:00:00Z") }).doc;
  let start = 0;
  const assets: JsonObject[] = [];
  const clips: JsonObject[] = [];
  seconds.forEach((value, index) => {
    const duration = Math.abs(value);
    const kind = value < 0 ? "image" : "video";
    assets.push(newMediaAsset({ id: `asset-${index + 1}`, name: `${index + 1}.${kind === "image" ? "jpg" : "mov"}`, kind, duration, ...size }));
    clips.push(newTimelineClip({ id: `clip-${index + 1}`, assetId: `asset-${index + 1}`, trackId: "video-main", timelineStart: start, sourceStart: 0, duration, volume: 1 }));
    start += duration;
  });
  return { ...doc, ...size, assets, tracks: (doc.tracks as JsonObject[]).map((track) => ({ ...track, clips: track.id === "video-main" ? clips : [] })) };
}

/** 套用一串指令（指令本身是批次也可以：拆開成同一批）。 */
export function edit(doc: JsonObject, ...commands: EditCommand[]): JsonObject {
  const flat = commands.flatMap((command) => (command.type === "batch" ? command.commands : [command]));
  return flat.length ? applyEdit(doc, { type: "batch", label: "測試", commands: flat }).doc : doc;
}

export const viewOf = (doc: JsonObject): ProjectView => buildView(doc);

/** 聲音軌上放一段聲音（素材 id 是 asset-<id>）；軌道不存在就加一條。role 不給是電腦版放的一般聲音。 */
export function soundCommands(doc: JsonObject, id: string, timelineStart: number, duration: number, more: { track?: string; role?: string; volume?: number; length?: number; uri?: string } = {}): EditCommand[] {
  const trackId = more.track ?? "audio-main";
  const known = (doc.tracks as JsonObject[]).some((track) => track.id === trackId);
  return [
    ...(known ? [] : [{ type: "add_track", track: { id: trackId, name: trackId, kind: "audio", locked: false, muted: false, clips: [] } } satisfies EditCommand]),
    { type: "import_asset", asset: newMediaAsset({ id: `asset-${id}`, name: `${id}.mp3`, kind: "audio", duration: more.length ?? duration, ...(more.role ? { role: more.role } : {}), ...(more.uri ? { uri: more.uri } : {}) }) as never },
    { type: "add_clip", clip: newTimelineClip({ id, assetId: `asset-${id}`, trackId, timelineStart, sourceStart: 0, duration, volume: more.volume ?? 1 }) as never },
  ];
}

/** 一張手機加的字卡（own: null 是電腦版加的那種，沒有 cut 欄位）。 */
export function titleCommand(id: string, timelineStart: number, duration: number, more: Partial<NewGraphicFields> | { own: null } = {}): EditCommand {
  const { own, ...fields } = more as Partial<Omit<NewGraphicFields, "own">> & { own?: NewGraphicFields["own"] | null };
  const { cut, ...graphic } = newGraphic({
    id, name: "標題", kind: "title", text: "你好", timelineStart, duration, x: 0.1, y: 0.1, width: 0.5, fontSize: 80, fontFamily: "Noto Sans TC", fontWeight: 700,
    outlineWidth: 6, shadowDepth: 0, cornerRadius: 10, textColor: "#FFFFFF", backgroundColor: "#000000", accentColor: "#000000", animation: "fade", ...fields, own: own ?? { align: "center" },
  });
  return { type: "add_motion_graphic", graphic: (own === null ? graphic : { ...graphic, cut: cut! }) as GraphicInput };
}

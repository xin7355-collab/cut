import type { ClipView, JsonObject, ProjectView } from "@cut/project-adapter";
import type { ExportBatch, RenderResult } from "./exportFile";
import type { Sighting } from "./follow";
import { clipsToFollow, formatName, versionIn, type CanvasFormat, type FormatOptions } from "./formats";
import { CANVAS_FORMATS, type Size } from "./placement";
import { buildRenderPlan, type RenderPlan } from "./plan";

/**
 * 同一支影片一次輸出好幾種比例：一支做完才做下一支（手機的編碼器和記憶體一次只夠做一支）。
 * 做好的不會因為後面有一支失敗、或中途按取消就不見。純流程，Node 可測；真正的輸出由呼叫的一方給。
 */

export interface ExportVersion {
  id: string;
  /** 顯示用的名字：「9:16 直式」。 */
  name: string;
  /** 換成哪種比例；null 是專案現在的比例（照專案原樣，不用重新擺）。 */
  format: CanvasFormat | null;
  size: Size;
}

/** 可以輸出的比例：第一個是專案現在的，後面是其他種。 */
export function exportVersions(project: Size): ExportVersion[] {
  const own = CANVAS_FORMATS.find((format) => format.width === project.width && format.height === project.height);
  const name = own ? formatName(own) : `${project.width}×${project.height}`;
  return [
    { id: OWN_VERSION, name, format: null, size: { width: project.width, height: project.height } },
    ...CANVAS_FORMATS.filter((format) => format !== own).map((format) => ({ id: format.id, name: formatName(format), format, size: { width: format.width, height: format.height } })),
  ];
}

export const OWN_VERSION = "own";

/** 檔名後面加的比例：「-9x16」（檔名不能有冒號）。 */
const suffixOf = ({ name }: ExportVersion) => `-${name.split(" ")[0]!.replace(/[:×]/g, "x")}`;

export interface VersionTask {
  version: ExportVersion;
  plan: RenderPlan;
  /** 只輸出一支時是空的。 */
  suffix: string;
  batch: ExportBatch;
}

export interface VersionsOptions extends Omit<FormatOptions, "sightings"> {
  doc: JsonObject;
  view: ProjectView;
  versions: readonly ExportVersion[];
  signal: AbortSignal;
  /** 開始做第幾支（從 0 算）。 */
  onVersion: (index: number) => void;
  /** 看每一段的人在哪裡（placing 是 follow、而且真的有東西會被裁掉才會用到）。 */
  findPeople: (clips: readonly ClipView[]) => Promise<ReadonlyMap<string, readonly Sighting[]>>;
  render: (task: VersionTask) => Promise<RenderResult>;
  /** 每做好一支就通知（slot：第幾支）：後面的還沒做完就先記下來，網頁被關掉才拿得回來。 */
  onFinished?: (made: FinishedVersion, slot: number) => void;
}

/** 做好的一支。 */
export interface FinishedVersion {
  version: ExportVersion;
  result: RenderResult;
}

export interface VersionsOutcome {
  finished: FinishedVersion[];
  failed: { version: ExportVersion; message: string }[];
  cancelled: boolean;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export async function renderVersions({ doc, view, versions, signal, onVersion, findPeople, render, onFinished, ...options }: VersionsOptions): Promise<VersionsOutcome> {
  const { media, placing } = options;
  const outcome: VersionsOutcome = { finished: [], failed: [], cancelled: false };
  const loudness: ExportBatch["loudness"] = {};
  const follow = placing === "follow" ? clipsToFollow(view, media, versions.flatMap(({ format }) => format ?? [])) : [];
  let sightings: ReadonlyMap<string, readonly Sighting[]> | null = null;
  let notFound = "";

  for (const [index, version] of versions.entries()) {
    onVersion(index);
    try {
      if (version.format && follow.length && !sightings) {
        // 找人的程式載不起來（沒有網路）：不要整支不做，改成對著中間，並且講清楚。
        sightings = await findPeople(follow).catch((error: unknown) => {
          signal.throwIfAborted();
          notFound = `${messageOf(error).replace(/。?$/, "。")}這一支的畫面先對著中間。`;
          return new Map<string, readonly Sighting[]>();
        });
      }
      signal.throwIfAborted();
      const { plan, notes } = version.format
        ? versionIn(version.format, doc, { ...options, ...(sightings ? { sightings } : {}) })
        : { plan: buildRenderPlan(doc, view, new Set(media.keys())), notes: [] };
      const held = outcome.finished.reduce((sum, { result }) => sum + (result.storage === "memory" ? result.file.size : 0), 0);
      const result = await render({ version, plan, suffix: versions.length > 1 ? suffixOf(version) : "", batch: { slot: index, held, loudness } });
      const made: FinishedVersion = { version, result: { ...result, notes: [...(version.format && notFound ? [notFound] : []), ...notes, ...result.notes] } };
      outcome.finished.push(made);
      onFinished?.(made, index);
    } catch (error) {
      if (signal.aborted) {
        outcome.cancelled = true;
        break;
      }
      outcome.failed.push({ version, message: messageOf(error) });
    }
  }
  return outcome;
}

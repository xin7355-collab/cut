import { applyEdit, type EditCommand } from "@cut/editor-core";
import { buildView, isFrozen, type ClipView, type JsonObject, type ProjectView, type TransformView } from "@cut/project-adapter";
import { isAnimated, mainVideoTrack } from "./plan";

/**
 * 同一支影片剪掉中間一段，接起來的人會「跳一下」（跳接）。後一段放大一點，看起來像換了一個鏡位，跳就不明顯了：
 * 短影音常用的做法。存成片段的位置（update_clip_transform），電腦版打開也一樣。
 */

/** 放大幾倍：再小看不出換了鏡位，再大 1080p 的影片會糊。 */
export const PUNCH_SCALE = 1.15;
/** 放大時不動的點在畫面中心上方這麼多（佔高度）：臉多半在中間偏上，從正中央放大會切到頭頂。 */
const ANCHOR = 0.1;

const round = (value: number) => Math.round(value * 10_000) / 10_000;

/** 放大之後的位置：畫面上中間偏上的那一點不動。 */
export function punchedTransform(place: TransformView, height: number): { x: number; y: number; scale: number } {
  return {
    x: round(place.x * PUNCH_SCALE),
    y: round(place.y * PUNCH_SCALE + ANCHOR * (PUNCH_SCALE - 1) * height),
    scale: round(place.scale * PUNCH_SCALE),
  };
}

type Place = Pick<TransformView, "x" | "y" | "scale">;

/** 看起來一樣大、在同一個位置（差不到 1%）。 */
function samePlace(a: Place, b: Place, height: number): boolean {
  return Math.abs(a.scale / b.scale - 1) < 0.01 && Math.abs(a.x - b.x) < height * 0.01 && Math.abs(a.y - b.y) < height * 0.01;
}

/** 這兩段的接點是不是跳接：同一支影片、緊接著、但素材的時間不連續。連續的（只是切開來套不同濾鏡）不會跳，不用處理。並排的不放大：旁邊的畫面會被推出去。 */
function isJumpCut(left: ClipView, right: ClipView, fps: number): boolean {
  if (left.side || right.side || left.assetId !== right.assetId || Math.abs(left.end - right.start) > 0.5 / fps) return false;
  if (isFrozen(left.timing) || isFrozen(right.timing) || left.timing?.reverse || right.timing?.reverse) return false;
  return Math.abs(left.sourceStart + left.sourceDuration - right.sourceStart) > 1 / fps;
}

/**
 * 主畫面軌上每個跳接，前後兩段一大一小要怎麼改。本來就不一樣大的（之前做過、自己調過）不動，所以做幾次都一樣。
 * only：只處理和這些片段有關的接點（剛剪出來的）；不給就是整支。
 */
export function punchCommands(view: ProjectView, only: ReadonlySet<string> | null = null): EditCommand[] {
  const clips = [...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start);
  const commands: EditCommand[] = [];
  /** 目前這一串跳接裡，沒放大的那個擺法。 */
  let base: Place | null = null;
  let previous: Place | null = null;
  /** 上一段剛被改過：下一段可能變成和它一樣大，要接著檢查。 */
  let changed = false;
  clips.forEach((clip, index) => {
    const left = clips[index - 1];
    const place: Place = { x: clip.transform.x, y: clip.transform.y, scale: clip.transform.scale };
    if (!left || !previous || !base || !isJumpCut(left, clip, view.fps)) {
      base = previous = place;
      changed = false;
      return;
    }
    if (place.scale < base.scale) base = place;
    const involved = only === null || changed || only.has(clip.id) || only.has(left.id);
    const same = left.transform.rotation === clip.transform.rotation && samePlace(place, previous, view.height);
    changed = involved && same && clip.analysis.canMove && !isAnimated(clip);
    if (!changed) {
      previous = place;
      return;
    }
    const zoomed = punchedTransform({ ...clip.transform, ...base }, view.height);
    const next: Place = samePlace(place, zoomed, view.height) ? base : punchedTransform(clip.transform, view.height);
    commands.push({ type: "update_clip_transform", clipId: clip.id, patch: { ...next } });
    previous = next;
  });
  return commands;
}

/** 剪輯的批次後面接上「剪開的地方一大一小」，還是同一筆可以復原的動作。 */
export function withPunchIn(doc: JsonObject, before: ProjectView, command: EditCommand): EditCommand {
  if (command.type !== "batch") return command;
  let applied;
  try {
    applied = applyEdit(doc, command);
  } catch {
    // 剪不了的原因交給真的執行時說明（controller.edit 會顯示），這裡不重複報。
    return command;
  }
  const known = new Set(before.tracks.flatMap((track) => track.clips.map((clip) => clip.id)));
  const view = buildView(applied.doc);
  const cut = new Set(command.commands.flatMap((item) => (item.type === "smart_cut_clip" ? [item.clipId] : [])));
  for (const clip of mainVideoTrack(view)?.clips ?? []) if (!known.has(clip.id)) cut.add(clip.id);
  const extra = punchCommands(view, cut);
  // 用解析過的指令：剪出來的新片段 id 已經決定，後面的放大才指得到它們。
  const resolved = applied.command.type === "batch" ? applied.command.commands : command.commands;
  return extra.length ? { type: "batch", label: command.label, commands: [...resolved, ...extra] } : command;
}

const KEY = "cut.punchIn";

/** 上次有沒有選「一大一小」：剪空白和 AI 剪輯導演共用。 */
export function loadPunchIn(storage: Pick<Storage, "getItem"> | null = globalThis.localStorage ?? null): boolean {
  try {
    return storage?.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function savePunchIn(value: boolean, storage: Pick<Storage, "setItem"> | null = globalThis.localStorage ?? null): void {
  try {
    storage?.setItem(KEY, value ? "1" : "0");
  } catch {
    /* 私密瀏覽或空間滿：只是下次要重選。 */
  }
}

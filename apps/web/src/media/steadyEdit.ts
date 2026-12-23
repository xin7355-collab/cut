import type { EditCommand } from "@cut/editor-core";
import { sliceSteady, STEADY_FRAMES, steadyJson, type ClipView, type SteadyPath } from "@cut/project-adapter";
import { STEADY_MARGIN, steadyPath, swayOf, type CameraTrack } from "./steady";

/** 「防手震」要存什麼。純計算，Node 可測。 */

/** 晃動平均（均方根）不到畫面寬度的這麼多，就是本來就很穩：1080p 約半個像素，開了只會白白裁掉一圈。 */
const STILL_SWAY = 2.5e-4;
/** 超過這麼多格看不出鏡頭怎麼動，算出來的不可靠：不改，免得畫面亂飄。 */
const UNCLEAR_SHARE = 0.5;

/** done：會防手震。still：本來就很穩。unclear：看不出鏡頭怎麼動（太暗、太糊，或人佔滿畫面）。long：太長，存不下。 */
export type SteadyResult = "done" | "still" | "unclear" | "long";

/** 沒有開防手震的原因，接在「這段」「3 段」後面。 */
export const STEADY_WHY: Readonly<Record<Exclude<SteadyResult, "done">, string>> = {
  still: "本來就很穩，不用防手震（開了只會白白裁掉一圈）",
  unclear: "看不出鏡頭怎麼動（太暗、太糊，或人佔滿整個畫面）",
  long: "太長了，存不下：先切成幾段再開",
};

export interface SteadyEdit {
  commands: EditCommand[];
  /** 片段 id → 結果。 */
  results: Map<string, SteadyResult>;
}

function verdictOf(track: CameraTrack): SteadyResult {
  const lost = track.x.reduce((sum, value) => sum + (Number.isNaN(value) ? 1 : 0), 0);
  if (lost > UNCLEAR_SHARE * track.times.length) return "unclear";
  const sway = swayOf(track);
  return Math.sqrt(sway.reduce((sum, value) => sum + value * value, 0) / sway.length) < STILL_SWAY ? "still" : "done";
}

/**
 * 這些片段防手震要做的修改。接在一起的幾段（同一段影片剪開的）共用同一份紀錄：
 * 一起判斷、一起算，不會有一段放大了、下一段沒有，也不會在接點跳一下。
 */
export function steadyCommands(clips: readonly ClipView[], tracks: ReadonlyMap<string, CameraTrack>, zoom: number): SteadyEdit {
  const commands: EditCommand[] = [];
  const results = new Map<string, SteadyResult>();
  const paths = new Map<CameraTrack, { result: SteadyResult; path: SteadyPath | null }>();
  for (const clip of clips) {
    const track = tracks.get(clip.id);
    if (!track) continue;
    if (!paths.has(track)) {
      const result = verdictOf(track);
      paths.set(track, { result, path: result === "done" ? steadyPath(track, zoom) : null });
    }
    const { result, path } = paths.get(track)!;
    const piece = path && sliceSteady(path, clip.sourceStart - STEADY_MARGIN, clip.sourceStart + clip.sourceDuration + STEADY_MARGIN);
    if (!piece || piece.times.length > STEADY_FRAMES) {
      results.set(clip.id, piece ? "long" : result);
      // 本來就穩、看不出來的：以前開過的也拿掉，不然畫面還是裁掉一圈。
      if (clip.steady) commands.push({ type: "set_clip_own", clipId: clip.id, patch: { steady: null } });
      continue;
    }
    results.set(clip.id, "done");
    const steady = steadyJson(piece);
    if (clip.steady && JSON.stringify(steadyJson(clip.steady)) === JSON.stringify(steady)) continue;
    commands.push({ type: "set_clip_own", clipId: clip.id, patch: { steady } });
  }
  return { commands, results };
}

/** 片段拉長過：有一部分在看過的範圍外面，那裡不會防手震。 */
export function steadyFallsShort({ steady, sourceStart, sourceDuration }: Pick<ClipView, "steady" | "sourceStart" | "sourceDuration">): boolean {
  if (!steady) return false;
  // 頭尾那一格的時間不會剛好對上片段的邊緣。
  const slack = 0.5;
  return steady.times[0]! > sourceStart + slack || steady.times.at(-1)! < sourceStart + sourceDuration - slack;
}

import type { ProjectView } from "@cut/project-adapter";

/** 時間軸上選了什麼：片段，或字卡（貼圖也是字卡）。 */
export type Selection = { kind: "clip" | "graphic"; id: string };

export const isSelected = (selection: Selection | null, kind: Selection["kind"], id: string): boolean => selection?.kind === kind && selection.id === id;

/** 出現在時間軸上的哪一段（秒）。 */
export interface Span {
  start: number;
  duration: number;
}

/**
 * 選到（或剛加上）字卡、貼圖、疊加的畫面時，播放頭要停在哪裡才看得到它：在它外面的話移到它的開頭，
 * 不然改了大小、顏色，預覽上什麼都沒變，會以為沒有用。本來就看得到的話不動。
 */
export function playheadToShow({ start, duration }: Span, playhead: number): number {
  return playhead < start - 1e-6 || playhead >= start + duration - 1e-6 ? start : playhead;
}

/** 選的東西還在不在（可能剛被刪掉、復原掉）。 */
export function selectionExists(view: ProjectView, selection: Selection): boolean {
  return selection.kind === "graphic"
    ? view.graphics.some((graphic) => graphic.id === selection.id)
    : view.tracks.some((track) => track.clips.some((clip) => clip.id === selection.id));
}

import { EditError } from "@cut/editor-core";
import { formatClock, type ClipView, type JsonObject, type ProjectView } from "@cut/project-adapter";
import { badParts, type Findings } from "./badTakes";
import { closeTail, gapProblems, onPurpose, tailOf, tailProblem } from "./blankSpots";
import type { Measure } from "./captions";
import { coveredProblem } from "./coveredText";
import type { Draft } from "./draft";
import type { SoundMode } from "./exportAudio";
import type { Footage } from "./footageScan";
import { mosaicProblems } from "./mosaicCheck";
import { mainVideoTrack } from "./plan";
import { removeParts, type ClipPart } from "./removeParts";
import { soundProblems, speakingShare, type HeardSound } from "./soundCheck";
import { quietFootageProblems, stillProblems } from "./stillShots";

/**
 * 輸出前先檢查：把上傳之後才發現會很後悔的事先找出來，按一下就修好。純計算，Node 可測。
 * 馬上看得出來的（黑畫面、被按鈕擋住的字、照片停太久）打開匯出頁就算；要看影片、聽聲音的按了「仔細檢查」才做（preflightScan.ts）。
 * 只列有把握的：寧可漏掉幾個，也不要把好好的影片說成有問題。
 */

/** 時間軸上的工具：聲音那一組、馬賽克（doubts：直接到「可能沒遮好」的清單）。 */
export type ToolPlace = "sound" | "mosaic" | "doubts";

/** 按一下怎麼修。 */
export type Fix = { label: string } & (
  /** 不動到時間的修改。 */
  | { how: "edit"; run: (draft: Draft) => void }
  /** 主畫面第 at 秒那段空的拿掉，後面往前補。 */
  | { how: "close"; at: number }
  /** 剪掉一段畫面。 */
  | { how: "cut"; part: ClipPart }
  /** 影片播完了還有別的東西：收好。 */
  | { how: "tail" }
  /** 換輸出的聲音設定（不在專案裡）。 */
  | { how: "sound"; mode: SoundMode }
  /** 手機沒辦法替使用者決定：帶他到時間軸的那個工具。 */
  | { how: "go"; tool: ToolPlace }
);

export interface Problem {
  id: string;
  title: string;
  why: string;
  /** 「看」要移到第幾秒；整支都是的（太小聲）不用看。 */
  at: number | null;
  /** 手機上修不了是 null：why 會說怎麼辦。 */
  fix: Fix | null;
  /** 修了一定比較好：「全部修好」會一起做。其他的列出來，自己看過再決定。 */
  sure: boolean;
}

/** 看過影片、聽過聲音之後知道的事。 */
export interface Inspected {
  /** 看過的片段。 */
  clips: readonly ClipView[];
  findings: Findings & { footage: ReadonlyMap<string, Footage> };
  heard: HeardSound | null;
}

/** 列出全部的問題：整支的在前面，其他照時間。inspected：還沒仔細檢查過是 null，只列馬上看得出來的。 */
export function problemsOf(view: ProjectView, doc: JsonObject, measure: Measure, mode: SoundMode, inspected: Inspected | null): Problem[] {
  if (!mainVideoTrack(view)?.clips.length) return [];
  const [tail, covered] = [tailProblem(view, doc), coveredProblem(view, measure)];
  return [
    ...gapProblems(view, doc),
    ...(tail ? [tail] : []),
    ...(covered ? [covered] : []),
    ...mosaicProblems(view),
    ...stillProblems(view),
    ...soundProblems(view, doc, inspected?.heard ?? null, mode),
    ...(inspected ? footageProblems(view, inspected) : []),
  ].sort((a, b) => (a.at ?? -1) - (b.at ?? -1));
}

function footageProblems(view: ProjectView, { clips, findings, heard }: Inspected): Problem[] {
  const place = new Map([...(mainVideoTrack(view)?.clips ?? [])].sort((a, b) => a.start - b.start).map((clip, index) => [clip.id, { clip, name: `第 ${index + 1} 段` }]));
  const takes = badParts(view, clips, findings).flatMap((part): Problem[] => {
    const { clip, name } = place.get(part.clipId)!;
    const [start, end] = [clip.start + part.from, clip.start + part.to];
    if (part.like) {
      return [{
        id: `same-${clip.id}`, title: `${name}和${place.get(part.like)!.name}幾乎一樣`, why: "看的人會覺得重複：留一段就好。自己看過，不是重複就不用剪。", at: start,
        fix: { how: "cut", label: `剪掉${name}`, part }, sure: false,
      }];
    }
    // 模糊、晃動不一定要剪：「找出拍壞的畫面」會列。整段黑的底上面放了字，是故意的。
    if (part.reasons[0] !== "dark" || onPurpose(view, { start, end })) return [];
    return [{
      id: `dark-${clip.id}-${part.from.toFixed(1)}`, title: `${formatClock(start)} 起有 ${(end - start).toFixed(1)} 秒${part.reasons.length > 1 ? "幾乎全黑或看不清楚" : "幾乎全黑"}`,
      why: part.spoken ? "這裡有字幕（有人在講話）：先看一下，再決定要不要剪。" : "像是手機放在口袋裡、鏡頭被蓋住：剪掉，後面往前補。", at: (start + end) / 2,
      fix: { how: "cut", label: "剪掉", part }, sure: !part.spoken,
    }];
  });
  return [...takes, ...quietFootageProblems(view, findings.footage, (range) => (heard ? speakingShare(heard, range) : 0))];
}

type FixOf<How extends Fix["how"]> = Extract<Fix, { how: How }>;

/**
 * 照順序修：先做不動時間的，再補空的地方（從後面補起，前面的位置才不會變），再一次剪，最後收片尾。
 * 剪短、往前補之後，音樂可能變成比影片長：本來沒有多出來的，也一起收好。
 */
export function repair(draft: Draft, fixes: readonly Fix[]): void {
  const those = <How extends Fix["how"]>(how: How) => fixes.filter((fix): fix is FixOf<How> => fix.how === how);
  const long = Boolean(tailOf(draft.view));
  those("edit").forEach(({ run }) => run(draft));
  const [gaps, cuts] = [those("close"), those("cut")];
  [...gaps].sort((a, b) => b.at - a.at).forEach(({ at }) => draft.apply({ type: "close_gap", at }));
  if (cuts.length) {
    const { commands, nothingLeft } = removeParts(draft.view, cuts.map(({ part }) => part));
    if (nothingLeft) throw new EditError("全部剪掉就沒有影片了：至少留一段。", "OUT_OF_RANGE");
    draft.apply(commands);
  }
  if (those("tail").length || (!long && (gaps.length || cuts.length))) closeTail(draft);
}

import { formatClock, type ProjectView } from "@cut/project-adapter";
import { formatLength } from "../lib/format";
import { amountOf, doubtfulPlaces, facesSought, settleDoubt, unseenPictures } from "./mosaicEdit";
import type { Problem } from "./preflight";

/** 輸出前檢查馬賽克：後來才加的畫面沒找過臉、跟丟過的地方，臉可能露出來。沒用過馬賽克的不說。純計算，Node 可測。 */
export function mosaicProblems(view: ProjectView): Problem[] {
  const unseen = facesSought(view) ? unseenPictures(view) : [];
  const [doubt, ...others] = doubtfulPlaces(view);
  const why = "臉被擋住、轉過頭去的時候會跟丟：自己看一眼有沒有露出來。";
  return [
    ...(unseen.length ? [{
      id: "faces-unseen", title: `有 ${amountOf(unseen)}還沒找過臉`, why: "打馬賽克之後才加進來、拉長的：裡面有臉的話沒有遮。", at: null, fix: { how: "go", tool: "mosaic", label: "去找臉" }, sure: false,
    } as const] : []),
    ...(doubt && !others.length ? [{
      id: "mosaic-doubt", title: `${formatClock(doubt.from)} 起有 ${formatLength(doubt.to - doubt.from)}，馬賽克可能沒遮好`, why, at: doubt.from,
      fix: { how: "edit", label: "看過了，沒問題", run: (draft) => draft.apply(settleDoubt(doubt)) }, sure: false,
    } satisfies Problem] : []),
    ...(doubt && others.length ? [{
      id: "mosaic-doubts", title: `有 ${others.length + 1} 個地方，馬賽克可能沒遮好`, why, at: null, fix: { how: "go", tool: "doubts", label: "一個一個看" }, sure: false,
    } as const] : []),
  ];
}

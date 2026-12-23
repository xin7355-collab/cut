import type { Problem } from "./addMedia";
import { linkMedia, type LinkedMedia } from "./library";
import { saveMediaCopies } from "./mediaCopies";

/** 從手機選的檔案：讀出大小與長度、連結到專案、講清楚哪些沒用上。「加入」和「疊加」共用。 */

/** 一個一個讀（同時開好幾支大影片，舊 iPhone 記憶體會吃緊）。讀檔的程式比較大，用到才下載。 */
export async function readPicked(files: File[], onProgress: (current: number, total: number) => void): Promise<{ usable: LinkedMedia[]; failed: Problem[] }> {
  const { probeFiles } = await import("./probe");
  const outcomes = await probeFiles(files, (done, total) => onProgress(Math.min(done + 1, total), total));
  return {
    usable: outcomes.flatMap((outcome) => ("info" in outcome ? [{ file: outcome.file, info: outcome.info }] : [])),
    failed: outcomes.flatMap((outcome): Problem[] => ("error" in outcome ? [{ name: outcome.file.name, reason: outcome.error }] : [])),
  };
}

/** 連結起來，並在背景存一份在手機的網站空間：重新整理或關掉 App 後不用重選。 */
export function rememberMedia(sessionKey: string, entries: ReadonlyArray<readonly [string, LinkedMedia]>): void {
  linkMedia(sessionKey, entries);
  saveMediaCopies(sessionKey, entries);
}

export function describeProblems(problems: readonly Problem[]): string {
  if (!problems.length) return "";
  return problems.length === 1
    ? `「${problems[0]!.name}」沒加：${problems[0]!.reason}`
    : `${problems.length} 個沒加：${problems.map((problem) => problem.name).join("、")}。第一個的原因：${problems[0]!.reason}`;
}

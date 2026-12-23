import { parsePlanReply } from "@cut/director-protocol";
import { askInParts, type AskOptions, type AskSummary, type ServiceSettings } from "./aiService";
import { aiVerdicts, mergeVerdicts, type PlanPart, type Verdict } from "./director";

export interface DirectorAnswer extends AskSummary {
  verdicts: Map<string, Verdict>;
  summaries: string[];
}

/** 一段一段請 AI 挑要剪的句子（失敗、部分失敗怎麼處理見 askInParts）。 */
export async function askDirector(settings: ServiceSettings, parts: readonly PlanPart[], options: AskOptions = {}): Promise<DirectorAnswer> {
  const found: Array<Map<string, Verdict>> = [];
  const summaries: string[] = [];
  const summary = await askInParts(settings, {
    path: "/plan",
    result: "建議",
    // 編號一定要落在這一段裡，才不會剪到別段的句子。
    read: (reply, part: PlanPart, count) => parsePlanReply(JSON.stringify(reply), part.lines.length, count > 1),
    onReply: (part, reply) => {
      found.push(aiVerdicts(part, reply));
      if (reply.summary) summaries.push(reply.summary);
    },
  }, parts, options);
  return { ...summary, verdicts: mergeVerdicts(...found), summaries };
}

import { useRef } from "react";
import type { ProjectView } from "@cut/project-adapter";
import { Draft } from "../media/draft";
import { toast } from "../lib/toast";
import { adopt } from "./adopt";
import type { SessionController } from "./useSession";

/**
 * 要改好幾步的修改：在草稿上全部做完才換上去，一筆就能復原；做不到就說原因，專案不動。
 * 讀檔案要幾秒，期間專案可能又被改過：用按下去那一刻最新的專案做。
 */
export function useDraft(controller: SessionController) {
  const latest = useRef(controller);
  latest.current = controller;
  return async <Made,>(label: string, make: (draft: Draft) => Made): Promise<{ made: Made; view: ProjectView } | null> => {
    const session = latest.current.session;
    if (!session) return null;
    const started = session.history.present;
    const draft = new Draft(started);
    try {
      const made = make(draft);
      return draft.doc === started || (await adopt(latest.current, session, started, { label, doc: draft.doc, short: false })) ? { made, view: draft.view } : null;
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
      return null;
    }
  };
}

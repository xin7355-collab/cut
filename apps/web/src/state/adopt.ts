import { buildView, serializeEditkin, type JsonObject } from "@cut/project-adapter";
import { mainVideoTrack } from "../media/plan";
import { sessionText, shortHistory, type Replacement, type Session } from "./session";
import { MAX_VERSIONS, saveVersion } from "./storage";
import type { SessionController } from "./useSession";

export interface Adopted {
  /** 換好之後的專案：還是它的話，畫面上的就是剛做好的（復原、又改過就不是了）。 */
  doc: JsonObject;
  /** 要讓使用者知道的事。 */
  notes: string[];
}

/**
 * 換成自動剪好的專案，算一個可以復原的動作；換不成是 null。started 是開始做的時候的專案。
 * 第一次剪成短影音（short）之前的樣子另外存一個版本：之後改了很多步、復原回不去了，還是換得回來。
 */
export async function adopt(controller: SessionController, session: Session, started: JsonObject, { label, doc, short, styleSong }: { label: string; doc: JsonObject; short: boolean } & Pick<Replacement, "styleSong">): Promise<Adopted | null> {
  const notes: string[] = [];
  const { present } = session.history;
  if (short && !shortHistory(session)) {
    const view = buildView(present);
    const kept = await saveVersion({
      projectKey: session.key, name: "剪短之前", createdAt: Date.now(), duration: view.duration, clips: mainVideoTrack(view)?.clips.length ?? 0, captions: view.captions.length,
    }, sessionText(session)).catch(() => null);
    if (!kept || (!kept.saved && kept.reason === "full")) notes.push(`剪之前的樣子沒有另外存成版本（${kept ? `已經存滿 ${MAX_VERSIONS} 個` : "手機空間不足"}）：要回去請到「一鍵剪成短影音」按「恢復剪之前的樣子」。`);
  }
  if (present !== started) notes.push("剪的時候你又改過專案，那些修改不在裡面：按上方的「復原」拿得回來。");
  const now = controller.replace({ label, text: serializeEditkin(doc, session.original.formatting), ...(short ? { kind: "short" } : {}), ...(styleSong ? { styleSong } : {}) });
  return now && { doc: now, notes };
}

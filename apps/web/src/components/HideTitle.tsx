import { useEffect, useRef, useState } from "react";
import type { ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { coverAt, hasPerson, hiddenShare, TOO_HIDDEN, type Cover } from "../media/hideTitle";
import { useMedia } from "../media/library";
import type { PlacedBox } from "../media/overlayPlace";
import { segmentIndexAt, visualSegments } from "../media/plan";
import { useVisionStatus } from "../media/vision";
import { toast } from "../lib/toast";

export interface PersonFound {
  /** 播放頭那一格人擋到哪裡；沒有人、看不了是 null。 */
  cover: Cover | null;
  /** 找完那時候最新的專案：要找一下子，期間可能又被改過。 */
  view: ProjectView;
}

/** 字要躲在人後面之前，先看播放頭那一格的人在哪，才知道擺在什麼高度。 */
export function useFindPerson(controller: SessionController, view: ProjectView, playhead: number) {
  const media = useMedia(controller.session?.key);
  const latest = useRef(view);
  latest.current = view;
  const [finding, setFinding] = useState(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);

  const look = async (): Promise<Cover | null> => {
    const segments = visualSegments(view);
    const segment = segments[segmentIndexAt(segments, playhead)];
    // 空的地方、還沒連結的影片沒有畫面可以看：先照一般的位置放，之後有畫面時自己會躲到人後面。
    if (!segment || !media.has(segment.assetId)) return null;
    try {
      const cover = await coverAt(controller.session!.history.present, view, media, playhead);
      if (hasPerson(cover)) return cover;
      toast("播放頭這一格沒看到人：字先照一般的位置放，畫面裡有人的時候才會躲到後面。", "info");
    } catch (error) {
      toast(`看不出人在哪，字先照一般的位置放：${error instanceof Error ? error.message : String(error)}`, "error");
    }
    return null;
  };

  /** 找完就呼叫 use；離開這個畫面就算了。 */
  const find = async (use: (found: PersonFound) => void) => {
    setFinding(true);
    const cover = await look();
    if (!here.current) return;
    setFinding(false);
    use({ cover, view: latest.current });
  };
  return { find, finding };
}

/** 擺好了還是被擋住太多：說清楚可以怎麼做。 */
export function warnTooHidden(cover: Cover | null, box: PlacedBox, view: ProjectView): void {
  if (cover && hiddenShare(cover, box, view) > TOO_HIDDEN) toast("人離鏡頭太近，字被擋住太多：把字放大、移到旁邊，或換到人小一點的畫面。", "info");
}

export function FindingPerson() {
  const status = useVisionStatus("segment");
  return (
    <p className="text-sm text-slate-400" role="status">
      {status.state === "loading" ? `準備找人的程式 ${Math.floor(status.fraction * 100)}%（第一次要下載約 11 MB，之後不用）` : "看人在哪裡…"}
    </p>
  );
}

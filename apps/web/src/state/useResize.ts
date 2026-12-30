import { useEffect, useMemo, useRef, useState } from "react";
import { applyEdit, resizeRange, type ClipEdge, type EditCommand } from "@cut/editor-core";
import { buildView, type ClipView, type JsonObject, type ProjectView } from "@cut/project-adapter";
import type { ClipResizing } from "../components/ClipHandles";
import { describeError, toast } from "../lib/toast";
import { dragText } from "../media/clipDrag";
import { holdStrips } from "../media/filmstripLoader";
import { followFallsShort } from "../media/followEdit";
import { steadyFallsShort } from "../media/steadyEdit";
import type { SessionController } from "./useSession";

/** 拉到一半：現在放開會變成的樣子。還沒寫進專案，也不佔復原的一步。 */
export interface ResizeDraft {
  doc: JsonObject;
  view: ProjectView;
  /** 預覽要停在第幾秒：正在拉的那一頭的畫面。 */
  time: number;
  text: string;
}

const resize = (clip: ClipView, edge: ClipEdge, seconds: number): EditCommand => ({ type: "resize_clip", clipId: clip.id, edge, seconds });
const findClip = (view: ProjectView, id: string) => view.tracks.flatMap((track) => track.clips).find((clip) => clip.id === id);

/** 用手指拉片段的頭尾：拉的時候只算出樣子給時間軸和預覽看，放開才改專案（一次復原就回到原本的長度）。 */
export function useClipResize({ controller, view, clip, setPlayhead, stop }: {
  controller: SessionController;
  view: ProjectView;
  /** 選到的片段；不能拉的時候（正在錄旁白）給 undefined。 */
  clip: ClipView | undefined;
  setPlayhead: (seconds: number) => void;
  /** 停下播放。 */
  stop: () => void;
}): { draft: ResizeDraft | null; resizing: ClipResizing | null } {
  const doc = controller.session!.history.present;
  const [draft, setDraft] = useState<ResizeDraft | null>(null);
  const release = useRef<(() => void) | null>(null);
  const letGo = () => {
    release.current?.();
    release.current = null;
  };
  useEffect(() => letGo, []);

  const ranges = useMemo(() => {
    if (!clip?.analysis.canRetime || clip.loop) return null;
    try {
      return { start: resizeRange(doc, clip.id, "start"), end: resizeRange(doc, clip.id, "end") };
    } catch {
      // 不能拉的（鎖定、有動畫）：片段面板會說明原因，這裡只是不給把手。
      return null;
    }
  }, [doc, clip]);
  if (!ranges || !clip) return { draft: null, resizing: null };

  const plan = (edge: ClipEdge, seconds: number): Omit<ResizeDraft, "text"> & { clip: ClipView } => {
    const next = applyEdit(doc, resize(clip, edge, seconds)).doc;
    const changed = buildView(next);
    const moved = findClip(changed, clip.id)!;
    return { doc: next, view: changed, clip: moved, time: edge === "start" ? moved.start : Math.max(moved.start, moved.end - 1 / changed.fps) };
  };

  return {
    draft,
    resizing: {
      ranges,
      length: clip.duration,
      text: draft?.text ?? null,
      onGrab: () => {
        stop();
        letGo();
        release.current = holdStrips();
      },
      onDrag: (edge, result) => {
        try {
          setDraft({ ...plan(edge, result.seconds), text: dragText(clip.duration, result) });
        } catch {
          // 這個長度不行（專案檔的規則）：停在上一個可以的樣子，放開時再說明原因。
        }
      },
      onDrop: (edge, seconds) => {
        letGo();
        setDraft(null);
        if (seconds === null || Math.abs(seconds - clip.duration) < 1 / view.fps / 2) return;
        try {
          const next = plan(edge, seconds);
          if (!controller.edit(resize(clip, edge, seconds))) return;
          setPlayhead(next.time);
          const lost = view.captions.length - next.view.captions.length;
          if (lost > 0) toast(`剪掉的地方有 ${lost} 句字幕，一起拿掉了（按復原就回來）。`, "info");
          else if (steadyFallsShort(next.clip) && !steadyFallsShort(clip)) toast("拉長的地方還沒有防手震：在下面的「畫面」按「重新看一次」。", "info");
          else if (followFallsShort(next.clip) && !followFallsShort(clip)) toast("拉長的地方畫面不會跟著人：到「整支 › 畫面自動跟著人」按「重新找一次」。", "info");
        } catch (error) {
          toast(describeError(error), "error");
        }
      },
    },
  };
}

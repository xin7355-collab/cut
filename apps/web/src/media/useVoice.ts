import { useEffect, useMemo, useState } from "react";
import type { ProjectView } from "@cut/project-adapter";
import type { Loudness } from "./captionWords";
import type { LinkedMedia } from "./library";
import { soundSegments } from "./plan";

/** 停手一下才開始量：連續修改時不要每改一次就重來。 */
const SETTLE_MS = 400;

/**
 * 逐字變色用的人聲大小聲：打開才量，在背景一塊一塊做，量好之前先照字數平均。
 * 影音函式庫這時才下載：沒用逐字變色的人不必多等。
 */
export function useVoice(view: ProjectView, media: ReadonlyMap<string, LinkedMedia>, enabled: boolean): Loudness | undefined {
  const [voice, setVoice] = useState<Loudness>();
  const segments = useMemo(() => soundSegments(view), [view]);
  const { captions } = view;
  useEffect(() => {
    if (!enabled) {
      setVoice(undefined);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const run = async () => {
      const { measureVoice, voiceOf } = await import("./voiceMeter");
      signal.throwIfAborted();
      // 之前量過的先用上：剪一刀、搬一段不用等。
      setVoice(() => voiceOf(segments, media));
      if (await measureVoice(segments, captions, media, { signal })) setVoice(() => voiceOf(segments, media));
    };
    // 量不到就照字數平均，不跳錯誤；輸出時會再量一次。
    const timer = setTimeout(() => void run().catch(() => undefined), SETTLE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [segments, captions, media, enabled]);
  return enabled ? voice : undefined;
}

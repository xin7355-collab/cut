import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ScriptLine } from "../media/prompter";

/** 提詞機現在的樣子：稿子、正在唸第幾句、這一句唸了幾成。 */
export interface Prompt {
  lines: readonly ScriptLine[];
  line: number;
  share: number;
}

/** 正在唸的那一行停在框的三分之一：上面看得到剛唸完的（捲太快時還找得到），下面看得到接下來的。 */
const READ_AT = 1 / 3;
/** 用手指捲過之後，這麼久都不自己捲：使用者正在找要從哪一句接著唸。 */
const HANDS_OFF_MS = 3000;

/** 錄旁白時的稿子：放大顯示，跟著唸的人往上捲（位置由 media/prompter.ts 算）。點哪一句就從那一句接著唸。 */
export function Prompter({ prompt, onJump }: { prompt: Prompt; onJump: (line: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  /** 要捲到哪裡。 */
  const target = useRef(0);
  const touched = useRef(-Infinity);
  /** 手機設定了「減少動態效果」：唸完一句才換下一句，不慢慢捲。 */
  const [calm] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);

  useLayoutEffect(() => {
    const row = current.current;
    if (row && box.current) target.current = row.offsetTop + (calm ? 0 : row.offsetHeight * prompt.share) - box.current.clientHeight * READ_AT;
  }, [prompt, calm]);

  useEffect(() => {
    const element = box.current!;
    let frame = 0;
    // 自己記小數：scrollTop 會被瀏覽器取整數，慢慢捲的時候每一格都不到 1，會停在原地不動。
    let at = (element.scrollTop = target.current);
    const roll = () => {
      frame = requestAnimationFrame(roll);
      if (performance.now() - touched.current < HANDS_OFF_MS) {
        at = element.scrollTop;
        return;
      }
      at += (target.current - at) * (calm ? 1 : 0.08);
      element.scrollTop = at;
    };
    frame = requestAnimationFrame(roll);
    const hold = () => {
      touched.current = performance.now();
    };
    const hands = ["touchstart", "touchmove", "wheel"] as const;
    for (const type of hands) element.addEventListener(type, hold, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      for (const type of hands) element.removeEventListener(type, hold);
    };
  }, [calm]);

  return (
    <div className="px-4">
      <div ref={box} className="relative h-[30dvh] min-h-44 overflow-y-auto overscroll-contain rounded-2xl bg-black" role="group" aria-label="提詞機" data-testid="prompter">
        {/* 上下留空：第一句、最後一句也捲得到固定的那個位置。放在裡面這一層：留白寫在外框上，框就縮不到比留白還矮。 */}
        <div className="pt-20 pb-40">
          {prompt.lines.map(({ text }, index) => (
            <button
              key={index}
              ref={index === prompt.line ? current : undefined}
              type="button"
              aria-current={index === prompt.line || undefined}
              onClick={() => {
                touched.current = -Infinity;
                onJump(index);
              }}
              className={`block w-full px-4 py-1 text-left text-2xl leading-relaxed font-medium ${index === prompt.line ? "text-white" : index < prompt.line ? "text-slate-500" : "text-slate-400"}`}
            >
              {text}
            </button>
          ))}
        </div>
      </div>
      <p className="mt-1 text-center text-xs text-slate-400">跟著你唸的速度捲。捲錯地方了，點正在唸的那一句。</p>
    </div>
  );
}

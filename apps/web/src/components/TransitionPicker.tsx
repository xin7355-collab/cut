import { useState } from "react";
import type { ClipView, ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { mainVideoTrack } from "../media/plan";
import { DEFAULT_TRANSITION_SECONDS, TRANSITION_CHOICES, TRANSITION_SECONDS, transitionKind, transitionLabel } from "../media/transitions";
import { Help } from "./ui";

// 片段面板在深色卡片上：用和按鈕一樣的底色，選單才看得出是可以點的框。
const selectClass = "min-h-11 w-full rounded-xl bg-slate-800 px-3 text-[15px] text-slate-100 disabled:opacity-50";

/**
 * 「和下一段之間的轉場」：一次改兩邊（這段的離場＋下一段的入場，同一個樣式與長度），
 * 和 Editkin 一樣轉場在各自片段的時間裡（不重疊），所以總長度不變。
 * 只給主畫面軌：其他軌道手機不輸出，加了也看不到。
 */
export function TransitionPicker({ controller, view, clip }: { controller: SessionController; view: ProjectView; clip: ClipView }) {
  const main = mainVideoTrack(view);
  const [seconds, setSeconds] = useState(clip.transitionOut?.duration ?? DEFAULT_TRANSITION_SECONDS);
  if (!main || !main.clips.some((item) => item.id === clip.id)) return null;

  const ordered = [...main.clips].sort((a, b) => a.start - b.start);
  const next = ordered[ordered.findIndex((item) => item.id === clip.id) + 1];
  // 和剪輯核心同一個容差（半格）：時間都對齊影格，實際上就是「緊接著」。
  const adjacent = next !== undefined && Math.abs(clip.end - next.start) <= 0.5 / view.fps;
  const current = clip.transitionOut;
  const locked = !clip.analysis.canMove || (next !== undefined && !next.analysis.canMove);
  const durations = [...new Set([...TRANSITION_SECONDS, ...(current ? [current.duration] : []), seconds])].sort((a, b) => a - b);

  const apply = (presetId: string, duration: number) => {
    if (!next) return;
    const value = presetId ? { presetId, duration } : null;
    controller.edit({
      type: "batch",
      label: value ? `轉場：${transitionLabel(presetId)}` : "移除轉場",
      commands: [
        { type: "set_clip_creative", clipId: clip.id, patch: { transitionOut: value } },
        { type: "set_clip_creative", clipId: next.id, patch: { transitionIn: value } },
      ],
    });
  };

  return (
    <div className="space-y-2" data-testid="transition-picker">
      <div className="text-sm text-slate-300">和下一段之間的轉場</div>
      {!adjacent ? (
        <p className="text-xs text-slate-400">這段後面沒有緊接著的片段（它是最後一段，或中間有空隙），不能加轉場。</p>
      ) : (
        <div className="grid grid-cols-[1fr_7rem] gap-2">
          <select
            value={current?.presetId ?? ""}
            disabled={locked}
            onChange={(event) => apply(event.target.value, seconds)}
            className={selectClass}
            aria-label="轉場樣式"
          >
            <option value="">無</option>
            {TRANSITION_CHOICES.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
            {current && !TRANSITION_CHOICES.some((choice) => choice.id === current.presetId) ? (
              <option value={current.presetId}>電腦版的樣式：{current.presetId}</option>
            ) : null}
          </select>
          <select
            value={current?.duration ?? seconds}
            disabled={locked}
            onChange={(event) => {
              const value = Number(event.target.value);
              setSeconds(value);
              if (current) apply(current.presetId, value);
            }}
            className={selectClass}
            aria-label="轉場長度"
          >
            {durations.map((value) => <option key={value} value={value}>{Number(value.toFixed(3))} 秒</option>)}
          </select>
        </div>
      )}
      {current && !transitionKind(current.presetId) ? <p className="text-xs text-amber-200">這個樣式是電腦版另外裝的，手機的預覽與輸出會直接切換；回到電腦上用 Editkin 輸出才看得到。</p> : null}
      {clip.transitionIn ? <p className="text-xs text-slate-400">開頭和前一段之間有「{transitionLabel(clip.transitionIn.presetId)}」轉場（選前一段可以改）。</p> : null}
      <Help summary="轉場是怎麼做的？">
        <p>轉場加在兩段的接點：前一段的最後幾秒和下一段的最前幾秒一起變化，例如「淡出淡入」會先暗到全黑再亮起來。兩段不會重疊，所以影片總長度不變。</p>
        <p>片段比轉場短時，轉場會縮成片段的長度。之後把這兩段拉開、刪掉其中一段，轉場會自動拿掉。</p>
        <p>存的格式照 Editkin 0.15（開源版）的轉場；新版 Editkin 認不認得這些樣式還沒有實測。</p>
      </Help>
    </div>
  );
}

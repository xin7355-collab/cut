import { useState } from "react";
import type { EditCommand } from "@cut/editor-core";
import type { ClipView, ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { mainVideoTrack } from "../media/plan";
import {
  DEFAULT_TRANSITION_SECONDS, isOwnTransition, joints, TRANSITION_CHOICES, TRANSITION_GROUPS, TRANSITION_SECONDS, transitionKind, transitionLabel,
  type Joint,
} from "../media/transitions";
import { toast } from "../lib/toast";
import { Button, Help, panelSelectClass } from "./ui";

type Choice = { presetId: string; duration: number } | null;

/** 一個接點的轉場要改兩邊：前一段的離場、後一段的入場，同一個樣式與長度。 */
function jointCommands({ left, right }: Joint<ClipView>, value: Choice): EditCommand[] {
  return [
    { type: "set_clip_creative", clipId: left.id, patch: { transitionOut: value } },
    { type: "set_clip_creative", clipId: right.id, patch: { transitionIn: value } },
  ];
}

const movable = ({ left, right }: Joint<ClipView>) => left.analysis.canMove && right.analysis.canMove;

/**
 * 「和下一段之間的轉場」：一次改兩邊（這段的離場＋下一段的入場，同一個樣式與長度），
 * 和 Editkin 一樣轉場在各自片段的時間裡（不重疊），所以總長度不變。
 * 只給主畫面軌：其他軌道手機不輸出，加了也看不到。
 */
export function TransitionPicker({ controller, view, clip }: { controller: SessionController; view: ProjectView; clip: ClipView }) {
  const main = mainVideoTrack(view);
  const [seconds, setSeconds] = useState(clip.transitionOut?.duration ?? DEFAULT_TRANSITION_SECONDS);
  if (!main || !main.clips.some((item) => item.id === clip.id)) return null;

  const all = joints(main.clips, view.fps);
  const joint = all.find((item) => item.left.id === clip.id);
  const current = clip.transitionOut;
  const locked = joint !== undefined && !movable(joint);
  const durations = [...new Set([...TRANSITION_SECONDS, ...(current ? [current.duration] : []), seconds])].sort((a, b) => a - b);

  const apply = (presetId: string, duration: number) => {
    if (!joint) return;
    const value = presetId ? { presetId, duration } : null;
    controller.edit({ type: "batch", label: value ? `轉場：${transitionLabel(presetId)}` : "移除轉場", commands: jointCommands(joint, value) });
  };

  const applyToAll = () => {
    const targets = all.filter(movable);
    const skipped = all.length - targets.length;
    const value: Choice = current ? { presetId: current.presetId, duration: current.duration } : null;
    const label = value ? `所有接點：${transitionLabel(value.presetId)}` : "移除所有轉場";
    if (controller.edit({ type: "batch", label, commands: targets.flatMap((item) => jointCommands(item, value)) })) {
      toast(`${value ? "已套用到" : "已拿掉"} ${targets.length} 個接點${value ? "" : "的轉場"}${skipped ? `；${skipped} 個鎖住了，沒有改` : ""}。`, "success");
    }
  };

  return (
    <div className="space-y-2" data-testid="transition-picker">
      <div className="text-sm text-slate-300">和下一段之間的轉場</div>
      {!joint ? (
        <p className="text-xs text-slate-400">這段後面沒有緊接著的片段（它是最後一段，或中間有空隙），不能加轉場。</p>
      ) : (
        <>
          <div className="grid grid-cols-[1fr_7rem] gap-2">
            <select
              value={current?.presetId ?? ""}
              disabled={locked}
              onChange={(event) => apply(event.target.value, seconds)}
              className={panelSelectClass}
              aria-label="轉場樣式"
            >
              <option value="">無</option>
              {TRANSITION_GROUPS.map((group) => (
                <optgroup key={group.label} label={group.label}>
                  {group.choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
                </optgroup>
              ))}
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
              className={panelSelectClass}
              aria-label="轉場長度"
            >
              {durations.map((value) => <option key={value} value={value}>{Number(value.toFixed(3))} 秒</option>)}
            </select>
          </div>
          {all.length > 1 ? (
            <Button className="w-full" disabled={!all.some(movable)} onClick={applyToAll}>
              {current ? `把這個轉場套到所有接點（${all.length} 個）` : `拿掉所有接點的轉場（${all.length} 個）`}
            </Button>
          ) : null}
        </>
      )}
      {current && !transitionKind(current.presetId) ? <p className="text-xs text-amber-200">這個樣式是電腦版另外裝的，手機的預覽與輸出會直接切換；回到電腦上用 Editkin 輸出才看得到。</p> : null}
      {current && isOwnTransition(current.presetId) ? <p className="text-xs text-slate-400">這是掌鏡自己的樣式：專案檔拿到電腦用 Editkin 打開時，這裡會直接切換。</p> : null}
      {clip.transitionIn ? <p className="text-xs text-slate-400">開頭和前一段之間有「{transitionLabel(clip.transitionIn.presetId)}」轉場（選前一段可以改）。</p> : null}
      <Help summary="轉場是怎麼做的？">
        <p>轉場加在兩段的接點，影片總長度不變：兩段在時間軸上不會重疊。</p>
        <p>「交叉溶解」、推、擦除、圓形展開、拉遠：前一段停在它的最後一格，和開始播放的下一段合在一起。淡化、閃白、旋轉、模糊這類：前一段的結尾和下一段的開頭各自變化。</p>
        <p>片段比轉場短時，轉場會縮成片段的長度。之後把這兩段拉開、刪掉其中一段，轉場會自動拿掉。</p>
        <p>「淡出淡入、閃白、甩鏡、推近」存的是 Editkin 0.15（開源版）的樣式，電腦上也看得到；新版 Editkin 認不認得還沒有實測。</p>
      </Help>
    </div>
  );
}

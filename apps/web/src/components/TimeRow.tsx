import { formatTimecode } from "@cut/project-adapter";
import { Button } from "./ui";

/** 最窄的手機（畫面放大模式是 320）放不下平常的按鈕：縮小左右留白和字，才不會一個字一行。 */
const NARROW = "max-[374px]:px-1.5 max-[374px]:text-xs";

/** 開始、結束時間：一格一格調，或直接設成播放頭的位置。字幕和字卡共用。 */
export function TimeRow({ label, value, fps, disabled = false, onStep, onPlayhead }: {
  label: string;
  value: number;
  fps: number;
  disabled?: boolean;
  onStep: (frames: number) => void;
  onPlayhead: () => void;
}) {
  return (
    <div className="flex items-center gap-1 whitespace-nowrap text-sm">
      <span className="min-w-8 text-slate-400">{label}</span>
      <Button className={NARROW} aria-label={`${label}往前 1 格`} disabled={disabled} onClick={() => onStep(-1)}>-1格</Button>
      <span className="flex-1 text-center font-mono tabular-nums max-[374px]:text-xs">{formatTimecode(value, fps)}</span>
      <Button className={NARROW} aria-label={`${label}往後 1 格`} disabled={disabled} onClick={() => onStep(1)}>+1格</Button>
      <Button className={NARROW} aria-label={`${label}設為播放頭`} disabled={disabled} onClick={onPlayhead}>到播放頭</Button>
    </div>
  );
}

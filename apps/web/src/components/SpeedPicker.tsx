import { useState } from "react";
import { MAX_STILL_SECONDS, type ClipSpeedInput } from "@cut/editor-core";
import { formatClock, isFrozen, nominalSpeed, type ClipView, type ProjectView, type SpeedPoint, type TimedSound } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { CURVE_POSITIONS, CURVE_PRESETS, CURVE_RANGE, curveFromSpeeds, curvePresetOf, curveSpeeds, RATE_CHOICES, rateLabel } from "../media/speed";
import { Button, Help, panelSelectClass, RangeSlider } from "./ui";

const SOUND_LABELS: Record<TimedSound, string> = { keep: "聲音維持原本的音高", tape: "聲音跟著變尖、變低", mute: "靜音" };
const FREEZE_SECONDS = [0.5, 1, 2, 3] as const;
const STILL_CHOICES = [0.5, 1, 2, 3, 5, 8, 10, 15, 30, MAX_STILL_SECONDS] as const;
const CURVE_LABELS = ["開頭", "前段", "中間", "後段", "結尾"] as const;

/** 速度曲線的小圖：橫的是時間、直的是倍數（對數刻度，放慢和加快看起來一樣高），虛線是原速。 */
function CurveChart({ speeds }: { speeds: readonly number[] }) {
  const y = (speed: number) => 30 - (Math.log2(speed) / Math.log2(CURVE_RANGE.max)) * 26;
  const line = speeds.map((speed, index) => `${(CURVE_POSITIONS[index]! * 100).toFixed(1)},${y(speed).toFixed(1)}`).join(" ");
  return (
    <svg viewBox="0 0 100 60" preserveAspectRatio="none" className="h-16 w-full rounded-lg bg-slate-900" aria-hidden="true">
      <line x1="0" y1="30" x2="100" y2="30" stroke="currentColor" strokeWidth="1" strokeDasharray="3 3" className="text-slate-600" vectorEffect="non-scaling-stroke" />
      <polyline points={line} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" className="text-amber-400" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** 照片、定格：停留幾秒。 */
function StillSeconds({ controller, clip }: { controller: SessionController; clip: ClipView }) {
  const choices = [...new Set([...STILL_CHOICES, Number(clip.duration.toFixed(3))])].sort((a, b) => a - b);
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-slate-300">停留多久</span>
      <select
        value={Number(clip.duration.toFixed(3))}
        disabled={!clip.analysis.canRetime}
        onChange={(event) => controller.edit({ type: "set_still_duration", clipId: clip.id, seconds: Number(event.target.value) })}
        className={panelSelectClass}
        aria-label="停留多久"
      >
        {choices.map((seconds) => <option key={seconds} value={seconds}>{seconds} 秒</option>)}
      </select>
      <span className="mt-1 block text-xs text-slate-400">後面的片段和字幕會跟著移。</span>
    </label>
  );
}

/**
 * 變速、倒轉、定格：Editkin 沒有這些功能，存在掌鏡自己的欄位（project-adapter 的 timing.ts）。
 * 影片、背景音樂都能變速；照片與定格只有「停留幾秒」。
 */
export function SpeedPicker({ controller, view, clip, playhead }: { controller: SessionController; view: ProjectView; clip: ClipView; playhead: number }) {
  const asset = view.assetById.get(clip.assetId);
  const track = view.tracks.find((item) => item.clips.some((candidate) => candidate.id === clip.id));
  const timing = clip.timing;
  const disabled = !clip.analysis.canRetime;
  const [freezeSeconds, setFreezeSeconds] = useState<number>(1);
  const speeds = timing?.curve ? curveSpeeds(timing.curve) : null;

  if (asset?.kind === "image" || isFrozen(timing)) return <div className="space-y-2" data-testid="speed-picker"><StillSeconds controller={controller} clip={clip} /></div>;
  if (asset?.kind !== "video" && asset?.kind !== "audio") return <p className="text-xs text-slate-400" data-testid="speed-picker">這種素材不能變速。</p>;

  const audioOnly = asset.kind === "audio" || track?.kind === "audio";
  const reverse = timing?.reverse ?? false;
  const sound = timing?.sound ?? "keep";
  const mode = timing?.curve ? "curve" : "rate";
  const preset = speeds ? curvePresetOf(speeds) : null;
  const inside = playhead >= clip.start - 1e-6 && playhead <= clip.end + 1e-6;

  const apply = (change: Partial<ClipSpeedInput>) => {
    const next: ClipSpeedInput = { ...(timing?.curve ? { curve: timing.curve } : { rate: timing?.rate ?? 1 }), reverse, sound, ...change };
    controller.edit({ type: "set_clip_speed", clipId: clip.id, speed: next });
  };
  const setCurve = (curve: readonly SpeedPoint[]) => apply({ curve });
  const choose = (value: string) => {
    if (value.startsWith("curve:")) {
      const found = CURVE_PRESETS.find((item) => item.id === value.slice(6));
      if (found) setCurve(curveFromSpeeds(found.speeds));
      return;
    }
    controller.edit({ type: "set_clip_speed", clipId: clip.id, speed: { rate: Number(value), reverse, sound } });
  };
  const rates = [...new Set([...RATE_CHOICES, ...(timing && !timing.curve ? [timing.rate] : [])])].sort((a, b) => a - b);

  return (
    <div className="space-y-3" data-testid="speed-picker">
      <label className="block text-sm">
        <span className="mb-1 block text-slate-300">速度</span>
        <select
          value={mode === "curve" ? `curve:${preset ?? "custom"}` : String(timing?.rate ?? 1)}
          disabled={disabled}
          onChange={(event) => choose(event.target.value)}
          className={panelSelectClass}
          aria-label="速度"
        >
          <optgroup label="固定速度">
            {rates.map((rate) => <option key={rate} value={rate}>{rateLabel(rate)}</option>)}
          </optgroup>
          <optgroup label="中途變速">
            {CURVE_PRESETS.map((item) => <option key={item.id} value={`curve:${item.id}`}>{item.label}</option>)}
            {mode === "curve" && !preset ? <option value="curve:custom" disabled>自訂曲線</option> : null}
          </optgroup>
        </select>
      </label>
      {timing ? (
        <p className="text-xs text-slate-400" data-testid="speed-summary">
          素材 {formatClock(timing.source)} → 變速後 {formatClock(clip.duration)}{timing.curve ? `（平均 ${Number(nominalSpeed(timing).toFixed(2))} 倍）` : ""}{reverse ? "・倒著播" : ""}
        </p>
      ) : null}
      {speeds ? (
        <>
          <CurveChart speeds={speeds} />
          <details className="group rounded-xl bg-slate-800/50 px-3 text-sm" data-testid="speed-curve">
            <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
              <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>
              微調每個地方的速度
            </summary>
            <div className="space-y-3 pb-3">
              {CURVE_LABELS.map((label, index) => (
                <RangeSlider
                  key={label}
                  label={label}
                  value={Math.log2(speeds[index]!)}
                  min={-2}
                  max={2}
                  step={0.05}
                  format={(value) => rateLabel(2 ** value)}
                  disabled={disabled}
                  onCommit={(value) => {
                    const next = [...speeds];
                    next[index] = Math.round(2 ** value * 100) / 100;
                    if (Math.abs(next[index]! - speeds[index]!) > 0.004) setCurve(curveFromSpeeds(next));
                  }}
                />
              ))}
            </div>
          </details>
        </>
      ) : null}
      {!audioOnly ? (
        <label className="flex min-h-11 items-center gap-3 text-sm text-slate-200">
          <input type="checkbox" checked={reverse} disabled={disabled} onChange={(event) => apply({ reverse: event.target.checked })} className="h-5 w-5 accent-amber-400" />
          倒著播（沒有聲音）
        </label>
      ) : null}
      {timing && !reverse ? (
        <label className="block text-sm">
          <span className="mb-1 block text-slate-300">變速後的聲音</span>
          <select value={sound} disabled={disabled} onChange={(event) => apply({ sound: event.target.value as TimedSound })} className={panelSelectClass} aria-label="變速後的聲音">
            {(Object.keys(SOUND_LABELS) as TimedSound[]).map((key) => <option key={key} value={key}>{SOUND_LABELS[key]}</option>)}
          </select>
        </label>
      ) : null}
      {!audioOnly && track?.kind === "video" ? (
        <div>
          <div className="mb-1 text-sm text-slate-300">定格（畫面停住）</div>
          <div className="grid grid-cols-[7rem_1fr] gap-2">
            <select value={freezeSeconds} disabled={disabled} onChange={(event) => setFreezeSeconds(Number(event.target.value))} className={panelSelectClass} aria-label="定格幾秒">
              {FREEZE_SECONDS.map((seconds) => <option key={seconds} value={seconds}>{seconds} 秒</option>)}
            </select>
            <Button disabled={disabled || !inside} title={inside ? undefined : "把播放頭移到想停住的那一格"} onClick={() => controller.edit({ type: "freeze_frame", clipId: clip.id, at: playhead, seconds: freezeSeconds })}>在播放頭停住</Button>
          </div>
        </div>
      ) : null}
      <SpeedHelp />
    </div>
  );
}

function SpeedHelp() {
  return (
    <Help summary="變速要注意什麼？">
      <p>改了速度，後面的片段和字幕會跟著移，用到的影片內容不變；選「1 倍」就回到原樣。</p>
      <p>要慢動作又順，拍的時候請用 60 格／秒（設定 › 相機 › 錄影）。30 格／秒的影片放慢到 0.5 倍以下會有點一頓一頓的。</p>
      <p>倒著播和定格在預覽時可能不順或慢半拍，輸出的影片是順的。</p>
      <p>變速、倒轉、定格只有掌鏡看得懂：專案檔拿到電腦用 Editkin 打開，會變回原速。要留住效果，請直接在手機上輸出影片。</p>
    </Help>
  );
}

/** 片段是變速過的：時間軸的方塊上顯示一小段文字。 */
export function speedBadge(clip: ClipView): string {
  const { timing } = clip;
  if (!timing) return "";
  if (isFrozen(timing)) return "定格";
  const rate = timing.curve ? "變速" : timing.rate === 1 ? "" : `${Number(timing.rate.toFixed(2))}×`;
  return `${timing.reverse ? "◀ " : ""}${rate}`.trim() || "倒轉";
}

import { useLayoutEffect, useState } from "react";
import { NEUTRAL_COLOR, type ColorKey, type ColorPatch } from "@cut/editor-core";
import type { ClipView, ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { FILTER_KEYS, FILTER_PRESETS, filterOf, filterPatch } from "../media/color";
import { mainVideoTrack } from "../media/plan";
import { toast } from "../lib/toast";
import { Button, Help, panelSelectClass, useNativeChange } from "./ui";

interface Slider {
  key: ColorKey;
  label: string;
  min: number;
  max: number;
  step: number;
  /** 倍數（對比、飽和度，1 是原樣）；其他是以 0 為原樣、可正可負。 */
  ratio?: boolean;
}

/** 手機上常用的微調：範圍比 Editkin 允許的窄，手指比較好調；電腦版調過頭的值仍然照原值顯示、不會被改掉。 */
const SLIDERS: readonly Slider[] = [
  { key: "exposure", label: "曝光", min: -2, max: 2, step: 0.05 },
  { key: "brightness", label: "亮度", min: -0.5, max: 0.5, step: 0.01 },
  { key: "contrast", label: "對比", min: 0.5, max: 2, step: 0.01, ratio: true },
  { key: "saturation", label: "飽和度", min: 0, max: 2, step: 0.01, ratio: true },
  { key: "temperature", label: "色溫（冷 ↔ 暖）", min: -1, max: 1, step: 0.01 },
  { key: "tint", label: "色調（洋紅 ↔ 綠）", min: -1, max: 1, step: 0.01 },
  { key: "shadows", label: "陰影", min: -1, max: 1, step: 0.01 },
  { key: "highlights", label: "亮部", min: -1, max: 1, step: 0.01 },
];

const WHITE_BALANCE: readonly ColorKey[] = ["whiteBalanceRed", "whiteBalanceGreen", "whiteBalanceBlue"];

/** 有關鍵影格或表達式動畫的片段：Editkin 的調色跟著動畫走，手機改了會和電腦版不一致。 */
function animated(clip: ClipView): boolean {
  return clip.analysis.blockers.some((blocker) => blocker.code === "keyframes" || blocker.code === "expressions");
}

function colorable(clip: ClipView): boolean {
  return clip.analysis.canMove && !animated(clip);
}

function display(value: number, slider: Slider): string {
  if (slider.ratio) return `×${value.toFixed(2)}`;
  const text = value.toFixed(2);
  return value > 0 ? `+${text}` : text === "-0.00" ? "0.00" : text;
}

function ColorSlider({ slider, value, disabled, onCommit }: { slider: Slider; value: number; disabled: boolean; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState(value);
  useLayoutEffect(() => setDraft(value), [value]);
  // 放開手指才送出（change），拖動中只更新數字：每動一下就存一次，復原紀錄會塞滿。
  const ref = useNativeChange<HTMLInputElement>((text) => onCommit(Number(Number(text).toFixed(4))));
  // 範圍從 step 的整數倍開始，才調得回剛好 0（或 1）；電腦版的值超出手機範圍時把範圍放寬到包含它。
  const min = Math.min(slider.min, Math.floor(value / slider.step) * slider.step);
  const max = Math.max(slider.max, Math.ceil(value / slider.step) * slider.step);
  return (
    <label className="block text-sm">
      <span className="flex justify-between text-slate-300"><span>{slider.label}</span><span className="tabular-nums">{display(draft, slider)}</span></span>
      <input
        ref={ref}
        type="range"
        min={Number(min.toFixed(4))}
        max={Number(max.toFixed(4))}
        step={slider.step}
        value={draft}
        disabled={disabled}
        onChange={(event) => setDraft(Number(event.target.value))}
        className="w-full accent-amber-400"
        aria-label={slider.label}
      />
    </label>
  );
}

/**
 * 濾鏡與微調：存成 Editkin 0.15 的片段調色值（set_clip_color），電腦版打開看到的是一樣的數值。
 * 只給主畫面軌：其他軌道手機不輸出，調了也看不到。
 */
export function ColorPicker({ controller, view, clip }: { controller: SessionController; view: ProjectView; clip: ClipView }) {
  const main = mainVideoTrack(view);
  if (!main || !main.clips.some((item) => item.id === clip.id)) return null;

  const value = (key: ColorKey) => clip.color?.[key] ?? NEUTRAL_COLOR[key];
  const current = filterOf(clip.color);
  const disabled = !colorable(clip);
  const whiteBalance = WHITE_BALANCE.some((key) => value(key) !== NEUTRAL_COLOR[key]);

  const setColor = (label: string, patch: ColorPatch) => {
    controller.edit({ type: "batch", label, commands: [{ type: "set_clip_color", clipId: clip.id, patch }] });
  };

  const choose = (id: string) => {
    const preset = FILTER_PRESETS.find((item) => item.id === id) ?? null;
    setColor(preset ? `濾鏡：${preset.label}` : "移除濾鏡", filterPatch(preset));
  };

  const applyToAll = () => {
    // 白平衡是電腦版對每段素材個別校的色：不跟著複製。
    const patch: ColorPatch = {};
    for (const key of FILTER_KEYS) patch[key] = value(key);
    const others = main.clips.filter((item) => item.id !== clip.id);
    const targets = others.filter(colorable);
    const skipped = others.length - targets.length;
    if (!targets.length) {
      toast(skipped ? `其他 ${skipped} 段都鎖住了或有動畫，手機上不能調色。` : "時間軸上只有這一段。", "info");
      return;
    }
    const done = controller.edit({ type: "batch", label: "濾鏡套用到全部片段", commands: targets.map((item) => ({ type: "set_clip_color" as const, clipId: item.id, patch })) });
    if (done) toast(`已套用到其他 ${targets.length} 段${skipped ? `；${skipped} 段鎖住了或有動畫，沒有套用` : ""}。`, "success");
  };

  return (
    <div className="space-y-2" data-testid="color-picker">
      <div className="text-sm text-slate-300">濾鏡</div>
      <select value={current} disabled={disabled} onChange={(event) => choose(event.target.value)} className={panelSelectClass} aria-label="濾鏡">
        <option value="">原色</option>
        {FILTER_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
        {current === "custom" ? <option value="custom" disabled>自訂（微調過）</option> : null}
      </select>
      {disabled ? (
        <p className="text-xs text-slate-400">{animated(clip) ? "這段有動畫，調色會跟著動畫變：請在電腦上用 Editkin 調。" : "這段鎖住了，不能調色。"}</p>
      ) : null}
      {whiteBalance ? <p className="text-xs text-slate-400">這段有電腦版的白平衡校色：手機上不能改，換濾鏡也會保留。</p> : null}
      <details className="group rounded-xl bg-slate-800/50 px-3 text-sm" data-testid="color-adjust">
        {/* 和 Help 一樣的展開箭頭：看得出這一列可以點開。 */}
        <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
          <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>
          微調（曝光、對比、色溫…）
        </summary>
        <div className="space-y-3 pb-3">
          {SLIDERS.map((slider) => (
            <ColorSlider
              key={slider.key}
              slider={slider}
              value={value(slider.key)}
              disabled={disabled}
              onCommit={(next) => {
                if (Math.abs(next - value(slider.key)) > 1e-9) setColor(`調色：${slider.label.replace(/（.*）/, "")}`, { [slider.key]: next });
              }}
            />
          ))}
        </div>
      </details>
      <Button className="w-full" disabled={disabled || main.clips.length < 2} onClick={applyToAll}>把這段的濾鏡套用到全部片段</Button>
      <Help summary="濾鏡是怎麼做的？">
        <p>濾鏡存成電腦版 Editkin 的「調色」數值（曝光、對比、飽和度、色溫等），電腦打開看到的是同樣的數值，可以接著微調。</p>
        <p>預覽與手機輸出照 Editkin 0.15（開源版）輸出時的調色公式計算，顏色和電腦版輸出很接近（實測平均差不到 1 階）；新版 Editkin 的調色有沒有改過還沒有實測。</p>
        <p>HDR 影片（iPhone 預設錄的杜比視界）手機上是轉成一般亮度後才套濾鏡，亮部的顏色可能和電腦版不同。</p>
      </Help>
    </div>
  );
}

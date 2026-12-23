import { useState } from "react";
import { NEUTRAL_COLOR, type ColorKey, type ColorPatch } from "@cut/editor-core";
import type { ClipView, ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { autoColorOn, autoColorPatch, NO_AUTO_COLOR, planAutoColor } from "../media/autoColor";
import { FILTER_KEYS, FILTER_PRESETS, filterOf, filterPatch } from "../media/color";
import { useMedia } from "../media/library";
import { isAnimated, mainVideoTrack } from "../media/plan";
import { toast } from "../lib/toast";
import type { ClipPlace } from "./ClipPanel";
import { Button, Help, panelSelectClass, RangeSlider } from "./ui";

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

function colorable(clip: ClipView): boolean {
  return clip.analysis.canMove && !isAnimated(clip);
}

function display(value: number, slider: Slider): string {
  if (slider.ratio) return `×${value.toFixed(2)}`;
  const text = value.toFixed(2);
  return value > 0 ? `+${text}` : text === "-0.00" ? "0.00" : text;
}

/** 濾鏡與微調：存成 Editkin 0.15 的片段調色值（set_clip_color），電腦版打開看到的是一樣的數值。 */
export function ColorPicker({ controller, view, clip, place }: { controller: SessionController; view: ProjectView; clip: ClipView; place: ClipPlace }) {
  const mainClips = mainVideoTrack(view)?.clips ?? [];
  const value = (key: ColorKey) => clip.color?.[key] ?? NEUTRAL_COLOR[key];
  const current = filterOf(clip.color);
  const disabled = !colorable(clip);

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
    const others = mainClips.filter((item) => item.id !== clip.id);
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
      <AutoColorTools controller={controller} view={view} clip={clip} everything={place === "main" ? mainClips : []} />
      <div className="text-sm text-slate-300">濾鏡</div>
      <select value={current} disabled={disabled} onChange={(event) => choose(event.target.value)} className={panelSelectClass} aria-label="濾鏡">
        <option value="">原色</option>
        {FILTER_PRESETS.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
        {current === "custom" ? <option value="custom" disabled>自訂（微調過）</option> : null}
      </select>
      {disabled ? (
        <p className="text-xs text-slate-400">{isAnimated(clip) ? "這段有動畫，調色會跟著動畫變：請在電腦上用 Editkin 調。" : "這段鎖住了，不能調色。"}</p>
      ) : null}
      <details className="group rounded-xl bg-slate-800/50 px-3 text-sm" data-testid="color-adjust">
        {/* 和 Help 一樣的展開箭頭：看得出這一列可以點開。 */}
        <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
          <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>
          微調（曝光、對比、色溫…）
        </summary>
        <div className="space-y-3 pb-3">
          {SLIDERS.map((slider) => (
            <RangeSlider
              key={slider.key}
              label={slider.label}
              value={value(slider.key)}
              min={slider.min}
              max={slider.max}
              step={slider.step}
              format={(item) => display(item, slider)}
              disabled={disabled}
              onCommit={(next) => {
                if (Math.abs(next - value(slider.key)) > 1e-9) setColor(`調色：${slider.label.replace(/（.*）/, "")}`, { [slider.key]: next });
              }}
            />
          ))}
        </div>
      </details>
      {place === "main" ? <Button className="w-full" disabled={disabled || mainClips.length < 2} onClick={applyToAll}>把這段的濾鏡套用到全部片段</Button> : null}
      <Help summary="自動調整、濾鏡是怎麼做的？">
        <p>自動調亮度與色彩：從這支影片平均挑幾格，太暗的調亮、太亮的調暗，整體偏黃、偏藍的調回自然。夜景、夕陽不一定要調，不喜歡就取消。只在這支手機上算、不會上傳。</p>
        <p>自動調整和濾鏡分開存：調好亮度後還可以再選濾鏡，換濾鏡也不會把它蓋掉。</p>
        <p>濾鏡存成電腦版 Editkin 的「調色」數值（曝光、對比、飽和度、色溫等），電腦打開看到的是同樣的數值，可以接著微調。</p>
        <p>預覽與手機輸出照 Editkin 0.15（開源版）輸出時的調色公式計算，顏色和電腦版輸出很接近（實測平均差不到 1 階）；新版 Editkin 的調色有沒有改過還沒有實測。</p>
        <p>HDR 影片（iPhone 預設錄的杜比視界）手機上是轉成一般亮度後才套濾鏡，亮部的顏色可能和電腦版不同。</p>
      </Help>
    </div>
  );
}

/** 自動調亮度與色彩（media/autoColor.ts）：這一段，或主畫面的每一段。 */
function AutoColorTools({ controller, view, clip, everything }: { controller: SessionController; view: ProjectView; clip: ClipView; everything: readonly ClipView[] }) {
  const media = useMedia(controller.session?.key);
  const [busy, setBusy] = useState<string | null>(null);
  const corrected = autoColorOn(clip) !== null;
  const disabled = busy !== null || !colorable(clip);

  const run = async (clips: readonly ClipView[], label: string) => {
    const targets = clips.filter(colorable);
    setBusy("分析畫面中…");
    try {
      const { commands, dark, unlinked } = await planAutoColor(view, targets, media, (done, total) => setBusy(total > 1 ? `分析畫面 ${done + 1}／${total}…` : "分析畫面中…"));
      const left = [
        dark ? `${dark} 段幾乎全黑，沒有調` : "",
        unlinked ? `${unlinked} 段還沒連結影片，沒有調` : "",
        clips.length > targets.length ? `${clips.length - targets.length} 段鎖住了或有動畫，沒有調` : "",
      ].filter(Boolean).join("；");
      if (!commands.length) {
        toast(left ? `${left}。` : "亮度和顏色本來就剛好，不用調。", "info");
        return;
      }
      if (controller.edit({ type: "batch", label, commands })) toast(`已自動調整 ${commands.length} 段${left ? `；${left}` : ""}。不滿意可以按「復原」。`, "success");
    } catch (error) {
      toast(`分析畫面時出錯（${error instanceof Error ? error.message : String(error)}）。可以再試一次；一直失敗的話，到「專案」重新選擇影片。`, "error");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2" data-testid="auto-color">
      <Button
        className="w-full"
        disabled={disabled}
        aria-busy={busy !== null}
        onClick={() => {
          if (corrected) controller.edit({ type: "batch", label: "取消自動調整", commands: [{ type: "set_clip_color", clipId: clip.id, patch: autoColorPatch(NO_AUTO_COLOR) }] });
          else void run([clip], "自動亮度與色彩");
        }}
      >
        {busy ?? (corrected ? "取消這段的自動調整" : "自動調亮度與色彩")}
      </Button>
      {everything.length > 1 ? <Button className="w-full" disabled={disabled} onClick={() => void run(everything, "自動亮度與色彩（每一段）")}>每一段都自動調</Button> : null}
    </div>
  );
}

import { useState, type ReactNode } from "react";
import type { CaptionStylePatch } from "@cut/editor-core";
import { EMPHASIS_SCALE, LOOK_SCALE, type CaptionLook, type CaptionView, type Emphasis, type Karaoke, type ProjectView, type SharedCaptionStyle } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { toast } from "../lib/toast";
import { chipsOf, toggleMark, type Chip } from "../media/captionMarks";
import { CAPTION_PRESETS, KARAOKE_MODES, karaokeCommand, karaokeWith, presetOf } from "../media/captionPresets";
import { activeCaptions, captionStyleOf, fontChoices, keyColorOf } from "../media/captions";
import { clearCommand, markedCaptions, pickCommand } from "../media/keyWordEdit";
import { Button, CheckField, Choice, ColorField, Help, RangeSlider } from "./ui";

const ALIGNMENTS = [
  { value: 2, label: "下方置中" }, { value: 1, label: "下方靠左" }, { value: 3, label: "下方靠右" },
  { value: 5, label: "畫面中央" }, { value: 4, label: "中間靠左" }, { value: 6, label: "中間靠右" },
  { value: 8, label: "上方置中" }, { value: 7, label: "上方靠左" }, { value: 9, label: "上方靠右" },
];

const BACKGROUNDS = [
  { value: "#00000000", label: "不要底色" }, { value: "#00000080", label: "半透明黑底" }, { value: "#000000FF", label: "黑底" },
  { value: "#FFFFFFFF", label: "白底" }, { value: "#E02424FF", label: "紅底" }, { value: "#FFD83DFF", label: "黃底" },
];

const whole = (value: number) => `${Math.round(value)}`;
const percent = (value: number) => `${Math.round(value)}%`;

/** 整部片、單句共用的那幾個欄位；大小的算法不同（字級／整部片的幾 %），由外面給。 */
function StyleFields({ style, disabled, size, onChange }: {
  style: SharedCaptionStyle;
  disabled: boolean;
  size: ReactNode;
  onChange: (patch: Partial<SharedCaptionStyle>) => void;
}) {
  const background = style.backgroundColor.toUpperCase();
  const backgrounds = BACKGROUNDS.some((item) => item.value === background) ? BACKGROUNDS : [{ value: background, label: `目前的（${background}）` }, ...BACKGROUNDS];
  return (
    <>
      {size}
      <div className="grid grid-cols-2 gap-3">
        <ColorField label="文字顏色" value={style.color} disabled={disabled} onCommit={(color) => onChange({ color })} />
        <ColorField label="外框顏色" value={style.outlineColor} disabled={disabled} onCommit={(outlineColor) => onChange({ outlineColor })} />
      </div>
      <RangeSlider label="外框粗細" value={style.outlineWidth} min={0} max={16} step={1} format={whole} disabled={disabled} onCommit={(outlineWidth) => onChange({ outlineWidth })} />
      <div className="grid grid-cols-2 gap-2">
        <Choice label="位置" value={style.alignment} disabled={disabled} options={ALIGNMENTS} onChange={(alignment) => onChange({ alignment })} />
        <Choice label="背景" value={background} disabled={disabled} options={backgrounds} onChange={(backgroundColor) => onChange({ backgroundColor })} />
      </div>
      <RangeSlider label="與上下邊緣距離" value={style.marginV} min={0} max={600} step={4} format={whole} disabled={disabled} onCommit={(marginV) => onChange({ marginV })} />
      <div className="grid grid-cols-2 items-end gap-2">
        <Choice label="字型" value={style.fontFamily} disabled={disabled} options={fontChoices(style.fontFamily)} onChange={(fontFamily) => onChange({ fontFamily })} />
        <div className="flex flex-wrap gap-x-4">
          <CheckField label="粗體" checked={style.bold} disabled={disabled} onChange={(bold) => onChange({ bold })} />
          <CheckField label="斜體" checked={style.italic} disabled={disabled} onChange={(italic) => onChange({ italic })} />
        </div>
      </div>
    </>
  );
}

/** 整部片的字幕樣式、重點字、逐字變色。 */
export function CaptionStylePanel({ controller, view, playhead, setPlayhead }: { controller: SessionController; view: ProjectView; playhead: number; setPlayhead: (seconds: number) => void }) {
  const style = view.captionStyle;
  if (!style) return <p className="text-sm text-amber-200">這個專案沒有字幕樣式的設定，沒辦法調整。</p>;
  const disabled = !view.editable.captionStyle;
  const set = (patch: CaptionStylePatch) => controller.edit({ type: "set_caption_style", patch });
  return (
    <div className="space-y-3 rounded-xl bg-slate-800/50 p-3 text-sm text-slate-300" data-testid="caption-style">
      <h2 className="font-medium text-slate-200">整部片的字幕樣式</h2>
      {view.captions.length ? <KeyWordFields controller={controller} view={view} playhead={playhead} setPlayhead={setPlayhead} /> : null}
      <KaraokeFields karaoke={view.karaoke} disabled={disabled || !view.editable.timeline} onChange={(karaoke) => controller.edit(karaokeCommand(karaoke))} />
      <StyleFields
        style={style}
        disabled={disabled}
        onChange={set}
        size={<RangeSlider label="字級" value={style.fontSize} min={20} max={160} step={2} format={whole} disabled={disabled} onCommit={(fontSize) => set({ fontSize })} />}
      />
      {view.captions.some((caption) => caption.translation) ? (
        <>
          <RangeSlider label="翻譯的字級" value={style.translationFontSize} min={20} max={160} step={2} format={whole} disabled={disabled} onCommit={(translationFontSize) => set({ translationFontSize })} />
          <ColorField label="翻譯的顏色" value={style.translationColor} disabled={disabled} onCommit={(translationColor) => set({ translationColor })} />
        </>
      ) : null}
      <p className="text-xs text-slate-400">只想改其中一句：到「逐句」點那一句，用「這句的樣子」。</p>
    </div>
  );
}

/** 重點字：自動挑、全部拿掉，變成什麼顏色、多大。 */
function KeyWordFields({ controller, view, playhead, setPlayhead }: { controller: SessionController; view: ProjectView; playhead: number; setPlayhead: (seconds: number) => void }) {
  const marked = markedCaptions(view);
  const disabled = !view.editable.captions;
  const pick = () => {
    const picked = pickCommand(view);
    if (!picked) {
      toast(marked.length ? "其他的句子沒有挑到重點字。" : "沒有挑到重點字：字幕裡沒有價錢、數字、「免費」這類的字。到「逐句」點一句，可以自己選要放大的詞。", "info");
      return;
    }
    if (!controller.edit(picked.command)) return;
    toast(`${picked.captions.length} 句的重點字放大了，按播放看看。`, "success");
    // 播放頭停在沒有重點字的地方，預覽看起來什麼都沒變：移到第一句挑到的。
    if (!activeCaptions([...marked, ...picked.captions], playhead).length) setPlayhead(picked.captions[0]!.start);
  };
  const style = (patch: Partial<Emphasis>) => controller.edit({ type: "batch", label: "重點字的樣子", commands: [{ type: "set_project_own", patch: { emphasis: { ...view.emphasis, ...patch } } }] });
  return (
    <div className="space-y-3 border-b border-slate-700 pb-3" data-testid="key-words">
      <div className="grid grid-cols-2 gap-2">
        <Button tone="primary" disabled={disabled} onClick={pick}>自動挑重點字</Button>
        <Button disabled={disabled || !marked.length} onClick={() => { const command = clearCommand(view); if (command) controller.edit(command); }}>全部拿掉</Button>
      </div>
      {marked.length ? (
        <>
          <ColorField label={`重點字的顏色（現在有 ${marked.length} 句）`} value={keyColorOf({ ...view.captionStyle!, emphasis: view.emphasis })} disabled={!view.editable.timeline} onCommit={(color) => style({ color: color as Emphasis["color"] })} />
          {view.emphasis.color ? <Button disabled={!view.editable.timeline} onClick={() => style({ color: null })}>顏色改回自動（每一句都挑看得清楚的）</Button> : null}
          <RangeSlider
            label="重點字的大小（和旁邊的字比）"
            value={view.emphasis.scale * 100}
            min={EMPHASIS_SCALE.min * 100}
            max={EMPHASIS_SCALE.max * 100}
            step={5}
            format={percent}
            disabled={!view.editable.timeline}
            onCommit={(value) => style({ scale: value / 100 })}
          />
        </>
      ) : <p className="text-xs text-slate-400">把價錢、數字、「免費」「千萬不要」這些字放大、變色，看的人一眼就抓到重點。</p>}
      <Help summary="它怎麼挑？挑錯了怎麼辦？">
        <p>照規則挑價錢、時間、數量、「免費」「一定要」、「最好吃」這種形容，還有地名和東西的名字；一句最多兩個。在手機上算，字幕不會送出去。</p>
        <p>它不懂整句的意思，會挑錯、也會漏掉：到「逐句」點那一句，點詞就能加上或拿掉。再按一次「自動挑重點字」，只會幫還沒有重點字的句子挑。</p>
      </Help>
    </div>
  );
}

/** 這一句的重點字：點一個詞放大、變色，再點一下拿掉。 */
export function KeyWordChips({ controller, view, caption }: { controller: SessionController; view: ProjectView; caption: CaptionView }) {
  const { text, marks } = caption;
  if (!view.captionStyle) return null;
  const tap = (chip: Chip) => controller.edit({
    type: "batch",
    label: chip.on ? `拿掉重點字：${chip.text}` : `重點字：${chip.text}`,
    commands: [{ type: "set_caption_own", captionId: caption.id, patch: { marks: toggleMark(text, marks, chip) } }],
  });
  return (
    <div className="space-y-1.5 text-sm" data-testid="key-word-chips">
      <p>重點字<span className="text-slate-400">（點一下放大、變色，再點一下拿掉）</span></p>
      <div className="flex flex-wrap items-center gap-1.5">
        {chipsOf(text, marks).map((chip) => (chip.tappable ? (
          <button
            key={chip.from}
            type="button"
            aria-pressed={chip.on}
            onClick={() => tap(chip)}
            className={`min-h-11 min-w-11 rounded-lg px-2.5 text-base ${chip.on ? "bg-amber-400 font-semibold text-slate-950" : "bg-slate-950 text-slate-200"}`}
          >
            {chip.text}
          </button>
        ) : <span key={chip.from} className="text-slate-400">{chip.text}</span>))}
      </div>
    </div>
  );
}

function KaraokeFields({ karaoke, disabled, onChange }: { karaoke: Karaoke | null; disabled: boolean; onChange: (karaoke: Karaoke | null) => void }) {
  return (
    <>
      <Choice label="講到哪個字，哪個字變色" value={karaoke?.mode ?? "off"} disabled={disabled} options={KARAOKE_MODES} onChange={(mode) => onChange(karaokeWith(karaoke, mode))} />
      {karaoke && karaoke.mode !== "reveal" ? (
        <ColorField label={karaoke.mode === "box" ? "唸到的字用什麼底色" : "變成什麼顏色"} value={karaoke.color} disabled={disabled} onCommit={(color) => onChange({ ...karaoke, color: color as Karaoke["color"] })} />
      ) : null}
      {karaoke ? <p className="text-xs text-slate-400">每個字的時間是照聲音的大小和字數估的，差一點點是正常的；整句對不準時，調那一句的開始和結束。</p> : null}
    </>
  );
}

/** 這一句和整部片不一樣的樣子：現成的幾種，或自己調。 */
export function CaptionLookFields({ controller, view, caption }: { controller: SessionController; view: ProjectView; caption: CaptionView }) {
  /** 選了「自己調」但還沒改任何東西。 */
  const [tuning, setTuning] = useState(false);
  const { look } = caption;
  if (!view.captionStyle) return null;
  const preset = presetOf(look);
  const save = (next: CaptionLook | null) => controller.edit({ type: "set_caption_own", captionId: caption.id, patch: { style: next } });
  return (
    <div className="space-y-3 text-sm" data-testid="caption-look">
      <Choice
        label="這句的樣子"
        value={tuning ? "custom" : preset}
        options={[{ value: "same", label: "和整部片一樣" }, ...CAPTION_PRESETS.map(({ id, label }) => ({ value: id, label })), { value: "custom", label: "自己調" }]}
        onChange={(id) => {
          setTuning(id === "custom");
          if (id !== "custom" && id !== preset) save(CAPTION_PRESETS.find((item) => item.id === id)?.look ?? null);
        }}
      />
      {tuning || preset === "custom" ? (
        <StyleFields
          style={captionStyleOf(view.captionStyle, look)}
          disabled={false}
          onChange={(patch) => save({ ...look, ...patch })}
          size={(
            <RangeSlider
              label="字的大小（和整部片比）"
              value={(look?.scale ?? 1) * 100}
              min={50}
              max={300}
              step={5}
              format={percent}
              onCommit={(value) => save({ ...look, scale: Math.min(LOOK_SCALE.max, Math.max(LOOK_SCALE.min, value / 100)) })}
            />
          )}
        />
      ) : null}
    </div>
  );
}

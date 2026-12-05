import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { alignTime, formatTimecode, type CaptionStyleView, type CaptionView, type ProjectView } from "@cut/project-adapter";
import type { CaptionPatch, CaptionStylePatch } from "@cut/editor-core";
import type { SessionController } from "../state/useSession";
import { toast } from "../lib/toast";
import { fontStack } from "../media/captions";
import { useCaptionFonts } from "../media/useCaptionFonts";
import { AutoCaptions } from "./AutoCaptions";
import { Button, Card, Help, useNativeChange } from "./ui";

interface CaptionsProps {
  controller: SessionController;
  view: ProjectView;
  playhead: number;
  setPlayhead: (seconds: number) => void;
  selectedCaptionId: string | null;
  setSelectedCaptionId: (id: string | null) => void;
}

const EPSILON = 1e-6;
const DEFAULT_CAPTION_SECONDS = 2;
const LANGUAGES = [["en", "英文"], ["ja", "日文"], ["ko", "韓文"], ["zh-Hans", "簡體中文"], ["zh-Hant", "繁體中文"]] as const;

function captionAt(captions: readonly CaptionView[], time: number): CaptionView | undefined {
  return captions.find((caption) => time + EPSILON >= caption.start && time < caption.end - EPSILON);
}

export function CaptionsTab({ controller, view, playhead, setPlayhead, selectedCaptionId, setSelectedCaptionId }: CaptionsProps) {
  const fps = view.fps;
  const editable = view.editable.captions;
  const selected = view.captions.find((caption) => caption.id === selectedCaptionId);
  const shown = captionAt(view.captions, playhead) ?? selected;
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!selectedCaptionId) return;
    listRef.current?.querySelector(`[data-caption="${CSS.escape(selectedCaptionId)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selectedCaptionId]);

  const add = () => {
    const start = alignTime(playhead, fps);
    const command = controller.edit({ type: "add_caption", caption: { text: "新字幕", start, duration: DEFAULT_CAPTION_SECONDS } });
    if (command?.type === "add_caption" && command.caption.id) setSelectedCaptionId(command.caption.id);
  };

  const select = (caption: CaptionView) => {
    if (caption.id === selectedCaptionId) {
      setSelectedCaptionId(null);
      return;
    }
    setSelectedCaptionId(caption.id);
    setPlayhead(caption.start);
  };

  return (
    <Card className="space-y-3">
      <CaptionPreview view={view} caption={shown} />
      <div className="flex items-center justify-between gap-2">
        <div className="font-mono text-sm text-slate-300 tabular-nums">播放頭 {formatTimecode(alignTime(playhead, fps), fps)}</div>
        <Button tone="primary" disabled={!editable} onClick={add}>＋ 在播放頭新增字幕</Button>
      </div>
      {!editable ? <p className="text-sm text-amber-300">⛔ {view.editable.reasons.find((reason) => reason.includes("字幕")) ?? "字幕只能檢視"}</p> : null}
      {view.captions.length ? (
        <ul ref={listRef} className="divide-y divide-slate-800 overflow-hidden rounded-xl bg-slate-800/40" data-testid="caption-list">
          {view.captions.map((caption) => (
            <li key={caption.id} data-caption={caption.id} className={caption.id === selectedCaptionId ? "bg-slate-800" : ""}>
              <button type="button" className="flex min-h-12 w-full gap-3 px-3 py-2 text-left" onClick={() => select(caption)} aria-expanded={caption.id === selectedCaptionId}>
                <span className="shrink-0 font-mono text-xs leading-5 text-slate-400 tabular-nums">{formatTimecode(caption.start, fps)}<br />{formatTimecode(caption.end, fps)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block whitespace-pre-wrap break-words">{caption.text}</span>
                  {caption.translation ? <span className="block text-sm text-sky-300">{caption.translation.text}</span> : null}
                </span>
              </button>
              {caption.id === selectedCaptionId && editable ? (
                <CaptionEditor key={caption.id} controller={controller} caption={caption} fps={fps} playhead={alignTime(playhead, fps)} onDeleted={() => setSelectedCaptionId(null)} />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-xl bg-slate-800/50 p-3 text-sm text-slate-300">還沒有字幕。把播放頭移到要出現的位置，按「新增字幕」。</p>
      )}
      <AutoCaptions controller={controller} view={view} />
      {view.captionStyle ? <StyleEditor controller={controller} style={view.captionStyle} disabled={!view.editable.captionStyle} /> : null}
    </Card>
  );
}

function CaptionEditor({ controller, caption, fps, playhead, onDeleted }: { controller: SessionController; caption: CaptionView; fps: number; playhead: number; onDeleted: () => void }) {
  const [text, setText] = useState(caption.text);
  const [translation, setTranslation] = useState(caption.translation?.text ?? "");
  const [language, setLanguage] = useState(caption.translation?.language ?? "en");
  useLayoutEffect(() => setText(caption.text), [caption.text]);
  useLayoutEffect(() => {
    setTranslation(caption.translation?.text ?? "");
    setLanguage(caption.translation?.language ?? "en");
  }, [caption.translation?.text, caption.translation?.language]);

  /** 文字與翻譯合成一筆修改：復原時一次還原，不會拆成兩步。 */
  const commitText = () => {
    const patch: CaptionPatch = {};
    if (text !== caption.text) {
      if (!text.trim()) {
        toast("字幕不可空白；要刪掉這句請按「刪除這句」。", "error");
        setText(caption.text);
        return;
      }
      patch.text = text;
    }
    const before = caption.translation;
    if (!translation.trim()) {
      if (before) patch.translation = null;
    } else if (!before || before.text !== translation || before.language !== language) {
      patch.translation = { text: translation, language };
    }
    if (Object.keys(patch).length) controller.edit({ type: "update_caption", captionId: caption.id, patch });
  };

  const frames = (seconds: number) => Math.round(seconds * fps);
  const setStart = (start: number) => {
    // 只改開始會讓結束跟著動；這裡固定結束點，符合「把字幕開頭往前／後拉」的直覺。
    const end = caption.end;
    if (start >= end - EPSILON) return toast("開始時間要早於結束時間。", "error");
    controller.edit({ type: "update_caption", captionId: caption.id, patch: { start, duration: end - start } });
  };
  const setEnd = (end: number) => {
    if (end <= caption.start + EPSILON) return toast("結束時間要晚於開始時間。", "error");
    controller.edit({ type: "update_caption", captionId: caption.id, patch: { duration: end - caption.start } });
  };

  const languageKnown = LANGUAGES.some(([code]) => code === language);
  return (
    <div className="space-y-3 px-3 pb-3" data-testid="caption-editor">
      <label className="block">
        <span className="text-xs text-slate-400">字幕</span>
        <textarea value={text} onChange={(event) => setText(event.target.value)} onBlur={commitText} rows={2} className="mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 p-2 text-base" aria-label="字幕文字" />
      </label>
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <label className="block">
          <span className="block text-xs text-slate-400">第二行翻譯（可留空）</span>
          <input value={translation} onChange={(event) => setTranslation(event.target.value)} onBlur={commitText} className="mt-1 min-h-11 w-full rounded-xl border border-slate-700 bg-slate-950 p-2 text-base" aria-label="翻譯" />
        </label>
        <label className="block">
          <span className="block text-xs text-slate-400">語言</span>
          <select value={language} onChange={(event) => setLanguage(event.target.value)} onBlur={commitText} className="mt-1 h-11 rounded-xl border border-slate-700 bg-slate-950 px-2 text-base">
            {LANGUAGES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
            {!languageKnown ? <option value={language}>{language}</option> : null}
          </select>
        </label>
      </div>
      <Button tone="primary" className="w-full" onClick={commitText}>完成</Button>
      <TimeRow label="開始" value={caption.start} fps={fps} onStep={(delta) => setStart((frames(caption.start) + delta) / fps)} onPlayhead={() => setStart(playhead)} />
      <TimeRow label="結束" value={caption.end} fps={fps} onStep={(delta) => setEnd((frames(caption.end) + delta) / fps)} onPlayhead={() => setEnd(playhead)} />
      <Button tone="danger" className="w-full" disabled={!caption.deletable} onClick={() => {
        if (controller.edit({ type: "delete_caption", captionId: caption.id })) onDeleted();
      }}>刪除這句</Button>
    </div>
  );
}

function TimeRow({ label, value, fps, onStep, onPlayhead }: { label: string; value: number; fps: number; onStep: (frames: number) => void; onPlayhead: () => void }) {
  return (
    <div className="flex items-center gap-1">
      <span className="w-8 text-sm text-slate-400">{label}</span>
      <Button aria-label={`${label}往前 1 格`} onClick={() => onStep(-1)}>-1格</Button>
      <span className="flex-1 text-center font-mono text-sm tabular-nums">{formatTimecode(value, fps)}</span>
      <Button aria-label={`${label}往後 1 格`} onClick={() => onStep(1)}>+1格</Button>
      <Button aria-label={`${label}設為播放頭`} onClick={onPlayhead}>到播放頭</Button>
    </div>
  );
}

const ALIGNMENTS = [
  [2, "下方置中"], [1, "下方靠左"], [3, "下方靠右"], [5, "畫面中央"], [8, "上方置中"], [7, "上方靠左"], [9, "上方靠右"], [4, "中間靠左"], [6, "中間靠右"],
] as const;
const BACKGROUNDS = [["#00000000", "無背景"], ["#00000080", "半透明黑底"], ["#000000FF", "黑底"]] as const;
const FONTS = ["Noto Sans TC", "Noto Serif TC"];

function StyleEditor({ controller, style, disabled }: { controller: SessionController; style: CaptionStyleView; disabled: boolean }) {
  const set = (patch: CaptionStylePatch) => controller.edit({ type: "set_caption_style", patch });
  const [fontSize, setFontSize] = useState(style.fontSize);
  const [outline, setOutline] = useState(style.outlineWidth);
  const [margin, setMargin] = useState(style.marginV);
  const [color, setColor] = useState(style.color.slice(0, 7));
  const [outlineColor, setOutlineColor] = useState(style.outlineColor.slice(0, 7));
  useLayoutEffect(() => {
    setFontSize(style.fontSize);
    setOutline(style.outlineWidth);
    setMargin(style.marginV);
    setColor(style.color.slice(0, 7));
    setOutlineColor(style.outlineColor.slice(0, 7));
  }, [style]);
  // 顏色欄位保留原本的透明度（#RRGGBBAA 的 AA），手機選色器只改 RGB。
  const withAlpha = (rgb: string, original: string) => `${rgb.toUpperCase()}${original.length === 9 ? original.slice(7) : ""}`;
  const fontSizeRef = useNativeChange<HTMLInputElement>((value) => Number(value) !== style.fontSize && set({ fontSize: Number(value) }));
  const outlineRef = useNativeChange<HTMLInputElement>((value) => Number(value) !== style.outlineWidth && set({ outlineWidth: Number(value) }));
  const marginRef = useNativeChange<HTMLInputElement>((value) => Number(value) !== style.marginV && set({ marginV: Number(value) }));
  const colorRef = useNativeChange<HTMLInputElement>((value) => set({ color: withAlpha(value, style.color) }));
  const outlineColorRef = useNativeChange<HTMLInputElement>((value) => set({ outlineColor: withAlpha(value, style.outlineColor) }));
  const fonts = FONTS.includes(style.fontFamily) ? FONTS : [style.fontFamily, ...FONTS];
  const background = BACKGROUNDS.some(([value]) => value === style.backgroundColor.toUpperCase()) ? style.backgroundColor.toUpperCase() : style.backgroundColor;

  return (
    <details className="rounded-xl bg-slate-800/50 px-3 py-2">
      <summary className="cursor-pointer py-3 font-medium">字幕樣式（整部片共用）</summary>
      <fieldset disabled={disabled} className="space-y-3 pt-2 text-sm">
        <label className="flex items-center justify-between gap-2">字型
          <select value={style.fontFamily} onChange={(event) => set({ fontFamily: event.target.value })} className="h-11 rounded-lg border border-slate-700 bg-slate-950 px-2 text-base">
            {fonts.map((font) => <option key={font} value={font}>{font}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="flex justify-between"><span>字級</span><span className="tabular-nums">{fontSize}</span></span>
          <input ref={fontSizeRef} type="range" min={20} max={160} step={2} value={fontSize} onChange={(event) => setFontSize(Number(event.target.value))} className="w-full accent-amber-400" aria-label="字級" />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex items-center justify-between gap-2">文字顏色
            <input ref={colorRef} type="color" value={color} onChange={(event) => setColor(event.target.value)} className="h-11 w-14 rounded" aria-label="文字顏色" />
          </label>
          <label className="flex items-center justify-between gap-2">外框顏色
            <input ref={outlineColorRef} type="color" value={outlineColor} onChange={(event) => setOutlineColor(event.target.value)} className="h-11 w-14 rounded" aria-label="外框顏色" />
          </label>
        </div>
        <label className="block">
          <span className="flex justify-between"><span>外框粗細</span><span className="tabular-nums">{outline}</span></span>
          <input ref={outlineRef} type="range" min={0} max={16} step={1} value={outline} onChange={(event) => setOutline(Number(event.target.value))} className="w-full accent-amber-400" aria-label="外框粗細" />
        </label>
        <label className="flex items-center justify-between gap-2">位置
          <select value={style.alignment} onChange={(event) => set({ alignment: Number(event.target.value) })} className="h-11 rounded-lg border border-slate-700 bg-slate-950 px-2 text-base">
            {ALIGNMENTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="flex justify-between"><span>與上下邊緣距離</span><span className="tabular-nums">{margin}</span></span>
          <input ref={marginRef} type="range" min={0} max={600} step={4} value={margin} onChange={(event) => setMargin(Number(event.target.value))} className="w-full accent-amber-400" aria-label="與上下邊緣距離" />
        </label>
        <label className="flex items-center justify-between gap-2">背景
          <select value={background} onChange={(event) => set({ backgroundColor: event.target.value })} className="h-11 rounded-lg border border-slate-700 bg-slate-950 px-2 text-base">
            {BACKGROUNDS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            {!BACKGROUNDS.some(([value]) => value === background) ? <option value={background}>目前設定（{background}）</option> : null}
          </select>
        </label>
        <div className="flex gap-4">
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={style.bold} onChange={(event) => set({ bold: event.target.checked })} className="h-5 w-5 accent-amber-400" />粗體</label>
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={style.italic} onChange={(event) => set({ italic: event.target.checked })} className="h-5 w-5 accent-amber-400" />斜體</label>
        </div>
        <Help summary="為什麼只能整部片一起改？">
          <p>Editkin 的字幕樣式是整個專案共用一組，沒有「單句不同樣式」，所以這裡改的是全部字幕。</p>
        </Help>
      </fieldset>
    </details>
  );
}

/**
 * 示意預覽：只畫字幕在畫面中的位置、大小與樣式，不放影片。
 * 字幕疊在影片上的樣子看「時間軸」分頁的預覽（和手機輸出共用同一套字幕排版）；電腦專案的實際效果以 Editkin 匯出為準。
 */
function CaptionPreview({ view, caption }: { view: ProjectView; caption: CaptionView | undefined }) {
  const frame = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const update = () => setHeight(element.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const style = view.captionStyle;
  // 讓這裡的示意文字也用選的字型（內建的 Noto Sans TC／Serif TC 要先登記、下載用到的字）。
  useCaptionFonts(style, view.captions);
  const scale = height / Math.max(1, view.height);
  const vertical = view.height > view.width;
  const textStyle = useMemo<CSSProperties>(() => {
    if (!style) return {};
    const outline = Math.max(0, style.outlineWidth * scale);
    const shadows = outline > 0
      ? Array.from({ length: 8 }, (_, index) => {
        const angle = (index / 8) * Math.PI * 2;
        return `${(Math.cos(angle) * outline).toFixed(2)}px ${(Math.sin(angle) * outline).toFixed(2)}px 0 ${style.outlineColor}`;
      }).join(", ")
      : "none";
    return {
      fontFamily: fontStack(style.fontFamily),
      fontSize: Math.max(6, style.fontSize * scale),
      color: style.color,
      fontWeight: style.bold ? 700 : 400,
      fontStyle: style.italic ? "italic" : "normal",
      textShadow: shadows,
      backgroundColor: style.backgroundColor,
      lineHeight: 1.25,
    };
  }, [style, scale]);
  const alignment = style?.alignment ?? 2;
  const horizontal = alignment % 3 === 1 ? "items-start text-left" : alignment % 3 === 0 ? "items-end text-right" : "items-center text-center";
  const verticalPosition = alignment >= 7 ? "justify-start" : alignment >= 4 ? "justify-center" : "justify-end";
  const margin = (style?.marginV ?? 0) * scale;

  return (
    <div className="flex justify-center">
      <div
        ref={frame}
        className={`relative flex flex-col overflow-hidden rounded-lg bg-gradient-to-br from-slate-700 via-slate-800 to-slate-900 px-[4%] ${horizontal} ${verticalPosition}`}
        style={{ aspectRatio: `${view.width} / ${view.height}`, width: vertical ? "auto" : "100%", height: vertical ? "min(46vh, 420px)" : "auto", paddingTop: alignment >= 7 ? margin : undefined, paddingBottom: alignment <= 3 ? margin : undefined }}
        data-testid="caption-preview"
      >
        <span className="absolute left-2 top-1 text-[10px] text-slate-400">字幕預覽（近似）</span>
        {caption ? (
          <div className={`flex max-w-full flex-col ${horizontal}`}>
            <span className="whitespace-pre-wrap break-words px-1" style={textStyle}>{caption.text}</span>
            {caption.translation ? <span className="whitespace-pre-wrap break-words px-1" style={{ ...textStyle, fontSize: Math.max(5, Number(textStyle.fontSize ?? 12) * 0.66), color: "#DCE8FF" }}>{caption.translation.text}</span> : null}
          </div>
        ) : (
          <span className="pb-2 text-xs text-slate-400">（播放頭位置沒有字幕）</span>
        )}
      </div>
    </div>
  );
}

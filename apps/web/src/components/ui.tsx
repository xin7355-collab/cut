import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";

type Tone = "primary" | "neutral" | "danger" | "ghost";

const TONES: Record<Tone, string> = {
  primary: "bg-amber-500 text-slate-950 active:bg-amber-400 disabled:bg-slate-700 disabled:text-slate-400",
  neutral: "bg-slate-800 text-slate-100 active:bg-slate-700 disabled:text-slate-500",
  danger: "bg-rose-900/70 text-rose-100 active:bg-rose-800 disabled:bg-slate-800 disabled:text-slate-500",
  ghost: "bg-transparent text-slate-300 active:bg-slate-800 disabled:text-slate-600",
};

// ComponentProps 含 ref（React 19 的 ref 是一般 prop）：需要把焦點移回某顆按鈕時才拿得到它。
export function Button({ tone = "neutral", className = "", ...props }: ComponentProps<"button"> & { tone?: Tone }) {
  return (
    <button
      type="button"
      className={`min-h-11 rounded-xl px-3 text-[15px] font-medium transition-colors disabled:cursor-not-allowed ${TONES[tone]} ${className}`}
      {...props}
    />
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-2xl border border-slate-800 bg-slate-900 p-4 shadow-lg ${className}`}>{children}</section>;
}

/** 可以打好幾行字的框。 */
export const textBoxClass = "block w-full rounded-xl bg-slate-900 px-3 py-2 text-base leading-relaxed text-slate-100 placeholder:text-slate-500 disabled:opacity-60";

/** 收合那一列前面的箭頭，打開就轉下來。只看自己這一層：用 group-open 的話，外層打開時裡面收著的也會跟著轉。 */
export function FoldArrow() {
  return <span className="mr-1 inline-block transition-transform in-[details[open]>summary]:rotate-90">›</span>;
}

export function Help({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="rounded-xl bg-slate-800/50 px-3 text-sm text-slate-300">
      {/* 整列 44px 高都按得到（Apple 建議的最小觸控範圍）；不用 flex，舊版 Safari 的 summary 不能當 flex 容器。 */}
      <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
        <FoldArrow />
        {summary}
      </summary>
      <div className="space-y-2 pb-3 leading-relaxed">{children}</div>
    </details>
  );
}

/**
 * 停在畫面上方的預覽：下面的面板很長，調大小、顏色時才看得到變化。外面那層要有 group/tab。
 * 矮的螢幕（橫著拿）停著就沒有空間放面板了，不停；打字時也不停，鍵盤彈出來後會蓋住輸入框。
 */
export const STICKY_PREVIEW = "top-[calc(3.75rem+env(safe-area-inset-top))] z-10 bg-slate-900 pb-2 group-has-[:is(textarea,input:not([type]),[type=text]):focus]/tab:static! [@media(min-height:600px)]:sticky";

/** 可以展開的一列工具：收起來只佔一行，手機上才看得到全部有什麼。busy：正在忙的時候不讓它收起來。 */
export function Section({ title, testId, busy = false, startOpen = false, onToggle, children }: { title: ReactNode; testId: string; busy?: boolean; startOpen?: boolean; onToggle?: (open: boolean) => void; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  const toggled = (now: boolean) => {
    setOpen(now);
    onToggle?.(now);
  };
  return (
    <details className="rounded-xl bg-slate-800/50 px-3 text-sm text-slate-300" open={open || busy} onToggle={(event) => toggled(event.currentTarget.open)} data-testid={testId}>
      <summary className="cursor-pointer list-none py-3 font-medium text-slate-200 marker:hidden">
        <FoldArrow />
        {title}
      </summary>
      <div className="space-y-3 pb-3 leading-relaxed">{children}</div>
    </details>
  );
}

/**
 * 一個選單：上面一行小字說明。panel：直接放在深色卡片上（片段、字卡的面板），底色要亮一點才看得出是可以點的框。
 * 選項的 disabled 用在「目前是這樣，但不能選回來」的狀態（例如自己微調過）。
 */
export function Choice<T extends string | number>({ label, value, options, disabled = false, panel = false, onChange }: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  disabled?: boolean;
  panel?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-slate-400">{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => {
          // 選單只會給字串：照字串找回原本的值（可能是數字）。
          const picked = options.find((option) => String(option.value) === event.target.value);
          if (picked) onChange(picked.value);
        }}
        className={`min-h-11 w-full rounded-xl px-3 text-[15px] disabled:opacity-50 ${panel ? "bg-slate-800 text-slate-100" : "bg-slate-900"}`}
        aria-label={label}
      >
        {options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
      </select>
    </label>
  );
}

export function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-xl bg-slate-800/60 px-3 py-2">
      <div className="text-xs text-slate-400">{label}</div>
      <div className="font-medium text-slate-100">{value}</div>
    </div>
  );
}

/**
 * 一排分頁鈕，一次只看一組工具：全部攤開的話，手機上要一直往下滑才找得到要的那個。
 * 放不下時左右滑（不換行），選到的那顆自動捲到看得見的地方。
 */
export function ToolTabs<T extends string>({ label, tools, value, onChange }: { label: string; tools: readonly { id: T; label: string }[]; value: T; onChange: (id: T) => void }) {
  const active = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // 只左右捲：用 scrollIntoView 會連整個頁面一起上下動。
    const button = active.current;
    const row = button?.parentElement;
    if (button && row) row.scrollLeft = button.offsetLeft - (row.clientWidth - button.offsetWidth) / 2;
  }, [value]);
  return (
    <div role="tablist" aria-label={label} className="no-scrollbar relative flex gap-1 overflow-x-auto rounded-xl bg-slate-800/60 p-1">
      {tools.map((tool) => (
        <button
          key={tool.id}
          ref={tool.id === value ? active : undefined}
          type="button"
          role="tab"
          aria-selected={tool.id === value}
          onClick={() => onChange(tool.id)}
          className={`min-h-11 flex-1 whitespace-nowrap rounded-lg px-3 text-sm font-medium transition-colors ${tool.id === value ? "bg-slate-600 text-white" : "text-slate-300 active:bg-slate-700"}`}
        >
          {tool.label}
        </button>
      ))}
    </div>
  );
}

/** 片段面板在深色卡片上：選單用和按鈕一樣的底色，才看得出是可以點的框。 */
export const panelSelectClass = "min-h-11 w-full rounded-xl bg-slate-800 px-3 text-[15px] text-slate-100 disabled:opacity-50";

/**
 * 原生 change 事件：range 放開手指、color 選色器關閉時才觸發一次。
 * React 的 onChange 其實是 input 事件，拖一下就會觸發幾十次，每次都變成一筆復原紀錄。
 */
export function useNativeChange<T extends HTMLInputElement | HTMLSelectElement>(handler: (value: string) => void) {
  const ref = useRef<T>(null);
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const listener = () => latest.current(element.value);
    element.addEventListener("change", listener);
    return () => element.removeEventListener("change", listener);
  }, []);
  return ref;
}

/**
 * 拉桿：拖動中只更新顯示的數字，放開手指才送出（onCommit，四捨五入到小數 4 位）。
 * 範圍從 step 的整數倍開始，才調得回剛好 0（或 1）；目前的值超出範圍（例如電腦版調過頭）時把範圍放寬到包含它，照原值顯示、不會被改掉。
 */
export function RangeSlider({ label, value, min, max, step, format, disabled = false, onCommit }: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  useLayoutEffect(() => setDraft(value), [value]);
  const ref = useNativeChange<HTMLInputElement>((text) => onCommit(Number(Number(text).toFixed(4))));
  const low = Math.min(min, Math.floor(value / step) * step);
  const high = Math.max(max, Math.ceil(value / step) * step);
  return (
    <label className="block text-sm">
      <span className="flex justify-between text-slate-300"><span>{label}</span><span className="tabular-nums">{format(draft)}</span></span>
      <input
        ref={ref}
        type="range"
        min={Number(low.toFixed(4))}
        max={Number(high.toFixed(4))}
        step={step}
        value={draft}
        disabled={disabled}
        onChange={(event) => setDraft(Number(event.target.value))}
        className="w-full accent-amber-400"
        aria-label={label}
      />
    </label>
  );
}

/** 顏色：選色器關閉時才送出一次。手機選色器只改得了 RGB，原本的透明度（#RRGGBBAA 的 AA）留著。 */
export function ColorField({ label, value, disabled = false, onCommit }: { label: string; value: string; disabled?: boolean; onCommit: (value: string) => void }) {
  const [draft, setDraft] = useState(value.slice(0, 7));
  useLayoutEffect(() => setDraft(value.slice(0, 7)), [value]);
  const ref = useNativeChange<HTMLInputElement>((rgb) => onCommit(`${rgb.toUpperCase()}${value.length === 9 ? value.slice(7) : ""}`));
  return (
    <label className="flex items-center justify-between gap-2 whitespace-nowrap text-sm">
      {label}
      <input ref={ref} type="color" value={draft} disabled={disabled} onChange={(event) => setDraft(event.target.value)} className="h-11 w-14 min-w-0 rounded disabled:opacity-50" aria-label={label} />
    </label>
  );
}

export function CheckField({ label, checked, disabled = false, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className={`flex min-h-11 items-center gap-2 text-sm ${disabled ? "opacity-50" : ""}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} className="h-5 w-5 shrink-0 accent-amber-400" />
      {label}
    </label>
  );
}

export function Icon({ name, className = "h-6 w-6" }: { name: "folder" | "timeline" | "caption" | "share" | "undo" | "redo"; className?: string }) {
  const paths: Record<typeof name, ReactNode> = {
    folder: <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4l2 2h9A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />,
    timeline: <><rect x="3" y="5" width="11" height="4" rx="1" /><rect x="8" y="11" width="13" height="4" rx="1" /><rect x="3" y="17" width="8" height="3" rx="1" /><path d="M12 3v18" /></>,
    caption: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 13h4M13 13h4M7 16h7" /></>,
    share: <><path d="M12 3v12M8 7l4-4 4 4" /><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" /></>,
    undo: <><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-3" /></>,
    redo: <><path d="m15 14 5-5-5-5" /><path d="M20 9H9a5 5 0 0 0 0 10h3" /></>,
  };
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

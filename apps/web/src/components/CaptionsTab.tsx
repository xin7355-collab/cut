import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { alignTime, formatTimecode, type CaptionView, type ProjectView } from "@cut/project-adapter";
import type { CaptionPatch } from "@cut/editor-core";
import type { SessionController } from "../state/useSession";
import { revealBelow } from "../lib/scroll";
import { toast } from "../lib/toast";
import { activeCaptions } from "../media/captions";
import { useMedia } from "../media/library";
import { visualSegments } from "../media/plan";
import { loadPending } from "../media/speechPending";
import { LANGUAGE_CHOICES } from "../media/translate";
import { AutoCaptions } from "./AutoCaptions";
import { CaptionPreview } from "./CaptionPreview";
import { CaptionLookFields, CaptionStylePanel, KeyWordChips } from "./CaptionStyle";
import { PreviewPlayer } from "./PreviewPlayer";
import { TimeRow } from "./TimeRow";
import { TranslateCaptions } from "./TranslateCaptions";
import { Button, Card, Choice, STICKY_PREVIEW, ToolTabs } from "./ui";

interface CaptionsProps {
  controller: SessionController;
  view: ProjectView;
  playhead: number;
  setPlayhead: (seconds: number) => void;
  selectedCaptionId: string | null;
  setSelectedCaptionId: (id: string | null) => void;
}

type CaptionTool = "lines" | "auto" | "translate" | "style";

const EPSILON = 1e-6;
const DEFAULT_CAPTION_SECONDS = 2;
const TOOLS: ReadonlyArray<{ id: CaptionTool; label: string }> = [
  { id: "lines", label: "逐句" }, { id: "auto", label: "自動字幕" }, { id: "translate", label: "翻譯" }, { id: "style", label: "樣式" },
];

export function CaptionsTab({ controller, view, playhead, setPlayhead, selectedCaptionId, setSelectedCaptionId }: CaptionsProps) {
  const { fps, captions } = view;
  const session = controller.session!;
  const doc = session.history.present;
  const media = useMedia(session.key);
  const editable = view.editable.captions;
  // 上次自動字幕跑到一半被關掉：直接打開那一頁說明原因。
  const [tool, setTool] = useState<CaptionTool>(() => (!selectedCaptionId && loadPending() ? "auto" : "lines"));
  const [listening, setListening] = useState(false);
  const linked = useMemo(() => visualSegments(view).some((segment) => media.has(segment.assetId)), [view, media]);
  const active = activeCaptions(captions, playhead);
  const activeIds = useMemo(() => new Set(active.map((caption) => caption.id)), [active.map((caption) => caption.id).join()]);
  const selected = captions.find((caption) => caption.id === selectedCaptionId);
  const preview = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const shownTool = useRef(tool);

  // 選了一句（在這裡點的、剛加的、從時間軸點過來的）：捲到看得見整個編輯面板。
  // 換到別的工具：捲到看得見那一排分頁鈕，不然可能被停住的預覽蓋著，不知道現在在哪一頁。
  // 等到下一格才量：剛打開這一頁時，預覽要多高還沒算好。
  useEffect(() => {
    const switched = shownTool.current !== tool;
    shownTool.current = tool;
    const frame = requestAnimationFrame(() => {
      const row = tool === "lines" && selectedCaptionId ? list.current?.querySelector<HTMLElement>(`[data-caption="${CSS.escape(selectedCaptionId)}"]`) : null;
      const target = row ?? (switched ? tabs.current : null);
      if (target) revealBelow(target, preview.current, "smooth");
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedCaptionId, tool]);

  const add = () => {
    const start = alignTime(playhead, fps);
    const command = controller.edit({ type: "add_caption", caption: { text: "新字幕", start, duration: DEFAULT_CAPTION_SECONDS } });
    if (command?.type === "add_caption" && command.caption.id) setSelectedCaptionId(command.caption.id);
  };

  const select = useCallback((caption: CaptionView, open: boolean) => {
    setSelectedCaptionId(open ? caption.id : null);
    if (open) setPlayhead(caption.start);
  }, [setPlayhead, setSelectedCaptionId]);

  return (
    <Card className="group/tab space-y-3 px-0 pb-3">
      {/* 逐句對時間、調樣式時一直看得到畫面；另外兩頁是讀文字，讓它捲走。 */}
      <div ref={preview} className={tool === "lines" || tool === "style" ? STICKY_PREVIEW : ""}>
        {/* 自動字幕正在辨識時不放影片：辨識模型要好幾百 MB，影片播放器再佔一份，iPhone 就會把網頁關掉。 */}
        {linked && !listening ? (
          <PreviewPlayer sessionKey={session.key} view={view} doc={doc} playhead={playhead} setPlayhead={setPlayhead} selection={null} />
        ) : (
          <div className="px-4"><CaptionPreview view={view} doc={doc} time={active.length || !selected ? playhead : selected.start} /></div>
        )}
      </div>
      <div className="space-y-3 px-4">
        <div ref={tabs}><ToolTabs label="字幕的工具" tools={TOOLS} value={tool} onChange={setTool} /></div>
        {!editable ? <p className="text-sm text-amber-300">⛔ {view.editable.reasons.find((reason) => reason.includes("字幕")) ?? "字幕只能檢視"}</p> : null}
        <div className="space-y-3" hidden={tool !== "lines"}>
          <div className="flex items-center justify-between gap-2">
            <div className="font-mono text-sm text-slate-300 tabular-nums">播放頭 {formatTimecode(alignTime(playhead, fps), fps)}</div>
            <Button tone="primary" className="whitespace-nowrap" disabled={!editable} onClick={add}>＋ 在播放頭新增字幕</Button>
          </div>
          {captions.length ? (
            <ul ref={list} className="divide-y divide-slate-800 overflow-hidden rounded-xl bg-slate-800/40" data-testid="caption-list">
              {captions.map((caption) => {
                const open = caption.id === selectedCaptionId;
                return (
                  <li key={caption.id} data-caption={caption.id} className={open ? "bg-slate-800" : ""}>
                    <CaptionRow caption={caption} fps={fps} open={open} spoken={activeIds.has(caption.id)} onSelect={select} />
                    {open && editable ? (
                      <CaptionEditor controller={controller} view={view} caption={caption} playhead={playhead} setPlayhead={setPlayhead} onDeleted={() => setSelectedCaptionId(null)} />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="space-y-2 rounded-xl bg-slate-800/50 p-3 text-sm text-slate-300">
              <p>還沒有字幕。可以讓手機聽影片的聲音自動產生，或把播放頭移到要出現的位置，按「新增字幕」自己打。</p>
              <Button className="w-full" onClick={() => setTool("auto")}>自動產生字幕</Button>
            </div>
          )}
        </div>
        {/* 換頁時只是藏起來、不拆掉：辨識、翻譯到一半的才不會停掉。 */}
        <div hidden={tool !== "auto"}><AutoCaptions controller={controller} view={view} onBusy={setListening} onShowLines={() => setTool("lines")} /></div>
        <div hidden={tool !== "translate"}><TranslateCaptions controller={controller} view={view} /></div>
        <div hidden={tool !== "style"}><CaptionStylePanel controller={controller} view={view} playhead={playhead} setPlayhead={setPlayhead} /></div>
      </div>
    </Card>
  );
}

/** memo：播放時播放頭一秒動十幾次，字幕多的影片不要每次都重畫整份清單。 */
const CaptionRow = memo(function CaptionRow({ caption, fps, open, spoken, onSelect }: {
  caption: CaptionView;
  fps: number;
  open: boolean;
  /** 播放頭正在這一句。 */
  spoken: boolean;
  onSelect: (caption: CaptionView, open: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={`flex min-h-12 w-full gap-3 border-l-4 px-3 py-2 text-left ${spoken ? "border-amber-400" : "border-transparent"}`}
      onClick={() => onSelect(caption, !open)}
      aria-expanded={open}
      aria-current={spoken ? "time" : undefined}
    >
      <span className="shrink-0 font-mono text-xs leading-5 text-slate-400 tabular-nums">{formatTimecode(caption.start, fps)}<br />{formatTimecode(caption.end, fps)}</span>
      <span className="min-w-0 flex-1">
        <span className="block whitespace-pre-wrap break-words">{caption.text}</span>
        {caption.translation ? <span className="block text-sm text-sky-300">{caption.translation.text}</span> : null}
      </span>
    </button>
  );
});

function CaptionEditor({ controller, view, caption, playhead, setPlayhead, onDeleted }: {
  controller: SessionController;
  view: ProjectView;
  caption: CaptionView;
  playhead: number;
  setPlayhead: (seconds: number) => void;
  onDeleted: () => void;
}) {
  const { fps } = view;
  const aligned = alignTime(playhead, fps);
  const [text, setText] = useState(caption.text);
  const [translation, setTranslation] = useState(caption.translation?.text ?? "");
  const [language, setLanguage] = useState(caption.translation?.language ?? "en");
  useLayoutEffect(() => setText(caption.text), [caption.text]);
  useLayoutEffect(() => {
    setTranslation(caption.translation?.text ?? "");
    setLanguage(caption.translation?.language ?? "en");
  }, [caption.translation?.text, caption.translation?.language]);

  /** 文字與翻譯合成一筆修改：復原時一次還原，不會拆成兩步。 */
  const commitText = (lang = language) => {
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
    } else if (!before || before.text !== translation || before.language !== lang) {
      patch.translation = { text: translation, language: lang };
    }
    if (Object.keys(patch).length) controller.edit({ type: "update_caption", captionId: caption.id, patch });
  };

  const frames = (seconds: number) => Math.round(seconds * fps);
  const setStart = (start: number) => {
    // 只改開始會讓結束跟著動；這裡固定結束點，符合「把字幕開頭往前／後拉」的直覺。
    const end = caption.end;
    if (start >= end - EPSILON) return toast("開始時間要早於結束時間。", "error");
    // 開始移到播放頭後面，預覽就看不到這一句了：播放頭跟著走。
    if (controller.edit({ type: "update_caption", captionId: caption.id, patch: { start, duration: end - start } }) && playhead < start) setPlayhead(start);
  };
  const setEnd = (end: number) => {
    if (end <= caption.start + EPSILON) return toast("結束時間要晚於開始時間。", "error");
    controller.edit({ type: "update_caption", captionId: caption.id, patch: { duration: end - caption.start } });
  };

  const languages: Array<{ value: string; label: string }> = [...LANGUAGE_CHOICES];
  if (!languages.some((item) => item.value === language)) languages.push({ value: language, label: language });
  const field = "mt-1 w-full rounded-xl border border-slate-700 bg-slate-950 p-2 text-base";
  return (
    <div className="space-y-3 px-3 pb-3" data-testid="caption-editor">
      <label className="block">
        <span className="text-xs text-slate-400">字幕</span>
        <textarea value={text} onChange={(event) => setText(event.target.value)} onBlur={() => commitText()} rows={2} className={field} aria-label="字幕文字" />
      </label>
      <label className="block">
        <span className="block text-xs text-slate-400">第二行翻譯（可留空）</span>
        <textarea value={translation} onChange={(event) => setTranslation(event.target.value)} onBlur={() => commitText()} rows={2} className={field} aria-label="翻譯" />
      </label>
      {translation.trim() ? (
        <Choice label="翻譯的語言" value={language} options={languages} onChange={(value) => { setLanguage(value); commitText(value); }} />
      ) : null}
      <Button tone="primary" className="w-full" onClick={() => commitText()}>完成</Button>
      <KeyWordChips controller={controller} view={view} caption={caption} />
      <CaptionLookFields controller={controller} view={view} caption={caption} />
      <TimeRow label="開始" value={caption.start} fps={fps} onStep={(delta) => setStart((frames(caption.start) + delta) / fps)} onPlayhead={() => setStart(aligned)} />
      <TimeRow label="結束" value={caption.end} fps={fps} onStep={(delta) => setEnd((frames(caption.end) + delta) / fps)} onPlayhead={() => setEnd(aligned)} />
      <Button tone="danger" className="w-full" disabled={!caption.deletable} onClick={() => {
        if (controller.edit({ type: "delete_caption", captionId: caption.id })) onDeleted();
      }}>刪除這句</Button>
    </div>
  );
}

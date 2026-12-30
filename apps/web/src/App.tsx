import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useSessionController } from "./state/useSession";
import { selectionExists, type Selection } from "./state/selection";
import { needsExport } from "./state/session";
import { dismissToast, toast, useToast } from "./lib/toast";
import { ProjectTab } from "./components/ProjectTab";
import type { ClipTool } from "./components/ClipPanel";
import { TimelineTab, type ProjectTool } from "./components/TimelineTab";
import { CaptionsTab } from "./components/CaptionsTab";
import { ExportTab } from "./components/ExportTab";
import { Button, Icon } from "./components/ui";
import { useBundledSounds } from "./media/bundledSounds";
import { restoreMediaCopies, scheduleMediaCopiesCleanup } from "./media/mediaCopies";
import type { ToolPlace } from "./media/preflight";

type Tab = "project" | "timeline" | "captions" | "export";

const TABS: Array<{ id: Tab; label: string; icon: Parameters<typeof Icon>[0]["name"] }> = [
  { id: "project", label: "專案", icon: "folder" },
  { id: "timeline", label: "時間軸", icon: "timeline" },
  { id: "captions", label: "字幕", icon: "caption" },
  { id: "export", label: "匯出", icon: "share" },
];

export function App() {
  return (
    <ErrorBoundary>
      <Editor />
    </ErrorBoundary>
  );
}

function Editor() {
  const controller = useSessionController();
  const { session, view } = controller;
  const [tab, setTab] = useState<Tab>("project");
  const [playhead, setPlayhead] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [selectedCaptionId, setSelectedCaptionId] = useState<string | null>(null);
  /** 片段面板停在哪個工具：換選別的片段、切到別的分頁再回來都留著，一段一段設轉場時不用每次重選。 */
  const [clipTool, setClipTool] = useState<ClipTool>("cut");
  const [projectTool, setProjectTool] = useState<ProjectTool>("add");
  /** 從「匯出」的檢查帶到時間軸找工具：直接捲到那裡，不用自己往下找。 */
  const toTool = useRef<ToolPlace | null>(null);
  const sessionKey = session?.key;

  // 用 layout effect：畫面出現之前就清好。用一般的 effect 會晚一步，手機忙的時候剛點的片段會被洗掉（E2E 在很忙的機器上遇過）。
  useLayoutEffect(() => {
    setPlayhead(0);
    setSelection(null);
    setSelectedCaptionId(null);
    if (!sessionKey) setTab("project");
  }, [sessionKey]);

  // 打開專案就把存在手機裡的影片副本連結回來：重新整理或關掉 App 後不用重選。
  useEffect(() => {
    if (!sessionKey) return;
    void restoreMediaCopies(sessionKey).catch((error: unknown) => {
      toast(`讀不回存在手機裡的影片（${error instanceof Error ? error.message : String(error)}）：請重新選一次影片。`, "error");
    });
  }, [sessionKey]);

  useBundledSounds(sessionKey, view);

  // 收拾上次寫到一半（網頁被關掉）或已經沒有專案在用的影片副本。
  useEffect(() => scheduleMediaCopiesCleanup(), []);

  // 各分頁共用整頁的捲動位置：從「專案」清單下方點開專案時，時間軸會停在捲到一半，上方的預覽與「選擇手機裡的影片」
  // 被捲出畫面，使用者不知道要重選影片。換分頁就回到頂端。用 layout effect 才會比子元件的 effect
  // （例如字幕清單捲到選中的那一句）先跑，不會把它們的捲動蓋掉。
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [tab]);

  // 片段被刪掉、或刪除後總長變短時，播放頭與選取要跟著修正，不能指向不存在的東西。
  useEffect(() => {
    if (!view) return;
    if (playhead > view.duration) setPlayhead(view.duration);
    if (selection && !selectionExists(view, selection)) setSelection(null);
    if (selectedCaptionId && !view.captions.some((caption) => caption.id === selectedCaptionId)) setSelectedCaptionId(null);
  }, [view, playhead, selection, selectedCaptionId]);

  const canUndo = Boolean(session?.history.past.length);
  const canRedo = Boolean(session?.history.future.length);

  return (
    <div className="min-h-dvh pb-[calc(5rem+env(safe-area-inset-bottom))]">
      <header className="sticky top-0 z-20 border-b border-slate-800 bg-slate-950/90 px-3 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))] backdrop-blur">
        <div className="mx-auto flex max-w-xl items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold tracking-wide text-amber-400">掌鏡</div>
            <div className="truncate text-sm text-slate-300">{view ? view.name : "手機剪輯台"}</div>
          </div>
          {session ? (
            <>
              <Button tone="ghost" aria-label={canUndo ? `復原：${session.log.at(-1)?.label}` : "復原"} disabled={!canUndo} onClick={controller.undo}>
                <Icon name="undo" />
              </Button>
              <Button tone="ghost" aria-label={canRedo ? `重做：${session.redo[0]?.label}` : "重做"} disabled={!canRedo} onClick={controller.redo}>
                <Icon name="redo" />
              </Button>
            </>
          ) : null}
        </div>
      </header>

      <main className="mx-auto max-w-xl p-3">
        {tab === "project" || !session || !view ? (
          <ProjectTab controller={controller} onStart={() => setTab("timeline")} />
        ) : tab === "timeline" ? (
          <TimelineTab
            controller={controller}
            view={view}
            playhead={playhead}
            setPlayhead={setPlayhead}
            selection={selection}
            setSelection={setSelection}
            clipTool={clipTool}
            setClipTool={setClipTool}
            projectTool={projectTool}
            setProjectTool={setProjectTool}
            toTool={toTool}
            openCaption={(id) => {
              setSelectedCaptionId(id);
              setTab("captions");
            }}
          />
        ) : tab === "captions" ? (
          <CaptionsTab controller={controller} view={view} playhead={playhead} setPlayhead={setPlayhead} selectedCaptionId={selectedCaptionId} setSelectedCaptionId={setSelectedCaptionId} />
        ) : (
          <ExportTab
            controller={controller}
            onShow={(time) => {
              setSelection(null);
              setPlayhead(time);
              setTab("timeline");
              toast("看完按下面的「匯出」回來，檢查的結果還在。", "info");
            }}
            onTool={(tool) => {
              setSelection(null);
              setProjectTool(tool === "sound" ? "sound" : "whole");
              toTool.current = tool;
              setTab("timeline");
            }}
          />
        )}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-800 bg-slate-950/95 pb-[env(safe-area-inset-bottom)] backdrop-blur" aria-label="分頁">
        <div className="mx-auto grid max-w-xl grid-cols-4">
          {TABS.map((item) => {
            const disabled = item.id !== "project" && !session;
            const active = tab === item.id || (item.id === "project" && !session);
            // 手機建立的專案主要成果是影片，專案檔只是選用：不用紅點催使用者存。
            const badge = item.id === "export" && session !== null && session.origin === "file" && needsExport(session);
            return (
              <button
                key={item.id}
                type="button"
                disabled={disabled}
                aria-current={active ? "page" : undefined}
                aria-label={badge ? `${item.label}（有修改還沒存出）` : undefined}
                onClick={() => setTab(item.id)}
                className={`relative flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs disabled:opacity-30 ${active ? "text-amber-400" : "text-slate-400"}`}
              >
                <Icon name={item.icon} />
                {item.label}
                {badge ? <span aria-hidden="true" className="absolute right-[32%] top-2 h-2.5 w-2.5 rounded-full bg-amber-500" /> : null}
              </button>
            );
          })}
        </div>
      </nav>
      <ToastHost />
    </div>
  );
}

function ToastHost() {
  const message = useToast();
  const visible = message !== null;
  // 訊息條浮在畫面下方，可能蓋住正在用鍵盤或切換控制選到的按鈕：按 Esc 就收掉，不必把焦點移過去按 ×（WCAG 2.4.11）。
  useEffect(() => {
    if (!visible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissToast();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visible]);
  if (!message) return null;
  const tone = message.kind === "error" ? "bg-rose-950 text-rose-100 border-rose-800" : message.kind === "success" ? "bg-emerald-950 text-emerald-100 border-emerald-800" : "bg-slate-800 text-slate-100 border-slate-700";
  return (
    <div className="fixed inset-x-3 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-30 mx-auto max-w-xl" role={message.kind === "error" ? "alert" : "status"}>
      <div className={`flex items-center gap-3 rounded-xl border px-3 py-2 text-sm shadow-xl ${tone}`}>
        <span className="flex-1">{message.text}</span>
        {message.action ? (
          <button type="button" className="min-h-11 rounded-lg bg-white/10 px-3 font-medium" onClick={() => { message.action?.run(); dismissToast(); }}>{message.action.label}</button>
        ) : null}
        {/* 關閉鈕至少 44×44（Apple 建議的最小觸控範圍）：原本只有 20 寬，手指常按到旁邊的文字。 */}
        <button type="button" aria-label="關閉訊息" className="-my-1 -mr-2 flex min-h-11 min-w-11 items-center justify-center rounded-lg text-xl leading-none opacity-80" onClick={dismissToast}>×</button>
      </div>
    </div>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="mx-auto max-w-xl space-y-3 p-6">
        <h1 className="text-xl font-semibold">畫面出錯了</h1>
        <p className="text-sm text-slate-300">修改都已自動存在這台手機上，重新載入後可在「這台手機上改過的專案」接續。</p>
        <pre className="whitespace-pre-wrap rounded-xl bg-slate-900 p-3 text-xs text-rose-200">{this.state.error.message}</pre>
        <Button tone="primary" onClick={() => window.location.reload()}>重新載入</Button>
      </div>
    );
  }
}

import { Component, useEffect, useState, type ReactNode } from "react";
import { useSessionController } from "./state/useSession";
import { needsExport } from "./state/session";
import { dismissToast, useToast } from "./lib/toast";
import { ProjectTab } from "./components/ProjectTab";
import { TimelineTab } from "./components/TimelineTab";
import { CaptionsTab } from "./components/CaptionsTab";
import { ExportTab } from "./components/ExportTab";
import { Button, Icon } from "./components/ui";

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
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [selectedCaptionId, setSelectedCaptionId] = useState<string | null>(null);
  const sessionKey = session?.key;

  useEffect(() => {
    setPlayhead(0);
    setSelectedClipId(null);
    setSelectedCaptionId(null);
    if (!sessionKey) setTab("project");
  }, [sessionKey]);

  // 片段被刪掉、或刪除後總長變短時，播放頭與選取要跟著修正，不能指向不存在的東西。
  useEffect(() => {
    if (!view) return;
    if (playhead > view.duration) setPlayhead(view.duration);
    if (selectedClipId && !view.tracks.some((track) => track.clips.some((clip) => clip.id === selectedClipId))) setSelectedClipId(null);
    if (selectedCaptionId && !view.captions.some((caption) => caption.id === selectedCaptionId)) setSelectedCaptionId(null);
  }, [view, playhead, selectedClipId, selectedCaptionId]);

  const canUndo = Boolean(session?.history.past.length);
  const canRedo = Boolean(session?.history.future.length);

  return (
    <div className="min-h-dvh pb-[calc(5rem+env(safe-area-inset-bottom))]">
      <header className="sticky top-0 z-20 border-b border-slate-800 bg-slate-950/90 px-3 pb-2 pt-[calc(0.5rem+env(safe-area-inset-top))] backdrop-blur">
        <div className="mx-auto flex max-w-xl items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold tracking-wide text-amber-400">接力剪</div>
            <div className="truncate text-sm text-slate-300">{view ? view.name : "Editkin 專案的手機剪輯台"}</div>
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
            selectedClipId={selectedClipId}
            setSelectedClipId={setSelectedClipId}
            openCaption={(id) => {
              setSelectedCaptionId(id);
              setTab("captions");
            }}
          />
        ) : tab === "captions" ? (
          <CaptionsTab controller={controller} view={view} playhead={playhead} setPlayhead={setPlayhead} selectedCaptionId={selectedCaptionId} setSelectedCaptionId={setSelectedCaptionId} />
        ) : (
          <ExportTab controller={controller} />
        )}
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-800 bg-slate-950/95 pb-[env(safe-area-inset-bottom)] backdrop-blur" aria-label="分頁">
        <div className="mx-auto grid max-w-xl grid-cols-4">
          {TABS.map((item) => {
            const disabled = item.id !== "project" && !session;
            const active = tab === item.id || (item.id === "project" && !session);
            const badge = item.id === "export" && session !== null && needsExport(session);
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
  if (!message) return null;
  const tone = message.kind === "error" ? "bg-rose-950 text-rose-100 border-rose-800" : message.kind === "success" ? "bg-emerald-950 text-emerald-100 border-emerald-800" : "bg-slate-800 text-slate-100 border-slate-700";
  return (
    <div className="fixed inset-x-3 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-30 mx-auto max-w-xl" role={message.kind === "error" ? "alert" : "status"}>
      <div className={`flex items-center gap-3 rounded-xl border px-3 py-2 text-sm shadow-xl ${tone}`}>
        <span className="flex-1">{message.text}</span>
        {message.action ? (
          <button type="button" className="min-h-9 rounded-lg bg-white/10 px-2 font-medium" onClick={() => { message.action?.run(); dismissToast(); }}>{message.action.label}</button>
        ) : null}
        <button type="button" aria-label="關閉訊息" className="min-h-9 px-1 text-lg leading-none opacity-70" onClick={dismissToast}>×</button>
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

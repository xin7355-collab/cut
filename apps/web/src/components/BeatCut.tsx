import { useEffect, useMemo, useRef, useState } from "react";
import type { ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { BEAT_SKIP_TEXT, planBeatCuts, songsIn, timelineBeats, usedRange, type BeatMode, type BeatOptions, type TimelineBeat } from "../media/beatCuts";
import { BeatError, knownBeats, measureBeats } from "../media/beatMeter";
import { CLEAR_BEAT } from "../media/beats";
import { useMedia } from "../media/library";
import { mainVideoTrack } from "../media/plan";
import type { TimeRange } from "../media/silence";
import { formatLength } from "../lib/format";
import { startStep } from "../lib/stepGuard";
import { toast } from "../lib/toast";
import { holdScreen } from "../lib/wakeLock";
import { Button, Choice, Help, Section } from "./ui";

type Status =
  | { kind: "idle" }
  | { kind: "running"; percent: number }
  /** 拍子標在時間軸上。片段、設定改了會立刻重算，不用再聽一次。 */
  | { kind: "ready" }
  | { kind: "error"; message: string };

const EVERY: ReadonlyArray<{ value: Exclude<BeatMode, "nudge">; note: string }> = [
  { value: 1, note: "很快" }, { value: 2, note: "快" }, { value: 4, note: "照片常用" }, { value: 8, note: "慢" },
];

/** 卡點：找出音樂的拍子，把片段剪短一點，讓換畫面剛好落在拍子上。 */
export function BeatCut({ controller, view, active, onPreview, onBeats }: {
  controller: SessionController;
  view: ProjectView;
  /** 這個工具正在畫面上：不在的時候不要在時間軸上留紅色的預覽。 */
  active: boolean;
  onPreview: (ranges: TimeRange[] | null) => void;
  onBeats: (beats: TimelineBeat[] | null) => void;
}) {
  const media = useMedia(controller.session!.key);
  const songs = useMemo(() => songsIn(view), [view]);
  const [picked, setPicked] = useState<string | null>(null);
  const [options, setOptions] = useState<BeatOptions>({ mode: "nudge", keep: "middle" });
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const abort = useRef<AbortController | null>(null);
  const song = songs.find((item) => item.clipId === picked) ?? songs[0];
  const linked = song && media.get(song.assetId);
  const analysis = status.kind === "ready" && song ? knownBeats(linked?.file, usedRange(song)) : undefined;
  const beats = useMemo(() => (song && analysis ? timelineBeats(song, analysis) : null), [song, analysis]);
  const plan = useMemo(() => (song && analysis ? planBeatCuts(view, song, analysis, options) : null), [view, song, analysis, options]);

  useEffect(() => onPreview(active && plan?.count ? plan.removedRanges : null), [active, plan, onPreview]);
  useEffect(() => onBeats(beats), [beats, onBeats]);
  // 離開時間軸分頁就停，標記也一起收掉。
  useEffect(() => () => {
    abort.current?.abort();
    onPreview(null);
    onBeats(null);
  }, [onPreview, onBeats]);

  const listen = async () => {
    if (!song) return;
    if (!linked) {
      setStatus({ kind: "error", message: `「${song.name}」還沒連結：到「專案」重新選擇這個音樂檔。` });
      return;
    }
    abort.current?.abort();
    const task = new AbortController();
    abort.current = task;
    setStatus({ kind: "running", percent: 0 });
    const release = holdScreen();
    let shown = 0;
    const step = startStep("silence", 0, { detail: () => `找拍子，做到 ${shown}%` });
    try {
      await measureBeats(linked, usedRange(song), {
        signal: task.signal,
        onProgress: (fraction) => {
          const percent = Math.floor(fraction * 100);
          if (percent !== shown) setStatus({ kind: "running", percent: (shown = percent) });
        },
      });
      setStatus({ kind: "ready" });
    } catch (error) {
      if (task.signal.aborted) setStatus({ kind: "idle" });
      else setStatus({ kind: "error", message: error instanceof BeatError ? error.message : `找拍子時出錯（${error instanceof Error ? error.message : String(error)}）。可以再試一次；一直失敗的話，換一首音樂。` });
    } finally {
      release();
      step.end();
      if (abort.current === task) abort.current = null;
    }
  };

  const apply = () => {
    if (!plan?.command || !controller.edit(plan.command)) return;
    toast(`已剪短 ${plan.count} 段，${plan.aligned} 個換畫面的地方對準拍子。不滿意可以按上方的「復原」。`, "success");
  };

  const running = status.kind === "running";
  const clips = mainVideoTrack(view)?.clips.length ?? 0;
  const beatSeconds = analysis ? 60 / analysis.bpm : null;
  const modes: Array<{ value: BeatMode; label: string }> = [
    { value: "nudge", label: "對準最近的拍子（剪最少）" },
    ...EVERY.map(({ value, note }) => ({ value, label: `每 ${value} 拍換一段（${beatSeconds ? `${(beatSeconds * value).toFixed(1)} 秒・` : ""}${note}）` })),
  ];

  return (
    <Section title="卡點：換畫面對準音樂拍子" testId="beat-cut" busy={running}>
      <p>找出音樂的拍子，把片段剪短一點，讓換畫面剛好落在拍子上。適合照片、風景這種沒有人講話的影片。</p>
      {!song ? (
        <p className="text-amber-200">還沒有音樂：先用上面的「背景音樂」加一首。</p>
      ) : clips < 2 ? (
        <p className="text-amber-200">至少要有兩段畫面才有得對：多加幾段影片、照片，或把長的影片分割成幾段。</p>
      ) : (
        <>
          <div className="grid gap-2">
            {songs.length > 1 ? <Choice label="對哪一首音樂" value={song.clipId} disabled={running} options={songs.map((item) => ({ value: item.clipId, label: item.name }))} onChange={setPicked} /> : null}
            <Choice label="多久換一次畫面" value={options.mode} disabled={running} options={modes} onChange={(mode) => setOptions({ ...options, mode })} />
            <Choice label="剪短時，每段留下" value={options.keep} disabled={running} options={[{ value: "middle", label: "中間（頭尾多半在晃）" }, { value: "start", label: "開頭" }]} onChange={(keep) => setOptions({ ...options, keep })} />
          </div>
          {status.kind === "running" ? (
            <div className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid="beat-progress">
              <p>聽音樂 {status.percent}%</p>
              <div className="h-2 overflow-hidden rounded-full bg-slate-700" role="progressbar" aria-label="聽音樂進度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={status.percent}>
                <div className="h-full bg-amber-400 transition-[width]" style={{ width: `${status.percent}%` }} />
              </div>
              <Button tone="ghost" className="w-full" onClick={() => abort.current?.abort()}>取消</Button>
            </div>
          ) : analysis === null || (plan && !beats?.length) ? (
            <p className="rounded-xl bg-slate-900/70 p-3 text-amber-200" data-testid="beat-result">這首音樂找不到拍子（太短，或沒有節奏）。換一首有鼓聲的試試。</p>
          ) : plan && analysis ? (
            <div className="space-y-2 rounded-xl bg-slate-900/70 p-3" data-testid="beat-result">
              <p className="text-slate-100">
                這首音樂每分鐘約 {Math.round(analysis.bpm)} 拍（時間軸最上面的黃線）。
                {plan.joints ? `${plan.joints} 個換畫面的地方，${plan.count ? "剪完" : ""}有 ${plan.aligned} 個對準拍子。` : "音樂播放的這段時間沒有換畫面。"}
              </p>
              {analysis.strength < CLEAR_BEAT ? <p className="text-amber-200">⚠️ 這首歌的拍子不明顯（沒有鼓聲、忽快忽慢），對出來可能不準。</p> : null}
              {plan.count ? <p className="text-slate-100">會剪短 {plan.count} 段、共 {formatLength(plan.removed)}（時間軸上紅色的地方），影片約 {formatLength(view.duration)} → {formatLength(Math.max(0, view.duration - plan.removed))}。</p> : null}
              {plan.captions ? <p className="text-amber-200">⚠️ 紅色的地方有 {plan.captions} 句字幕：有人在講話的話，話會被剪斷。</p> : null}
              {plan.skipped.length ? (
                <ul className="list-disc space-y-1 pl-5 text-amber-200" data-testid="beat-skipped">
                  {plan.skipped.map((item) => <li key={item.reason}>{item.count} 段沒剪：{BEAT_SKIP_TEXT[item.reason]}</li>)}
                </ul>
              ) : null}
              {plan.command ? <Button tone="primary" className="w-full" disabled={!view.editable.timeline} onClick={apply}>剪短這 {plan.count} 段（可復原）</Button> : null}
              <Button tone="ghost" className="w-full" onClick={() => setStatus({ kind: "idle" })}>{plan.count ? "不剪了" : "收起拍子"}</Button>
            </div>
          ) : (
            <>
              <Button tone="primary" className="w-full" disabled={!view.editable.timeline} onClick={() => void listen()}>找出拍子</Button>
              {status.kind === "error" ? <p className="rounded-xl bg-rose-950/60 p-3 text-rose-100" role="alert" data-testid="beat-error">{status.message}</p> : null}
            </>
          )}
        </>
      )}
      <Help summary="怎麼對拍子？會剪掉什麼？">
        <p>音樂不動，只把畫面剪短：「對準最近的拍子」每段最多少一拍；「每幾拍換一段」會把長的片段剪到一樣長，節奏最明顯。</p>
        <p>片段不會變長。錄了旁白的地方不剪；音效、字卡會跟著它對到的畫面移動。</p>
        <p>聲音只在這支手機上處理、不會上傳。需要 iOS 26 以上的 Safari。</p>
      </Help>
    </Section>
  );
}

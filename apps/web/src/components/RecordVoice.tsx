import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { formatClock, type ProjectView } from "@cut/project-adapter";
import type { SessionController } from "../state/useSession";
import { mainEnd } from "../media/plan";
import { NARRATION_DUCKS, narrationName, planNarration, recordingOrigin, type SyncSample } from "../media/narration";
import { rememberMedia } from "../media/pickedFiles";
import { lineAt, Prompter as Follower, scriptLines } from "../media/prompter";
import { openMicrophone, RecordError, type Microphone } from "../media/recorder";
import { linesRead, lineToStart, rememberRead, type ReadLine } from "../media/script";
import { SoundPower, SyllableCounter } from "../media/syllables";
import { shareFiles } from "../lib/share";
import { toast } from "../lib/toast";
import { holdReload } from "../lib/updateGate";
import { holdScreen } from "../lib/wakeLock";
import type { PreviewControls } from "./PreviewPlayer";
import type { Prompt } from "./Prompter";
import { ScriptField, useScript } from "./ScriptField";
import { Button, CheckField, Choice, Help, Section } from "./ui";

/** 倒數幾秒。最後一秒就開始錄了（多錄的不會用到）：使用者搶拍時第一個字才不會被吃掉。 */
const COUNTDOWN = 3;
const TICK_MS = 80;
/** 整段最大聲都不到這樣（−46 dB）：多半是麥克風被擋住，或權限有問題。 */
const QUIET_PEAK = 0.005;

type Phase =
  | { kind: "idle" }
  | { kind: "opening" }
  | { kind: "countdown"; left: number }
  | { kind: "recording"; seconds: number; level: number | null }
  | { kind: "saving" };

interface RecordOptions {
  duck: number;
  listening: boolean;
  /** 要唸的稿子；沒有是空的。 */
  script: string;
}

export interface Narration {
  phase: Phase;
  /** 提詞機；沒有稿子、沒在錄是 null。 */
  prompt: Prompt | null;
  start(options: RecordOptions): void;
  stop(): void;
  /** 從稿子的第幾句接著唸。 */
  jump(line: number): void;
}

/** 每個專案唸過哪些句子：分幾次錄，下一次從沒唸過的那一句開始。只留到網頁關掉。 */
const readings = new Map<string, readonly ReadLine[]>();

/**
 * 錄旁白的流程：打開麥克風 → 倒數 → 預覽從播放頭開始播、同時錄 → 停止（按停止、播完、被打斷）→ 放上時間軸。
 * 放在時間軸分頁這一層，不放在工具裡：錄的時候切到別組工具、點了片段都照樣繼續錄，停止鈕一直在預覽下面。
 */
export function useNarration(controller: SessionController, view: ProjectView, playhead: number, setPlayhead: (seconds: number) => void, preview: RefObject<PreviewControls | null>): Narration {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const follower = useRef<Follower | null>(null);
  const latest = useRef({ controller, view, playhead, setPlayhead });
  latest.current = { controller, view, playhead, setPlayhead };
  /** 正在進行的這一次：呼叫就停。沒有在錄是 null。 */
  const finish = useRef<(() => void) | null>(null);
  // 離開時間軸：停止並存起來，不丟掉已經錄好的。
  useEffect(() => () => finish.current?.(), []);

  /** 存好、放上時間軸；沒放上去是 false。left：影片播完時稿子還有幾句沒唸。 */
  const save = useCallback(async (mic: Microphone, sessionKey: string, options: { start: number; duck: number; samples: SyncSample[]; interrupted: string | null; left: number }): Promise<boolean> => {
    setPhase({ kind: "saving" });
    const peak = mic.peak();
    const { blob, elapsed } = await mic.stop();
    const name = narrationName(new Date());
    const { rawRecording, recordingFile } = await import("../media/recordingFile");
    /** 放不上時間軸時，錄好的還是讓使用者存得下來。 */
    const keep = (reason: string) => toast(reason, "error", { label: "存錄音檔", run: () => void shareFiles([rawRecording(blob, name)]) });
    if (!blob.size) {
      toast("什麼都沒錄到：麥克風沒有送出聲音。重新整理後再錄一次。", "error");
      return false;
    }
    try {
      const media = await recordingFile(blob, name);
      const { controller: current, view: project } = latest.current;
      if (current.session?.key !== sessionKey) {
        keep("專案已經關掉了，旁白沒有放上去。");
        return false;
      }
      const origin = recordingOrigin(options.samples, elapsed - media.info.duration) ?? options.start;
      const plan = planNarration(project, { name: media.file.name, seconds: media.info.duration }, { start: options.start, origin, duck: options.duck });
      if (!plan.ok) {
        toast(plan.error, "error");
        return false;
      }
      if (!current.edit(plan.command)) {
        keep("旁白放不上時間軸（專案裡有手機不能改的地方）：先把錄音檔存起來。");
        return false;
      }
      rememberMedia(sessionKey, [[plan.assetId, media]]);
      latest.current.setPlayhead(plan.start);
      const quiet = peak !== null && peak < QUIET_PEAK;
      const parts = [
        `${options.interrupted ? `${options.interrupted}，先錄到這裡。` : ""}旁白錄好了（${formatClock(plan.start)}～${formatClock(plan.end)}），按播放聽聽看。`,
        plan.replaced ? "和舊的旁白重疊的地方，換成新的了。" : "",
        quiet ? "這一段幾乎沒有聲音：檢查麥克風有沒有被擋住，再錄一次。" : "",
        options.left ? `影片播完時，稿子大概還有 ${options.left} 句沒唸。` : "",
      ];
      toast(parts.join(""), quiet || options.interrupted ? "error" : "success");
      return true;
    } catch (error) {
      keep(`錄音整理失敗（${error instanceof Error ? error.message : String(error)}）。`);
      return false;
    }
  }, []);

  const start = async ({ duck, listening, script }: RecordOptions) => {
    if (finish.current) return;
    const sessionKey = controller.session!.key;
    const from = playhead >= mainEnd(view) - 0.1 ? 0 : playhead;
    const lines = scriptLines(script);
    const before = readings.get(sessionKey) ?? [];
    const reader = lines.length ? new Follower(lines, lineToStart(lines, before, from)) : null;
    follower.current = reader;
    const show = () => reader && setPrompt({ lines, ...lineAt(lines, reader.at) });
    show();
    const releases = [holdScreen(), holdReload()];
    let stopped = false;
    finish.current = () => {
      stopped = true;
    };
    // 下面這兩個都要在點擊當下：之後才能自己開始播、麥克風的音量條才會動。
    preview.current?.unlock();
    const opening = openMicrophone({ listening });
    setPhase({ kind: "opening" });
    window.scrollTo({ top: 0, behavior: "smooth" });
    /** 切到別的 App：麥克風會被關掉，先收好已經錄的。 */
    const onHide = () => {
      if (document.visibilityState === "hidden") stopped = true;
    };
    let mic: Microphone | null = null;
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    try {
      mic = await opening;
      document.addEventListener("visibilitychange", onHide);
      const power = new SoundPower(mic.rate);
      const syllables = new SyllableCounter();
      const count = (sound: Float32Array) => power.push(sound).map((one) => syllables.hear(one));
      for (let left = COUNTDOWN; left > 0 && !stopped; left -= 1) {
        setPhase({ kind: "countdown", left });
        if (left === 1) await mic.start();
        for (const until = performance.now() + 1000; performance.now() < until && !stopped;) {
          const heard = mic.heard();
          // 倒數時先聽房間有多吵，開口的第一個字才聽得出來。麥克風剛打開的第一秒還不穩，不算。
          if (heard && left < COUNTDOWN) count(heard.sound);
          await pause(TICK_MS);
        }
      }
      if (stopped) {
        mic.cancel();
        return;
      }
      if (!preview.current?.play(from, !listening)) {
        mic.cancel();
        toast("預覽播不出來，所以沒有開始錄：先按「播放」看看影片能不能播。", "error");
        return;
      }
      const samples: SyncSample[] = [];
      const read: ReadLine[] = [];
      let shown = from;
      /** 稿子唸到第幾句了（from 到 to 之間的唸完了）。點了別句才跳過去的不算唸過。 */
      const passed = (first: number, next: number) => read.push(...lines.slice(first, next).map(({ text }) => ({ text, until: shown })));
      let last = performance.now();
      while (!stopped && preview.current?.playing() && !mic.interrupted()) {
        const position = preview.current.position();
        if (position) {
          samples.push({ at: (position.at - mic.startedAt) / 1000, shown: position.shown });
          shown = position.shown;
        }
        const heard = mic.heard();
        const now = performance.now();
        if (reader) {
          const { line } = lineAt(lines, reader.at);
          if (heard) for (const frame of count(heard.sound)) reader.hear(frame);
          else reader.roll((now - last) / 1000);
          passed(line, lineAt(lines, reader.at).line);
          show();
        }
        last = now;
        setPhase({ kind: "recording", seconds: shown - from, level: heard?.level ?? null });
        await pause(TICK_MS);
      }
      const interrupted = mic.interrupted();
      const reached = reader && lineAt(lines, reader.at);
      if (reached) passed(reached.line, linesRead(reached));
      const left = reached && !stopped && !interrupted ? lines.length - linesRead(reached) : 0;
      preview.current?.stop();
      setPrompt(null);
      if (await save(mic, sessionKey, { start: from, duck, samples, interrupted, left }) && reader) {
        readings.set(sessionKey, rememberRead(before, read, from, shown));
      }
    } catch (error) {
      mic?.cancel();
      preview.current?.stop();
      toast(error instanceof RecordError ? error.message : `錄音時出錯（${error instanceof Error ? error.message : String(error)}）：重新整理後再試一次。`, "error");
    } finally {
      document.removeEventListener("visibilitychange", onHide);
      for (const release of releases) release();
      finish.current = null;
      follower.current = null;
      setPrompt(null);
      setPhase({ kind: "idle" });
    }
  };

  const jump = (line: number) => {
    follower.current?.jump(line);
    setPrompt((current) => current && { ...current, line, share: 0 });
  };

  return { phase, prompt, start: (options) => void start(options), stop: () => finish.current?.(), jump };
}

/** 倒數：蓋在預覽畫面中間。 */
export function RecordingCountdown({ phase }: { phase: Phase }) {
  if (phase.kind !== "countdown") return null;
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/40" data-testid="record-countdown">
      <span className="text-8xl font-bold text-white tabular-nums [text-shadow:0_2px_12px_rgba(0,0,0,0.8)]" aria-live="assertive">{phase.left}</span>
    </div>
  );
}

/** 音量條：用分貝畫，小聲講話也看得出有在動。−50 dB 以下是空的。 */
function levelWidth(level: number | null): number {
  return level && level > 0 ? Math.min(100, Math.max(0, 100 + 40 * Math.log10(level))) : 0;
}

/** 錄音中：換掉預覽下面的播放鈕。沒在錄是 undefined（照常顯示播放鈕）。 */
export function recordingBar({ phase, stop }: Narration) {
  if (phase.kind === "idle") return undefined;
  if (phase.kind === "opening") return <p className="min-h-11 content-center text-sm text-slate-300" role="status">打開麥克風…（第一次會問你要不要允許）</p>;
  if (phase.kind === "saving") return <p className="min-h-11 content-center text-sm text-slate-300" role="status">整理錄音…</p>;
  if (phase.kind === "countdown") return <Button onClick={stop} className="min-w-28">不錄了</Button>;
  return (
    <div className="flex w-full items-center gap-3" data-testid="recording">
      <span className="whitespace-nowrap font-mono text-sm text-rose-300 tabular-nums">● {formatClock(Math.max(0, phase.seconds))}</span>
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-700" role="meter" aria-label="麥克風音量" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(levelWidth(phase.level))}>
        <div className="h-full bg-emerald-400" style={{ width: `${levelWidth(phase.level)}%` }} />
      </div>
      <Button tone="danger" onClick={stop} className="whitespace-nowrap">■ 停止錄音</Button>
    </div>
  );
}

/** 錄旁白的設定與開始鈕。 */
export function RecordVoice({ controller, narration, view, playhead }: { controller: SessionController; narration: Narration; view: ProjectView; playhead: number }) {
  const script = useScript(controller, view);
  const [duck, setDuck] = useState<number>(NARRATION_DUCKS[0].value);
  const [listening, setListening] = useState(false);
  const busy = narration.phase.kind !== "idle";
  const locked = !view.editable.timeline;
  const atEnd = playhead >= mainEnd(view) - 0.1;
  const record = () => {
    // iPhone 按按鈕不會離開輸入框：鍵盤還開著的話，會把提詞機蓋住。
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    script.commit();
    narration.start({ duck, listening, script: script.text });
  };
  return (
    <Section title="錄旁白、提詞機" testId="record-voice" busy={busy}>
      <p>一邊看畫面一邊講話，錄好自動對到畫面上。講錯了，把播放頭移到那一句前面再錄一次，重疊的地方會換成新的。</p>
      <ScriptField script={script} view={view} project={controller.session!.key} disabled={busy || locked} />
      <Choice label="講話時，影片原本的聲音" value={duck} disabled={busy} onChange={setDuck} options={NARRATION_DUCKS} />
      <CheckField label="我戴著耳機，錄的時候要聽到影片的聲音" checked={listening} disabled={busy} onChange={setListening} />
      <Button tone="primary" className="w-full" disabled={busy || locked} onClick={record}>
        ● 從{atEnd ? "影片開頭" : `播放頭 ${formatClock(playhead)} `}開始錄
      </Button>
      <Help summary="錄出來的聲音不好？">
        <p>手機離嘴巴一個手掌左右，找安靜、有窗簾或床的房間錄，比較不會有回音。</p>
        <p>用手機的喇叭聽影片會被一起錄進去，所以沒勾「戴著耳機」時，錄的時候影片是靜音的。藍牙耳機的麥克風音質比較差，用有線耳機或手機本身的比較好。</p>
        <p>錄音只存在這支手機，不會上傳。想另外留一份：點時間軸上的旁白，按「存錄音檔」。</p>
      </Help>
    </Section>
  );
}

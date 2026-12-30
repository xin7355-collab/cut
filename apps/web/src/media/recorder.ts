import { holdMicrophoneSession, wakeAudio } from "./audioOut";

/** 用麥克風錄音（錄旁白）。瀏覽器專用；錄好的檔案整理成一般的聲音檔在 recordingFile.ts。 */

/** 給使用者看的錯誤：訊息裡有可以怎麼做。 */
export class RecordError extends Error {
  override name = "RecordError";
}

export interface RecordedVoice {
  blob: Blob;
  /** 從開始錄到停止，實際過了幾秒（檔案可能短一點：recordingOrigin 用它對時間）。 */
  elapsed: number;
}

export interface Heard {
  /** 上次問過之後的聲音（一秒 rate 個取樣）。太久才問（超過半秒）只有最後那一段。 */
  sound: Float32Array;
  /** 這一段最大聲多少（0～1），畫音量條用。 */
  level: number;
}

export interface Microphone {
  /** 開始錄；真的開始了才回來。 */
  start(): Promise<void>;
  /** 開始錄的那一刻（performance.now()）。 */
  readonly startedAt: number;
  /** 麥克風現在聽到什麼；量不到是 null。 */
  heard(): Heard | null;
  /** heard() 的聲音一秒幾個取樣。 */
  readonly rate: number;
  /** 錄到目前為止最大聲是多少（0～1）；量不到是 null。 */
  peak(): number | null;
  /** 錄音自己停了（來電、切到別的 App、麥克風被拔掉）的原因；還好好的是 null。 */
  interrupted(): string | null;
  /** 停止並關掉麥克風。 */
  stop(): Promise<RecordedVoice>;
  /** 不要了：關掉麥克風、丟掉錄到的。 */
  cancel(): void;
}

/** iPhone 錄 AAC（MP4），Chrome 錄 Opus（WebM）；都不支援就用瀏覽器自己的預設。 */
const TYPES = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"];
const BITS_PER_SECOND = 128_000;
/** 每秒交出一塊：萬一錄到一半被系統打斷，前面的還在。 */
const SLICE_MS = 1_000;
/** 等瀏覽器回報「開始錄了」「停好了」最多多久：沒回報也不能讓畫面一直卡在這裡。 */
const EVENT_WAIT_MS = 3_000;

function describe(error: unknown): RecordError {
  if (error instanceof RecordError) return error;
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return new RecordError("沒有麥克風的權限：打開 iPhone 的「設定」，搜尋「Safari」，把「麥克風」改成「詢問」或「允許」，回來再按一次。");
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return new RecordError("找不到麥克風：把藍牙耳機拿掉（或重新連線）再試一次。");
  if (name === "NotReadableError" || name === "AbortError") return new RecordError("麥克風打不開，可能正在通話，或別的 App 在用：關掉它們再試一次。");
  return new RecordError(`錄音打不開（${error instanceof Error ? error.message : String(error)}）：重新整理後再試一次。`);
}

/** 等一個事件，最多等一段時間。 */
function eventOf(target: EventTarget, name: string): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      target.removeEventListener(name, done);
      resolve();
    };
    const timer = setTimeout(done, EVENT_WAIT_MS);
    target.addEventListener(name, done);
  });
}

/**
 * 打開麥克風（第一次會跳出詢問）。一定要在點擊當下呼叫：聲音要在那時候準備好，音量條才會動。
 * listening：錄的時候同時聽得到影片（戴耳機）。這時開回音消除，免得忘了戴耳機時喇叭的聲音又被錄進去；
 * 沒在聽就不開：iPhone 的回音消除會把人聲也弄得悶悶的。
 */
export async function openMicrophone({ listening }: { listening: boolean }): Promise<Microphone> {
  // 錄音的聲音類別要在打開麥克風之前設好，不然瀏覽器會直接把麥克風關掉（audioOut.ts）。
  const releaseSession = holdMicrophoneSession();
  const context = wakeAudio();
  let stream: MediaStream | null = null;
  const close = () => {
    for (const track of stream?.getTracks() ?? []) track.stop();
    void context?.close().catch(() => undefined);
    // 麥克風關掉之後才能換回播放的類別。
    releaseSession();
  };
  try {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") throw new RecordError("這個瀏覽器不能錄音：請用 iPhone 的 Safari（iOS 14.5 以上）。");
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: listening, noiseSuppression: true, autoGainControl: true } });
    return capture(stream, context, close);
  } catch (error) {
    close();
    throw describe(error);
  }
}

function capture(stream: MediaStream, context: AudioContext | null, close: () => void): Microphone {
  const track = stream.getAudioTracks()[0];
  if (!track) throw new RecordError("麥克風沒有回應：重新整理後再試一次。");
  const mimeType = TYPES.find((type) => MediaRecorder.isTypeSupported(type));
  const recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: BITS_PER_SECOND });
  const chunks: Blob[] = [];
  recorder.addEventListener("dataavailable", (event) => {
    if (event.data.size) chunks.push(event.data);
  });

  let reason: string | null = null;
  const stopped = (why: string) => () => {
    reason ??= why;
  };
  // 來電、Siri、切到別的 App 時，iPhone 會把麥克風靜音；繼續錄只會錄到一段空白。
  track.addEventListener("mute", stopped("麥克風被打斷了（來電，或別的 App 要用）"));
  track.addEventListener("ended", stopped("麥克風被系統關掉了"));
  recorder.addEventListener("error", stopped("錄音出錯了"));

  const analyser = context?.createAnalyser() ?? null;
  // 規格最多留 32768 個取樣（48 kHz 是 0.68 秒）：網頁忙一下、晚一點才來問，也不會漏聽。
  const wave = new Float32Array(32768);
  let until = context?.currentTime ?? 0;
  let level = 0;
  let highest = 0;
  if (context && analyser) {
    analyser.fftSize = wave.length;
    context.createMediaStreamSource(stream).connect(analyser);
  }
  const heard = () => {
    // 沒在跑的時候讀到的全是 0：那是「量不到」，不是「沒聲音」。
    if (!context || !analyser || context.state !== "running") return null;
    const now = context.currentTime;
    const count = Math.min(wave.length, Math.round((now - until) * context.sampleRate));
    until = now;
    analyser.getFloatTimeDomainData(wave);
    const sound = wave.slice(wave.length - count);
    // 聲音是一批一批送來的，藍牙耳機一批比較久：還沒有新的，音量條先停在上一次。
    if (count) level = sound.reduce((max, sample) => Math.max(max, Math.abs(sample)), 0);
    highest = Math.max(highest, level);
    return { sound, level: Math.min(1, level) };
  };

  let startedAt = 0;
  let stoppedAt = 0;
  recorder.addEventListener("stop", () => {
    stoppedAt ||= performance.now();
  });
  return {
    async start() {
      const started = eventOf(recorder, "start");
      recorder.start(SLICE_MS);
      startedAt = performance.now();
      await started;
      startedAt = performance.now();
      highest = 0;
    },
    get startedAt() {
      return startedAt;
    },
    heard,
    rate: context?.sampleRate ?? 0,
    peak: () => (highest > 0 ? highest : null),
    interrupted: () => reason,
    async stop() {
      if (recorder.state !== "inactive") {
        const finished = eventOf(recorder, "stop");
        stoppedAt = performance.now();
        recorder.stop();
        await finished;
      }
      close();
      return { blob: new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/mp4" }), elapsed: (stoppedAt - startedAt) / 1000 };
    },
    cancel() {
      if (recorder.state !== "inactive") recorder.stop();
      chunks.length = 0;
      close();
    },
  };
}

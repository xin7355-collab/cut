import { speedAt } from "@cut/project-adapter";
import { mediaUrl, type LinkedMedia } from "./library";
import { sourceTimeAt, type AudioSegment, type Segment } from "./plan";

/** 和播放頭差多少秒以上才重新對時間：太小會一直跳針（換段時影片要跳轉一下），太大會聽得出對不上。 */
const DRIFT_SECONDS = 0.25;
const EPSILON = 1e-6;

/** 速度差多少以上才改：曲線變速每一刻都不一樣，每格都改播放速度，Safari 會一頓一頓的。 */
const RATE_STEP = 0.04;
/** 瀏覽器支援的播放速度範圍（Chrome 超出會丟錯誤）。 */
const RATE_RANGE = { min: 0.0625, max: 16 };

/** 照片段的變速設定播放速度、音高、靜音（影片和背景音樂共用）；原速就恢復正常。silent：一直靜音（子母畫面）。 */
export function setPlaybackSpeed(element: HTMLMediaElement, segment: Segment, time: number, silent = false): void {
  const { timing } = segment;
  const rate = Math.min(RATE_RANGE.max, Math.max(RATE_RANGE.min, speedAt(timing ?? null, segment.end - segment.start, time - segment.start)));
  // 換網址時瀏覽器會把速度改回 1，所以每次都比對實際的值，不記「上次設了多少」。
  if (Math.abs(element.playbackRate - rate) > RATE_STEP * rate || (!timing && element.playbackRate !== 1)) element.playbackRate = rate;
  const keepPitch = timing?.sound !== "tape";
  if (element.preservesPitch !== keepPitch) element.preservesPitch = keepPitch;
  const muted = silent || timing?.sound === "mute";
  if (element.muted !== muted) element.muted = muted;
}

type AudioContextClass = typeof AudioContext;
type AudioSessionNavigator = Navigator & { audioSession?: { type: string } };

/** 播放頭在哪一段音樂（有連結檔案的）。聲音軌有好幾條時只播最早開始的那一段：預覽只是聽個大概，輸出會全部混進去。 */
export function musicAt(segments: readonly AudioSegment[], media: ReadonlyMap<string, LinkedMedia>, time: number): AudioSegment | null {
  return segments.find((segment) => time >= segment.start - EPSILON && time < segment.end - EPSILON && media.has(segment.assetId)) ?? null;
}

/**
 * 預覽時的背景音樂：另一個 <audio> 跟著播放頭走（換段、跳轉、暫停都跟著）。
 * iPhone 的 Safari 不理會 media.volume（永遠 100%），所以接到 Web Audio 的音量節點，預覽聽到的大小聲才和輸出一樣；
 * 沒有 Web Audio 的瀏覽器退回 media.volume（電腦瀏覽器有效）。
 */
export class PreviewMusic {
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private clipId: string | null = null;

  constructor(private readonly element: HTMLAudioElement) {}

  /**
   * 在使用者按下播放的當下呼叫。iPhone 只在點擊當下允許網頁開始出聲：先把音量關成 0 播一下，
   * 之後播放頭走到音樂開始的地方，才能自己開始播（不然音樂從 5 秒開始的話，到 5 秒時會被擋）。
   */
  unlock(firstUrl: string | null): void {
    this.connect();
    void this.context?.resume().catch(() => undefined);
    const element = this.element;
    if (!element.getAttribute("src") && firstUrl) element.setAttribute("src", firstUrl);
    if (!element.getAttribute("src") || !element.paused) return;
    this.setVolume(0);
    element.play().catch(() => undefined);
  }

  /** 每次播放頭更新時呼叫：換到對的那一段、對齊時間、設好音量；不在任何一段音樂裡就暫停。 */
  sync(segments: readonly AudioSegment[], media: ReadonlyMap<string, LinkedMedia>, time: number): void {
    const element = this.element;
    const segment = musicAt(segments, media, time);
    const linked = segment ? media.get(segment.assetId) : undefined;
    if (!segment || !linked) {
      this.clipId = null;
      if (!element.paused) element.pause();
      return;
    }
    const url = mediaUrl(linked);
    if (!url) {
      // 太大先不預覽（mediaServer.ts）：這段音樂預覽時不出聲，輸出照常混進去。
      this.clipId = null;
      if (!element.paused) element.pause();
      return;
    }
    if (element.getAttribute("src") !== url) {
      element.setAttribute("src", url);
      element.load();
    }
    const target = linked.info.startTime + sourceTimeAt(segment, time);
    // 還在跳轉時 currentTime 不準，等跳完再比；還沒讀到檔頭時設 currentTime 會等讀到再跳（規格的預設起點）。
    if (this.clipId !== segment.clipId || (!element.seeking && Math.abs(element.currentTime - target) > DRIFT_SECONDS)) element.currentTime = target;
    this.clipId = segment.clipId;
    setPlaybackSpeed(element, segment, time);
    this.setVolume(segment.volume);
    element.dataset.clip = segment.clipId;
    if (element.paused) element.play().catch(() => undefined);
  }

  pause(): void {
    this.clipId = null;
    this.element.pause();
  }

  dispose(): void {
    this.pause();
    this.element.removeAttribute("src");
    this.element.load();
    void this.context?.close().catch(() => undefined);
    this.context = null;
    this.gain = null;
  }

  private setVolume(volume: number): void {
    this.element.dataset.volume = String(volume);
    if (this.gain) this.gain.gain.value = volume;
    else this.element.volume = Math.min(1, Math.max(0, volume));
  }

  private connect(): void {
    if (this.context) return;
    // iPhone 靜音鍵打開時，Web Audio 預設不出聲（影片本身照樣有聲音）：改成「播放媒體」類別，兩邊才一致。
    const session = (navigator as AudioSessionNavigator).audioSession;
    if (session) session.type = "playback";
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioContextClass }).webkitAudioContext;
    if (!Context) return;
    try {
      const context = new Context();
      const gain = context.createGain();
      context.createMediaElementSource(this.element).connect(gain).connect(context.destination);
      this.context = context;
      this.gain = gain;
    } catch {
      // 接不上就用 media.volume：電腦瀏覽器照樣調得到音量，iPhone 會是 100%。
    }
  }
}

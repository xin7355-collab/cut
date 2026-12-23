import { speedAt } from "@cut/project-adapter";
import { decodeSound, wakeAudio } from "./audioOut";
import { mediaUrl, type LinkedMedia } from "./library";
import { edgeFade, musicFadeSeconds } from "./mastering";
import { guardPlayback } from "./mediaServer";
import { sourceTimeAt, type AudioSegment, type Segment } from "./plan";

type Media = ReadonlyMap<string, LinkedMedia>;

/** 和播放頭差多少秒以上才重新對時間：太小會一直跳針（換段時影片要跳轉一下），太大會聽得出對不上。 */
const DRIFT_SECONDS = 0.25;
const EPSILON = 1e-6;

/** 速度差多少以上才改：曲線變速每一刻都不一樣，每格都改播放速度，Safari 會一頓一頓的。 */
const RATE_STEP = 0.04;
/** 瀏覽器支援的播放速度範圍（Chrome 超出會丟錯誤）。 */
const RATE_RANGE = { min: 0.0625, max: 16 };

/** 照片段的變速設定播放速度、音高、靜音（影片和聲音軌共用）；原速就恢復正常。silent：一直靜音（子母畫面、音量調成 0）。 */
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

/** 幾個 <audio>：音樂接音樂時有兩段重疊，再加上旁白。更多同時出聲的段落預覽時聽不到，輸出會全部混進去。 */
export const PLAYER_COUNT = 3;
/** 提早幾秒先打開檔案、跳到要放的位置：輪到它時馬上出聲，不會慢半拍。 */
const READY_SECONDS = 2;

export interface PlayerState {
  clipId: string | null;
  url: string | null;
}

/**
 * 每個播放器現在（或接下來 2 秒內）要放哪一段。已經在放的留在原本的播放器；
 * 新的優先給開著同一個檔案的（音樂從頭再接一次時不用重新載入），再來是還沒用過的。
 */
export function assignPlayers(segments: readonly AudioSegment[], time: number, players: readonly PlayerState[], urlOf: (segment: AudioSegment) => string | null): Array<AudioSegment | null> {
  const near = segments.filter((segment) => time < segment.end - EPSILON && segment.start <= time + READY_SECONDS && urlOf(segment) !== null);
  const started = (segment: AudioSegment) => segment.start <= time + EPSILON;
  const wanted = [...near.filter(started), ...near.filter((segment) => !started(segment))].slice(0, players.length);
  const assigned = players.map((player) => wanted.find((segment) => segment.clipId === player.clipId) ?? null);
  for (const segment of wanted) {
    if (assigned.includes(segment)) continue;
    const free = assigned.flatMap((taken, index) => (taken ? [] : [index]));
    const index = free.find((item) => players[item]!.url === urlOf(segment)) ?? free.find((item) => players[item]!.url === null) ?? free[0];
    if (index !== undefined) assigned[index] = segment;
  }
  return assigned;
}

/** 這一刻的音量：背景音樂頭尾淡入淡出和輸出同一套公式，兩段接起來才聽得出是交叉淡化。 */
export function previewGain(segment: AudioSegment, time: number): number {
  const length = segment.end - segment.start;
  const fade = segment.role === "music" ? musicFadeSeconds(length) : 0;
  return segment.volume * edgeFade(time - segment.start, length, fade, fade);
}

/** 音效提早多久排進去：每 16 毫秒才檢查一次，等到了才放會忽早忽晚。 */
const EFFECT_AHEAD_SECONDS = 0.2;
/** 提早多久把音效檔解開。 */
const EFFECT_DECODE_SECONDS = 5;

export interface DueEffect {
  segment: AudioSegment;
  /** 幾秒後開始。 */
  delay: number;
  /** 從片段的第幾秒開始放（播放頭從它中間開始播時）。 */
  late: number;
}

/** 該排進去的音效：快到了、還沒放完、還沒排過的。 */
export function dueEffects(segments: readonly AudioSegment[], time: number, started: ReadonlySet<string>): DueEffect[] {
  return segments.filter((segment) => segment.start <= time + EFFECT_AHEAD_SECONDS && time < segment.end - 0.02 && !started.has(segment.clipId))
    .map((segment) => ({ segment, delay: Math.max(0, segment.start - time), late: Math.max(0, time - segment.start) }));
}

/** 音效：整個解開放在記憶體，用 Web Audio 排時間放。一個 <audio> 一次只能放一個，好幾個音效疊在一起時不夠用，開頭也會慢半拍。 */
class EffectPlayer {
  private readonly started = new Set<string>();
  private readonly nodes = new Set<AudioBufferSourceNode>();
  private readonly buffers = new Map<File, AudioBuffer | null>();
  private last = Number.NEGATIVE_INFINITY;

  constructor(private readonly context: AudioContext) {}

  sync(segments: readonly AudioSegment[], media: Media, time: number): void {
    // 跳到別的地方：之前排好的不算數。
    if (time < this.last - 0.05 || time > this.last + 1) this.stop();
    this.last = time;
    for (const segment of segments) {
      const file = media.get(segment.assetId)?.file;
      if (file && segment.start < time + EFFECT_DECODE_SECONDS && time < segment.end) this.decode(file);
    }
    for (const { segment, delay, late } of dueEffects(segments, time, this.started)) {
      const linked = media.get(segment.assetId);
      const buffer = linked && this.buffers.get(linked.file);
      if (!linked || !buffer) continue;
      const source = this.context.createBufferSource();
      const gain = this.context.createGain();
      source.buffer = buffer;
      gain.gain.value = segment.volume;
      source.connect(gain).connect(this.context.destination);
      source.onended = () => this.nodes.delete(source);
      source.start(this.context.currentTime + delay, linked.info.startTime + segment.sourceStart + late, segment.end - segment.start - late);
      this.nodes.add(source);
      this.started.add(segment.clipId);
    }
  }

  stop(): void {
    for (const node of this.nodes) node.stop();
    this.nodes.clear();
    this.started.clear();
    this.last = Number.NEGATIVE_INFINITY;
  }

  private decode(file: File): void {
    if (this.buffers.has(file)) return;
    this.buffers.set(file, null);
    // 解不開的預覽就不出聲；輸出時會講清楚是哪一個。
    decodeSound(this.context, file).then((buffer) => this.buffers.set(file, buffer), () => undefined);
  }
}

interface Player extends PlayerState {
  element: HTMLAudioElement;
  gain: GainNode | null;
  unguard: () => void;
}

/**
 * 預覽時聲音軌的聲音（背景音樂、旁白、音效）跟著播放頭走：換段、跳轉、暫停都跟著。
 *
 * - iPhone 的 Safari 不理會 volume（永遠 100%），所以接到 Web Audio 的音量節點，預覽聽到的大小聲才和輸出一樣；
 *   沒有 Web Audio 的瀏覽器退回 volume（電腦瀏覽器有效）。影片本身調過音量時也一樣要接。
 * - iPhone 開始播有聲音的影片時會把正在放的 <audio> 暫停：每一格都檢查，被暫停的馬上接回去。
 */
export class PreviewSounds {
  private context: AudioContext | null = null;
  private effects: EffectPlayer | null = null;
  private players: Player[];
  private videoGain: GainNode | null = null;

  constructor(elements: readonly HTMLAudioElement[], private readonly video: HTMLVideoElement) {
    this.players = elements.map((element) => ({ element, gain: null, clipId: null, url: null, unguard: guardPlayback(element) }));
  }

  /**
   * 在使用者按下播放的當下呼叫。iPhone 只在點擊當下允許網頁開始出聲，而且每個播放器要各自允許一次：
   * 先全部播一下（接著 sync 會把還不用的停掉），之後播放頭走到音樂開始的地方，才能自己開始播。
   */
  unlock(videoVolumeChanged: boolean): void {
    this.context = wakeAudio(this.context);
    if (this.context) {
      this.effects ??= new EffectPlayer(this.context);
      for (const player of this.players) player.gain ??= this.connect(player.element);
      // 影片只有真的調過音量才接：接上之後就拆不掉，萬一 Web Audio 被系統中斷，影片會跟著沒聲音。
      if (videoVolumeChanged) this.videoGain ??= this.connect(this.video);
    }
    for (const player of this.players) {
      if (!player.element.paused) continue;
      this.setVolume(player, 0);
      player.element.play().catch(() => undefined);
    }
  }

  /** 每次播放頭更新時呼叫：換到對的那幾段、對齊時間、設好音量；沒輪到的暫停。 */
  sync(segments: readonly AudioSegment[], media: Media, time: number): void {
    const urlOf = (segment: AudioSegment) => {
      const linked = media.get(segment.assetId);
      // 太大先不預覽的是 null（mediaServer.ts）：預覽時不出聲，輸出照常混進去。
      return linked ? mediaUrl(linked) : null;
    };
    // 變速過的音效沒辦法照原樣排：和音樂一樣用 <audio> 放。
    const scheduled = this.effects ? segments.filter((segment) => segment.role === "effect" && !segment.timing) : [];
    this.effects?.sync(scheduled, media, time);
    const streamed = scheduled.length ? segments.filter((segment) => !scheduled.includes(segment)) : segments;
    assignPlayers(streamed, time, this.players, urlOf).forEach((segment, index) => {
      const player = this.players[index]!;
      if (segment) this.play(player, segment, media.get(segment.assetId)!, urlOf(segment)!, time);
      else this.rest(player);
    });
  }

  /** 影片本身的音量（0～2）。 */
  setVideoVolume(volume: number): void {
    if (this.videoGain) this.videoGain.gain.value = volume;
    else this.video.volume = Math.min(1, Math.max(0, volume));
  }

  pause(): void {
    this.effects?.stop();
    for (const player of this.players) this.rest(player);
  }

  dispose(): void {
    this.pause();
    for (const { element, unguard } of this.players) {
      unguard();
      element.removeAttribute("src");
      element.load();
    }
    this.players = [];
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }

  private play(player: Player, segment: AudioSegment, linked: LinkedMedia, url: string, time: number): void {
    const { element } = player;
    if (element.getAttribute("src") !== url) {
      element.setAttribute("src", url);
      element.load();
      player.clipId = null;
    }
    player.url = url;
    const waiting = time < segment.start - EPSILON;
    const target = linked.info.startTime + sourceTimeAt(segment, Math.max(time, segment.start));
    // 還在跳轉時 currentTime 不準，等跳完再比；還沒讀到檔頭時設 currentTime 會等讀到再跳（規格的預設起點）。
    if (player.clipId !== segment.clipId || (!element.seeking && Math.abs(element.currentTime - target) > DRIFT_SECONDS)) element.currentTime = target;
    player.clipId = segment.clipId;
    if (waiting) {
      if (!element.paused) element.pause();
      return;
    }
    setPlaybackSpeed(element, segment, time);
    this.setVolume(player, previewGain(segment, time));
    element.dataset.clip = segment.clipId;
    element.dataset.volume = String(segment.volume);
    if (element.paused) element.play().catch(() => undefined);
  }

  private rest(player: Player): void {
    player.clipId = null;
    delete player.element.dataset.clip;
    if (!player.element.paused) player.element.pause();
  }

  private setVolume({ gain, element }: Player, volume: number): void {
    if (gain) gain.gain.value = volume;
    else element.volume = Math.min(1, Math.max(0, volume));
  }

  private connect(element: HTMLMediaElement): GainNode | null {
    try {
      const gain = this.context!.createGain();
      this.context!.createMediaElementSource(element).connect(gain).connect(this.context!.destination);
      return gain;
    } catch {
      // 接不上就用 volume：電腦瀏覽器照樣調得到音量，iPhone 會是 100%。
      return null;
    }
  }
}

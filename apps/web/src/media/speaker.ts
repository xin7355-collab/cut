import type { VoiceKind } from "@cut/project-adapter";
import workletUrl from "./voiceWorklet.ts?worker&url";

/** 等這麼久還沒載好就當作載不起來：等的時候沒有聲音，一直等下去會以為是影片壞了。 */
const LOAD_SECONDS = 8;

/** 變聲的程式放進這個 AudioContext 了沒。一個 AudioContext 放一次，所有播放器共用。 */
export class VoiceChanger {
  state: "loading" | "ready" | "failed" = "loading";

  /** onFail：載不起來（多半是網路斷了）：預覽放原本的聲音，要說一聲。輸出不經過這裡，照樣會變。 */
  constructor(context: AudioContext, onFail: () => void) {
    const finish = (state: "ready" | "failed") => {
      clearTimeout(timer);
      if (this.state !== "loading") return;
      this.state = state;
      if (state === "failed") onFail();
    };
    const timer = setTimeout(() => finish("failed"), LOAD_SECONDS * 1000);
    const load = context.audioWorklet?.addModule(new URL(workletUrl, location.href).href) ?? Promise.reject(new Error("no AudioWorklet"));
    load.then(() => finish("ready"), () => finish("failed"));
  }
}

/** 一個播放器的聲音怎麼出去：播放器 → 音量 → 變聲 → 喇叭（順序和輸出一樣）。 */
export class Speaker {
  private readonly gain: GainNode;
  private node: AudioWorkletNode | null = null;
  /** 現在 node 用的是哪一種。 */
  private voice: VoiceKind | null = null;

  constructor(private readonly context: AudioContext, element: HTMLMediaElement) {
    this.gain = context.createGain();
    context.createMediaElementSource(element).connect(this.gain).connect(context.destination);
  }

  /** 每一格都呼叫。變聲的程式還在載入時先不出聲：不想讓人聽到的原本聲音，才不會先冒出來一下。 */
  set(volume: number, voice: VoiceKind | null, changer: VoiceChanger | null): void {
    const waiting = voice !== null && changer?.state === "loading";
    this.gain.gain.value = waiting ? 0 : volume;
    if (voice && !this.node && changer?.state === "ready") {
      this.node = new AudioWorkletNode(this.context, "voice-change", { outputChannelCount: [2] });
      this.gain.disconnect();
      this.gain.connect(this.node).connect(this.context.destination);
    }
    if (!this.node || voice === this.voice) return;
    this.voice = voice;
    this.node.port.postMessage(voice);
  }
}

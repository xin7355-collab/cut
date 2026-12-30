import type { VoiceKind } from "@cut/project-adapter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Speaker, VoiceChanger } from "./speaker";

/** 只記下「誰接到誰」的假 Web Audio。 */
class FakeNode {
  gain = { value: 1 };
  sent: Array<VoiceKind | null> = [];
  port = { postMessage: (voice: VoiceKind | null) => this.sent.push(voice) };
  next: FakeNode | null = null;
  constructor(readonly name: string) {}
  connect(to: FakeNode): FakeNode {
    this.next = to;
    return to;
  }
  disconnect(): void {
    this.next = null;
  }
}

function setUp() {
  const made: FakeNode[] = [];
  let settle: { ready: () => void; fail: () => void };
  const source = new FakeNode("播放器");
  const context = {
    destination: new FakeNode("喇叭"),
    createGain: () => new FakeNode("音量"),
    createMediaElementSource: () => source,
    audioWorklet: { addModule: vi.fn(() => new Promise<void>((resolve, reject) => (settle = { ready: resolve, fail: () => reject(new Error("offline")) }))) },
  };
  vi.stubGlobal("AudioWorkletNode", class extends FakeNode {
    constructor() {
      super("變聲");
      made.push(this);
    }
  });
  const audio = context as unknown as AudioContext;
  return {
    audio, made, context,
    speaker: () => new Speaker(audio, {} as HTMLMediaElement),
    changer: (onFail = vi.fn()) => new VoiceChanger(audio, onFail),
    ready: async () => {
      settle.ready();
      await vi.advanceTimersByTimeAsync(0);
    },
    fail: async () => {
      settle.fail();
      await vi.advanceTimersByTimeAsync(0);
    },
    /** 聲音現在怎麼走、多大聲。 */
    route: () => {
      const names: string[] = [];
      for (let node: FakeNode | null = source; node; node = node.next) names.push(node.name);
      return { names: names.join(" → "), volume: source.next!.gain.value };
    },
  };
}

const PLAIN = "播放器 → 音量 → 喇叭";
const CHANGED = "播放器 → 音量 → 變聲 → 喇叭";

describe("Speaker：預覽的聲音怎麼出去", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("location", { href: "https://example.com/cut/" });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("沒有變聲：只調音量，不下載變聲的程式", () => {
    const { speaker, route, context } = setUp();
    speaker().set(0.4, null, null);
    expect(route()).toEqual({ names: PLAIN, volume: 0.4 });
    expect(context.audioWorklet.addModule).not.toHaveBeenCalled();
  });

  it("變聲：載好之前不出聲（不會先冒出原本的聲音），載好了接上去；換成別種、換回來都用同一個", async () => {
    const { speaker, changer, route, ready, made } = setUp();
    const [out, voices] = [speaker(), changer()];
    out.set(1, "deep", voices);
    expect(route()).toEqual({ names: PLAIN, volume: 0 });
    await ready();
    out.set(1, "deep", voices);
    expect(route()).toEqual({ names: CHANGED, volume: 1 });
    for (const voice of ["deep", "robot", null, null, "deep"] as const) out.set(0.5, voice, voices);
    expect(route()).toEqual({ names: CHANGED, volume: 0.5 });
    expect(made).toHaveLength(1);
    expect(made[0]!.sent).toEqual(["deep", "robot", null, "deep"]);
  });

  it("載入的時候輪到沒有變聲的那一段：照常出聲", () => {
    const { speaker, changer, route } = setUp();
    const [out, voices] = [speaker(), changer()];
    out.set(1, "deep", voices);
    out.set(0.8, null, voices);
    expect(route()).toEqual({ names: PLAIN, volume: 0.8 });
  });

  it("載不起來：說一次、放原本的聲音；下次再載起來就會變", async () => {
    const { speaker, changer, route, fail, ready, made } = setUp();
    const onFail = vi.fn();
    const out = speaker();
    const first = changer(onFail);
    out.set(1, "cute", first);
    await fail();
    out.set(1, "cute", first);
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(route()).toEqual({ names: PLAIN, volume: 1 });
    const second = changer(onFail);
    await ready();
    out.set(1, "cute", second);
    expect(route()).toEqual({ names: CHANGED, volume: 1 });
    expect(made[0]!.sent).toEqual(["cute"]);
    expect(onFail).toHaveBeenCalledTimes(1);
  });

  it("一直載不完（訊號很差）：不會一直沒有聲音，等 8 秒就先放原本的", async () => {
    const { speaker, changer, route, ready } = setUp();
    const onFail = vi.fn();
    const [out, voices] = [speaker(), changer(onFail)];
    await vi.advanceTimersByTimeAsync(7900);
    out.set(1, "phone", voices);
    expect(route().volume).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    out.set(1, "phone", voices);
    expect(route()).toEqual({ names: PLAIN, volume: 1 });
    expect(onFail).toHaveBeenCalledTimes(1);
    // 後來才載好：這一次照舊，不會播到一半突然變聲、也不會再說一次。
    await ready();
    expect([voices.state, onFail.mock.calls.length]).toEqual(["failed", 1]);
  });

  it("瀏覽器沒有這個功能：一樣說一聲、放原本的聲音", async () => {
    const onFail = vi.fn();
    const voices = new VoiceChanger({ ...setUp().context, audioWorklet: undefined } as unknown as AudioContext, onFail);
    await vi.advanceTimersByTimeAsync(0);
    expect([voices.state, onFail.mock.calls.length]).toEqual(["failed", 1]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => vi.resetModules());

describe("playFrom（從中間開始放）", () => {
  afterEach(() => void vi.useRealTimers());

  /** 假的播放器：jumps 是跳過哪些地方。 */
  const fakePlayer = () => {
    const jumps: number[] = [];
    let time = 0;
    return {
      jumps, src: "", paused: true, seeking: false, onloadedmetadata: null as (() => void) | null, ontimeupdate: null as (() => void) | null,
      get currentTime() { return time; },
      set currentTime(value: number) { jumps.push(value); time = value; },
      /** 播到這裡了（不是跳過來的）。 */
      reach(value: number) { time = value; this.ontimeupdate!(); },
      play: vi.fn(function (this: { paused: boolean }) { this.paused = false; return Promise.resolve(); }),
    };
  };
  const start = async (player: ReturnType<typeof fakePlayer>, at: number, wanted = () => true) => {
    const { playFrom } = await import("./audioOut");
    return playFrom(player as unknown as HTMLMediaElement, "blob:song", at, wanted);
  };

  it("讀到檔頭才跳過去、才播；本來就從頭的不用跳", async () => {
    const player = fakePlayer();
    const playing = start(player, 60.4);
    await vi.waitFor(() => expect(player.onloadedmetadata).not.toBeNull());
    expect([player.src, player.jumps, player.play.mock.calls.length]).toEqual(["blob:song", [], 0]);
    player.onloadedmetadata!();
    await playing;
    expect([player.jumps, player.play.mock.calls.length]).toEqual([[60.4], 1]);

    const opening = fakePlayer();
    const played = start(opening, 0);
    await vi.waitFor(() => expect(opening.onloadedmetadata).not.toBeNull());
    opening.onloadedmetadata!();
    await played;
    expect([opening.jumps, opening.play.mock.calls.length]).toEqual([[], 1]);
  });

  it("跳了沒生效、從頭放起來：再跳一次；停下來、換網址時回到開頭不算", async () => {
    const player = fakePlayer();
    const playing = start(player, 16);
    await vi.waitFor(() => expect(player.onloadedmetadata).not.toBeNull());
    player.onloadedmetadata!();
    await playing;
    player.reach(0.2);
    expect(player.jumps).toEqual([16, 16]);
    player.reach(16.3);
    player.paused = true;
    player.reach(0);
    expect(player.jumps).toEqual([16, 16]);
  });

  it("等檔頭時按了停止：不出聲", async () => {
    const player = fakePlayer();
    let wanted = true;
    const playing = start(player, 16, () => wanted);
    await vi.waitFor(() => expect(player.onloadedmetadata).not.toBeNull());
    wanted = false;
    player.onloadedmetadata!();
    await playing;
    expect([player.jumps, player.play.mock.calls.length]).toEqual([[], 0]);
  });

  it("手機一直不讀檔頭：最多等 2 秒就先播，不會一直卡在「下載中…」", async () => {
    vi.useFakeTimers();
    const player = fakePlayer();
    void start(player, 16);
    await vi.advanceTimersByTimeAsync(1900);
    expect(player.play).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(player.play).toHaveBeenCalledOnce();
  });
});

describe("takeSound（一次只有一個地方出聲）", () => {
  it("試聽配樂時按播放：試聽停下來；自己再播一次不會停掉自己", async () => {
    const { takeSound } = await import("./audioOut");
    const trial = vi.fn(), preview = vi.fn();
    takeSound(trial);
    expect(trial).not.toHaveBeenCalled();
    takeSound(preview);
    expect([trial.mock.calls.length, preview.mock.calls.length]).toEqual([1, 0]);
    // 拖動播放頭之後又按播放：還是預覽在出聲。
    takeSound(preview);
    expect([trial.mock.calls.length, preview.mock.calls.length]).toEqual([1, 0]);
    takeSound(trial);
    expect([trial.mock.calls.length, preview.mock.calls.length]).toEqual([1, 1]);
  });
});

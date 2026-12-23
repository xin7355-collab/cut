import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEDIA_PROTOCOL } from "./mediaRange";
import { guardPlayback } from "./mediaServer";
import { FakePlayer } from "./testing";

beforeEach(() => vi.stubGlobal("HTMLMediaElement", { HAVE_METADATA: 1 }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 過 seconds 秒。 */
function wait(player: FakePlayer, seconds: number) {
  for (let i = 0; i < seconds * 60; i += 1) player.pass(1 / 60);
}

/** 選一個檔案、按播放，過 1 秒。 */
function open(player: FakePlayer, play = true, url = "blob:song") {
  player.setAttribute("src", url);
  player.load();
  if (play) void player.play();
  wait(player, 1);
}

/** 播到第 5 秒出錯一次，接下來 times 次連檔頭都讀不到。 */
function stumble(times = 0): FakePlayer {
  let hiccups = 1;
  const player: FakePlayer = new FakePlayer({ damaged: (at) => {
    if (at < 5 || hiccups-- <= 0) return false;
    player.breakNext(times);
    return true;
  } });
  return player;
}

describe("guardPlayback：blob: 網址讀不出來", () => {

  it("一開始就讀不起來：再讀一次；本來在播的接著播，停著的還是停著", () => {
    const player = new FakePlayer({ broken: 1 });
    guardPlayback(player as unknown as HTMLMediaElement);
    open(player);
    expect([player.loads, player.readyState, player.paused, player.heard > 0]).toEqual([2, 4, false, true]);

    const still = new FakePlayer({ broken: 1 });
    guardPlayback(still as unknown as HTMLMediaElement);
    open(still, false);
    expect([still.loads, still.readyState, still.paused]).toEqual([2, 4, true]);

    // 正在播的時候換成別的檔案、還沒要它播：重讀完不會自己播起來。
    player.breakNext(1);
    open(player, false);
    expect([player.loads, player.readyState, player.paused]).toEqual([4, 4, true]);
  });

  it("真的打不開的檔案只多試一次；讀成功過的，下次又讀不起來會再試", () => {
    const broken = new FakePlayer({ broken: 9 });
    guardPlayback(broken as unknown as HTMLMediaElement);
    open(broken);
    expect([broken.loads, broken.readyState, broken.error]).toEqual([2, 0, { code: 4 }]);

    const player = new FakePlayer({ broken: 1 });
    guardPlayback(player as unknown as HTMLMediaElement);
    open(player);
    player.breakNext(1);
    open(player);
    expect([player.loads, player.readyState]).toEqual([4, 4]);
  });

  it("播到一半讀不出來：重讀一次，從同一秒接著播；停著的時候壞掉，重讀完還是停著", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    let hiccups = 1;
    const player = new FakePlayer({ damaged: (at) => at > 5 && hiccups-- > 0 });
    guardPlayback(player as unknown as HTMLMediaElement);
    open(player);
    wait(player, 9);
    expect([player.loads, player.paused]).toEqual([2, false]);
    // 重讀、跳回去花了 0.2～0.3 秒，沒有從頭播。
    expect(player.heard).toBeGreaterThan(9.4);
    expect(player.heard).toBeLessThan(9.9);

    player.pause();
    now += 20_000;
    player.dispatchEvent(new Event("error"));
    wait(player, 1);
    expect([player.loads, player.paused]).toEqual([3, true]);
  });

  it("同一個地方又壞掉就停住、留著錯誤；別的地方、過了一陣子再播到那裡，都會再試一次", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    // 第 3、6 秒各出一次錯：兩次都接得回來。
    const hiccups = new Set([3, 6]);
    const lucky = new FakePlayer({ damaged: (at) => hiccups.delete(Math.floor(at)) });
    guardPlayback(lucky as unknown as HTMLMediaElement);
    open(lucky);
    wait(lucky, 9);
    expect([lucky.loads, lucky.paused, lucky.error]).toEqual([3, false, null]);

    // 第 3 秒真的壞了。
    const broken = new FakePlayer({ damaged: (at) => at > 3 });
    guardPlayback(broken as unknown as HTMLMediaElement);
    open(broken);
    wait(broken, 5);
    expect([broken.loads, broken.paused, broken.error]).toEqual([2, true, { code: 3 }]);
    // 馬上再播一次：不用再試，直接留著錯誤（open 自己讀 1 次）。
    open(broken);
    wait(broken, 5);
    expect([broken.loads, broken.error]).toEqual([3, { code: 3 }]);
    now += 11_000;
    open(broken);
    wait(broken, 5);
    expect([broken.loads, broken.error]).toEqual([5, { code: 3 }]);
  });

  it("播到一半壞掉、重讀也沒用，這時換了別的檔案：從頭播，不會跳到上一支壞掉的地方", () => {
    const player = stumble(1);
    guardPlayback(player as unknown as HTMLMediaElement);
    open(player);
    wait(player, 6);
    expect([player.loads, player.error]).toEqual([2, { code: 4 }]);
    open(player, true, "blob:other");
    expect([player.loads, player.heard > 0.5, player.heard < 1]).toEqual([3, true, true]);
  });

  it("解除之後就不再管", () => {
    const player = new FakePlayer({ broken: 1 });
    guardPlayback(player as unknown as HTMLMediaElement)();
    open(player);
    expect([player.loads, player.readyState]).toEqual([1, 0]);
  });
});

describe("guardPlayback：iPhone 上的大影片（背景程式的網址）", () => {
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
  const MEDIA_URL = /^\/__media\/[0-9a-f]{32}\.mp4$/;
  const MB = 1024 * 1024;

  /** 背景程式準備好的 iPhone，放一支 size 位元組的影片 10 秒。 */
  async function play(size: number, player: FakePlayer) {
    vi.resetModules();
    const controller = { postMessage: (_: unknown, [port]: MessagePort[]) => port!.postMessage({ type: "cut-media-ready", version: MEDIA_PROTOCOL }) };
    vi.stubGlobal("navigator", { userAgent: IPHONE, serviceWorker: { controller, addEventListener: () => undefined, startMessages: () => undefined } });
    vi.stubGlobal("location", { href: "https://example.test/" });
    const server = await import("./mediaServer");
    server.startMediaServer();
    await vi.waitFor(() => expect(server.mediaServerStats().ready).toBe(true));
    const file = new File(["x"], "旅行.mp4", { type: "video/mp4" });
    Object.defineProperty(file, "size", { value: size });
    const url = server.playbackUrl(file, "video")!;
    expect(url).toMatch(MEDIA_URL);
    server.guardPlayback(player as unknown as HTMLMediaElement);
    open(player, true, url);
    wait(player, 9);
    return { url, now: player.getAttribute(), next: server.playbackUrl(file, "video"), blocked: server.blockedNote(file, "video")?.text ?? null };
  }

  it("播到一半出錯：同一個網址重讀、從同一秒接著播，之後照樣能預覽（以前 256 MB 以上的就再也不能預覽了）", async () => {
    for (const size of [20 * MB, 3000 * MB]) {
      const player = stumble();
      const { url, now, next, blocked } = await play(size, player);
      expect([now, next, blocked]).toEqual([url, url, null]);
      expect([player.loads, player.paused, player.heard > 9]).toEqual([2, false, true]);
    }
  });

  it("連檔頭都讀不到，才是這個網址不能用：改用 blob: 從同一秒接著播；太大的不能退回去，先不預覽並說明", async () => {
    const start = new FakePlayer({ broken: 1 });
    const fell = await play(20 * MB, start);
    expect([fell.now, fell.next]).toEqual([expect.stringMatching(/^blob:/), fell.now]);
    expect([start.loads, start.paused, start.heard > 9]).toEqual([2, false, true]);

    const halfway = stumble(1);
    expect((await play(20 * MB, halfway)).now).toMatch(/^blob:/);
    expect([halfway.loads, halfway.paused, halfway.heard > 9]).toEqual([3, false, true]);

    const huge = await play(3000 * MB, new FakePlayer({ broken: 1 }));
    expect([huge.now, huge.next]).toEqual([null, null]);
    expect(huge.blocked).toContain("先不預覽");
  });
});

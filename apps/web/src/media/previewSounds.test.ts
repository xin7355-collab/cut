import { afterEach, describe, expect, it, vi } from "vitest";
import { BACKGROUND_MUSIC_ROLE, NARRATION_ROLE, SOUND_EFFECT_ROLE } from "@cut/project-adapter";
import type { LinkedMedia } from "./library";
import { mainSounds, trackSounds, type AudioSegment } from "./plan";
import { assignPlayers, dueEffects, previewGain, PreviewSounds, type PlayerState } from "./previewSounds";
import { edit, FakePlayer, movie, soundCommands, viewOf } from "./testing";

const segment = (clipId: string, start: number, end: number, more: Partial<AudioSegment> = {}): AudioSegment => ({ clipId, assetId: `asset-${clipId}`, start, end, sourceStart: 0, volume: 1, role: "voice", timing: null, ...more }) as AudioSegment;
const idle: PlayerState = { clipId: null, url: null };
/** 每個素材一個網址；名字是 big 的太大，不能預覽。 */
const urlOf = (item: AudioSegment) => (item.assetId === "asset-big" ? null : `url:${item.assetId}`);
const ids = (list: ReadonlyArray<AudioSegment | null>) => list.map((item) => item?.clipId ?? null);

describe("assignPlayers：哪個播放器放哪一段", () => {
  const all = [idle, idle, idle];

  it("現在的和 2 秒內要開始的都先準備好；放完的、還早的不佔播放器", () => {
    const list = [segment("past", 0, 3), segment("now", 2, 10), segment("soon", 6.5, 9), segment("later", 7.5, 9)];
    expect(ids(assignPlayers(list, 5, all, urlOf))).toEqual(["now", "soon", null]);
    expect(ids(assignPlayers(list, 3, all, urlOf))).toEqual(["now", null, null]);
  });

  it("已經在放的留在原本的播放器：換位置會斷一下", () => {
    const players = [idle, { clipId: "now", url: "url:asset-now" }, { clipId: "old", url: "url:asset-old" }];
    expect(ids(assignPlayers([segment("new", 4, 9), segment("now", 2, 10)], 5, players, urlOf))).toEqual(["new", "now", null]);
  });

  it("音樂從頭再放一次：給開著同一個檔案、已經閒下來的播放器", () => {
    const song = { assetId: "asset-song" };
    const players = [{ clipId: null, url: "url:asset-other" }, { clipId: "part-2", url: "url:asset-song" }, { clipId: null, url: "url:asset-song" }];
    expect(ids(assignPlayers([segment("part-2", 9, 20, song), segment("part-3", 19, 30, song)], 18, players, urlOf))).toEqual([null, "part-2", "part-3"]);
  });

  it("不夠用時，已經開始的先放；太大不能預覽的跳過", () => {
    const list = [segment("soon", 5.5, 9), segment("big", 1, 9), segment("a", 1, 9), segment("b", 2, 9), segment("c", 3, 9)];
    expect(ids(assignPlayers(list, 5, all, urlOf))).toEqual(["a", "b", "c"]);
  });
});

describe("previewGain：這一刻的音量", () => {
  it("背景音樂頭尾淡入淡出（和輸出同一套），中間是設定的音量；旁白一開始就是全部的音量", () => {
    const song = segment("song", 10, 30, { volume: 0.3, role: "music" });
    expect(previewGain(song, 10)).toBe(0);
    expect(previewGain(song, 20)).toBeCloseTo(0.3, 9);
    expect(previewGain(song, 10.6)).toBeGreaterThan(0);
    expect(previewGain(song, 10.6)).toBeLessThan(0.3);
    expect(previewGain(song, 30)).toBeCloseTo(0, 9);
    expect(previewGain(segment("talk", 10, 30, { volume: 1.5 }), 10)).toBe(1.5);
  });
});

describe("dueEffects：該排進去的音效", () => {
  const list = [segment("ding", 5, 5.5), segment("pop", 5.15, 5.4), segment("far", 6, 7)];

  it("快到的先排好、說還有幾秒；已經排過的不再排", () => {
    const due = dueEffects(list, 4.9, new Set());
    expect(due.map((item) => [item.segment.clipId, Number(item.delay.toFixed(3)), item.late])).toEqual([["ding", 0.1, 0]]);
    expect(dueEffects(list, 5, new Set(["ding"])).map((item) => item.segment.clipId)).toEqual(["pop"]);
  });

  it("從音效的中間開始播：從那裡接著放；快放完的就不放了", () => {
    expect(dueEffects(list, 5.3, new Set()).map((item) => [item.segment.clipId, item.delay, Number(item.late.toFixed(3))])).toEqual([["ding", 0, 0.3], ["pop", 0, 0.15]]);
    expect(dueEffects(list, 5.49, new Set())).toEqual([]);
  });
});

describe("PreviewSounds：音樂跟著畫面走", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  interface Hard {
    /** 畫面實際走到第幾秒：頓住時不動；null 是使用者按了暫停。 */
    clock?: (time: number) => number | null;
    broken?: number;
    jumpTakes?: (to: number) => number;
    damaged?: (at: number) => boolean;
  }

  /** 播 seconds 秒（每秒 60 格）。回傳第一個播放器的每一格：[畫面第幾秒, 聽到歌的第幾秒, 音量]。 */
  function listen(song: AudioSegment | AudioSegment[], ahead: number, seconds: number, { clock = (time) => time, ...how }: Hard = {}) {
    const songs = [song].flat();
    vi.stubGlobal("HTMLMediaElement", { HAVE_METADATA: 1 });
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now * 1000);
    const players = [new FakePlayer({ ahead, ...how }), new FakePlayer({ ahead })];
    const sounds = new PreviewSounds(players as unknown as HTMLAudioElement[], new FakePlayer() as unknown as HTMLVideoElement);
    const media = new Map(songs.map(({ assetId }) => [assetId, { file: new File(["x"], `${assetId}.mp3`), info: { kind: "audio", startTime: 0, duration: 200 } } as unknown as LinkedMedia]));
    const seen: Array<[time: number, heard: number, volume: number]> = [];
    for (let frame = 0; frame < seconds * 60; frame += 1) {
      const time = clock(now);
      if (time === null) sounds.pause();
      else {
        sounds.sync(songs, media, time);
        seen.push([time, players[0]!.heard, players[0]!.volume]);
      }
      for (const player of players) player.pass(1 / 60);
      now += 1 / 60;
    }
    return { seen, jumps: players[0]!.jumps, loads: players[0]!.loads };
  }

  const talk = segment("talk", 0, 30, { sourceStart: 16 });
  /** 出聲之後，聽到的和畫面最多差幾秒。 */
  const worst = (seen: ReturnType<typeof listen>["seen"]) => Math.max(...seen.filter(([, , volume]) => volume > 0).map(([time, heard]) => Math.abs(heard - 16 - time)));

  it("從歌的中間開始：讀到檔頭才跳過去（先跳的話 WebKit 會停在那一秒），跳之前不出聲", () => {
    const { seen, jumps } = listen(talk, 0, 4);
    expect(worst(seen)).toBeLessThan(0.25);
    expect(jumps).toBe(1);
    // 讀檔頭的那一下是無聲的，不會先冒出開頭的前奏。
    const first = seen.find(([, , volume]) => volume > 0)!;
    expect(first[0]).toBeLessThan(0.3);
    expect(first[1]).toBeGreaterThanOrEqual(16);
  });

  it("回報的時間比聽到的快一秒：不會以為對不上、一直跳", () => {
    const { seen, jumps } = listen(talk, 1, 4);
    expect(worst(seen)).toBeLessThan(0.25);
    expect(jumps).toBe(1);
  });

  it("同一個檔案的下一段：提早跳過去等著，輪到它馬上從對的地方出聲", () => {
    const parts = [segment("one", 0, 2, { assetId: "asset-talk", sourceStart: 16 }), segment("two", 5, 9, { assetId: "asset-talk", sourceStart: 40 })];
    const { seen, jumps } = listen(parts, 1, 8);
    const second = seen.filter(([time]) => time >= 5);
    expect(jumps).toBe(2);
    expect(Math.max(...second.map(([time, heard]) => Math.abs(heard - 40 - (time - 5))))).toBeLessThan(0.05);
  });

  it("跳到另一首歌：播放器之前放過別的，一樣等跳到對的地方才出聲，不會先冒出新歌的前奏、也不會照上一首多跳", () => {
    // 第一首跳一次要 1 秒（所以學會先多跳 1 秒），第三首很快。
    const songs = [segment("one", 0, 7), segment("two", 7.5, 8), segment("three", 9, 40, { sourceStart: 16 })];
    const { seen, loads } = listen(songs, 0, 9, { clock: (time) => (time < 7 ? time : time + 10), jumpTakes: (to) => (to < 10 ? 1 : 0.08) });
    expect(loads, "同一個播放器換了歌").toBe(2);
    const third = seen.filter(([time, , volume]) => time > 16 && volume > 0);
    expect(third.length).toBeGreaterThan(60);
    expect(Math.max(...third.map(([time, heard]) => Math.abs(heard - 16 - (time - 9))))).toBeLessThan(0.25);
  });

  it("一直對不上、正隔久一點再試的時候，按暫停、往後拉一點再播：馬上跳過去，不用等", () => {
    // 每次跳轉都比上次多花 0.3 秒。
    let turn = 0;
    const { seen } = listen(talk, 0, 16, { jumpTakes: () => 0.3 * (turn += 1), clock: (time) => (time < 11 ? time : time < 15 ? null : time - 2) });
    // 停在第 11 秒，從第 13 秒接著播：第一格就跳過去了（跳得慢的播放器會再往前多跳一點）。
    const first = seen.find(([time]) => time > 12)!;
    expect(first[1] - 16).toBeGreaterThanOrEqual(first[0] - 0.05);
  });

  it("歌的中間壞了 3 秒：那一段沒聲音，過了就自己接回來（最多晚 2 秒多），不會一直重讀", () => {
    const { seen, loads } = listen(talk, 0, 12, { damaged: (at) => at > 20 && at < 23 });
    const after = seen.filter(([time]) => time > 9.5);
    expect(Math.max(...after.map(([time, heard]) => Math.abs(heard - 16 - time)))).toBeLessThan(0.25);
    expect(loads).toBeLessThan(12);
  });

  it("連兩次都讀不起來：過 2 秒再讀，不會整首都沒聲音；真的打不開的也只是隔 2 秒試一下", () => {
    const { seen, loads } = listen(talk, 0, 6, { broken: 2 });
    expect(loads).toBe(3);
    const after = seen.filter(([time]) => time > 3);
    expect(Math.max(...after.map(([time, heard]) => Math.abs(heard - 16 - time)))).toBeLessThan(0.25);
    expect(listen(talk, 0, 10, { broken: 99 }).loads).toBeLessThan(12);
  });

  it("音樂檔一開始讀不起來：自己再讀一次，從對的地方接上；真的壞掉的只多試一次", () => {
    const { seen, loads } = listen(talk, 0, 3, { broken: 1 });
    expect(seen.slice(-60).every(([, , volume]) => volume > 0)).toBe(true);
    expect([worst(seen) < 0.25, loads]).toEqual([true, 2]);
    expect(listen(talk, 0, 3, { broken: 9 }).loads).toBe(3);
  });

  it.each([0, 1])("換段時畫面頓了半秒：音樂對回來一次就好（回報快 %d 秒）", (ahead) => {
    const { seen, jumps } = listen(talk, ahead, 5, { clock: (time) => (time < 2 ? time : time < 2.5 ? 2 : time - 0.5) });
    expect(worst(seen.slice(-60))).toBeLessThan(0.25);
    expect(jumps).toBe(2);
  });
});

describe("PreviewSounds：按下播放的那一刻", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("影片的聲音調過才接到 Web Audio（接上就拆不掉）；有變聲才載入，上次沒載起來的再試一次", async () => {
    const wired: unknown[] = [];
    const node = { gain: { value: 1 }, connect: (next: unknown) => next };
    const load = vi.fn(() => Promise.reject(new Error("offline")));
    vi.stubGlobal("location", { href: "https://example.com/cut/" });
    vi.stubGlobal("window", {
      AudioContext: class {
        destination = node;
        audioWorklet = { addModule: load };
        resume = () => Promise.resolve();
        createGain = () => ({ ...node, gain: { value: 1 } });
        createMediaElementSource(element: unknown) {
          wired.push(element);
          return node;
        }
      },
    });
    const [player, video, onFail] = [new FakePlayer(), new FakePlayer(), vi.fn()];
    const sounds = new PreviewSounds([player] as unknown as HTMLAudioElement[], video as unknown as HTMLVideoElement, onFail);
    const settle = () => new Promise((resolve) => setTimeout(resolve));
    sounds.unlock({ adjusted: false, voiced: false });
    expect([wired, load.mock.calls.length]).toEqual([[player], 0]);
    sounds.unlock({ adjusted: true, voiced: true });
    sounds.unlock({ adjusted: true, voiced: true });
    expect([wired, load.mock.calls.length]).toEqual([[player, video], 1]);
    await settle();
    expect(onFail).toHaveBeenCalledTimes(1);
    sounds.unlock({ adjusted: true, voiced: true });
    await settle();
    expect([load.mock.calls.length, onFail.mock.calls.length]).toEqual([2, 2]);
  });
});

describe("預覽要用的聲音", () => {
  it("聲音軌的每一段都帶著用途；主畫面每一段的音量另外拿（靜音的軌道是 0）", () => {
    let doc = movie([4, 6]);
    doc = edit(
      doc,
      ...soundCommands(doc, "song", 0, 10, { role: BACKGROUND_MUSIC_ROLE, volume: 0.3 }),
      ...soundCommands(doc, "talk", 1, 2, { track: "talk", role: NARRATION_ROLE }),
      ...soundCommands(doc, "ding", 2, 1, { track: "sfx", role: SOUND_EFFECT_ROLE }),
      { type: "set_clip_volume", clipId: "clip-2", volume: 0.5 },
    );
    expect(trackSounds(viewOf(doc)).map((item) => [item.clipId, item.role, item.volume])).toEqual([["song", "music", 0.3], ["talk", "voice", 1], ["ding", "effect", 1]]);
    expect([...mainSounds(viewOf(doc))]).toEqual([["clip-1", { volume: 1, voice: null }], ["clip-2", { volume: 0.5, voice: null }]]);
    const muted = { ...doc, tracks: (doc.tracks as Array<{ id: string }>).map((track) => (track.id === "video-main" ? { ...track, muted: true } : track)) } as typeof doc;
    expect([...mainSounds(viewOf(muted)).values()].map(({ volume }) => volume)).toEqual([0, 0]);
  });

  it("變聲：影片、旁白選了哪一種都帶著；檔案裡寫在音樂上的不理它", () => {
    let doc = movie([4, 6]);
    doc = edit(doc, ...soundCommands(doc, "song", 0, 10, { role: BACKGROUND_MUSIC_ROLE }), ...soundCommands(doc, "talk", 1, 2, { track: "talk", role: NARRATION_ROLE }));
    doc = edit(doc, { type: "set_clip_own", clipId: "clip-2", patch: { voice: "robot" } }, { type: "set_clip_own", clipId: "talk", patch: { voice: "deep" } });
    const byHand = { ...doc, tracks: (doc.tracks as Array<{ clips: Array<{ id: string }> }>).map((track) => ({ ...track, clips: track.clips.map((clip) => (clip.id === "song" ? { ...clip, cut: { voice: "cute" } } : clip)) })) } as typeof doc;
    expect([...mainSounds(viewOf(byHand)).values()].map(({ voice }) => voice)).toEqual([null, "robot"]);
    expect(trackSounds(viewOf(byHand)).map(({ clipId, voice }) => [clipId, voice])).toEqual([["song", undefined], ["talk", "deep"]]);
  });
});

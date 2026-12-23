import { afterEach, describe, expect, it, vi } from "vitest";
import { FakePlayer } from "./testing";
import { TimeKeeper } from "./timeKeeper";

afterEach(() => vi.restoreAllMocks());

const FRAME = 1 / 60;

/**
 * 放 seconds 秒，每格都叫它跟上。clock：實際過了幾秒時，播放頭在第幾秒；null 是換段中，那幾格不會呼叫。
 * 回傳每一格差幾秒（正的是慢了）、每次跳轉在第幾秒。waits：跑到前面就停下來等（子母畫面）。
 */
function run(player: FakePlayer, seconds: number, { clock = (now) => now, waits = false, rate = 1 }: { clock?: (now: number) => number | null; waits?: boolean; rate?: number } = {}) {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now * 1000);
  player.readyState = 4;
  player.playbackRate = rate;
  const keeper = new TimeKeeper(player as unknown as HTMLMediaElement, waits);
  const late: number[] = [], jumps: number[] = [];
  for (let frame = 0; frame < seconds * 60; frame += 1) {
    const time = clock(now), before = player.jumps;
    if (time !== null) {
      keeper.follow(time * rate);
      if (keeper.hold) player.pause();
      else void player.play();
    }
    if (player.jumps > before) jumps.push(now);
    late.push(((time ?? NaN) * rate) - player.heard);
    player.pass(FRAME);
    now += FRAME;
  }
  /** 從第幾秒之後，最多差幾秒。 */
  const worst = (from: number, to = seconds) => Math.max(...late.slice(from * 60, to * 60).filter((one) => !Number.isNaN(one)).map(Math.abs));
  return { late, jumps, worst };
}

/** 播到第 at 秒時畫面頓住 wait 秒；gone：頓住時不呼叫（換段中）。 */
const stall = (at: number, wait: number, gone = false) => (now: number) => (now < at ? now : now < at + wait ? (gone ? null : at) : now - wait);

describe("TimeKeeper：跟著播放頭", () => {
  it("一般的播放器：跳過去一次就好", () => {
    const { jumps, worst } = run(new FakePlayer(), 20);
    expect([jumps.length, worst(0.2) < 0.25]).toEqual([1, true]);
  });

  it("回報的時間比實際快一秒：不會以為對不上", () => {
    const { jumps, worst } = run(new FakePlayer({ ahead: 1 }), 20);
    expect([jumps.length, worst(0.2) < 0.25]).toEqual([1, true]);
  });

  it.each([0.4, 0.6, 1, 2.5])("跳一次要 %d 秒：連兩次都慢，第三次就先往前多跳，之後都對得上", (takes) => {
    const { jumps, worst } = run(new FakePlayer({ jumpTakes: () => takes }), 30);
    expect(jumps).toHaveLength(3);
    expect(worst(3 * takes + 0.2)).toBeLessThan(0.1);
  });

  it("手機剛要出聲、慢了半拍：再跳一次就好，不會以為每次都要多跳", () => {
    const { jumps, worst } = run(new FakePlayer({ wakes: 0.6 }), 20);
    expect([jumps.length, worst(1) < 0.25]).toEqual([2, true]);
  });

  it("跳得慢、回報又快一秒：一樣三次就對上", () => {
    const { jumps, worst } = run(new FakePlayer({ ahead: 1, jumpTakes: () => 0.6 }), 30);
    expect([jumps.length, worst(2) < 0.25]).toEqual([3, true]);
  });

  it.each([0, 3, 5, 7, 9])("子母畫面的關鍵影格隔 10 秒、離得越遠跳得越久，從第 %d 秒開始：最多三次就對上，跳過頭就停下來等", (from) => {
    const { jumps, worst } = run(new FakePlayer({ jumpTakes: (to) => 0.1 + (to % 10) * 0.13 }), 40, { clock: (now) => now + from, waits: true });
    expect(jumps.length).toBeLessThanOrEqual(3);
    expect(worst(5)).toBeLessThan(0.25);
  });

  it("沒有索引的音樂檔，越後面跳得越久：一樣三次就對上", () => {
    const { jumps, worst } = run(new FakePlayer({ jumpTakes: (to) => to * 0.01 }), 60, { clock: (now) => now + 60 });
    expect(jumps).toHaveLength(3);
    expect(worst(3)).toBeLessThan(0.25);
  });

  it("怎麼跳都對不上：隔久一點再試，大部分時間讓它順順地放", () => {
    // 每次都比上次多花 0.3 秒：多跳多少都不夠。
    let turn = 0;
    const { jumps } = run(new FakePlayer({ jumpTakes: () => 0.3 * (turn += 1) }), 60);
    expect(jumps.length).toBeLessThanOrEqual(9);
    expect(jumps.at(-1)! - jumps.at(-2)!).toBeGreaterThan(6);
  });

  it.each([false, true])("畫面頓了 0.6 秒（換段中：%s）：聲音等畫面動了再跳回來，只跳一次", (gone) => {
    const { jumps, worst } = run(new FakePlayer(), 10, { clock: stall(3, 0.6, gone) });
    expect(jumps).toHaveLength(2);
    expect(jumps[1]).toBeGreaterThan(3.59);
    expect(worst(3.8)).toBeLessThan(0.25);
  });

  it("子母畫面跟著畫面一起停：不用跳，跳得很慢的影片才不會越跳越慢。停完剛好接上", () => {
    for (const ahead of [0, 1]) {
      const { jumps, worst } = run(new FakePlayer({ ahead, jumpTakes: (to) => (to > 1 ? 1.5 : 0) }), 20, { clock: stall(3, 0.6), waits: true });
      expect([jumps.length, worst(0) < 0.25, worst(5) < 0.05]).toEqual([1, true, true]);
    }
    // 本來慢一點點的，趁畫面停著追上來。
    expect(run(new FakePlayer({ jumpTakes: () => 0.2 }), 10, { clock: stall(3, 0.6), waits: true }).worst(5)).toBeLessThan(0.05);
  });

  it("子母畫面：使用者往回跳就馬上跟過去，不是停下來等", () => {
    const { jumps, worst } = run(new FakePlayer(), 12, { clock: (now) => (now < 5 ? now : now - 4), waits: true });
    expect(jumps).toHaveLength(2);
    expect(worst(5.2)).toBeLessThan(0.25);
  });

  it("一直換段、每次都頓一下：每次都對回來，不會當成播放器有問題就放著不管", () => {
    // 每 1.5 秒頓 0.4 秒。
    const clock = (now: number) => Math.floor(now / 1.9) * 1.5 + Math.min(1.5, now % 1.9);
    const { late, jumps } = run(new FakePlayer(), 60, { clock });
    expect(Math.max(...late.map(Math.abs))).toBeLessThan(0.7);
    // 每次換段後半秒，都已經對上了。
    for (let turn = 1; turn < 30; turn += 1) expect(Math.abs(late[Math.round((turn * 1.9 + 0.5) * 60)]!)).toBeLessThan(0.25);
    expect(jumps.length).toBeLessThanOrEqual(33);
  });

  it("使用者跳到別的地方：馬上跟過去，就算剛才一直對不上、還在等", () => {
    let turn = 0;
    const waiting = run(new FakePlayer({ jumpTakes: () => 0.3 * (turn += 1) }), 32, { clock: (now) => (now < 31 ? now : now + 30) });
    expect(waiting.jumps.at(-2)).toBeLessThan(21);
    expect(waiting.jumps.at(-1)).toBeCloseTo(31, 1);
    const back = run(new FakePlayer(), 10, { clock: (now) => (now < 5 ? now : now - 1) });
    expect(back.jumps).toHaveLength(2);
    expect(back.jumps[1]).toBeCloseTo(5, 1);
  });

  it("還在跳的時候又換地方：等這次跳完再跳到最新的位置", () => {
    // 一路拖著播放頭往後：每一格都換地方。
    const { jumps, worst } = run(new FakePlayer({ jumpTakes: () => 0.2 }), 6, { clock: (now) => (now < 2 ? now : now < 3 ? 2 + (now - 2) * 30 : now + 29) });
    expect(jumps.length).toBeLessThanOrEqual(8);
    expect(worst(3.5)).toBeLessThan(0.25);
  });

  it("快兩倍放、回報又快一秒：最遠能放到哪也要照兩倍算", () => {
    const { jumps, worst } = run(new FakePlayer({ ahead: 1 }), 20, { rate: 2 });
    expect([jumps.length, worst(0.2) < 0.25]).toEqual([1, true]);
  });

  it("先停在要開始的地方，輪到它才放：不用再跳；停很久也一樣。同一個位置不重複跳", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now * 1000);
    const player = new FakePlayer({ ahead: 1 });
    player.readyState = 4;
    const keeper = new TimeKeeper(player as unknown as HTMLMediaElement);
    expect(keeper.ready).toBe(false);
    for (; now < 30; now += FRAME) {
      keeper.place(16);
      player.pass(FRAME);
    }
    expect([keeper.ready, player.jumps, player.heard]).toEqual([true, 1, 16]);
    now += 300;
    void player.play();
    for (let time = 16; time < 26; time += FRAME, now += FRAME) {
      keeper.follow(time);
      player.pass(FRAME);
    }
    expect([player.jumps, Math.abs(player.heard - 26) < 0.25]).toEqual([1, true]);
    // 停下來一定要重新對準那一格。
    player.pause();
    keeper.place(26);
    expect([player.jumps, player.heard]).toEqual([2, 26]);
  });

  it("先停好了、輪到它時手機慢半拍才出聲：再跳一次就好，停著等的時間不算在「跳一次要多久」", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now * 1000);
    const player = new FakePlayer({ wakes: 0.6 });
    player.readyState = 4;
    const keeper = new TimeKeeper(player as unknown as HTMLMediaElement);
    keeper.place(16);
    for (; now < 9; now += FRAME) player.pass(FRAME);
    const late: number[] = [];
    for (let time = 16; time < 26; time += FRAME, now += FRAME) {
      keeper.follow(time);
      void player.play();
      late.push(Math.abs(time - player.heard));
      player.pass(FRAME);
    }
    expect([player.jumps, Math.max(...late.slice(60)) < 0.25]).toEqual([2, true]);
  });

  it("量過要多跳多少之後，停下來再放：多跳那麼多，一次就對上", () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now * 1000);
    const player = new FakePlayer({ jumpTakes: () => 1 });
    player.readyState = 4;
    const keeper = new TimeKeeper(player as unknown as HTMLMediaElement);
    const play = (from: number, to: number) => {
      for (let time = from; time < to; time += FRAME, now += FRAME) {
        keeper.follow(time);
        void player.play();
        player.pass(FRAME);
      }
    };
    play(0, 10);
    const before = player.jumps;
    player.pause();
    keeper.place(10);
    play(10, 20);
    // 停下來那一次、放起來再對一次。
    expect(player.jumps - before).toBe(2);
    expect(Math.abs(player.heard - 20)).toBeLessThan(0.1);
  });

  it("一直跳不準的播放器停下來再放：重新來過，停著等的時間不會被當成跳一次要那麼久", () => {
    let now = 0, turn = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now * 1000);
    // 跳一次的時間越來越久，後來又變快了。
    const player = new FakePlayer({ jumpTakes: () => ((turn += 1) < 6 ? 0.3 * turn : 0.4) });
    player.readyState = 4;
    const keeper = new TimeKeeper(player as unknown as HTMLMediaElement);
    let ahead = 0;
    const play = (from: number, to: number) => {
      for (let time = from; time < to; time += FRAME, now += FRAME) {
        keeper.follow(time);
        void player.play();
        player.pass(FRAME);
        ahead = Math.max(ahead, player.heard - time);
      }
    };
    play(0, 12);
    player.pause();
    keeper.place(12);
    now += 60;
    ahead = 0;
    play(12, 22);
    // 學到的是多跳 1.5 秒；把停著的一分鐘算進去的話會多跳 3 秒。
    expect(ahead).toBeLessThan(2);
    expect(Math.abs(player.heard - 22)).toBeLessThan(0.25);
  });

  it("隔很久又跳不準：重新算，不會因為很久以前跳不準過就慢慢來", () => {
    // 每 20 秒頓一下、跳一次要的時間又多 0.5 秒。
    let now = 0;
    const clock = (time: number) => { now = time; return time - Math.floor(time / 20) * 0.6 - Math.max(0, Math.min(0.6, (time % 20) - 19.4)); };
    const { worst } = run(new FakePlayer({ jumpTakes: () => 0.4 + 0.5 * Math.floor(now / 20) }), 100, { clock });
    for (let turn = 0; turn < 5; turn += 1) expect(worst(turn * 20 + 9, turn * 20 + 19)).toBeLessThan(0.25);
  });

  it("量到很離譜的時間（切到別的 App 再回來）：最多多跳 3 秒", () => {
    let turn = 0;
    const { late } = run(new FakePlayer({ jumpTakes: () => ((turn += 1) < 3 ? 8 : 0.1) }), 60);
    expect(Math.min(...late)).toBeGreaterThan(-3.2);
    expect(Math.abs(late.at(-1)!)).toBeLessThan(0.25);
  });

  it("換了檔案：跳一次要多久重新量，不會照上一個檔案多跳", () => {
    let takes = 1;
    const player = new FakePlayer({ jumpTakes: () => takes });
    player.readyState = 4;
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now * 1000);
    const keeper = new TimeKeeper(player as unknown as HTMLMediaElement);
    const play = (seconds: number) => {
      for (const end = now + seconds; now < end; now += FRAME) {
        keeper.follow(now);
        void player.play();
        player.pass(FRAME);
      }
    };
    play(5);
    takes = 0.05;
    keeper.reset(true);
    play(FRAME / 2);
    expect(Math.abs(player.heard - now)).toBeLessThan(0.1);
    // 同一個檔案換一段：記得上次量到的。
    takes = 1;
    keeper.reset();
    play(8);
    keeper.reset();
    const before = player.jumps;
    play(5);
    expect(player.jumps - before).toBe(1);
    expect(Math.abs(player.heard - now)).toBeLessThan(0.1);
  });
});

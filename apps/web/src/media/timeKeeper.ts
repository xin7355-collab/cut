/** 和播放頭差多少秒以上才重新對時間：太小會一直跳針（換段時影片要跳轉一下），太大會聽得出、看得出對不上。 */
const DRIFT_SECONDS = 0.25;
/** 播放頭多久沒動算畫面頓住了：有的瀏覽器隔一下才更新一次時間，太短會誤判。 */
const STALL_SECONDS = 0.15;
/** 跳完之後看多久，才知道有沒有跳準。 */
const SETTLED_MS = 3000;
/** 跳完之後最多等它多久才開始動（手機剛要出聲時會慢半拍）。 */
const WAKE_MS = 1500;
/** 最多先往前多跳幾秒。 */
const MAX_LEAD_SECONDS = 3;

/** 連續 misses 次沒跳準之後，至少隔多久才再跳：前三次馬上再試，之後 2、4、8 秒……最多 16 秒。 */
const patience = (misses: number) => (misses < 3 ? 0 : Math.min(16_000, 1000 * 2 ** (misses - 2)));

interface Jump {
  /** 跳到檔案的第幾秒，其中多跳了幾秒。 */
  to: number;
  lead: number;
  /** 什麼時候跳的；什麼時候跳完、開始放（null：還沒）。 */
  at: number;
  landed: number | null;
}

/**
 * 讓一個播放器（背景音樂、旁白、子母畫面）跟著播放頭。讀到檔頭之後才能用：在那之前設 currentTime，WebKit 會停在那一秒不動。
 *
 * 只比「差多少就跳過去」的話，有的播放器永遠對不上、一直重跳：聲音斷斷續續、畫面一格一格。
 * - 回報的時間比實際快：聲音接到 Web Audio 時，WebKitGTK 實測快 0.6～1 秒。所以記住最遠只可能放到哪，回報超過的不算。
 * - 跳轉本身就很久：關鍵影格隔 10 秒的影片，跳一次要 1 秒，跳完又慢了 1 秒。所以量跳一次要多久，連兩次都慢就先往前多跳這麼多
 *   （只慢一次的，多半是手機剛要出聲、慢了半拍，再跳一次就好）。
 * - 還有不知道的情況：一直跳不準就隔久一點再試。慢一點點，比斷斷續續好。
 */
export class TimeKeeper {
  /** 跑到前面去了，先停著等畫面追上來（只有 waits 才會）。 */
  hold = false;
  /** 現在最遠可能放到檔案的第幾秒。 */
  private reach = 0;
  private last: Jump | null = null;
  /** 停著時對準的那一秒；放起來就不算數了。 */
  private placed: number | null = null;
  /** 播放頭跳到別的地方去了，還沒跟過去。 */
  private away = false;
  /** 上次要它放到第幾秒、那是什麼時候、播放頭停住幾秒了。 */
  private target = 0;
  private checked = 0;
  private still = 0;
  /** 上次跳一次花了多久（檔案的秒數）、現在要先多跳多少、連續幾次沒跳準。 */
  private cost = 0;
  private lead = 0;
  private misses = 0;

  /** waits：跑到前面時停下來等，不往回跳。聲音不要用：停了再放，iPhone 上可能慢半拍，也可能把影片擠掉。 */
  constructor(private readonly element: HTMLMediaElement, private readonly waits = false) {}

  /** 已經跳到要放的地方了：在那之前出聲會冒出別的段落。 */
  get ready(): boolean {
    return this.last !== null;
  }

  /** 換一段、停下來過：從頭對。換了檔案的話，跳一次要多久也要重新量。 */
  reset(newFile = false): void {
    this.last = null;
    this.placed = null;
    if (newFile) this.cost = this.lead = 0;
  }

  /** 停著：剛好停在檔案的第 target 秒。 */
  place(target: number): void {
    // 檔案比片段短時永遠跳不到要求的位置：比的是上次要求的，不是現在的位置。
    if (this.placed !== null && Math.abs(this.placed - target) <= 0.001) return;
    this.misses = 0;
    this.jump(target, 0);
    this.placed = target;
  }

  /** 放著：讓它放到檔案的第 target 秒，已經在附近就不動。每次更新播放頭都要呼叫。 */
  follow(target: number): void {
    const { element, last } = this;
    const now = performance.now();
    // 剛從停著的地方開始放：停了多久都不算。
    const passed = this.placed === null ? ((now - this.checked) / 1000) * element.playbackRate : 0;
    const moved = target - this.target;
    this.away ||= moved < -0.02 || moved > passed + DRIFT_SECONDS;
    this.still = Math.abs(moved) < 1e-4 ? this.still + passed : 0;
    this.checked = now;
    this.target = target;
    this.placed = null;
    // 還在跳轉時 currentTime 不準；這時候再跳，前一次就白跳了。等跳完再說。
    if (last && element.seeking) return;
    if (!last || this.away) {
      this.misses = 0;
      this.leap(target);
      return;
    }
    if (!element.paused) this.reach += passed;
    const at = Math.min(element.currentTime, this.reach);
    last.landed ??= now;
    const since = now - last.landed;
    // 跳一次要多久：跳轉本身，加上跳完多久才真的動起來。停著時跳的會連等的時間都算進去，沒關係：
    // 連兩次沒跳準才會用到這個數字，那時已經重新量過了。
    if (since < SETTLED_MS) this.cost = Math.min(MAX_LEAD_SECONDS, ((last.landed - last.at) / 1000) * element.playbackRate + this.reach - at);
    const late = target - at;
    const stalled = this.still > STALL_SECONDS;
    if (this.waits) {
      this.hold = late < 0 && (stalled || this.hold || late < -DRIFT_SECONDS);
      if (this.hold) return;
    }
    if (Math.abs(late) <= DRIFT_SECONDS) {
      if (since > SETTLED_MS) this.misses = 0;
      return;
    }
    // 畫面還停著、播放器還沒動起來：等動了再對，不然只是一直白跳。
    if (stalled || (at < last.to + 0.02 && since < WAKE_MS)) return;
    // 沒跳準才要忍耐；是畫面頓住害的，就馬上對回來。
    if (Math.abs(this.cost - last.lead) > DRIFT_SECONDS) {
      if (since < patience(this.misses)) return;
      this.misses += 1;
    }
    this.leap(target);
  }

  /** 放著的時候跳：跳完還是會慢的話，先往前多跳。 */
  private leap(target: number): void {
    this.lead = this.misses > 1 ? this.cost : Math.min(this.lead, this.cost);
    this.jump(target, this.lead);
  }

  private jump(target: number, lead: number): void {
    const to = target + lead, now = performance.now();
    this.element.currentTime = to;
    this.reach = to;
    this.last = { to, lead, at: now, landed: null };
    this.target = target;
    this.checked = now;
    this.still = 0;
    this.away = false;
    this.hold = false;
  }
}

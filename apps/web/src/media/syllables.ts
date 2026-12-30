/**
 * 一邊聽一邊數音節：中文一個字就是一個音節，聲音每唸一個字會鼓一下。純計算，Node 可測。
 *
 * 提詞機用它知道唸了幾個字。只看「講了幾秒」不行：同一個人忽快忽慢，秒數差兩成五，數音節只差一成（DECISIONS.md「提詞機」）。
 * 相鄰的兩個字中間沒什麼變小聲（「你要」「然而」）會數成一下，所以平均一下是 1.2 個字左右，每個人差一點，由 prompter.ts 學。
 */

/** 每 10 毫秒一筆。 */
export interface SoundFrame {
  /** 有人在講話，不是房間裡的雜音。 */
  talking: boolean;
  /** 剛唸完一個音節。 */
  beat: boolean;
}

export const FRAME = 0.01;
/** 母音最響的地方。鞋子、桌子的低頻、風扇和齒音的高頻都壓小。 */
const CENTER = 550;
const WIDTH = 0.5;
/** 用前後各 60 毫秒的高斯平滑：一個字裡的小抖動不能算成兩個。 */
const BLUR = [0.0561, 0.1353, 0.278, 0.4868, 0.7261, 0.9231, 1, 0.9231, 0.7261, 0.4868, 0.278, 0.1353, 0.0561];
const BLUR_SUM = BLUR.reduce((sum, value) => sum + value, 0);
/** 掉下去（再上來）這麼多分貝才算下一個音節。 */
const DIP = 1;

/** 只留中間那一段聲音的濾波器（常見的二階帶通）。 */
class Band {
  readonly #gain: number;
  readonly #back1: number;
  readonly #back2: number;
  #x1 = 0;
  #x2 = 0;
  #y1 = 0;
  #y2 = 0;

  constructor(rate: number) {
    const angle = (2 * Math.PI * CENTER) / rate;
    const alpha = Math.sin(angle) / (2 * WIDTH);
    this.#gain = alpha / (1 + alpha);
    this.#back1 = (-2 * Math.cos(angle)) / (1 + alpha);
    this.#back2 = (1 - alpha) / (1 + alpha);
  }

  run(x: number): number {
    const y = this.#gain * (x - this.#x2) - this.#back1 * this.#y1 - this.#back2 * this.#y2;
    this.#x2 = this.#x1;
    this.#x1 = x;
    this.#y2 = this.#y1;
    this.#y1 = y;
    return y;
  }
}

/** 聲音 → 每 10 毫秒的力道。 */
export class SoundPower {
  readonly #bands: readonly Band[];
  readonly #size: number;
  #sum = 0;
  #count = 0;

  constructor(rate: number) {
    this.#bands = [new Band(rate), new Band(rate)];
    this.#size = Math.round(rate * FRAME);
  }

  push(samples: Float32Array): number[] {
    const powers: number[] = [];
    for (const sample of samples) {
      const heard = this.#bands.reduce((value, band) => band.run(value), sample);
      this.#sum += heard * heard;
      this.#count += 1;
      if (this.#count < this.#size) continue;
      powers.push(this.#sum / this.#size);
      this.#sum = 0;
      this.#count = 0;
    }
    return powers;
  }
}

/** 每 10 毫秒的力道 → 有沒有在講話、數到音節了沒。 */
export class SyllableCounter {
  readonly #recent: number[] = [];
  #loud = 0;
  /** 最近 8 秒，每 0.1 秒最小聲的時候。 */
  readonly #quietest: number[] = [];
  #frames = 0;
  #rising = true;
  #top = -Infinity;
  #low = Infinity;
  #spoken = false;

  hear(power: number): SoundFrame {
    // 第一筆：當作之前都一樣大聲。從 0 爬上來的話，會以為房間很安靜，把接下來 8 秒的雜音都當成有人在講話。
    if (!this.#recent.length) this.#recent.push(...BLUR.map(() => power));
    this.#recent.push(power);
    this.#recent.shift();
    const level = Math.sqrt(this.#recent.reduce((sum, value, index) => sum + value * BLUR[index]!, 0) / BLUR_SUM);
    const talking = level > this.#threshold(level);
    return { talking, beat: this.#count(20 * Math.log10(level + 1e-6), talking) };
  }

  /** 門檻跟著聲音走：手機拿遠拿近、房間吵不吵差很多，固定的門檻不是一直捲就是不會動。 */
  #threshold(level: number): number {
    this.#loud = Math.max(level, this.#loud * 0.5 ** (FRAME / 6));
    if (this.#frames % 10 === 0) this.#quietest.push(level);
    else this.#quietest.push(Math.min(level, this.#quietest.pop()!));
    if (this.#quietest.length > 80) this.#quietest.shift();
    this.#frames += 1;
    // 最近 8 秒最小聲的時候就是房間裡的雜音（太短的話，一口氣講很長時沒有安靜的時候，會把講話聲當成雜音）。一直差不多大聲的（電風扇、冷氣）不會比自己大多少，就不會當成有人在講話。
    // 不另外訂「至少要多大聲」：訂了的話，手機拿遠一點、講話小聲一點就完全不會動。0.0003 只是擋掉數字的零頭。
    return Math.max(0.0003, this.#loud * 0.08, Math.min(...this.#quietest) * 2.5);
  }

  /** 鼓起來再掉下去就是一下。要鼓起來的時候有人在講話才算。 */
  #count(decibels: number, talking: boolean): boolean {
    if (this.#rising) {
      if (decibels > this.#top) {
        this.#top = decibels;
        this.#spoken = talking;
      } else if (decibels < this.#top - DIP) {
        this.#rising = false;
        this.#low = decibels;
        return this.#spoken;
      }
    } else if (decibels < this.#low) {
      this.#low = decibels;
    } else if (decibels > this.#low + DIP) {
      this.#rising = true;
      this.#top = decibels;
      this.#spoken = talking;
    }
    return false;
  }
}

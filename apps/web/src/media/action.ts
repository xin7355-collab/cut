import type { Grey, Motion } from "./motion";

/**
 * 畫面裡有多少東西自己在動（小孩跑來跑去、海浪、車子），鏡頭自己的移動不算。純計算，Node 可測。
 * 做法：把前一格照鏡頭的移動對齊到這一格，還是對不起來的就是東西在動。
 */

/** 隔這麼久比一次（秒）：太近的兩格看起來都差不多，60 格的影片還會比 30 格的少一半。 */
const GAP = 0.1;
/** 接著看的兩格隔超過這麼久（中間看不出鏡頭怎麼動）：從頭來過。 */
const LOST = 0.3;

/** 每隔一小段時間，畫面裡有多少東西在動（灰階差，0～255）。 */
export interface ActionTrack {
  times: Float64Array;
  values: Float32Array;
}

/** 從起點到現在，畫面怎麼移動：先繞中心轉、縮放，再移動（單位是畫面寬度）。 */
interface Move {
  x: number;
  y: number;
  cos: number;
  sin: number;
}

const STAY: Move = { x: 0, y: 0, cos: 1, sin: 0 };

/** 先照 move 移動，再照這一格的 motion 移動。cos、sin 已經乘上縮放。 */
function moved(move: Move, { x, y, angle, scale }: Motion): Move {
  const [cos, sin] = [Math.cos(angle) * scale, Math.sin(angle) * scale];
  return {
    x: cos * move.x - sin * move.y + x, y: sin * move.x + cos * move.y + y,
    cos: cos * move.cos - sin * move.sin, sin: sin * move.cos + cos * move.sin,
  };
}

/** before 照 move 對齊到 after 之後，每個像素平均差多少（均方根）；整體變亮、變暗（自動曝光）不算。 */
function leftOver(before: Grey, after: Grey, move: Move): number {
  const { width, height } = after;
  const size = move.cos ** 2 + move.sin ** 2;
  const [middleX, middleY] = [(width - 1) / 2, (height - 1) / 2];
  let [count, sum, squares] = [0, 0, 0];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [dx, dy] = [x - middleX - move.x * width, y - middleY - move.y * width];
      const fromX = (move.cos * dx + move.sin * dy) / size + middleX;
      const fromY = (move.cos * dy - move.sin * dx) / size + middleY;
      const [left, top] = [Math.floor(fromX), Math.floor(fromY)];
      // 前一格沒拍到的邊邊沒得比。
      if (left < 0 || top < 0 || left + 1 >= width || top + 1 >= height) continue;
      const at = top * width + left;
      const [shareX, shareY] = [fromX - left, fromY - top];
      const light = (before.pixels[at]! * (1 - shareX) + before.pixels[at + 1]! * shareX) * (1 - shareY)
        + (before.pixels[at + width]! * (1 - shareX) + before.pixels[at + width + 1]! * shareX) * shareY;
      const change = after.pixels[y * width + x]! - light;
      count += 1;
      sum += change;
      squares += change * change;
    }
  }
  return count ? Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2)) : NaN;
}

export class ActionLog {
  private readonly times: number[] = [];
  private readonly values: number[] = [];
  /** 拿來比的那一格，和從那一格到最近看的一格之間鏡頭怎麼動。 */
  private start: { time: number; picture: Grey; move: Move } | null = null;
  private latest = 0;

  /** 看到新的一格（縮小的灰階圖）。motion：跟上一次給的那格比，鏡頭怎麼動；看不出來、第一格是 null。 */
  add(time: number, picture: Grey, motion: Motion | null): void {
    const { start } = this;
    if (!start || !motion || time - this.latest > LOST) {
      this.start = { time, picture, move: STAY };
    } else {
      start.move = moved(start.move, motion);
      if (time - start.time >= GAP - 1e-6) {
        this.times.push(time);
        this.values.push(leftOver(start.picture, picture, start.move));
        this.start = { time, picture, move: STAY };
      }
    }
    this.latest = time;
  }

  get track(): ActionTrack {
    return { times: Float64Array.from(this.times), values: Float32Array.from(this.values) };
  }
}

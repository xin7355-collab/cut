import { ActionLog, type ActionTrack } from "./action";
import { difference, thumbnailOf } from "./follow";
import type { SmallPicture, Watcher } from "./footage";
import { greyOf, motionBetween, pyramidOf, type Pyramid } from "./motion";
import type { CameraTrack } from "./steady";

/** 高速錄影（一秒 120、240 格）相鄰兩格幾乎一樣：隔著看，中間的照時間平均分，不用多算好幾倍。 */
const LEAST_GAP = 1 / 65;
/** 看不出鏡頭怎麼動、整張畫面又平均差這麼多（0～255）：影片在這裡換了鏡頭。同一個鏡頭裡最多差二十幾。 */
const CUT_LEVEL = 20;

/** 一格一格看過去，記下鏡頭怎麼動（防手震用），順便記下畫面裡有多少東西在動。純計算，Node 可測。 */
export class CameraLog implements Watcher {
  private readonly times: number[] = [];
  private readonly x: number[] = [];
  private readonly y: number[] = [];
  private readonly angle: number[] = [];
  private readonly cuts: number[] = [];
  private readonly movers = new ActionLog();
  private ratio = 1;
  /** 上一次看的那一格：第幾格、縮小的圖、判斷換鏡頭的縮圖。 */
  private last: { index: number; pyramid: Pyramid; thumb: Uint8Array } | null = null;

  wants(time: number): boolean {
    const { times } = this;
    if (times.length && time <= times.at(-1)!) return false;
    times.push(time);
    this.x.push(0);
    this.y.push(0);
    this.angle.push(0);
    return !this.last || time - times[this.last.index]! >= LEAST_GAP;
  }

  look(time: number, { width, height, pixels }: SmallPicture): void {
    const index = this.times.length - 1;
    const pyramid = pyramidOf(greyOf(pixels, width, height));
    const thumb = thumbnailOf({ pixels, width, height }, width);
    this.ratio = height / width;
    const { last } = this;
    this.last = { index, pyramid, thumb };
    const motion = last && motionBetween(last.pyramid, pyramid);
    // 縮成四分之一就夠了：看得到人在動，又不會因為鏡頭的移動差了零點幾個像素就算成有東西在動。
    this.movers.add(time, pyramid[Math.min(2, pyramid.length - 1)]!, motion);
    if (!last) return;
    if (!motion && difference(last.thumb, thumb) > CUT_LEVEL) {
      this.cuts.push(index);
      return;
    }
    const start = this.times[last.index]!;
    for (let at = last.index + 1; at <= index; at += 1) {
      const share = (this.times[at]! - this.times[at - 1]!) / (time - start);
      this.x[at] = (motion?.x ?? NaN) * share;
      this.y[at] = (motion?.y ?? NaN) * share;
      this.angle[at] = (motion?.angle ?? NaN) * share;
    }
  }

  get action(): ActionTrack {
    return this.movers.track;
  }

  get track(): CameraTrack {
    const { ratio, cuts } = this;
    return { times: Float64Array.from(this.times), x: Float64Array.from(this.x), y: Float64Array.from(this.y), angle: Float64Array.from(this.angle), cuts: [...cuts], ratio };
  }
}

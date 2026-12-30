import type { MosaicSpan } from "@cut/project-adapter";
import { between, LEAST_GAP, type Studied } from "./faceWatch";
import type { SmallPicture, Watcher } from "./footage";
import type { TracePoint } from "./faceTrace";
import type { Size } from "./placement";
import { SpotFollower, type Patch } from "./spot";

/**
 * 使用者在某一格框起來的東西（車牌、門牌），從那一格往後、往前各跟一次，變成一條路徑。純計算，Node 可測。
 * 哪幾格要解、怎麼倒著看在 mosaicScan.ts。
 */

/** 路徑上的一點：臉不會轉，框起來的東西會。 */
export interface PathPoint extends TracePoint {
  angle?: number;
}

/** 看多大的圖（長邊幾像素）：車牌比臉小，字也細，要大一點才跟得準。 */
export const SPOT_PICTURE = 960;
/** 找不到最多幾秒：再久就當作不見了，後面又出現的請使用者再框一次。 */
const KEEP = 3;
/** 停的地方補到下一格之前這麼多秒：下一格開始就不遮。 */
const JUST_BEFORE = 0.001;

/** 整個框都在畫面外面了（轉過的框用外接的範圍算）。 */
function outside({ x, y, width, height, angle = 0 }: PathPoint, size: Size): boolean {
  const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
  const [wide, high] = [width * size.width, height * size.height];
  const [reachX, reachY] = [(wide * cos + high * sin) / 2 / size.width, (wide * sin + high * cos) / 2 / size.height];
  return x + reachX < 0 || x - reachX > 1 || y + reachY < 0 || y - reachY > 1;
}

/** 往一個方向跟：一格一格給，換鏡頭、找不到太久就停（done）。 */
export class SpotTrail {
  readonly points: PathPoint[];
  readonly unsure: MosaicSpan[] = [];
  done = false;
  private readonly follower: SpotFollower;
  private readonly size: Size;
  /** 最後一次有把握的是第幾個點。 */
  private sure = 0;

  /** start：使用者框的那一格和框（佔畫面的比例）。 */
  constructor(start: PathPoint, private last: Studied) {
    const { width, height } = last.picture[0]!;
    this.size = { width, height };
    this.points = [start];
    this.follower = new SpotFollower(last.picture, { x: start.x * width, y: start.y * height, width: start.width * width, height: start.height * height, angle: start.angle ?? 0 });
  }

  step(time: number, now: Studied): void {
    if (this.done) return;
    const { camera, cut } = between(this.last, now);
    if (cut) {
      this.end(time - Math.sign(time - this.points.at(-1)!.time) * JUST_BEFORE);
      return;
    }
    const { patch, sure } = this.follower.step(this.last.picture, now.picture, camera);
    this.last = now;
    this.points.push(this.pointOf(time, patch));
    if (sure) {
      if (this.sure < this.points.length - 2) this.doubt(time);
      this.sure = this.points.length - 1;
    } else if (Math.abs(time - this.points[this.sure]!.time) > KEEP) this.end(time);
  }

  /** 跟到這一刻為止（until）；看到一半停的不用再叫。 */
  end(until: number): void {
    if (this.done) return;
    this.done = true;
    const { points } = this;
    if (this.sure === points.length - 1) {
      if (until !== points.at(-1)!.time) points.push({ ...points.at(-1)!, time: until });
      return;
    }
    // 走出畫面後沒有再回來：從整個看不到的那一刻起就不用遮了。
    const gone = points.findIndex((point, index) => index > this.sure && outside(point, this.size));
    if (gone >= 0) points.length = gone + 1;
    else if (until !== points.at(-1)!.time) points.push({ ...points.at(-1)!, time: until });
    this.doubt(points.at(-1)!.time);
  }

  /** 從最後一次有把握到這一刻，位置是猜的。 */
  private doubt(until: number): void {
    const from = this.points[this.sure]!.time;
    this.unsure.push([Math.min(from, until), Math.max(from, until)]);
  }

  private pointOf(time: number, { x, y, width, height, angle }: Patch): PathPoint {
    return { time, x: x / this.size.width, y: y / this.size.height, width: width / this.size.width, height: height / this.size.height, angle };
  }
}

/** 往前、往後各一條，接成一條；兩條的第一點都是使用者框的那一格。 */
export function joinTrails(back: SpotTrail | null, forward: SpotTrail): { points: PathPoint[]; unsure: MosaicSpan[] } {
  return { points: [...(back ? back.points.slice(1).reverse() : []), ...forward.points], unsure: [...(back?.unsure ?? []), ...forward.unsure] };
}

/** 一格一格收下來（倒著跟用：影片只能往前解，解完一小段再從後面看回來），或邊看邊跟。 */
export class SpotWatcher implements Watcher {
  readonly size = SPOT_PICTURE;
  private last = -Infinity;

  /** take：每一格怎麼處理；回傳 true 就不用再看了。 */
  constructor(private readonly take: (time: number, picture: SmallPicture) => boolean) {}

  done = false;

  wants(time: number): boolean {
    return !this.done && time - this.last >= LEAST_GAP;
  }

  look(time: number, picture: SmallPicture): void {
    this.last = time;
    this.done = this.take(time, picture);
  }
}

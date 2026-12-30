import { isTiny, lookAreas, type Face } from "./faces";
import { FaceTracer, type FaceTrace } from "./faceTrace";
import { difference, thumbnailOf } from "./follow";
import type { SmallPicture, Watcher } from "./footage";
import { greyOf, MOTION_SIZE, motionBetween, pyramidOf, type Motion, type Pyramid } from "./motion";
import type { Rect } from "./transitions";

/** 看多大的圖（長邊幾像素）：用 480～960 都試過，和看原圖找到的臉一樣多；再大只是每一格都比較慢。 */
export const FACE_PICTURE = 640;
/** 一秒最多看三十格：高速錄影（一秒 60、120 格）隔著看，中間的走直線。 */
export const LEAST_GAP = 0.03;
/** 隔多久給 AI 看一次。一秒三次：中間的每一格是跟著畫面走的，不是用猜的。 */
const LOOK_GAP = 0.32;
/** 看到很小的臉之後，接下來幾次每一小塊都看：多半是一群人，輪流看的話會漏掉一大半。 */
const CROWD_LOOKS = 6;
/** 最多幾次還沒算完：再多就先等。那幾格的小圖都要留著，太多會佔記憶體。 */
const MOST_WAITING = 2;
/** 看不出鏡頭怎麼動、整張畫面又平均差這麼多（0～255）：影片在這裡換了鏡頭（和 cameraLog.ts 同一個標準）。 */
const CUT_LEVEL = 20;

/** 看過的一格：算移動、判斷換鏡頭要用的。 */
export interface Studied {
  picture: Pyramid;
  thumb: Uint8Array;
}

/** 縮小的一格，換成算移動要用的樣子。 */
export function studied({ pixels, width, height }: SmallPicture): Studied {
  return { picture: pyramidOf(greyOf(pixels, width, height)), thumb: thumbnailOf({ pixels, width, height }, width) };
}

/** 算鏡頭怎麼動，用 MOTION_SIZE 以內的那幾張就夠了。 */
function smaller(picture: Pyramid): Pyramid {
  const from = picture.findIndex(({ width, height }) => Math.max(width, height) <= MOTION_SIZE);
  return picture.slice(Math.max(0, from));
}

/** 從前一格到這一格，鏡頭怎麼動（看不出來是 null）、是不是換了鏡頭。 */
export function between(before: Studied, after: Studied): { camera: Motion | null; cut: boolean } {
  const camera = motionBetween(smaller(before.picture), smaller(after.picture));
  return { camera, cut: !camera && difference(before.thumb, after.thumb) > CUT_LEVEL };
}

/** 認臉的 AI（vision.ts 的 facesIn）：看 areas 這幾塊。給它的顏色之後就不能再用。 */
export type FindFaces = (picture: SmallPicture, areas: readonly Rect[]) => Promise<readonly Face[]>;

/**
 * 一格一格看過去，找出每一張臉從第幾秒到第幾秒、在哪裡（faceTrace.ts）。
 * AI 在背景執行緒看（一次一兩百毫秒），這邊同時繼續解影片、算每一格怎麼動：等 AI 的答案回來，再照順序補上。
 */
export class FaceWatcher implements Watcher {
  readonly size = FACE_PICTURE;
  private readonly tracer: FaceTracer;
  private last: (Studied & { time: number }) | null = null;
  /** 上一次給 AI 看的是第幾秒；給它看過幾次；還有幾次要每一小塊都看。 */
  private asked = -Infinity;
  private turn = 0;
  private crowd = 0;
  /** 最後一格還沒給 AI 看過的話，留著它的顏色。 */
  private spare: SmallPicture | null = null;
  /** 照順序做：前面的 AI 還沒答完，後面的格子先排著。 */
  private line: Promise<void> = Promise.resolve();
  /** 還沒答完的那幾次，各自做完的時候。 */
  private readonly waiting: Promise<void>[] = [];

  /** from：從影片的第幾秒開始看。 */
  constructor(from: number, private readonly find: FindFaces) {
    this.tracer = new FaceTracer(from);
  }

  wants(time: number): boolean {
    return !this.last || time - this.last.time >= LEAST_GAP;
  }

  look(time: number, picture: SmallPicture): void | Promise<void> {
    const now = studied(picture);
    const { camera, cut } = this.last ? between(this.last, now) : { camera: null, cut: false };
    this.last = { ...now, time };
    // 換了鏡頭馬上看：新鏡頭的第一格就要遮好。
    const ask = cut || time - this.asked >= LOOK_GAP;
    this.spare = ask ? null : picture;
    if (ask) this.asked = time;
    const found = ask ? this.ask(picture) : null;
    this.then(async () => {
      this.tracer.push(time, now.picture, camera, cut);
      if (found) this.tracer.see(await found);
    });
    if (!found) return undefined;
    this.waiting.push(this.line);
    return this.waiting.length > MOST_WAITING ? this.waiting.shift() : undefined;
  }

  /** 看完了，看到影片的第幾秒為止（to）。最後一格不一定輪到 AI 看：最後一刻才出現的臉也要遮。 */
  async finish(to: number): Promise<FaceTrace[]> {
    const { spare } = this;
    if (spare) this.then(async () => this.tracer.see(await this.ask(spare)));
    await this.line;
    return this.tracer.end(to);
  }

  private ask(picture: SmallPicture): Promise<readonly Face[]> {
    const { width, height } = picture;
    const areas = lookAreas(this.crowd > 0 ? null : this.turn);
    this.turn += 1;
    this.crowd -= 1;
    const found = this.find(picture, areas).then((faces) => {
      if (faces.some((face) => isTiny(face, { width, height }))) this.crowd = CROWD_LOOKS;
      return faces;
    });
    // 前面有一步失敗的話，後面這幾個 Promise 不會有人等：錯誤由 line 說一次就好。
    found.catch(() => undefined);
    return found;
  }

  private then(work: () => Promise<void>): void {
    this.line = this.line.then(work);
    this.line.catch(() => undefined);
  }
}

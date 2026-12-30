import type { ClipEdge, ResizeLimit, ResizeRange } from "@cut/editor-core";
import { alignTime } from "@cut/project-adapter";

/** 用手指拉片段的頭尾：手指移了幾個像素，片段變成幾秒。規則在這裡，手勢在 components/ClipHandles.tsx。 */

/** 靠近播放頭這麼多像素就吸過去：先把播放頭停在想剪的地方，再拉過去就剛好。 */
const SNAP = 8;
/** 用手指拉最短留 0.2 秒：再短在時間軸上只剩一條線，點不到也拉不回來。 */
const MIN_SECONDS = 0.2;
/** 手指離畫面邊緣這麼近時，時間軸自己往那邊捲（像素）；捲多快：一格畫面最多幾個像素。 */
export const PAN_ZONE = 44;
const PAN_SPEED = 9;

export interface DragStart {
  edge: ClipEdge;
  /** 片段原本在時間軸的哪裡（秒）。 */
  start: number;
  end: number;
  range: ResizeRange;
  playhead: number;
  pps: number;
  fps: number;
}

export interface DragResult {
  /** 片段的新長度（秒，整數格）。 */
  seconds: number;
  /** 拉到底了：被什麼擋住；"short"：不能再短。 */
  stopped: ResizeLimit | "short" | null;
}

/** 手指往右移了 dx 像素（往左是負的）之後，片段多長。 */
export function draggedLength({ edge, start, end, range, playhead, pps, fps }: DragStart, dx: number): DragResult {
  const sign = edge === "end" ? 1 : -1;
  const from = edge === "end" ? end : start;
  const target = from + dx / pps;
  const near = Math.abs(target - playhead) * pps <= SNAP ? playhead : target;
  const length = end - start;
  const wanted = alignTime(length + sign * (near - from), fps);
  // 本來就比 0.2 秒短的，不會因為碰一下就變長。
  const min = Math.max(range.min, Math.min(MIN_SECONDS, length));
  if (wanted > range.max) return { seconds: range.max, stopped: range.limit };
  if (wanted < min) return { seconds: min, stopped: "short" };
  return { seconds: wanted, stopped: null };
}

/** 手指在時間軸的第幾個像素（0～width）→ 這一格畫面要捲幾個像素；不靠邊是 0，越靠邊越快。 */
export function panSpeed(x: number, width: number): number {
  const left = PAN_ZONE - x;
  const right = x - (width - PAN_ZONE);
  const depth = Math.min(1, Math.max(left, right, 0) / PAN_ZONE);
  return depth === 0 ? 0 : (right > left ? 1 : -1) * Math.max(1, depth * PAN_SPEED);
}

const REASONS: Record<ResizeLimit | "short", string> = {
  source: "原本的檔案就到這裡",
  neighbour: "旁邊有別的東西",
  still: "最多 60 秒",
  short: "不能再短",
};

/** 拉的時候顯示的字：多長、和原本差多少、為什麼停住。 */
export function dragText(before: number, { seconds, stopped }: DragResult): string {
  const change = seconds - before;
  const text = `片段長度 ${seconds.toFixed(1)} 秒`;
  const notes = [Math.abs(change) < 0.05 ? "" : `${change < 0 ? "短" : "長"}了 ${Math.abs(change).toFixed(1)} 秒`, stopped ? REASONS[stopped] : ""].filter(Boolean);
  return notes.length ? `${text}（${notes.join("，")}）` : text;
}

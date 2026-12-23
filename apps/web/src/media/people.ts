/**
 * 「畫面裡有誰、在哪裡」：把找人模型（EfficientDet-Lite0）的原始輸出換成框。純計算，Node 可測。
 *
 * 模型看一張 320×320 的圖，在 19206 個固定的位置（錨點）各給 90 種東西的分數，和框要往哪裡移、放大多少。
 * 模型檔裡沒有錨點的位置，要照論文的公式自己算（Tan 等人，EfficientDet，2020）。
 */

/** 一個東西在畫面裡的範圍：0～1，佔整張畫面的比例（左上角、右下角）。 */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export type SubjectKind = "person" | "pet";

export interface Detection extends Box {
  readonly kind: SubjectKind;
  /** 有多確定（0～1）。 */
  readonly score: number;
}

export const DETECT_SIZE = 320;
/** 模型認得的種類有 90 種（COCO），只看人和貓狗。 */
const CLASSES = 90;
const KINDS: ReadonlyArray<{ kind: SubjectKind; index: number }> = [
  { kind: "person", index: 0 },
  { kind: "pet", index: 16 },
  { kind: "pet", index: 17 },
];

const LEVELS = [3, 4, 5, 6, 7];
const SCALES_PER_LEVEL = 3;
const ASPECTS = [1, 2, 0.5];
/** Lite0 的錨點大小是每一層格子的 3 倍（完整版的 EfficientDet 是 4 倍）。 */
const ANCHOR_SCALE = 3;

/** 每個錨點的中心與大小（cx, cy, w, h，單位是模型輸入的像素）。順序要和模型輸出一樣：層 → 列 → 行 → 大小 → 長寬比。 */
function buildAnchors(): Float32Array {
  const values: number[] = [];
  for (const level of LEVELS) {
    const stride = 2 ** level;
    const cells = Math.ceil(DETECT_SIZE / stride);
    for (let row = 0; row < cells; row += 1) {
      for (let column = 0; column < cells; column += 1) {
        for (let octave = 0; octave < SCALES_PER_LEVEL; octave += 1) {
          const size = ANCHOR_SCALE * stride * 2 ** (octave / SCALES_PER_LEVEL);
          for (const aspect of ASPECTS) {
            values.push((column + 0.5) * stride, (row + 0.5) * stride, size * Math.sqrt(aspect), size / Math.sqrt(aspect));
          }
        }
      }
    }
  }
  return Float32Array.from(values);
}

let anchors: Float32Array | null = null;
/** 錨點的數量（＝模型輸出的框數，不對就是換了別的模型）。 */
export function anchorCount(): number {
  return (anchors ??= buildAnchors()).length / 4;
}

/** 兩個框重疊的比例（交集 ÷ 聯集）。 */
export function overlap(a: Box, b: Box): number {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  if (width <= 0 || height <= 0) return 0;
  const shared = width * height;
  return shared / (areaOf(a) + areaOf(b) - shared);
}

export function areaOf(box: Box): number {
  return Math.max(0, box.right - box.left) * Math.max(0, box.bottom - box.top);
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** 同一個東西會被好幾個錨點同時框到：重疊超過這個比例的，只留分數最高的。 */
const SAME_THING = 0.5;
/** 一張畫面最多留幾個：再多也用不到（只跟著其中一個）。 */
const MAX_DETECTIONS = 10;

export interface DetectorFrame {
  /** 模型的兩個輸出：19206×90 的分數、19206×4 的框（ty, tx, th, tw）。 */
  scores: ArrayLike<number>;
  boxes: ArrayLike<number>;
  /** 畫面等比縮進 320×320（靠左上角、其他補黑）之後的寬高。 */
  width: number;
  height: number;
}

/** 分數夠高的人與貓狗，照分數由高到低。 */
export function detectionsOf({ scores, boxes, width, height }: DetectorFrame, threshold: number): Detection[] {
  const count = anchorCount();
  if (boxes.length !== count * 4 || scores.length !== count * CLASSES) throw new Error("找人模型的輸出大小不對");
  const all = anchors!;
  const found: Detection[] = [];
  for (let index = 0; index < count; index += 1) {
    for (const { kind, index: column } of KINDS) {
      const score = scores[index * CLASSES + column]!;
      if (!(score >= threshold)) continue;
      const at = index * 4;
      const w = all[at + 2]!;
      const h = all[at + 3]!;
      const cy = all[at + 1]! + boxes[at]! * h;
      const cx = all[at]! + boxes[at + 1]! * w;
      const high = h * Math.exp(boxes[at + 2]!);
      const wide = w * Math.exp(boxes[at + 3]!);
      const box = {
        kind, score,
        left: clamp01((cx - wide / 2) / width), right: clamp01((cx + wide / 2) / width),
        top: clamp01((cy - high / 2) / height), bottom: clamp01((cy + high / 2) / height),
      };
      if (areaOf(box) > 0) found.push(box);
    }
  }
  found.sort((a, b) => b.score - a.score);
  const kept: Detection[] = [];
  for (const candidate of found) {
    if (kept.length >= MAX_DETECTIONS) break;
    if (!kept.some((other) => other.kind === candidate.kind && overlap(other, candidate) > SAME_THING)) kept.push(candidate);
  }
  return kept;
}

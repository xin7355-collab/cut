import type { ColorPatch, EditCommand } from "@cut/editor-core";
import type { ClipView, ProjectView } from "@cut/project-adapter";
import { decode709 } from "./color";
import { releaseCanvas } from "./image";
import type { LinkedMedia } from "./library";
import { segmentOf, sourceTimeAt, visualSegments, type VisualSegment } from "./plan";
import type { Size } from "./placement";

/**
 * 自動亮度與色彩：看幾格縮小的畫面，太暗、太亮的拉回來，整體偏黃、偏藍的調回中性。
 *
 * 存進 Editkin 的白平衡三個值（線性光下紅、綠、藍各乘 2^值）：三個一起加就是調亮，和相機的曝光一樣自然。
 * 這三個值本來就是「每段素材個別校正」用的，濾鏡不會動到它（color.ts 的 FILTER_KEYS），所以校正完還能再選濾鏡。
 */

/** 中間亮度（畫面上的 0～1）在這個範圍內算剛好，不動；一般拍好的影片大多落在這裡。 */
const MIDDLE = { low: 0.36, high: 0.56 };
/** 最多調亮、調暗幾級（一級是兩倍的光）：再多雜訊會跑出來，夜景也會不像夜景。 */
const MOST = { up: 1.2, down: 0.7 };
/** 亮部這麼多比例以內要留住，不能調到全白。 */
const HIGHLIGHT_SHARE = 0.97;
/** 偏色：只看本來就接近灰白的地方（牆、衣服、路面），草地、天空的顏色不算偏色。 */
const NEUTRAL = { saturation: 0.35, darkest: 0.04, brightest: 0.97, share: 0.03 };
/** 偏色只修八成、每個顏色最多半級：夕陽、燭光的氣氛要留著。 */
const CAST = { strength: 0.8, most: 0.5, least: 0.04 };

const WEIGHTS = { red: 0.2126, green: 0.7152, blue: 0.0722 };

/** 紅、綠、藍各調幾級。 */
export interface AutoColor {
  red: number;
  green: number;
  blue: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function percentile(bins: Uint32Array, total: number, share: number): number {
  let left = total * share;
  for (let index = 0; index < bins.length; index += 1) {
    left -= bins[index]!;
    if (left <= 0) return index / (bins.length - 1);
  }
  return 1;
}

/** 從幾張縮小的畫面（RGBA）算出要調多少；幾乎全黑或沒有東西可以看是 null。 */
export function autoColorOf(pictures: readonly Uint8ClampedArray[]): AutoColor | null {
  const luma = new Uint32Array(256);
  const peak = new Uint32Array(256);
  let total = 0;
  let neutrals = 0;
  const sum = { red: 0, green: 0, blue: 0 };
  for (const data of pictures) {
    for (let index = 0; index < data.length; index += 4) {
      // 去背圖片透明的地方不算。
      if (data[index + 3]! < 128) continue;
      const red = data[index]! / 255;
      const green = data[index + 1]! / 255;
      const blue = data[index + 2]! / 255;
      const most = Math.max(red, green, blue);
      const least = Math.min(red, green, blue);
      total += 1;
      luma[Math.round((WEIGHTS.red * red + WEIGHTS.green * green + WEIGHTS.blue * blue) * 255)]! += 1;
      peak[Math.round(most * 255)]! += 1;
      if (most > NEUTRAL.brightest || least < NEUTRAL.darkest || (most - least) / most > NEUTRAL.saturation) continue;
      neutrals += 1;
      sum.red += decode709(red);
      sum.green += decode709(green);
      sum.blue += decode709(blue);
    }
  }
  if (!total) return null;
  const middle = percentile(luma, total, 0.5);
  const bright = percentile(peak, total, HIGHLIGHT_SHARE);
  if (bright < 0.06) return null;

  let light = 0;
  if (middle < MIDDLE.low) {
    const wanted = Math.log2(decode709(MIDDLE.low) / decode709(Math.max(0.01, middle)));
    light = Math.max(0, Math.min(wanted, MOST.up, Math.log2(1 / decode709(bright))));
  } else if (middle > MIDDLE.high) {
    light = Math.max(-MOST.down, Math.log2(decode709(MIDDLE.high) / decode709(middle)));
  }

  const cast = { red: 0, green: 0, blue: 0 };
  if (neutrals >= total * NEUTRAL.share) {
    const grey = WEIGHTS.red * sum.red + WEIGHTS.green * sum.green + WEIGHTS.blue * sum.blue;
    for (const key of ["red", "green", "blue"] as const) cast[key] = clamp(Math.log2(grey / sum[key]) * CAST.strength, -CAST.most, CAST.most);
    // 看不出來的偏色不修：不然每段都會多一點點、沒有意義的調整。
    if (Object.values(cast).every((value) => Math.abs(value) < CAST.least)) Object.assign(cast, { red: 0, green: 0, blue: 0 });
  }
  const stops = (value: number) => Number((Math.abs(light) < CAST.least ? value : value + light).toFixed(3)) || 0;
  return { red: stops(cast.red), green: stops(cast.green), blue: stops(cast.blue) };
}

export const autoColorPatch = ({ red, green, blue }: AutoColor): ColorPatch => ({ whiteBalanceRed: red, whiteBalanceGreen: green, whiteBalanceBlue: blue });

export const NO_AUTO_COLOR: AutoColor = { red: 0, green: 0, blue: 0 };

/** 片段現在的校正值；沒有校正是 null。 */
export function autoColorOn(clip: ClipView): AutoColor | null {
  const { whiteBalanceRed: red = 0, whiteBalanceGreen: green = 0, whiteBalanceBlue: blue = 0 } = clip.color ?? {};
  return red || green || blue ? { red, green, blue } : null;
}

/** 取樣的畫面縮到多小：看亮度和顏色，不需要細節。 */
const SAMPLE_BOX: Size = { width: 96, height: 96 };
const SAMPLES = 5;

/** 從這幾段（同一個素材）平均取幾格縮小的畫面。 */
async function samplePictures(linked: LinkedMedia, segments: readonly VisualSegment[]): Promise<Uint8ClampedArray[]> {
  const pictures: Uint8ClampedArray[] = [];
  const read = (canvas: HTMLCanvasElement) => {
    pictures.push(canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data);
    releaseCanvas(canvas);
  };
  if (linked.info.kind === "image") {
    const { rasterizeImage } = await import("./image");
    read((await rasterizeImage(linked.file, linked.file.name, SAMPLE_BOX)).canvas);
    return pictures;
  }
  const [{ openAsset }, { rasterizeFrame }] = await Promise.all([import("./decode"), import("./frames")]);
  const asset = await openAsset(linked);
  try {
    if (!asset.videoSink) return pictures;
    const length = segments.reduce((sum, segment) => sum + segment.end - segment.start, 0);
    for (let index = 0; index < SAMPLES; index += 1) {
      // 每一份的正中間：開頭、結尾常常是晃動或還沒對好焦的畫面。
      let at = ((index + 0.5) / SAMPLES) * length;
      const segment = segments.find((item) => {
        if (at < item.end - item.start) return true;
        at -= item.end - item.start;
        return false;
      }) ?? segments.at(-1)!;
      const raster = await rasterizeFrame(asset.videoSink, asset.startTime + sourceTimeAt(segment, segment.start + at), SAMPLE_BOX);
      if (raster) read(raster.canvas);
    }
    return pictures;
  } finally {
    asset.input.dispose();
  }
}

export interface AutoColorPlan {
  commands: EditCommand[];
  /** 看不出怎麼調的（全黑）、沒連結影片的片段數。 */
  dark: number;
  unlinked: number;
}

/**
 * 量這幾段、算出調色指令。同一支影片的好幾段一起量、用同一組數值：分開量的話，剪開的地方亮度會跳一下。
 * 一支一支來：同時解好幾支影片，舊 iPhone 會吃緊。
 */
export async function planAutoColor(view: ProjectView, clips: readonly ClipView[], media: ReadonlyMap<string, LinkedMedia>, onProgress: (done: number, total: number) => void): Promise<AutoColorPlan> {
  const known = new Map(visualSegments(view).map((segment) => [segment.clipId, segment]));
  const groups = new Map<string, ClipView[]>();
  for (const clip of clips) groups.set(clip.assetId, [...(groups.get(clip.assetId) ?? []), clip]);
  const plan: AutoColorPlan = { commands: [], dark: 0, unlinked: 0 };
  let done = 0;
  for (const [assetId, group] of groups) {
    onProgress(done, groups.size);
    done += 1;
    const linked = media.get(assetId);
    if (!linked) {
      plan.unlinked += group.length;
      continue;
    }
    const segments = group.map((clip): VisualSegment => known.get(clip.id) ?? { ...segmentOf(clip), kind: linked.info.kind === "image" ? "image" : "video" });
    const value = autoColorOf(await samplePictures(linked, segments));
    if (!value) {
      plan.dark += group.length;
      continue;
    }
    for (const clip of group) {
      const current = autoColorOn(clip) ?? NO_AUTO_COLOR;
      if (current.red === value.red && current.green === value.green && current.blue === value.blue) continue;
      plan.commands.push({ type: "set_clip_color", clipId: clip.id, patch: autoColorPatch(value) });
    }
  }
  return plan;
}

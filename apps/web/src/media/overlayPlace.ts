import { NEUTRAL_TRANSFORM } from "@cut/editor-core";
import type { ClipShape, GraphicAlign, TransformView } from "@cut/project-adapter";
import type { Measure } from "./captions";
import type { Size } from "./placement";
import { layoutTitle, titleOrigin, type TitleText } from "./titles";
import { containRect } from "./transitions";

/** 疊在畫面上的東西放在哪裡：預覽上的外框、九宮格位置、拖著移動，單位都是專案像素。 */

/** 一個東西在畫面上的範圍：中心點、還沒旋轉的寬高、順時針幾度。 */
export interface PlacedBox extends Size {
  cx: number;
  cy: number;
  rotation: number;
}

/** 疊加的片段（圖片、子母畫面）。圓形只留中間的正方形範圍。 */
export function clipBox(transform: TransformView, shape: ClipShape | null, source: Size, project: Size): PlacedBox {
  const rect = containRect(source.width, source.height, project);
  const side = Math.min(rect.width, rect.height);
  return {
    cx: project.width / 2 + transform.x,
    cy: project.height / 2 + transform.y,
    width: (shape === "circle" ? side : rect.width) * transform.scale,
    height: (shape === "circle" ? side : rect.height) * transform.scale,
    rotation: transform.rotation,
  };
}

export function titleBox(title: TitleText, project: Size, measure: Measure): PlacedBox {
  const { width, height } = layoutTitle(title, project, measure);
  const { x, y } = titleOrigin(title, width, project);
  return { cx: x + width / 2, cy: y + height / 2, width, height, rotation: title.own?.rotation ?? 0 };
}

/** 九宮格：左、中、右 × 上、中、下。 */
export type Anchor = `${"top" | "middle" | "bottom"}-${"left" | "center" | "right"}`;

export const ANCHORS: ReadonlyArray<{ id: Anchor; label: string }> = [
  { id: "top-left", label: "左上" }, { id: "top-center", label: "上面中間" }, { id: "top-right", label: "右上" },
  { id: "middle-left", label: "左邊" }, { id: "middle-center", label: "正中間" }, { id: "middle-right", label: "右邊" },
  { id: "bottom-left", label: "左下" }, { id: "bottom-center", label: "下面中間" }, { id: "bottom-right", label: "右下" },
];

/** 直的影片：放到 Reels、Shorts，上下兩端會蓋上 App 的標題與按鈕。 */
export function isTall({ width, height }: Size): boolean {
  return height > width * 1.2;
}

/** 靠邊時離畫面邊緣多遠（比例）。直的影片上下要多留。 */
export function safeArea(project: Size): { side: number; top: number; bottom: number } {
  return isTall(project) ? { side: 0.05, top: 0.1, bottom: 0.18 } : { side: 0.05, top: 0.07, bottom: 0.07 };
}

/** 旋轉後佔的寬高。 */
export function outerSize(box: Size, rotation: number): Size {
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  return { width: box.width * cos + box.height * sin, height: box.width * sin + box.height * cos };
}

/** 放在九宮格的某一格時，中心點在哪裡；比安全範圍還大就放正中間，不會有一邊被切掉特別多。 */
export function anchorCentre(anchor: Anchor, box: Size, rotation: number, project: Size): { cx: number; cy: number } {
  const [vertical, horizontal] = anchor.split("-") as ["top" | "middle" | "bottom", "left" | "center" | "right"];
  const { side, top, bottom } = safeArea(project);
  const outer = outerSize(box, rotation);
  const along = (start: number, end: number, length: number, at: "start" | "middle" | "end", whole: number) => {
    if (at === "middle" || end - start <= length) return whole / 2;
    return at === "start" ? start + length / 2 : end - length / 2;
  };
  return {
    cx: along(side * project.width, (1 - side) * project.width, outer.width, horizontal === "left" ? "start" : horizontal === "right" ? "end" : "middle", project.width),
    cy: along(top * project.height, (1 - bottom) * project.height, outer.height, vertical === "top" ? "start" : vertical === "bottom" ? "end" : "middle", project.height),
  };
}

/** 現在在九宮格的哪一格；自己拖過的是 null。差不到畫面的 0.5% 都算。 */
export function anchorOf(box: PlacedBox, project: Size): Anchor | null {
  const near = 0.005 * Math.min(project.width, project.height);
  return ANCHORS.find(({ id }) => {
    const { cx, cy } = anchorCentre(id, box, box.rotation, project);
    return Math.abs(cx - box.cx) <= near && Math.abs(cy - box.cy) <= near;
  })?.id ?? null;
}

/** 兩個東西在畫面上有沒有疊到（轉了角度的照外框算）。 */
export function overlaps(a: PlacedBox, b: PlacedBox): boolean {
  const [sizeA, sizeB] = [outerSize(a, a.rotation), outerSize(b, b.rotation)];
  return Math.abs(a.cx - b.cx) < (sizeA.width + sizeB.width) / 2 && Math.abs(a.cy - b.cy) < (sizeA.height + sizeB.height) / 2;
}

const roundTo = (value: number, digits: number) => Number(value.toFixed(digits));

/** 片段的中心移到 (cx, cy)：位置取到小數 2 位，專案檔裡才不會有一長串小數。 */
export function clipCentrePatch(cx: number, cy: number, project: Size): Pick<TransformView, "x" | "y"> {
  return { x: roundTo(cx - project.width / 2, 2), y: roundTo(cy - project.height / 2, 2) };
}

/** 字卡能存的範圍：左上角一定要在畫面裡、寬度不超過整個畫面（Editkin 的規則，超出的話整份檔案打不開）。 */
export interface TitleSpot {
  x: number;
  y: number;
  width: number;
}

/** 量好大小的字卡，中心放在 (cx, cy) 時要存的位置。超出畫面的往回推。 */
export function titleSpot(size: Size, cx: number, cy: number, project: Size): TitleSpot {
  const width = Math.min(1, size.width / project.width);
  const height = size.height / project.height;
  const clamp = (value: number, room: number) => Math.min(Math.max(0, room), Math.max(0, value));
  return {
    x: roundTo(clamp(cx / project.width - width / 2, 1 - width), 6),
    y: roundTo(clamp(cy / project.height - height / 2, 1 - height), 6),
    width: roundTo(Math.max(1e-3, width), 6),
  };
}

/**
 * 字卡的字、字級、樣式改了：重新量大小，再決定往哪邊長。左右照對齊的那一邊不動；上下看它在畫面的哪一段——
 * 在上面的往下長、在下面的往上長、在中間的往兩邊長，才不會一改字就跑出畫面或壓到別的東西。
 */
export function regrowTitle(before: TitleText, after: TitleText, project: Size, measure: Measure): TitleSpot {
  const old = titleBox(before, project, measure);
  const block = layoutTitle(after, project, measure);
  const align: GraphicAlign = after.own?.align ?? "left";
  const grown = block.width - old.width;
  const cx = old.cx + (align === "left" ? grown / 2 : align === "right" ? -grown / 2 : 0);
  const middle = old.cy / project.height;
  const taller = block.height - old.height;
  const cy = old.cy + (middle < 1 / 3 ? taller / 2 : middle > 2 / 3 ? -taller / 2 : 0);
  return titleSpot(block, cx, cy, project);
}

/** 靠近正中間就吸過去（專案像素）：手指很難剛好對準。 */
const SNAP_SHARE = 0.015;

export interface Snapped {
  dx: number;
  dy: number;
  /** 吸到了哪一條中線：預覽上要畫出來。 */
  centredX: boolean;
  centredY: boolean;
}

/** 拖著移動 (dx, dy)：靠近畫面中線就對準。 */
export function snapMove(box: PlacedBox, dx: number, dy: number, project: Size): Snapped {
  const reach = SNAP_SHARE * Math.min(project.width, project.height);
  const toX = project.width / 2 - box.cx;
  const toY = project.height / 2 - box.cy;
  const centredX = Math.abs(dx - toX) <= reach;
  const centredY = Math.abs(dy - toY) <= reach;
  return { dx: centredX ? toX : dx, dy: centredY ? toY : dy, centredX, centredY };
}

/** 點 (x, y) 有沒有點到：手指比較粗，小東西的四周也算。 */
export function hits(box: PlacedBox, x: number, y: number, slack: number): boolean {
  const angle = (-box.rotation * Math.PI) / 180;
  const dx = x - box.cx;
  const dy = y - box.cy;
  const localX = dx * Math.cos(angle) - dy * Math.sin(angle);
  const localY = dx * Math.sin(angle) + dy * Math.cos(angle);
  return Math.abs(localX) <= box.width / 2 + slack && Math.abs(localY) <= box.height / 2 + slack;
}

export const placeOf = (transform: TransformView | undefined): TransformView => transform ?? { ...NEUTRAL_TRANSFORM };

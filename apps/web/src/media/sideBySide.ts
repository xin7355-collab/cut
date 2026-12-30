import type { SideCrop, SideLayout } from "@cut/project-adapter";
import type { Size } from "./placement";
import type { Rect } from "./transitions";

/**
 * 並排的排版：一段裡的兩三個畫面各佔哪一格、每一格露出畫面的哪個部分、線和標的字放哪裡。
 * 只有公式，預覽、輸出、選單共用；怎麼畫在 sidePicture.ts。格子的位置都是「佔整個畫面的幾成」（0～1）。
 */

/** 一大一小（一大兩小）時，大的佔幾成。 */
const FEATURE_SHARE = 0.6;
/** 自動挑排法時，別的排法露出來的畫面要多這麼多（平均）才換：差不多的話，照大家看慣的左右（直的影片是上下）排。 */
const WORTH_CHANGING = 0.03;

const tall = (canvas: Size) => canvas.height > canvas.width;

/** 每一格的位置，照格子的順序。 */
export function sideRects(layout: SideLayout, count: number, canvas: Size): Rect[] {
  const cells = Array.from({ length: count }, (_, index) => index);
  if (layout === "columns") return cells.map((index) => ({ x: index / count, y: 0, width: 1 / count, height: 1 }));
  if (layout === "rows") return cells.map((index) => ({ x: 0, y: index / count, width: 1, height: 1 / count }));
  // 一大兩小：橫的影片大的在左邊，小的在右邊疊起來；直的影片大的在上面，小的在下面排一排。
  const small = 1 / (count - 1);
  return cells.map((index) => {
    if (tall(canvas)) return index === 0 ? { x: 0, y: 0, width: 1, height: FEATURE_SHARE } : { x: (index - 1) * small, y: FEATURE_SHARE, width: small, height: 1 - FEATURE_SHARE };
    return index === 0 ? { x: 0, y: 0, width: FEATURE_SHARE, height: 1 } : { x: FEATURE_SHARE, y: (index - 1) * small, width: 1 - FEATURE_SHARE, height: small };
  });
}

const known = (size: Size | null | undefined): size is Size => Boolean(size && size.width > 0 && size.height > 0);

/** 每個畫面放大到蓋滿自己那一格之後，平均看得到幾成；大小都不知道是 null。 */
function shownShare(rects: readonly Rect[], sizes: readonly (Size | null | undefined)[], canvas: Size): number | null {
  const shares = rects.flatMap((rect, index) => {
    const size = sizes[index];
    if (!known(size)) return [];
    const ratio = (size.width / size.height) / ((rect.width * canvas.width) / (rect.height * canvas.height));
    return [Math.min(ratio, 1 / ratio)];
  });
  return shares.length ? shares.reduce((sum, share) => sum + share, 0) / shares.length : null;
}

/** 沒選排法時用哪一種：裁掉最少的。sizes 是每一格畫面轉正後的大小（不知道的不算）。 */
export function chooseLayout(sizes: readonly (Size | null | undefined)[], canvas: Size): SideLayout {
  const usual: SideLayout = tall(canvas) ? "rows" : "columns";
  const share = (layout: SideLayout) => shownShare(sideRects(layout, sizes.length, canvas), sizes, canvas) ?? 0;
  let best: { layout: SideLayout; share: number } = { layout: usual, share: share(usual) + WORTH_CHANGING };
  for (const layout of ["columns", "rows", "feature"] as const) {
    if (layout !== usual && share(layout) > best.share) best = { layout, share: share(layout) };
  }
  return best.layout;
}

/** 畫面放大到蓋滿這一格時的位置：多出來的照 crop 裁（可能比格子大，超出的由呼叫的一方剪掉）。 */
export function coverRect(picture: Size, cell: Rect, crop: SideCrop): Rect {
  const scale = Math.max(cell.width / picture.width, cell.height / picture.height) * crop.zoom;
  const [width, height] = [picture.width * scale, picture.height * scale];
  return { x: cell.x - (width - cell.width) * crop.x, y: cell.y - (height - cell.height) * crop.y, width, height };
}

/** 這一格的畫面比「整張放進整個畫面」大幾倍：照片要先縮成多大、影片的一格要留多清楚，和一般片段的縮放倍數同一種記法。 */
export function cellScale(picture: Size | null | undefined, rect: Rect, canvas: Size, crop: SideCrop): number {
  if (!known(picture)) return crop.zoom;
  const fit = Math.min(canvas.width / picture.width, canvas.height / picture.height);
  return (Math.max((rect.width * canvas.width) / picture.width, (rect.height * canvas.height) / picture.height) * crop.zoom) / fit;
}

/** 這一格的畫面往左右、上下還有沒有沒露出來的部分：沒有的話，那個方向怎麼拉畫面都不會動。 */
export function cropRoom(picture: Size | null | undefined, rect: Rect, canvas: Size, crop: SideCrop): { across: boolean; down: boolean } {
  if (!known(picture)) return { across: true, down: true };
  const cell = { x: 0, y: 0, width: rect.width * canvas.width, height: rect.height * canvas.height };
  const shown = coverRect(picture, cell, crop);
  return { across: shown.width > cell.width + 1, down: shown.height > cell.height + 1 };
}

/** 格子在哪裡，給人看的說法。 */
export function cellName(rect: Rect): string {
  const near = (value: number, target: number) => Math.abs(value - target) < 1e-6;
  const across = near(rect.width, 1) ? "" : near(rect.x, 0) ? "左" : near(rect.x + rect.width, 1) ? "右" : "中";
  const down = near(rect.height, 1) ? "" : near(rect.y, 0) ? "上" : near(rect.y + rect.height, 1) ? "下" : "中";
  if (across && down) return `${across}${down}`;
  if (across) return across === "中" ? "中間" : `${across}邊`;
  return down === "中" ? "中間" : `${down}面`;
}

/** 格子中間的線：每一格的左邊、上面，不是整個畫面的邊就有一條。thickness 是粗細（和 area 同單位）。 */
export function sideLines(rects: readonly Rect[], area: Rect, thickness: number): Rect[] {
  const half = thickness / 2;
  return rects.flatMap((rect) => {
    const cell = within(rect, area);
    return [
      ...(rect.x > 1e-6 ? [{ x: cell.x - half, y: cell.y, width: thickness, height: cell.height }] : []),
      ...(rect.y > 1e-6 ? [{ x: cell.x, y: cell.y - half, width: cell.width, height: thickness }] : []),
    ];
  });
}

/** 0～1 的格子換成 area 裡實際的位置。 */
export function within(rect: Rect, area: Rect): Rect {
  return { x: area.x + rect.x * area.width, y: area.y + rect.y * area.height, width: rect.width * area.width, height: rect.height * area.height };
}

/** 直的影片，最上面這幾成會被 App 自己的按鈕、時間蓋住。 */
const TOP_COVERED = 0.12;
/** 標的字離格子的邊多遠（短邊的幾成）。 */
const LABEL_MARGIN = 0.04;

/** 每一格標的字放哪裡：左上角（x、y 是字框的左上角，width 是最寬能多寬）。放正中間的話，直的照片剛好蓋到臉。 */
export function labelPlaces(rects: readonly Rect[], area: Rect): { x: number; y: number; width: number }[] {
  const margin = Math.min(area.width, area.height) * LABEL_MARGIN;
  const safe = area.y + (area.height > area.width ? area.height * TOP_COVERED : 0);
  return rects.map((rect) => {
    const cell = within(rect, area);
    return { x: cell.x + margin, y: Math.max(cell.y + margin, safe), width: Math.max(1, cell.width - 2 * margin) };
  });
}

/**
 * 好幾張照片要怎麼分組並排：一組 per 張；最後剩一張落單的話，從前面勻一張過去，或併進前一組，不要最後一張自己孤零零的。
 * 回傳每一組幾張（總共只有一張時就是 [1]）。
 */
export function groupSizes(total: number, per: 2 | 3): number[] {
  if (total <= per) return total > 0 ? [total] : [];
  const groups = Array.from({ length: Math.floor(total / per) }, () => per as number);
  const rest = total % per;
  if (rest > 1) return [...groups, rest];
  if (rest === 1) {
    // 兩張一組多一張：最後一組變三張。三張一組多一張：最後兩組改成兩張、兩張。
    if (per === 2) groups[groups.length - 1] = 3;
    else groups.splice(-1, 1, 2, 2);
  }
  return groups;
}

/** 這些照片並排時兩張一組好，還是三張一組好：露出來的畫面比較多的；差不多就兩張（每一張比較大）。 */
export function photosPerGroup(sizes: readonly (Size | null | undefined)[], canvas: Size): 2 | 3 {
  if (sizes.length < 3) return 2;
  const share = (count: 2 | 3) => {
    const shares = sizes.flatMap((size) => {
      const group = Array.from({ length: count }, () => size);
      return shownShare(sideRects(chooseLayout(group, canvas), count, canvas), group, canvas) ?? [];
    });
    return shares.length ? shares.reduce((sum, value) => sum + value, 0) / shares.length : 0;
  };
  return share(3) > share(2) + WORTH_CHANGING ? 3 : 2;
}

/** 這個畫面和影片的方向相反（直的放進橫的，或橫的放進直的），自己一張會留下大片空白，適合並排。 */
export function mismatched(size: Size | null | undefined, canvas: Size): boolean {
  if (!known(size)) return false;
  const ratio = (size.width / size.height) / (canvas.width / canvas.height);
  return Math.min(ratio, 1 / ratio) < 0.6;
}

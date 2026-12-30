import type { EditCommand } from "@cut/editor-core";
import { captionMargin, type CaptionView, type GraphicView, type JsonObject, type ProjectView } from "@cut/project-adapter";
import { captionDrawStyle, layoutCaptions, type Measure } from "./captions";
import type { Draft } from "./draft";
import { isTall, outerSize, safeArea, titleBox, titleSpot, type PlacedBox } from "./overlayPlace";
import type { Problem } from "./preflight";

/**
 * 輸出前檢查：直的影片，字幕、字卡會不會被 App 的標題和按鈕蓋住（Reels、Shorts、TikTok 的上下兩端）。純計算，Node 可測。
 * 範圍和九宮格擺放用的一樣（overlayPlace.ts 的 safeArea）；各家的位置不一樣，差一點點的不列。
 */

/** 超出安全範圍不到畫面高度的這麼多，不算。 */
const SLACK = 0.02;
/** 讓開的時候，字和字之間留多少空（畫面高度的比例）。 */
const GAP = 0.01;

type Row = "top" | "middle" | "bottom";
const rowOf = (alignment: number): Row => (alignment >= 7 ? "top" : alignment >= 4 ? "middle" : "bottom");

/** 這樣放的字幕會被蓋住：上下兩排看離邊緣多遠，中間的不會。 */
function captionCovered(view: ProjectView, alignment: number, margin: number): boolean {
  const row = rowOf(alignment);
  return row !== "middle" && margin < (safeArea(view)[row] - SLACK) * view.height;
}

const placeOf = (view: ProjectView, { look }: CaptionView) => ({ alignment: look?.alignment ?? view.captionStyle!.alignment, margin: look?.marginV ?? view.captionStyle!.marginV });
const shown = (view: ProjectView) => view.captions.filter(({ text }) => text.trim());

function coveredCaptions(view: ProjectView): CaptionView[] {
  if (!view.captionStyle || !isTall(view)) return [];
  return shown(view).filter((caption) => {
    const { alignment, margin } = placeOf(view, caption);
    return captionCovered(view, alignment, margin);
  });
}

const edges = (box: PlacedBox) => {
  const { height } = outerSize(box, box.rotation);
  return { top: box.cy - height / 2, bottom: box.cy + height / 2, height };
};

/** 比安全範圍還高的大字怎麼移都會有一邊被蓋到，不管它；躲在人後面的，位置是配著人選的。 */
function coveredTitles(view: ProjectView, measure: Measure): GraphicView[] {
  if (!isTall(view)) return [];
  const { top, bottom } = safeArea(view);
  return view.graphics.filter((graphic) => {
    if (!graphic.supported || graphic.own?.under) return false;
    const box = edges(titleBox(graphic, view, measure));
    return box.height <= (1 - top - bottom) * view.height && (box.top < (top - SLACK) * view.height || box.bottom > (1 - bottom + SLACK) * view.height);
  });
}

export function coveredProblem(view: ProjectView, measure: Measure): Problem | null {
  const captions = coveredCaptions(view);
  const titles = coveredTitles(view, measure);
  if (!captions.length && !titles.length) return null;
  const able = (!captions.length || (view.editable.captionStyle && view.editable.captions)) && view.editable.timeline;
  const name = titles.length === 1 && titles[0]!.text.trim() ? `「${[...titles[0]!.text.trim().replace(/\s+/g, " ")].slice(0, 10).join("")}」` : `${titles.length} 張字卡`;
  const what = [...(captions.length ? ["字幕"] : []), ...(titles.length ? [name] : [])].join("和");
  return {
    id: "covered",
    title: `${what}會被 App 的按鈕擋住`,
    why: "直的影片放到 Reels、Shorts、TikTok，最上面和最下面會蓋上標題和按鈕：往中間移一點就看得到。",
    at: Math.min(...[...captions, ...titles].map(({ start }) => start)),
    fix: able ? { how: "edit", label: "移到看得到的地方", run: (draft) => uncover(draft, measure) } : null,
    sure: true,
  };
}

/** 字幕先移，字卡再照新的字幕位置讓開。 */
export function uncover(draft: Draft, measure: Measure): void {
  const before = draft.view;
  const blocks = captionBlocks(before, draft.doc, measure);
  draft.apply(liftCaptions(before));
  draft.apply(clearTitles(draft.view, measure, blocks, captionBlocks(draft.view, draft.doc, measure)));
}

function liftCaptions(view: ProjectView): EditCommand[] {
  const covered = coveredCaptions(view);
  if (!covered.length) return [];
  const style = view.captionStyle!;
  const standard = (alignment: number) => (rowOf(alignment) === "top" ? Math.round(safeArea(view).top * view.height) : captionMargin(view));
  // 有哪一句是跟著整支的設定才被蓋住的，就改整支的；其他自己放的一句一句改。
  const shared = covered.some(({ look }) => look?.marginV === undefined && (look?.alignment ?? style.alignment) === style.alignment);
  const margin = shared ? standard(style.alignment) : style.marginV;
  return [
    ...(shared ? [{ type: "set_caption_style", patch: { marginV: margin } } as const] : []),
    ...shown(view).flatMap(({ id, look }): EditCommand[] => {
      const alignment = look?.alignment ?? style.alignment;
      return look && captionCovered(view, alignment, look.marginV ?? margin) ? [{ type: "set_caption_own", captionId: id, patch: { style: { ...look, marginV: standard(alignment) } } }] : [];
    }),
  ];
}

interface Block {
  start: number;
  end: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 每一句字幕在畫面上佔的範圍（專案像素）。 */
function captionBlocks(view: ProjectView, doc: JsonObject, measure: Measure): Block[] {
  const style = captionDrawStyle(doc);
  if (!style) return [];
  return shown(view).flatMap((caption): Block[] => {
    const lines = layoutCaptions([caption], style, view, view.height, measure)?.lines;
    return lines ? [{
      start: caption.start, end: caption.end,
      left: Math.min(...lines.map((line) => line.x)), right: Math.max(...lines.map((line) => line.x + line.width)),
      top: Math.min(...lines.map((line) => line.y - line.height / 2)), bottom: Math.max(...lines.map((line) => line.y + line.height / 2)),
    }] : [];
  });
}

/** 這張字卡（中心移到 cy）會疊到哪幾句字幕。 */
function hitBy(title: GraphicView, box: PlacedBox, cy: number, blocks: readonly Block[]): Block[] {
  const { width, height } = outerSize(box, box.rotation);
  return blocks.filter((block) => block.start < title.end - 1e-6 && title.start < block.end - 1e-6
    && Math.abs((block.left + block.right) / 2 - box.cx) < (block.right - block.left + width) / 2 && Math.abs((block.top + block.bottom) / 2 - cy) < (block.bottom - block.top + height) / 2);
}

/** 被蓋住的字卡移進安全範圍；原本沒疊到、字幕移了才疊到的，也一起讓開。 */
function clearTitles(view: ProjectView, measure: Measure, before: readonly Block[], after: readonly Block[]): EditCommand[] {
  const { height } = view;
  const { top, bottom } = safeArea(view);
  const covered = new Set(coveredTitles(view, measure));
  return view.graphics.filter((graphic) => graphic.supported && !graphic.own?.under).flatMap((title): EditCommand[] => {
    const box = titleBox(title, view, measure);
    const half = edges(box).height / 2;
    const inside = (cy: number) => Math.min((1 - bottom) * height - half, Math.max(top * height + half, cy));
    let cy = covered.has(title) ? inside(box.cy) : box.cy;
    const hits = hitBy(title, box, cy, after);
    if (hits.length && (covered.has(title) || !hitBy(title, box, box.cy, before).length)) {
      // 往畫面中間的方向讓：下面的字卡移到字幕上面，上面的移到字幕下面。
      const aside = box.cy > height / 2 ? Math.min(...hits.map((block) => block.top)) - GAP * height - half : Math.max(...hits.map((block) => block.bottom)) + GAP * height + half;
      if (Math.abs(inside(aside) - aside) < 1) cy = aside;
    }
    return Math.abs(cy - box.cy) < 1 ? [] : [{ type: "update_motion_graphic", graphicId: title.id, patch: { ...titleSpot(box, box.cx, cy, view) } }];
  });
}

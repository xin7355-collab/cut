/** 固定在上方的標題列（含間距）、下方的分頁列有多高（CSS 像素）。 */
const HEADER = 72;
const NAVIGATION = 88;

/**
 * 把 target 捲到看得到的地方：開頭剛好在標題列、停住的預覽（sticky）下面，不會被它們蓋住。
 * 本來就整個看得到就不動，畫面才不會沒事跳一下。
 */
export function revealBelow(target: HTMLElement, sticky: HTMLElement | null, behavior: ScrollBehavior = "auto"): void {
  const covered = coveredBy(sticky);
  const { top, bottom } = target.getBoundingClientRect();
  if (top >= covered && bottom <= window.innerHeight - NAVIGATION) return;
  window.scrollBy({ top: top - covered, behavior });
}

/** 上面被停住的預覽（或標題列）蓋到了才捲回來；下面露不完整不管，畫面不要沒事跳一下。 */
export function uncover(target: HTMLElement, sticky: HTMLElement | null): void {
  const hidden = coveredBy(sticky) - target.getBoundingClientRect().top;
  if (hidden > 0) window.scrollBy({ top: -hidden });
}

/** 畫面上方被蓋住多少（CSS 像素，含一點間距）。 */
function coveredBy(sticky: HTMLElement | null): number {
  const style = sticky ? getComputedStyle(sticky) : null;
  return (sticky && style?.position === "sticky" ? Number.parseFloat(style.top) + sticky.offsetHeight : HEADER) + 8;
}

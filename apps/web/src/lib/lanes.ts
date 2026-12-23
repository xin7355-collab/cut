/**
 * 時間重疊的東西排到不同列，時間軸上才不會互相蓋住：照開始的時間，放進第一個已經空出來的列。
 * 最多 limit 列，再多就放進最早空出來的那一列（會蓋到一點，但時間軸不會長到把工具擠出畫面）。
 * 回傳每一個在第幾列，順序和 items 一樣。
 */
export function lanesOf(items: readonly { start: number; end: number }[], limit: number): number[] {
  const lanes = new Array<number>(items.length).fill(0);
  const ends: number[] = [];
  const order = items.map((_, index) => index).sort((a, b) => items[a]!.start - items[b]!.start || a - b);
  for (const index of order) {
    const { start, end } = items[index]!;
    let lane = ends.findIndex((busyUntil) => busyUntil <= start + 1e-6);
    if (lane < 0) lane = ends.length < limit ? ends.length : ends.indexOf(Math.min(...ends));
    ends[lane] = Math.max(ends[lane] ?? 0, end);
    lanes[index] = lane;
  }
  return lanes;
}

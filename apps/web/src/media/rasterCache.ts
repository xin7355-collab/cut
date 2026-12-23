import { releaseCanvas, type Raster } from "./image";

/**
 * 預覽用的圖片：解一次、縮好就留著，不必每一格都從原圖縮。最多留 limit 張，再多就先放掉最久沒用到的。
 */
export class RasterCache {
  private readonly entries = new Map<string, { raster: Raster | null; loading: boolean }>();
  private disposed = false;

  /** onReady：有一張解好了（或解不開），請再畫一次。 */
  constructor(private readonly onReady: () => void, private readonly limit: number) {}

  /** waiting：正在解；null：解不開（預覽就不畫它，輸出時會講清楚是哪一張）。 */
  get(key: string, load: () => Promise<Raster>): Raster | "waiting" | null {
    const entry = this.entries.get(key);
    if (entry) {
      // 重新放一次 = 排到最後面。
      this.entries.delete(key);
      this.entries.set(key, entry);
      return entry.loading ? "waiting" : entry.raster;
    }
    const loading: { raster: Raster | null; loading: boolean } = { raster: null, loading: true };
    this.entries.set(key, loading);
    for (const [old, { raster, loading: busy }] of this.entries) {
      if (this.entries.size <= this.limit) break;
      if (busy) continue;
      releaseCanvas(raster?.canvas ?? null);
      this.entries.delete(old);
    }
    void load()
      .then((raster) => {
        if (this.disposed) releaseCanvas(raster.canvas);
        else loading.raster = raster;
      })
      .catch(() => undefined)
      .finally(() => {
        loading.loading = false;
        if (!this.disposed) this.onReady();
      });
    return "waiting";
  }

  dispose(): void {
    this.disposed = true;
    for (const { raster } of this.entries.values()) releaseCanvas(raster?.canvas ?? null);
    this.entries.clear();
  }
}

import type { GradeUse } from "./colorGl";
import type { PersonMask } from "./cutout";
import { rasterSource } from "./frames";
import { rasterizeImage, releaseCanvas, type Raster } from "./image";
import type { LinkedMedia } from "./library";
import { masked } from "./mosaicDraw";
import { needsPerson, zoomsInside, type RenderPlan, type VisualSegment } from "./plan";
import { fillScale, type Size } from "./placement";
import { stillZoom, type FrameSource } from "./stage";
import { isUnder } from "./titles";
import { personIn } from "./vision";

/** 去背後放在後面的照片，要縮成多大：剛好蓋滿整個畫面；疊加的畫面只要蓋滿它自己的範圍。 */
export function behindZoom(photo: LinkedMedia, segment: VisualSegment, use: GradeUse, box: Size): number {
  const { width, height } = photo.info;
  return (fillScale(width && height ? { width, height } : null, box) ?? 1) * (use === "main" ? 1 : stillZoom(segment));
}

/** 這支影片要用到找人的 AI：有去背的片段，或有字躲在人後面。 */
export function looksForPeople({ video, overlays, graphics }: Pick<RenderPlan, "video" | "overlays" | "graphics">): boolean {
  const under = graphics.filter(isUnder);
  return [...video, ...overlays.flat()].some((segment) => segment.person)
    || video.some((segment) => needsPerson(segment, under.some((title) => title.start < segment.end && title.end > segment.start)));
}

/**
 * 輸出、封面：畫去背的片段、有字躲在人後面的那幾格之前，先把「人在哪」和「後面的照片」準備好。每條軌道各用一個，用完要 release。
 * 和預覽不同：這裡會等 AI 算完，每一格都用它自己的遮罩。
 */
export class CutoutSupply {
  private photo: { key: string; raster: Raster } | null = null;
  /** 上一次看的是哪一張（影片的哪一格，或哪一張照片）、人在哪。 */
  private seen: { assetId: string; picture: unknown; person: PersonMask } | null = null;

  constructor(private readonly media: ReadonlyMap<string, LinkedMedia>, private readonly size: Size, private readonly use: GradeUse) {}

  /** under：這一格有字躲在人後面。 */
  async dress(segment: VisualSegment, source: FrameSource, under = false): Promise<FrameSource> {
    const person = needsPerson(segment, under);
    if (!person && typeof segment.behind !== "object") return source;
    return {
      ...source,
      ...(person ? { person: await this.personOf(segment, source) } : {}),
      ...(typeof segment.behind === "object" ? { behind: await this.photoOf(segment, segment.behind.asset) } : {}),
    };
  }

  release(): void {
    releaseCanvas(this.photo?.raster.canvas ?? null);
    this.photo = null;
    this.seen = null;
  }

  private async personOf(segment: VisualSegment, source: FrameSource): Promise<PersonMask> {
    // 照片、定格、放慢時連續好幾格是同一張：人在哪只要看一次。
    const picture = source.moment ?? (zoomsInside(segment) ? undefined : source.still);
    const { seen } = this;
    if (seen && seen.assetId === segment.assetId && picture !== undefined && seen.picture === picture) return seen.person;
    const person = await personIn(source);
    this.seen = { assetId: segment.assetId, picture, person };
    return person;
  }

  private async photoOf(segment: VisualSegment, assetId: string): Promise<FrameSource | undefined> {
    const linked = this.media.get(assetId);
    if (!linked) return undefined;
    const zoom = behindZoom(linked, segment, this.use, this.size);
    const key = `${assetId}|${zoom}`;
    if (this.photo?.key !== key) {
      // 先放掉再解下一張：一張照片幾十 MB，兩張同時在記憶體裡沒有必要。
      releaseCanvas(this.photo?.raster.canvas ?? null);
      this.photo = null;
      this.photo = { key, raster: await rasterizeImage(linked.file, linked.file.name, this.size, zoom) };
    }
    return masked(rasterSource(this.photo.raster), segment.behindMosaic, null, false);
  }
}

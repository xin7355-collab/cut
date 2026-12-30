import type { ClipView } from "@cut/project-adapter";
import { sourceOffsetAt } from "@cut/project-adapter";
import type { Portrait } from "./alike";
import type { Findings } from "./badTakes";
import { thumbnailOf } from "./follow";
import { scanFootage, secondsToWatch, skimFootage, type Footage, type Partly, type ScanProgressOptions } from "./footageScan";
import type { LinkedMedia } from "./library";
import { lookOf, type Look } from "./looks";
import { greyOf, MOTION_SIZE, pyramidOf } from "./motion";
import { sampleMedia } from "./samples";
import { SHORT_ENOUGH, type SkimPlan } from "./skim";

/** 看影片的每一格佔全部時間的大部分；剩下的是挑代表畫面出來比有沒有拍重複。 */
const WATCHING = 0.9;
/** 代表畫面：片段的這幾成。頭尾常常是按下、放開錄影鍵的晃動，不看。 */
const MOMENTS = [0.15, 0.5, 0.85];

export interface Watched extends Findings {
  footage: ReadonlyMap<string, Footage>;
  /** 影片太長，沒有從頭看到尾；全部看過了就沒有這一項。 */
  partly?: Partly;
}

/** 上一次看過的結果，和那時候連結的檔案。 */
export interface SeenBefore extends Pick<Watched, "photos" | "portraits"> {
  media: ReadonlyMap<string, LinkedMedia>;
}

const sourceOf = ({ assetId, sourceStart, sourceDuration, timing }: ClipView) => JSON.stringify([assetId, sourceStart, sourceDuration, timing]);

/**
 * 看過這些片段，給 badTakes.ts 判斷哪裡拍壞了、shots.ts 判斷哪裡精彩。
 * 給 skim 就是不必每一格都看（剪短影音）：影片很長時照它的順序看，看夠了就停。
 * 給 before 就是再看一次（修好一項之後）：沒變的片段，代表畫面不用再解一次。
 */
export async function watchForBadTakes(clips: readonly ClipView[], media: ReadonlyMap<string, LinkedMedia>, { signal, onProgress }: ScanProgressOptions, { skim, before }: { skim?: SkimPlan | undefined; before?: SeenBefore | null } = {}): Promise<Watched> {
  const watching: ScanProgressOptions = { signal, onProgress: (fraction) => onProgress(fraction * WATCHING) };
  const { footage, partly } = skim && secondsToWatch(clips, media) > SHORT_ENOUGH ? await skimFootage(skim, media, watching) : { footage: await scanFootage(clips, media, watching), partly: null };
  const photos = new Map<string, Look>();
  const portraits: Portrait[] = [];
  const seen = new Map(before?.portraits.map((portrait) => [sourceOf(portrait.clip), portrait]));
  for (const [index, clip] of clips.entries()) {
    signal.throwIfAborted();
    onProgress(WATCHING + ((1 - WATCHING) * index) / clips.length);
    const linked = media.get(clip.assetId);
    // 沒看到的影片不會用到，不用比有沒有拍重複。
    if (!linked || (linked.info.kind === "video" && !footage.has(clip.id))) continue;
    const same = before?.media.get(clip.assetId) === linked ? seen.get(sourceOf(clip)) : undefined;
    if (same) {
      const photo = before!.photos.get(same.clip.id);
      if (photo) photos.set(clip.id, photo);
      portraits.push({ ...same, clip });
      continue;
    }
    const times = MOMENTS.map((share) => clip.sourceStart + sourceOffsetAt(clip.timing, clip.duration, share * clip.duration));
    const samples = await sampleMedia(linked, times, { width: MOTION_SIZE, height: MOTION_SIZE });
    const pictures = samples.map((sample) => ({ grey: greyOf(sample.pixels, sample.width, sample.height), thumb: thumbnailOf(sample, sample.width) }));
    if (linked.info.kind === "image" && pictures[0]) photos.set(clip.id, lookOf(pictures[0].grey));
    portraits.push({ clip, pictures: pictures.map(({ grey, thumb }) => ({ pyramid: pyramidOf(grey), thumb })) });
  }
  return { footage, photos, portraits, ...(partly ? { partly } : {}) };
}

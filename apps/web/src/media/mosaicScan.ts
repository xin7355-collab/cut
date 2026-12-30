import { lookAreas } from "./faces";
import type { FaceTrace } from "./faceTrace";
import { FaceWatcher, studied, type FindFaces, type Studied } from "./faceWatch";
import { openFootage, watchFrames, type OpenFootage, type SmallPicture, type Span } from "./footage";
import type { ScanProgressOptions } from "./footageScan";
import type { LinkedMedia } from "./library";
import type { FaceJob, FacesFound, SpotFound } from "./mosaicEdit";
import { sampleMedia } from "./samples";
import { joinTrails, SpotTrail, SpotWatcher, type PathPoint } from "./spotTrail";
import { facesIn, prepareVision } from "./vision";

/** 打開影片找臉、跟著框起來的東西走（馬賽克用）。規則在 faceWatch.ts、spotTrail.ts、mosaicEdit.ts，這裡只負責解畫面。 */

/** 照片看大一點：只看一次，遠處很小的臉也要找。 */
const PHOTO_SIZE = 1280;
/** 看一張照片的時間，大約是看幾秒影片：算進度用。 */
const PHOTO_SECONDS = 1;

const smallOf = async (linked: LinkedMedia): Promise<SmallPicture> => {
  const { width, height, pixels } = (await sampleMedia(linked, [0], { width: PHOTO_SIZE, height: PHOTO_SIZE }))[0]!;
  return { width, height, pixels: new Uint8ClampedArray(pixels) };
};

/** 照片只看一次，看到的都算：多出來的一眼就看得到，自己點掉就好；漏掉的不一定會發現。 */
async function facesInPhoto(linked: LinkedMedia, find: FindFaces): Promise<FaceTrace[]> {
  const faces = await find(await smallOf(linked), lookAreas(null));
  return faces.map(({ left, right, top, bottom, score }) => ({
    points: [{ time: 0, x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top }], seen: 1, score, best: 0, unsure: [],
  }));
}

export interface FaceScan {
  found: FacesFound[];
  /** 沒看成的素材（影片還沒連結、這支手機解不開畫面）的名字。 */
  unlinked: string[];
  unreadable: string[];
}

/** 看這些素材的這幾段，找出每一張臉。做到一半取消就全部不算。 */
export async function scanFaces(jobs: readonly FaceJob[], media: ReadonlyMap<string, LinkedMedia>, { signal, onProgress }: ScanProgressOptions, find: FindFaces = facesIn): Promise<FaceScan> {
  const open = jobs.flatMap(({ asset, spans }) => {
    const linked = media.get(asset.id);
    return linked ? [{ asset, spans, linked }] : [];
  });
  const scan: FaceScan = { found: [], unlinked: jobs.filter(({ asset }) => !media.has(asset.id)).map(({ asset }) => asset.name), unreadable: [] };
  if (!open.length) return scan;
  // 程式先下載好才開影片：下載要好幾秒，不用開著影片等。
  if (find === facesIn) await prepareVision("face");
  const lengthOf = ({ from, to }: Span) => Math.max(PHOTO_SECONDS, to - from);
  const total = open.flatMap(({ spans }) => spans).reduce((sum, span) => sum + lengthOf(span), 0);
  let done = 0;
  const onSeconds = (seconds: number) => {
    done += seconds;
    onProgress(Math.min(1, done / total));
  };
  for (const { asset, spans, linked } of open) {
    signal.throwIfAborted();
    if (linked.info.kind === "image") {
      scan.found.push({ assetId: asset.id, seen: spans, faces: await facesInPhoto(linked, find) });
      onSeconds(PHOTO_SECONDS);
      continue;
    }
    const jobsHere = spans.map((span) => ({ ...span, watcher: new FaceWatcher(span.from, find) }));
    if (!await watchFrames(linked, jobsHere, { signal, onSeconds })) {
      scan.unreadable.push(asset.name);
      continue;
    }
    const faces: FaceTrace[] = [];
    for (const { watcher, to } of jobsHere) faces.push(...await watcher.finish(to));
    scan.found.push({ assetId: asset.id, seen: spans, faces });
  }
  return scan;
}

/** 倒著跟的時候一次解幾秒：整段的小圖都要先留著，一秒大約 20 MB。 */
const BACK_SECONDS = 1;

async function follow(footage: OpenFootage, start: PathPoint, span: Span, { signal, onProgress }: ScanProgressOptions): Promise<SpotFound> {
  const total = Math.max(0.1, span.to - span.from);
  let done = 0;
  const seconds = (more: number) => {
    done += more;
    onProgress(Math.min(1, done / total));
  };
  /** 使用者框的那一格，和從那裡往後跟的路徑。 */
  const begun: { time: number; picture: Studied; trail: SpotTrail }[] = [];
  const ahead = new SpotWatcher((time, picture) => {
    const now = studied(picture);
    // 時間用影格自己的：播放頭可能停在兩格中間。
    if (begun[0]) begun[0].trail.step(time, now);
    else begun.push({ time, picture: now, trail: new SpotTrail({ ...start, time }, now) });
    return begun[0]!.trail.done;
  });
  await footage.watch({ from: start.time, to: span.to, watcher: ahead }, { signal, onSeconds: seconds });
  if (!begun[0]) throw new Error("這一格的畫面解不開");
  const { time: at, picture, trail: onward } = begun[0];
  onward.end(Math.max(span.to, at));

  const back = new SpotTrail({ ...start, time: at }, picture);
  let reached = at;
  while (!back.done && reached > span.from) {
    const from = Math.max(span.from, reached - BACK_SECONDS);
    const frames: [time: number, picture: Studied][] = [];
    const before = reached;
    const watcher = new SpotWatcher((time, small) => {
      if (time < before) frames.push([time, studied(small)]);
      return false;
    });
    await footage.watch({ from, to: before, watcher }, { signal, onSeconds: seconds });
    for (const [time, now] of frames.reverse()) back.step(time, now);
    // 第一格通常比 from 早一點（那一刻畫面上的就是它），下一段不用再看一次。
    reached = Math.min(from, frames.at(-1)?.[0] ?? from);
  }
  back.end(Math.min(span.from, at));
  return { ...joinTrails(back, onward), at };
}

/** 使用者在影片的某一格框起來的東西（start），在這一段裡從頭到尾在哪裡。照片不用跟。這支手機解不開的影片是 null。 */
export async function followSpot(linked: LinkedMedia, start: PathPoint, span: Span, options: ScanProgressOptions): Promise<SpotFound | null> {
  if (linked.info.kind === "image") return { points: [{ ...start, time: 0 }], at: 0, unsure: [] };
  const footage = await openFootage(linked);
  if (!footage) return null;
  try {
    return await follow(footage, start, span, options);
  } finally {
    footage.close();
  }
}

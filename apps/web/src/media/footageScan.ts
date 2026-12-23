import type { ClipView } from "@cut/project-adapter";
import type { ActionTrack } from "./action";
import { CameraLog } from "./cameraLog";
import { mergeSpans, openFootage, watchFrames, type OpenFootage, type SmallPicture, type Span, type Watcher } from "./footage";
import type { LinkedMedia } from "./library";
import { LookLog, type LookTrack } from "./looks";
import { stitch, type SkimPlan } from "./skim";
import { steadySpan, type CameraTrack } from "./steady";

/** 看片段裡的每一格：鏡頭怎麼動、畫面清不清楚、有沒有東西在動（防手震、找拍壞的、一鍵短影音共用）。算法在 motion.ts、cameraLog.ts、looks.ts、action.ts。 */

export interface Footage {
  camera: CameraTrack;
  looks: LookTrack;
  action: ActionTrack;
}

/** 看一次，每一份紀錄都留著：解開影片最花時間，找過拍壞的再開防手震（或反過來）就不用再等一次。 */
class FootageLog implements Watcher {
  private readonly camera = new CameraLog();
  private readonly looks = new LookLog();
  private wanted: Watcher[] = [];

  wants(time: number): boolean {
    this.wanted = [this.camera, this.looks].filter((log) => log.wants(time));
    return this.wanted.length > 0;
  }

  look(time: number, picture: SmallPicture): void {
    this.wanted.forEach((log) => log.look(time, picture));
  }

  get footage(): Footage {
    return { camera: this.camera.track, looks: this.looks.track, action: this.camera.action };
  }
}

/** 看過的留著：換強度、切開之後不用重看。影片重新連結（換了檔案）就重看。 */
const known = new WeakMap<LinkedMedia, Array<Span & { footage: Footage }>>();

const covers = (whole: Span, part: Span) => whole.from <= part.from + 1e-6 && whole.to >= part.to - 1e-6;
const recordOf = (linked: LinkedMedia, span: Span) => known.get(linked)?.find((record) => covers(record, span));
const lengthOf = (spans: readonly Span[]) => spans.reduce((sum, { from, to }) => sum + to - from, 0);

export interface ScanProgressOptions {
  signal: AbortSignal;
  /** 0～1。 */
  onProgress: (fraction: number) => void;
}

/** 這些片段要看哪幾支影片的哪幾秒：看過的不用再看，同一支影片重疊的合成一段。 */
function jobsOf(clips: readonly ClipView[], media: ReadonlyMap<string, LinkedMedia>) {
  const looks = clips.flatMap((clip) => {
    const linked = media.get(clip.assetId);
    return linked?.info.kind === "video" ? [{ clip, linked, span: steadySpan(clip, linked.info.duration) }] : [];
  });
  const jobs = [...new Set(looks.map(({ linked }) => linked))].flatMap((linked) => {
    const spans = mergeSpans(looks.filter((look) => look.linked === linked && !recordOf(linked, look.span)).map(({ span }) => span));
    return spans.length ? [{ linked, spans }] : [];
  });
  return { looks, jobs, seconds: lengthOf(jobs.flatMap(({ spans }) => spans)) };
}

/** 這些片段全部看完，還要看幾秒的影片。 */
export function secondsToWatch(clips: readonly ClipView[], media: ReadonlyMap<string, LinkedMedia>): number {
  return jobsOf(clips, media).seconds;
}

/** 看過這些片段：片段 id → 它那一段的紀錄（接在一起的幾段會是同一份）。沒連結影片、照片、這支手機解不開的不在結果裡。 */
export async function scanFootage(clips: readonly ClipView[], media: ReadonlyMap<string, LinkedMedia>, { signal, onProgress }: ScanProgressOptions): Promise<Map<string, Footage>> {
  const { looks, jobs, seconds: total } = jobsOf(clips, media);
  let seconds = 0;
  for (const { linked, spans } of jobs) {
    signal.throwIfAborted();
    const logs = spans.map((span) => ({ ...span, watcher: new FootageLog() }));
    const seen = await watchFrames(linked, logs, {
      signal,
      onSeconds: (more) => {
        seconds += more;
        onProgress(Math.min(1, seconds / total));
      },
    });
    if (!seen) continue;
    // 新看的包含舊的：舊的就不用留了。
    const kept = (known.get(linked) ?? []).filter((record) => !spans.some((span) => covers(span, record)));
    known.set(linked, [...logs.map(({ from, to, watcher }) => ({ from, to, footage: watcher.footage })), ...kept]);
  }
  return new Map(looks.flatMap(({ clip, linked, span }) => {
    const record = recordOf(linked, span);
    return record?.footage.camera.times.length ? [[clip.id, record.footage] as const] : [];
  }));
}

/** 沒有從頭看到尾：看了幾秒、全部幾秒、一眼都沒看到的片段。 */
export interface Partly {
  seconds: number;
  total: number;
  missed: ReadonlySet<string>;
}

/** 一次只開一支影片：下一塊在同一支就接著用，不用每一塊都重開。 */
class Reader {
  private linked: LinkedMedia | null = null;
  private footage: OpenFootage | null = null;

  async open(linked: LinkedMedia): Promise<OpenFootage | null> {
    if (this.linked !== linked) {
      this.close();
      this.footage = await openFootage(linked);
      this.linked = linked;
    }
    return this.footage;
  }

  close(): void {
    this.footage?.close();
    this.footage = null;
    this.linked = null;
  }
}

/** 影片很長：照 plan 的順序一塊一塊看，看夠了就停。partly 是沒看完的說明；全部看完了是 null。 */
export async function skimFootage({ blocks, enough, patience }: SkimPlan, media: ReadonlyMap<string, LinkedMedia>, { signal, onProgress }: ScanProgressOptions): Promise<{ footage: Map<string, Footage>; partly: Partly | null }> {
  const started = performance.now();
  const waited = () => performance.now() - started;
  const wanted = blocks.flatMap((block) => {
    const linked = media.get(block.clip.assetId);
    return linked?.info.kind === "video" ? [{ ...block, linked }] : [];
  });
  // 之前看過的（上一版、找過拍壞的）先算進來：換一版只補看不夠的。
  const before = lengthOf(wanted.filter(({ linked, ...span }) => recordOf(linked, span)));
  let seconds = before;
  // 已經夠挑了（換個長度、風格再剪一次）：上次等過了，不用再多看一分鐘。
  const patient = before >= enough ? 0 : patience;
  // 進度只算這次要看的：之前看過的也算進去，一開始就會跳到一半，「約剩幾分鐘」會少說。
  const share = (goal: number) => (goal > before ? (seconds - before) / (goal - before) : 1);
  const report = () => onProgress(Math.min(1, Math.max(share(lengthOf(wanted)), Math.min(share(enough), patient ? waited() / patient : 1))));
  const unreadable = new Set<LinkedMedia>();
  const reader = new Reader();
  try {
    for (const { linked, from, to } of wanted) {
      signal.throwIfAborted();
      if (seconds >= enough && waited() >= patient) break;
      if (unreadable.has(linked) || recordOf(linked, { from, to })) continue;
      const open = await reader.open(linked);
      if (!open) {
        unreadable.add(linked);
        continue;
      }
      const watcher = new FootageLog();
      await open.watch({ from, to, watcher }, {
        signal,
        onSeconds: (more) => {
          seconds += more;
          report();
        },
      });
      known.set(linked, [...(known.get(linked) ?? []), { from, to, footage: watcher.footage }]);
    }
  } finally {
    reader.close();
  }

  const footage = new Map<string, Footage>();
  const missed = new Set<string>();
  const readable = wanted.filter(({ linked }) => !unreadable.has(linked));
  for (const id of new Set(readable.map(({ clip }) => clip.id))) {
    const seen = readable.filter(({ clip }) => clip.id === id).sort((a, b) => a.from - b.from).flatMap(({ linked, from, to }) => {
      const record = recordOf(linked, { from, to });
      return record ? [{ from, to, footage: record.footage }] : [];
    });
    if (!seen.length) missed.add(id);
    const whole = stitch(seen);
    if (whole.camera.times.length) footage.set(id, whole);
  }
  const total = lengthOf(readable);
  return { footage, partly: seconds < total - 0.5 ? { seconds, total, missed } : null };
}

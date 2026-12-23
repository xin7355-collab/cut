import type { ClipView } from "@cut/project-adapter";
import type { ActionTrack } from "./action";
import { CameraLog } from "./cameraLog";
import { mergeSpans, watchFrames, type SmallPicture, type Span, type Watcher } from "./footage";
import type { LinkedMedia } from "./library";
import { LookLog, type LookTrack } from "./looks";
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

export interface ScanProgressOptions {
  signal: AbortSignal;
  /** 0～1。 */
  onProgress: (fraction: number) => void;
}

/** 看過這些片段：片段 id → 它那一段的紀錄（接在一起的幾段會是同一份）。沒連結影片、照片、這支手機解不開的不在結果裡。 */
export async function scanFootage(clips: readonly ClipView[], media: ReadonlyMap<string, LinkedMedia>, { signal, onProgress }: ScanProgressOptions): Promise<Map<string, Footage>> {
  const looks = clips.flatMap((clip) => {
    const linked = media.get(clip.assetId);
    return linked?.info.kind === "video" ? [{ clip, linked, span: steadySpan(clip, linked.info.duration) }] : [];
  });
  const jobs = [...new Set(looks.map(({ linked }) => linked))].flatMap((linked) => {
    const done = known.get(linked) ?? [];
    const spans = mergeSpans(looks.filter((look) => look.linked === linked && !done.some((record) => covers(record, look.span))).map(({ span }) => span));
    return spans.length ? [{ linked, spans }] : [];
  });
  const total = jobs.flatMap(({ spans }) => spans).reduce((sum, { from, to }) => sum + to - from, 0);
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
    const record = known.get(linked)?.find((item) => covers(item, span));
    return record?.footage.camera.times.length ? [[clip.id, record.footage] as const] : [];
  }));
}

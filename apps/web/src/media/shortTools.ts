import type { ClipView, ProjectView } from "@cut/project-adapter";
import type { ServiceSettings } from "./aiService";
import { planAutoColor } from "./autoColor";
import type { ShortTools } from "./autoShort";
import { watchForBadTakes } from "./badTakesScan";
import { usedRange } from "./beatCuts";
import { measureBeats } from "./beatMeter";
import { bundledSound } from "./bundledSounds";
import { planParts, type Line } from "./director";
import { askDirector } from "./directorService";
import { scanPeople } from "./followScan";
import type { LinkedMedia } from "./library";
import { scanFaces } from "./mosaicScan";
import type { OrderTools } from "./orderRun";
import { mainVideoTrack } from "./plan";
import { silenceTargets, type SilenceLevels } from "./silence";
import { measureSilenceLevels, SilenceError } from "./silenceLevels";
import { readTakenTimes } from "./takenAt";
import { measureText } from "./titles";

/** 自動剪輯要瀏覽器才做得到的事：看影片、聽聲音、找拍子、找人、問 AI。流程在 autoShort.ts（一鍵短影音）和 orderRun.ts（用說的剪）。 */

/** 剪一支短影音，做到哪一步大約是幾成（進度條、「約剩幾分鐘」用）：看畫面要一格一格解，最久。 */
const [WATCHED, BEATS_FOUND] = [0.85, 0.92];

/** 聽聲音佔幾成：畫面最多挑一分多鐘來看（skim.ts），聲音要整支聽完，影片越長佔得越多。真的 WebKit 量過，二十分鐘的影片約四成。 */
const listenShare = (seconds: number) => Math.min(0.6, seconds / (seconds + 2000));

/** 上一次聽到的、AI 上一次的回答：按「換一版」時影片沒變，不用再等一次、也不多用掉免費次數。 */
let heard: { key: string; levels: SilenceLevels | null } | null = null;
let answered: { key: string; answer: Awaited<ReturnType<ShortTools["ask"]>> } | null = null;

const soundKey = (view: ProjectView, media: ReadonlyMap<string, LinkedMedia>) => JSON.stringify((mainVideoTrack(view)?.clips ?? []).map((clip) => {
  const file = media.get(clip.assetId)?.file;
  return [clip.id, clip.start, clip.duration, clip.sourceStart, clip.timing, clip.volume > 0, file?.name, file?.size, file?.lastModified];
}));

export interface ShortToolOptions {
  media: ReadonlyMap<string, LinkedMedia>;
  signal: AbortSignal;
  settings: ServiceSettings;
  /** 正在做什麼、這一步做到幾成、整支短影音做到幾成（0～1）。 */
  onStage: (text: string, step: number, whole: number) => void;
}

export function shortTools({ media, signal, settings, onStage }: ShortToolOptions): ShortTools {
  const progress = (text: string, from: number, to: number) => {
    const report = (fraction: number) => onStage(text, fraction, from + (to - from) * fraction);
    report(0);
    return report;
  };
  /** 聽完是幾成；之前聽過、不用再聽是 0，進度才不會一開始就跳一段。 */
  let listened = 0;

  const listen = async (view: ProjectView): Promise<SilenceLevels | null> => {
    const key = soundKey(view, media);
    if (heard?.key !== key) {
      listened = listenShare((mainVideoTrack(view)?.clips ?? []).reduce((sum, { duration }) => sum + duration, 0));
      const levels = await measureSilenceLevels(view, media, silenceTargets(view), { signal, onProgress: progress("聽每一段的聲音", 0, listened) }).catch((error: unknown) => {
        // 都是照片、影片沒錄到聲音、舊 iPhone 解不開聲音：只看畫面挑就好。
        if (error instanceof SilenceError) return null;
        throw error;
      });
      heard = { key, levels };
    }
    return heard.levels;
  };

  const ask = async (lines: readonly Line[], seconds: number) => {
    const key = JSON.stringify([seconds, lines]);
    if (answered?.key !== key) {
      const report = progress("請 AI 看字幕", 0, WATCHED);
      const { verdicts, failures } = await askDirector(settings, planParts(lines, "short", seconds), { signal, onProgress: ({ part, parts }) => report((part - 1) / parts) });
      answered = { key, answer: { removed: new Set(verdicts.keys()), notes: failures.map(({ index, message }) => `AI 沒看完第 ${index} 段字幕，那一段是手機自己挑的：${message}`) } };
    }
    return answered.answer;
  };

  /** 內建的配樂。按了取消就不等了：下載停不下來，讓它在背景自己收完，下次要用就有。 */
  const download = (id: string) => new Promise<LinkedMedia>((resolve, reject) => {
    signal.throwIfAborted();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    bundledSound(id).then(resolve, reject);
  });

  return {
    media,
    measure: measureText,
    newId: () => globalThis.crypto.randomUUID(),
    signal,
    watch: (clips, skim) => watchForBadTakes(clips, media, { signal, onProgress: progress("一格一格看畫面", listened, WATCHED) }, { skim }),
    listen,
    song: (id) => {
      progress("下載配樂", 0, 0);
      return download(id);
    },
    beats: async (song) => {
      const linked = media.get(song.assetId) ?? (song.bundled ? await download(song.bundled) : undefined);
      if (!linked) throw new Error("音樂檔還沒連結，到「專案」選擇它");
      return measureBeats(linked, usedRange(song), { signal, onProgress: progress("找音樂的拍子", WATCHED, BEATS_FOUND) });
    },
    people: (clips: readonly ClipView[], fps) => scanPeople(clips, media, { fps, signal, onProgress: progress("找畫面裡的人", BEATS_FOUND, 1) }),
    takenAt: (clips) => readTakenTimes(clips, media),
    ask,
  };
}

/** 照著說的做：比剪短影音多了量亮度、找臉。 */
export function orderTools(options: ShortToolOptions): OrderTools {
  const { media, signal, onStage } = options;
  return {
    ...shortTools(options),
    brighten: (view, clips) => planAutoColor(view, clips, media, (done, total) => {
      signal.throwIfAborted();
      onStage("看畫面的亮度、顏色", done / total, done / total);
    }),
    faces: (jobs) => {
      const report = (fraction: number) => onStage("一格一格找臉", fraction, fraction);
      report(0);
      return scanFaces(jobs, media, { signal, onProgress: report });
    },
  };
}

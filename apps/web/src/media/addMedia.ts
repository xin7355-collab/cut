import { EDITKIN_IMAGE_SECONDS, newMediaAsset, newTimelineClip, usableFrames, type ProjectView, type TrackView } from "@cut/project-adapter";
import type { AssetInput, ClipInput, EditCommand } from "@cut/editor-core";
import type { MediaInfo } from "./library";
import { mainVideoTrack } from "./plan";
import { jointCommands } from "./transitions";

/** 選好、讀過的一個檔案。 */
export interface PickedMedia {
  name: string;
  info: MediaInfo;
}

export interface Problem {
  name: string;
  reason: string;
}

export interface VisualPlan {
  /** null：沒有一個能加（原因在 problems）。 */
  command: EditCommand | null;
  /** 新素材 id → 第幾個選的檔案：加好後用來連結手機上的檔案。 */
  added: Array<{ assetId: string; index: number }>;
  problems: Problem[];
  videos: number;
  photos: number;
  /** 插在時間軸的第幾秒；接在最後面是 null。 */
  insertedAt: number | null;
}

/** 照片每張顯示幾秒。上限是 Editkin 匯入照片的長度（照片片段不能比素材長）。 */
export const PHOTO_SECONDS = [2, 3, 5] as const;

function defaultId(): string {
  return globalThis.crypto.randomUUID();
}

/** 軌道最後一個片段結束在第幾格（用整數格數算，接上去的片段才不會因為浮點誤差和前一段重疊）。 */
function endFrame(track: TrackView, fps: number): number {
  return Math.max(0, ...track.clips.map((clip) => Math.round(clip.end * fps)));
}

/**
 * 影片、照片照選的順序加進主畫面軌，一次加完（一筆可以復原）。
 * at 不給就接在最後面；給了就插在那個時間點：落在片段中間會先把那一段切開，後面的片段、字幕、音效全部往後移
 * （insert_gap），接點原本的轉場留在插入的第一段前面。
 */
export function planVisual(view: ProjectView, picked: readonly PickedMedia[], options: { photoSeconds: number; at?: number | null; newId?: () => string }): VisualPlan {
  const newId = options.newId ?? defaultId;
  const main = mainVideoTrack(view);
  const problems: Problem[] = [];
  const result: VisualPlan = { command: null, added: [], problems, videos: 0, photos: 0, insertedAt: null };
  if (!main) {
    problems.push({ name: "主畫面軌", reason: "這份專案沒有畫面軌，請在電腦上用 Editkin 加。" });
    return result;
  }
  if (main.locked) {
    problems.push({ name: main.name, reason: "主畫面軌鎖定了，請在電腦上用 Editkin 解鎖。" });
    return result;
  }
  const fps = view.fps;
  const last = endFrame(main, fps);
  const wanted = options.at === undefined || options.at === null ? last : Math.max(0, Math.round(options.at * fps));
  // 播放頭可能停在影片結束之後（字幕、音樂比影片長）：那裡和「接在最後面」一樣，不留一段黑畫面。
  const at = wanted < last ? wanted : null;
  const frameOf = (seconds: number) => Math.round(seconds * fps);
  const straddling = at === null ? undefined : main.clips.find((clip) => frameOf(clip.start) < at && at < frameOf(clip.end));
  if (straddling && !straddling.analysis.canRetime) {
    problems.push({ name: "播放頭的位置", reason: "這一段有電腦版的動畫等設定，手機不能從中間切開：把播放頭移到兩段的接縫，或改成接在最後面。" });
    return result;
  }
  const photoFrames = Math.min(Math.round(options.photoSeconds * fps), usableFrames(EDITKIN_IMAGE_SECONDS, fps));
  let frame = at ?? last;
  const commands: EditCommand[] = [];
  const clipIds: string[] = [];
  picked.forEach((item, index) => {
    const { info } = item;
    let frames: number;
    if (info.kind === "image") {
      frames = photoFrames;
      result.photos += 1;
    } else if (info.kind === "video") {
      if (!info.videoDecodable) {
        problems.push({ name: item.name, reason: "這個瀏覽器解不開這支影片的格式（請用 iPhone 的 Safari，或把相機格式改成「最相容」）。" });
        return;
      }
      frames = usableFrames(info.duration, fps);
      if (frames < 1) {
        problems.push({ name: item.name, reason: `影片太短（不到 1/${Math.round(fps)} 秒）。` });
        return;
      }
      result.videos += 1;
    } else {
      problems.push({ name: item.name, reason: "這是聲音檔：請到「聲音」加背景音樂。" });
      return;
    }
    const assetId = `asset-${newId()}`;
    const clipId = `clip-${newId()}`;
    const asset = newMediaAsset({ id: assetId, name: item.name, kind: info.kind, duration: info.duration, width: info.width, height: info.height });
    const clip = newTimelineClip({ id: clipId, assetId, trackId: main.id, timelineStart: frame / fps, sourceStart: 0, duration: frames / fps, volume: 1 });
    commands.push({ type: "import_asset", asset: asset as unknown as AssetInput }, { type: "add_clip", clip: clip as ClipInput });
    clipIds.push(clipId);
    result.added.push({ assetId, index });
    frame += frames;
  });
  if (!commands.length) return result;
  if (at !== null) {
    const time = at / fps;
    if (straddling) commands.unshift({ type: "split_clip", clipId: straddling.id, at: time, newClipId: `clip-${newId()}` }, { type: "insert_gap", at: time, seconds: (frame - at) / fps });
    else commands.unshift({ type: "insert_gap", at: time, seconds: (frame - at) / fps });
    const left = main.clips.find((clip) => frameOf(clip.end) === at);
    const right = main.clips.find((clip) => frameOf(clip.start) === at);
    if (left?.transitionOut && right?.transitionIn) {
      const [, incoming] = jointCommands(left.id, clipIds[0]!, { ...left.transitionOut });
      commands.push(incoming, { type: "set_clip_creative", clipId: right.id, patch: { transitionIn: null } });
    }
    result.insertedAt = time;
  }
  const label = result.videos && result.photos ? "加入影片和照片" : result.photos ? "加入照片" : "加入影片";
  result.command = { type: "batch", label, commands };
  return result;
}

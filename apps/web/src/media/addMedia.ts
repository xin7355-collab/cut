import { BACKGROUND_MUSIC_ROLE, EDITKIN_IMAGE_SECONDS, newMediaAsset, newTimelineClip, usableFrames, type ProjectView, type TrackView } from "@cut/project-adapter";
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

export const MUSIC_VOLUMES = [
  { value: 0.1, label: "10%（很小聲）" },
  { value: 0.2, label: "20%" },
  { value: 0.3, label: "30%（建議：聽得清楚講話）" },
  { value: 0.5, label: "50%" },
  { value: 1, label: "100%（原本的音量）" },
] as const;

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
      problems.push({ name: item.name, reason: "這是聲音檔：請用「加背景音樂」。" });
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

/** 背景音樂放哪一條軌：Editkin 預設的 audio-main，沒有就第一條聲音軌。 */
export function musicTrack(view: ProjectView): TrackView | null {
  return view.tracks.find((track) => track.kind === "audio" && track.id === "audio-main") ?? view.tracks.find((track) => track.kind === "audio") ?? null;
}

export type MusicPlan =
  | { ok: true; command: EditCommand; assetId: string; start: number; duration: number; /** 音樂比影片長，在影片結尾切掉 */ trimmed: boolean; /** 音樂結束後影片還有幾秒沒有音樂 */ silentTail: number }
  | { ok: false; error: string };

/**
 * 背景音樂從 start 開始放在聲音軌，放到影片結尾（或下一段音樂前）為止；比影片短就放完為止。
 * start 落在已經有的音樂上時不加：疊兩首要另外調音量，手機上先不做。
 */
export function planMusic(view: ProjectView, picked: PickedMedia, options: { start: number; volume: number; newId?: () => string }): MusicPlan {
  const newId = options.newId ?? defaultId;
  const track = musicTrack(view);
  if (!track) return { ok: false, error: "這份專案沒有聲音軌，請在電腦上用 Editkin 加一條。" };
  if (track.locked) return { ok: false, error: "聲音軌鎖定了，請在電腦上用 Editkin 解鎖。" };
  const { info } = picked;
  if (info.kind === "image" || (info.kind === "video" && !info.audioCodec)) return { ok: false, error: `「${picked.name}」沒有聲音，請選音樂檔（MP3、M4A）。` };
  const fps = view.fps;
  const main = mainVideoTrack(view);
  const videoEnd = main ? endFrame(main, fps) : 0;
  const startFrame = Math.max(0, Math.round(options.start * fps));
  if (videoEnd > 0 && startFrame >= videoEnd) return { ok: false, error: "播放頭已經在影片最後面了：把播放頭移到要開始放音樂的地方。" };
  if (track.clips.some((clip) => Math.round(clip.start * fps) <= startFrame && startFrame < Math.round(clip.end * fps))) {
    return { ok: false, error: "這個時間點已經有音樂了：先刪掉原本那段，或把播放頭移到沒有音樂的地方。" };
  }
  const nextFrame = Math.min(...track.clips.map((clip) => Math.round(clip.start * fps)).filter((value) => value > startFrame));
  const limit = Math.min(videoEnd > 0 ? videoEnd : Number.POSITIVE_INFINITY, nextFrame);
  const available = usableFrames(info.duration, fps);
  const frames = Math.min(available, limit - startFrame);
  if (frames < 1) return { ok: false, error: `「${picked.name}」太短了（不到 1/${Math.round(fps)} 秒）。` };
  const assetId = `asset-${newId()}`;
  // 標成背景音樂：輸出時（手機與電腦版 Editkin 都一樣）頭尾淡入淡出、有人講話時自動壓低。
  const asset = newMediaAsset({ id: assetId, name: picked.name, kind: info.kind, duration: info.duration, role: BACKGROUND_MUSIC_ROLE, width: info.width, height: info.height });
  const clip = newTimelineClip({ id: `clip-${newId()}`, assetId, trackId: track.id, timelineStart: startFrame / fps, sourceStart: 0, duration: frames / fps, volume: options.volume });
  return {
    ok: true,
    command: { type: "batch", label: "加入背景音樂", commands: [{ type: "import_asset", asset: asset as unknown as AssetInput }, { type: "add_clip", clip: clip as ClipInput }] },
    assetId,
    start: startFrame / fps,
    duration: frames / fps,
    trimmed: available > frames,
    silentTail: Number.isFinite(limit) && limit === videoEnd ? Math.max(0, (videoEnd - startFrame - frames) / fps) : 0,
  };
}

import { ALL_FORMATS, BlobSource, Input } from "mediabunny";
import type { MediaInfo } from "./library";

/** 給使用者看的錯誤：訊息裡說得出是哪種問題、可以怎麼做。 */
export class MediaError extends Error {
  override name = "MediaError";
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 讀影片的長度、尺寸、編碼，以及這支手機的瀏覽器能不能解碼。只讀檔頭與索引（BlobSource 按需讀取片段），
 * 幾百 MB 的影片也不會整個讀進記憶體。
 */
export async function probeMedia(file: File): Promise<MediaInfo> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    let video;
    let audio;
    try {
      video = await input.getPrimaryVideoTrack();
      audio = await input.getPrimaryAudioTrack();
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotReadableError") {
        throw new MediaError("讀不到這個檔案：如果是 iCloud 照片，請先在「照片」App 裡打開它、等它下載完再選。");
      }
      throw new MediaError(`看不懂這個檔案的格式（${reason(error)}）：請選 iPhone 拍的影片，或 MP4、MOV 檔。`);
    }
    const main = video ?? audio;
    if (!main) throw new MediaError("這個檔案裡沒有影片或聲音。");
    // 第一格是負的時間（被剪掉的前導）不算；從 0 或第一格開始。
    const startTime = Math.max(0, await main.getFirstTimestamp());
    const end = await input.computeDuration([main]);
    const duration = end - startTime;
    if (!Number.isFinite(duration) || duration <= 0) throw new MediaError("這個檔案的長度是 0，可能沒拍完或已損壞。");
    return {
      kind: video ? "video" : "audio",
      duration,
      startTime,
      width: video ? await video.getDisplayWidth() : null,
      height: video ? await video.getDisplayHeight() : null,
      videoCodec: video ? await video.getCodec() : null,
      videoDecodable: video ? await video.canDecode() : false,
      audioCodec: audio ? await audio.getCodec() : null,
      audioDecodable: audio ? await audio.canDecode() : false,
    };
  } finally {
    input.dispose();
  }
}

export type ProbeOutcome = { file: File; info: MediaInfo } | { file: File; error: string };

/** 一支一支讀（不同時開好幾支）：同時解析多個大檔會讓舊 iPhone 記憶體吃緊。 */
export async function probeFiles(files: readonly File[], onProgress?: (done: number, total: number) => void): Promise<ProbeOutcome[]> {
  const results: ProbeOutcome[] = [];
  for (const [index, file] of files.entries()) {
    onProgress?.(index, files.length);
    try {
      results.push({ file, info: await probeMedia(file) });
    } catch (error) {
      results.push({ file, error: error instanceof MediaError ? error.message : `讀取失敗：${reason(error)}` });
    }
  }
  onProgress?.(files.length, files.length);
  return results;
}

/** 解不開時給的建議：iPhone 的 HEVC（高效率）影片在部分瀏覽器不能用網頁解碼。 */
export function undecodableHint(codec: string | null): string {
  const name = codec === "hevc" ? "HEVC（高效率）" : codec ?? "未知";
  return `這支影片的格式是 ${name}，這個瀏覽器不能在網頁裡解碼。請用 iPhone 的 Safari；還是不行的話，到「設定 > 相機 > 格式」改成「最相容」後重新拍攝。`;
}

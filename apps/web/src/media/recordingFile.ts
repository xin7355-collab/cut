import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output } from "mediabunny";
import type { LinkedMedia } from "./library";
import { probeMedia } from "./probe";

/**
 * 瀏覽器錄出來的檔案沒有寫長度，也沒有索引（邊錄邊寫）：預覽跳不到中間、長度讀出來是 0。
 * 換一個外殼重新包好；聲音原封不動，不重新壓縮。
 */
async function rewrap(blob: Blob): Promise<Blob> {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
  const target = new BufferTarget();
  try {
    const conversion = await Conversion.init({ input, output: new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target }) });
    await conversion.execute();
    return new Blob([target.buffer!], { type: "audio/mp4" });
  } finally {
    input.dispose();
  }
}

/** 整理好、讀得出長度的旁白檔；重新包裝失敗就用原本的（瀏覽器自己錄的，至少自己放得出來）。 */
export async function recordingFile(blob: Blob, name: string): Promise<LinkedMedia> {
  let file: File;
  try {
    file = new File([await rewrap(blob)], `${name}.m4a`, { type: "audio/mp4" });
  } catch {
    file = rawRecording(blob, name);
  }
  return { file, info: await probeMedia(file) };
}

/** 沒整理過的錄音：整理失敗時至少讓使用者存得下來。 */
export function rawRecording(blob: Blob, name: string): File {
  return new File([blob], `${name}.${blob.type.includes("webm") ? "webm" : "m4a"}`, { type: blob.type || "audio/mp4" });
}

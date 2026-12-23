/** 素材有一段解不開，多半是檔案那裡壞了（下載到一半、錄影被中斷）。訊息說得出是哪一支、哪裡：才知道要剪掉哪一段。 */
export class UnreadableError extends Error {
  override name = "UnreadableError";

  /** sound：解不開的是聲音，畫面沒問題。 */
  constructor(message: string, readonly sound: boolean, cause: unknown) {
    super(message, { cause });
  }
}

/** 這些有自己的說明，不是檔案壞掉：使用者取消、手機清掉了檔案、空間不夠、照片打不開、AI 讀不到。 */
const EXPLAINED = new Set(["AbortError", "NotReadableError", "NotFoundError", "QuotaExceededError", "ImageError", "VisionError", "RenderError", "UnreadableError"]);

/** 解碼器只會說「Decoding error.」：換成說得出哪一支（file）、哪裡（where，例如「在時間軸 0:03.9 附近」）的錯誤。 */
export function unreadable(error: unknown, file: string, where: string, sound = false): unknown {
  if (error instanceof Error && EXPLAINED.has(error.name)) return error;
  const reason = (error instanceof Error ? error.message : String(error)).replace(/[.。]+$/, "");
  return new UnreadableError(`「${file}」${where}解不開，檔案那一段可能壞了（${reason}）`, sound, error);
}

/** 看影片、聽聲音的工具：檔案有一段壞掉時，說怎麼做；不是這種錯誤是 null。 */
export function brokenPartHelp(error: unknown): string | null {
  return error instanceof UnreadableError ? `${error.message}。把那一段剪掉，再試一次。` : null;
}

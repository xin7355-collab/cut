import type { ClipView } from "@cut/project-adapter";
import type { LinkedMedia } from "./library";

/** 拍攝時間：影片讀 MOV／MP4 裡的時間，照片讀 EXIF。用來把片段照拍攝先後排好。 */

/** EXIF 幾乎都在檔案開頭；最多讀這麼多，不把整張照片讀進來。 */
const PHOTO_HEAD_BYTES = 1024 * 1024;
/** 1990 年以前、比現在還晚超過兩天的，是相機沒設時間或轉檔時亂填的，不能當拍攝時間。 */
const EARLIEST = Date.UTC(1990, 0, 1);
const FUTURE_MS = 2 * 24 * 60 * 60 * 1000;

export function plausibleTime(time: number | null | undefined, now = Date.now()): number | null {
  return typeof time === "number" && Number.isFinite(time) && time >= EARLIEST && time <= now + FUTURE_MS ? time : null;
}

/** EXIF 的「2026:12:23 14:05:09」；有時區（+08:00）就照時區，沒有就當成這支手機的當地時間。 */
export function parseExifDate(text: string, offset: string | null = null): number | null {
  const match = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(text);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number) as [number, number, number, number, number, number];
  const zone = /^([+-])(\d{2}):?(\d{2})/.exec(offset ?? "");
  if (!zone) return new Date(year, month - 1, day, hour, minute, second).getTime();
  const shift = (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60_000;
  return Date.UTC(year, month - 1, day, hour, minute, second) - shift;
}

const TAG_DATE_TIME = 0x0132;
const TAG_EXIF_IFD = 0x8769;
const TAG_DATE_ORIGINAL = 0x9003;
const TAG_OFFSET_ORIGINAL = 0x9011;

/** 讀一段 TIFF（EXIF 的內容）裡的拍攝時間。每次讀之前都檢查範圍：壞掉的檔案只會得到 null，不會出錯。 */
function tiffDate(view: DataView, base: number): number | null {
  const size = view.byteLength;
  const order = base + 8 <= size ? view.getUint16(base) : 0;
  if (order !== 0x4949 && order !== 0x4d4d) return null;
  const little = order === 0x4949;
  if (view.getUint16(base + 2, little) !== 42) return null;
  const text = (entry: number): string | null => {
    const count = view.getUint32(entry + 4, little);
    const at = count <= 4 ? entry + 8 : base + view.getUint32(entry + 8, little);
    if (count < 1 || count > 64 || at + count > size) return null;
    let value = "";
    for (let index = 0; index < count; index += 1) value += String.fromCharCode(view.getUint8(at + index));
    return value.replace(/\0.*$/s, "");
  };
  const entries = (offset: number): Map<number, number> => {
    const found = new Map<number, number>();
    const start = base + offset;
    if (offset < 8 || start + 2 > size) return found;
    const count = view.getUint16(start, little);
    for (let index = 0; index < count; index += 1) {
      const entry = start + 2 + index * 12;
      if (entry + 12 > size) break;
      found.set(view.getUint16(entry, little), entry);
    }
    return found;
  };
  const main = entries(view.getUint32(base + 4, little));
  const pointer = main.get(TAG_EXIF_IFD);
  const exif = pointer === undefined ? new Map<number, number>() : entries(view.getUint32(pointer + 8, little));
  const original = exif.get(TAG_DATE_ORIGINAL);
  if (original !== undefined) {
    const offset = exif.get(TAG_OFFSET_ORIGINAL);
    return parseExifDate(text(original) ?? "", offset === undefined ? null : text(offset));
  }
  const modified = main.get(TAG_DATE_TIME);
  return modified === undefined ? null : parseExifDate(text(modified) ?? "");
}

/** 照片的拍攝時間：JPEG、HEIC 的 EXIF 前面有「Exif\0\0」，PNG（iPhone 截圖）是 eXIf 區塊。 */
export function exifTakenAt(bytes: Uint8Array): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let index = 0; index + 12 < bytes.length; index += 1) {
    if (bytes[index + 1] !== 0x78 && bytes[index + 1] !== 0x58) continue;
    const word = String.fromCharCode(bytes[index]!, bytes[index + 1]!, bytes[index + 2]!, bytes[index + 3]!);
    const start = word === "Exif" && bytes[index + 4] === 0 && bytes[index + 5] === 0 ? index + 6 : word === "eXIf" ? index + 4 : -1;
    if (start < 0) continue;
    const time = tiffDate(view, start);
    if (time !== null) return time;
  }
  return null;
}

async function videoTakenAt(file: File): Promise<number | null> {
  const { ALL_FORMATS, BlobSource, Input } = await import("mediabunny");
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const tags = await input.getMetadataTags();
    // date 是 iPhone 寫的拍攝時間（含時區）；creationTime 是檔案本身的建立時間，轉過檔的影片可能是轉檔那一刻。
    return tags.date?.getTime() ?? tags.creationTime?.getTime() ?? null;
  } finally {
    input.dispose();
  }
}

/** 這個檔案的拍攝時間（毫秒）；檔案裡沒寫、讀不出來就是 null。不用「檔案修改時間」：從相簿選進來的檔案，那是選檔的時間。 */
export async function readTakenAt(file: File, kind: "video" | "audio" | "image"): Promise<number | null> {
  try {
    const time = kind === "image" ? exifTakenAt(new Uint8Array(await file.slice(0, PHOTO_HEAD_BYTES).arrayBuffer())) : await videoTakenAt(file);
    return plausibleTime(time);
  } catch {
    return null;
  }
}

/** 每個素材的拍攝時間；沒連結檔案、檔案裡沒寫的是 null。一個一個讀：同時開好幾支大影片，舊 iPhone 記憶體會吃緊。 */
export async function readTakenTimes(clips: readonly ClipView[], media: ReadonlyMap<string, LinkedMedia>): Promise<Map<string, number | null>> {
  const taken = new Map<string, number | null>();
  for (const { assetId } of clips) {
    if (taken.has(assetId)) continue;
    const linked = media.get(assetId);
    taken.set(assetId, linked ? await readTakenAt(linked.file, linked.info.kind) : null);
  }
  return taken;
}

export interface TimeOrder {
  order: string[];
  /** 沒有拍攝時間的素材（排在最後面，照原本的順序）。 */
  undated: string[];
}

/** 照拍攝時間由早到晚；同一支影片切開的好幾段照影片裡的先後。 */
export function orderByTime(clips: readonly ClipView[], takenAt: ReadonlyMap<string, number | null>): TimeOrder {
  const time = (clip: ClipView) => takenAt.get(clip.assetId) ?? null;
  const dated = clips.filter((clip) => time(clip) !== null).sort((a, b) => time(a)! - time(b)! || a.sourceStart - b.sourceStart);
  const rest = clips.filter((clip) => time(clip) === null);
  return { order: [...dated, ...rest].map((clip) => clip.id), undated: [...new Set(rest.map((clip) => clip.assetId))] };
}

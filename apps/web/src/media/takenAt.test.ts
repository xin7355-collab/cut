import { describe, expect, it } from "vitest";
import type { ClipView } from "@cut/project-adapter";
import { exifTakenAt, orderByTime, parseExifDate, plausibleTime } from "./takenAt";

interface Entry {
  tag: number;
  text: string;
}

/** 做一段最小的 TIFF：主目錄（可選 DateTime）→ EXIF 子目錄（拍攝時間、時區）。 */
function tiff({ little = false, main = [], exif = [] }: { little?: boolean; main?: Entry[]; exif?: Entry[] }): Uint8Array {
  const bytes = new Uint8Array(512);
  const view = new DataView(bytes.buffer);
  bytes.set(little ? [0x49, 0x49] : [0x4d, 0x4d]);
  view.setUint16(2, 42, little);
  view.setUint32(4, 8, little);
  let data = 200;
  const writeText = (at: number, entry: Entry) => {
    view.setUint16(at, entry.tag, little);
    view.setUint16(at + 2, 2, little);
    view.setUint32(at + 4, entry.text.length + 1, little);
    view.setUint32(at + 8, data, little);
    for (let index = 0; index < entry.text.length; index += 1) bytes[data + index] = entry.text.charCodeAt(index);
    data += entry.text.length + 1;
  };
  view.setUint16(8, main.length + 1, little);
  main.forEach((entry, index) => writeText(10 + index * 12, entry));
  const pointer = 10 + main.length * 12;
  view.setUint16(pointer, 0x8769, little);
  view.setUint16(pointer + 2, 4, little);
  view.setUint32(pointer + 4, 1, little);
  view.setUint32(pointer + 8, 100, little);
  view.setUint16(100, exif.length, little);
  exif.forEach((entry, index) => writeText(102 + index * 12, entry));
  return bytes;
}

const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const join = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((part) => [...part]));
const TAKEN = { tag: 0x9003, text: "2026:12:20 14:05:09" };

describe("照片的拍攝時間（EXIF）", () => {
  it("JPEG／HEIC 的 Exif 區塊：大端、小端都讀得到，有時區就照時區算", () => {
    const zone = { tag: 0x9011, text: "+08:00" };
    for (const little of [false, true]) {
      const file = join(ascii("\xff\xd8\xff\xe1"), ascii("Exif\0\0"), tiff({ little, exif: [TAKEN, zone] }));
      expect(exifTakenAt(file)).toBe(Date.UTC(2026, 11, 20, 6, 5, 9));
    }
  });

  it("PNG（iPhone 截圖）的 eXIf 區塊、沒有時區時當成當地時間", () => {
    const file = join(ascii("\x89PNG\r\n\x1a\n"), ascii("....eXIf"), tiff({ exif: [TAKEN] }));
    expect(exifTakenAt(file)).toBe(new Date(2026, 11, 20, 14, 5, 9).getTime());
  });

  it("沒有拍攝時間時用檔案記的時間；前面碰巧出現 Exif 字樣也找得到後面真的那段", () => {
    const file = join(ascii("Exif\0\0亂碼".replace(/[^\0-\xff]/g, "?")), ascii("Exif\0\0"), tiff({ main: [{ tag: 0x0132, text: "2025:01:02 03:04:05" }] }));
    expect(exifTakenAt(file)).toBe(new Date(2025, 0, 2, 3, 4, 5).getTime());
  });

  it("壞掉、被截斷、沒有 EXIF 的檔案回 null，不會出錯", () => {
    const good = join(ascii("Exif\0\0"), tiff({ exif: [TAKEN] }));
    expect(exifTakenAt(new Uint8Array(0))).toBeNull();
    expect(exifTakenAt(ascii("沒有".replace(/[^\0-\xff]/g, "x").repeat(50)))).toBeNull();
    for (let length = 0; length < good.length; length += 7) expect(() => exifTakenAt(good.slice(0, length))).not.toThrow();
    const wild = good.slice();
    wild.set([0xff, 0xff, 0xff, 0xff], 10);
    expect(exifTakenAt(wild)).toBeNull();
  });

  it("亂填的時間不算（相機沒設時間、未來的日期）", () => {
    const now = Date.UTC(2026, 11, 23);
    expect(parseExifDate("0000:00:00 00:00:00") === null || plausibleTime(parseExifDate("0000:00:00 00:00:00"), now) === null).toBe(true);
    expect(plausibleTime(Date.UTC(1904, 0, 1), now)).toBeNull();
    expect(plausibleTime(Date.UTC(2027, 5, 1), now)).toBeNull();
    expect(plausibleTime(Date.UTC(2026, 11, 20), now)).toBe(Date.UTC(2026, 11, 20));
    expect(plausibleTime(NaN, now)).toBeNull();
  });
});

describe("照拍攝時間排序", () => {
  const clip = (id: string, assetId: string, sourceStart = 0) => ({ id, assetId, sourceStart }) as ClipView;

  it("由早到晚；同一支影片切開的照影片裡的先後；沒有時間的排最後、照原本的順序", () => {
    const clips = [clip("a2", "a", 5), clip("x", "none"), clip("b", "b"), clip("a1", "a", 1), clip("y", "other")];
    const result = orderByTime(clips, new Map([["a", 2000], ["b", 1000], ["none", null]]));
    expect(result).toEqual({ order: ["b", "a1", "a2", "x", "y"], undated: ["none", "other"] });
  });
});

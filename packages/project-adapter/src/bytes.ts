/**
 * 一格一筆的路徑（防手震、馬賽克）存成一串 base64 文字：專案檔一行寫一個數字，存成一般的陣列會多好幾萬行，
 * 而且每次修改專案都要被整個走過一遍。
 */

export function bytesToText(bytes: DataView): string {
  let text = "";
  for (let index = 0; index < bytes.byteLength; index += 1) text += String.fromCharCode(bytes.getUint8(index));
  return btoa(text);
}

/** 不是 base64 是 null。 */
export function textToBytes(value: string): DataView | null {
  let text: string;
  try {
    text = atob(value);
  } catch {
    return null;
  }
  const bytes = new DataView(new ArrayBuffer(text.length));
  for (let index = 0; index < text.length; index += 1) bytes.setUint8(index, text.charCodeAt(index));
  return bytes;
}

/** 影片檔的時間和存下來的可能差一點點捨入誤差；比 240 fps 的一格（4 毫秒）小很多。 */
export const SAME_FRAME = 5e-4;

/** 素材第 time 秒是哪一筆：最後一個「不比它晚」的；在頭尾之外就用最近的那一筆。times 越來越大。 */
export function recordAt(times: Float64Array, time: number): number {
  let low = 0;
  let high = times.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (times[middle]! <= time + SAME_FRAME) low = middle;
    else high = middle - 1;
  }
  return low;
}

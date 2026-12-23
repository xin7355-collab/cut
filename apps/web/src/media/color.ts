import { COLOR_KEYS, COLOR_RANGES, NEUTRAL_COLOR, type ColorKey, type ColorPatch, type ColorValues } from "@cut/editor-core";

/**
 * 濾鏡／調色：照 Editkin 0.15 輸出時的 ffmpeg 濾鏡鏈，逐步模擬每一格的顏色怎麼變。
 * 預覽和輸出都用這裡算出的 3D 色彩表，手機上看到的就是輸出的顏色，也接近電腦版 Editkin 輸出的顏色。
 *
 * 濾鏡鏈的順序與條件（render/ffmpegComposite.ts compositorVideoFilters）：
 * 1. 白平衡（只有三個通道有值時）：在 Rec.709 線性光下乘上 2^值（color/linearWhiteBalance.ts）。
 * 2. 色調曲線（有色溫、色調、對比中心、陰影、亮部、黑色、白色其中一個時）：ffmpeg curves（natural cubic spline，8 位元查表），
 *    接著色溫／色調有值時加 ffmpeg colorbalance（暗部、中間調、亮部各自位移）。
 * 3. 曝光（不是 0 時）：乘上 2^曝光（Editkin 限制在 ±3）。
 * 4. 亮度、對比、飽和度（有一個不是預設時）：ffmpeg eq，在 YUV（BT.601、有限範圍）上用整數公式算。
 * 5. 色相（不是 0 時）：ffmpeg hue，旋轉 UV。
 * 每一步的整數取捨也照 ffmpeg 6.1 做；和真的 ffmpeg 比對的結果見 color.test.ts 與 docs/DECISIONS.md「濾鏡」。
 */

/** 預覽與輸出用的色彩表邊長：格點是 0、5、10…255，剛好是整數色階，曲線不用另外內插。52³ 格 RGBA 約 550 KB。 */
export const LUT_SIZE = 52;
const LUT_STEP = 255 / (LUT_SIZE - 1);

/** 片段的調色值：缺的照 Editkin 開檔時補預設；任何值超出範圍（Editkin 也打不開）或全是預設值時是 null（不調色）。 */
export function gradeOf(color: Readonly<Record<string, number>> | null | undefined): ColorValues | null {
  if (!color) return null;
  const values = { ...NEUTRAL_COLOR };
  let neutral = true;
  for (const key of COLOR_KEYS) {
    const value = color[key] ?? NEUTRAL_COLOR[key];
    const [min, max] = COLOR_RANGES[key];
    if (!Number.isFinite(value) || value < min || value > max) return null;
    values[key] = value;
    if (value !== NEUTRAL_COLOR[key]) neutral = false;
  }
  return neutral ? null : values;
}

/** 同一組調色值的代號：快取色彩表用。 */
export function gradeKey(grade: ColorValues): string {
  return COLOR_KEYS.map((key) => grade[key]).join(",");
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
/** Editkin 把數值寫進濾鏡字串時只留 6 位小數（primaryGrade.ts 的 n()）。 */
const six = (value: number) => Number(value.toFixed(6));
/** ffmpeg eq 把參數存成 float（av_clipf），整數公式用的是 float 的值：0.02 會變成 0.0199999995…，影響取整。 */
const f32 = Math.fround;

/** Editkin 的色調曲線五個點（primaryGrade.ts monotonicPoints）。 */
function tonePoints(grade: ColorValues): [number, number][] {
  const raw: [number, number][] = [
    [0, clamp(grade.blacks * 0.08, 0, 0.18)],
    [0.18, clamp(0.18 + grade.shadows * 0.13, 0.02, 0.42)],
    [0.5, clamp(0.5 + (0.5 - grade.pivot) * 0.26, 0.24, 0.76)],
    [0.82, clamp(0.82 + grade.highlights * 0.13, 0.58, 0.98)],
    [1, clamp(1 + grade.whites * 0.08, 0.82, 1)],
  ];
  for (let index = 1; index < raw.length; index += 1) raw[index]![1] = Math.max(raw[index]![1], raw[index - 1]![1] + 0.002);
  for (let index = raw.length - 2; index >= 0; index -= 1) raw[index]![1] = Math.min(raw[index]![1], raw[index + 1]![1] - 0.002);
  return raw.map(([x, y]) => [six(x), six(clamp(y, 0, 1))]);
}

/**
 * ffmpeg curves 的 natural cubic spline 查表（8 位元）。照 ffmpeg 的做法：每段起點的 x 先截成整數、
 * 輸出也是截斷（不是四捨五入），所以和數學上的曲線差 1 階左右——要和 Editkin 的輸出一樣就得照做。
 */
export function splineTable(points: readonly [number, number][]): Uint8Array {
  const n = points.length;
  const scale = 255;
  const table = new Uint8Array(256);
  const toByte = (value: number) => clamp(Math.trunc(value), 0, 255);
  const h = points.slice(0, -1).map((point, index) => points[index + 1]![0] - point[0]);
  const r = new Array<number>(n).fill(0);
  for (let index = 1; index < n - 1; index += 1) {
    const [, yp] = points[index - 1]!;
    const [, yc] = points[index]!;
    const [, yn] = points[index + 1]!;
    r[index] = 6 * ((yn - yc) / h[index]! - (yc - yp) / h[index - 1]!);
  }
  // 三對角矩陣（自然邊界：兩端二階導數為 0）。
  const below = new Array<number>(n).fill(0);
  const main = new Array<number>(n).fill(0);
  const above = new Array<number>(n).fill(0);
  main[0] = 1;
  main[n - 1] = 1;
  for (let index = 1; index < n - 1; index += 1) {
    below[index] = h[index - 1]!;
    main[index] = 2 * (h[index - 1]! + h[index]!);
    above[index] = h[index]!;
  }
  for (let index = 1; index < n; index += 1) {
    const den = main[index]! - below[index]! * above[index - 1]!;
    const k = den ? 1 / den : 1;
    above[index]! *= k;
    r[index] = (r[index]! - below[index]! * r[index - 1]!) * k;
  }
  for (let index = n - 2; index >= 0; index -= 1) r[index] = r[index]! - above[index]! * r[index + 1]!;

  const [x0, y0] = points[0]!;
  for (let x = 0; x < Math.trunc(x0 * scale); x += 1) table[x] = toByte(y0 * scale);
  for (let index = 0; index < n - 1; index += 1) {
    const [xc, yc] = points[index]!;
    const [xn, yn] = points[index + 1]!;
    const hi = h[index]!;
    const a = yc;
    const b = (yn - yc) / hi - (hi * r[index]!) / 2 - (hi * (r[index + 1]! - r[index]!)) / 6;
    const c = r[index]! / 2;
    const d = (r[index + 1]! - r[index]!) / (6 * hi);
    const start = Math.trunc(xc * scale);
    const end = Math.trunc(xn * scale);
    for (let x = start; x <= end; x += 1) {
      const t = (x - start) / scale;
      table[x] = toByte((a + b * t + c * t * t + d * t * t * t) * scale);
    }
  }
  const [xLast, yLast] = points[n - 1]!;
  for (let x = Math.trunc(xLast * scale); x < 256; x += 1) table[x] = toByte(yLast * scale);
  return table;
}

/** Rec.709 相機 OETF（Editkin 線性白平衡用的轉換）。 */
export const decode709 = (value: number) => (value < 0.081 ? value / 4.5 : ((value + 0.099) / 1.099) ** (1 / 0.45));
const encode709 = (value: number) => (value < 0.018 ? value * 4.5 : 1.099 * value ** 0.45 - 0.099);

/** ffmpeg eq 的整數公式（vf_eq.c process_c）：contrast、brightness 都是 float。回傳 null 代表這個平面不動。 */
function eqPlane(contrast: number, brightness: number): ((value: number) => number) | null {
  const c = f32(contrast);
  const b = f32(brightness);
  if (c === 1 && b === 0) return null;
  const C = Math.trunc(c * 256 * 16);
  const B = Math.trunc((Math.trunc(100 * b + 100) * 511) / 200) - 128 - Math.trunc(C / 32);
  return (value) => clamp(Math.floor((value * C) / 4096) + B, 0, 255);
}

/**
 * 依調色值建立「8 位元 RGB → RGB」的計算（0～255，可以有小數，最後才四捨五入）。
 * 先算好曲線表與常數，色彩表的十幾萬個格點共用。
 */
export function createGrade(grade: ColorValues): (red: number, green: number, blue: number) => [number, number, number] {
  const gains = [grade.whiteBalanceRed, grade.whiteBalanceGreen, grade.whiteBalanceBlue].map((stop) => 2 ** stop);
  const whiteBalance = gains.some((gain) => gain !== 1);
  const tone = grade.temperature !== 0 || grade.tint !== 0 || grade.pivot !== 0.5 || grade.shadows !== 0 || grade.highlights !== 0 || grade.blacks !== 0 || grade.whites !== 0;
  const curve = tone ? splineTable(tonePoints(grade)) : null;
  // colorbalance 的三段位移（Editkin primaryToneFilters）：暗部 100%、中間調 65%、亮部 35%；紅藍相反是色溫，綠是色調。
  const temperature = six(clamp(grade.temperature, -1, 1) * 0.1);
  const tint = six(clamp(grade.tint, -1, 1) * 0.08);
  const balance = tone && (temperature !== 0 || tint !== 0)
    ? [temperature, tint, -temperature].map((shift) => [shift, six(shift * 0.65), six(shift * 0.35)].map(f32) as [number, number, number])
    : null;
  const exposure = grade.exposure !== 0 ? 2 ** six(clamp(grade.exposure, -3, 3)) : 1;
  const luma = eqPlane(grade.contrast, grade.brightness);
  const chroma = eqPlane(grade.saturation, 0);
  const hueOn = grade.hue !== 0;
  const angle = (six(grade.hue) * Math.PI) / 180;
  const hueCos = Math.round(Math.cos(angle) * 65536);
  const hueSin = Math.round(Math.sin(angle) * 65536);
  const yuv = Boolean(luma || chroma || hueOn);

  const [gainRed, gainGreen, gainBlue] = gains as [number, number, number];
  const balanceRed = balance?.[0];
  const balanceGreen = balance?.[1];
  const balanceBlue = balance?.[2];
  const whiteBalanced = (value: number, gain: number) => Math.round(clamp(encode709(decode709(value / 255) * gain), 0, 1) * 255);
  const shifted = (value: number, shift: [number, number, number], shadows: number, midtones: number, highlights: number) =>
    Math.round(clamp(value + shift[0] * shadows + shift[1] * midtones + shift[2] * highlights, 0, 1) * 255);

  // 每個色彩表格點都會跑一次（十幾萬次）：用純量變數、不建陣列，手機上才不會每次調整都卡一下。
  return (red, green, blue) => {
    let r = red;
    let g = green;
    let b = blue;
    if (whiteBalance) {
      r = whiteBalanced(r, gainRed);
      g = whiteBalanced(g, gainGreen);
      b = whiteBalanced(b, gainBlue);
    }
    if (curve) {
      r = curve[clamp(Math.round(r), 0, 255)]!;
      g = curve[clamp(Math.round(g), 0, 255)]!;
      b = curve[clamp(Math.round(b), 0, 255)]!;
      if (balanceRed && balanceGreen && balanceBlue) {
        // ffmpeg colorbalance（vf_colorbalance.c，pl=0）：依 max+min 判斷這一點屬於暗部、中間調還是亮部。
        r /= 255;
        g /= 255;
        b /= 255;
        const lightness = Math.max(r, g, b) + Math.min(r, g, b);
        const shadows = clamp((0.333 - lightness) * 4 + 0.5, 0, 1) * 0.7;
        const midtones = clamp((lightness - 0.333) * 4 + 0.5, 0, 1) * clamp((1 - lightness - 0.333) * 4 + 0.5, 0, 1) * 0.7;
        const highlights = clamp((lightness + 0.333 - 1) * 4 + 0.5, 0, 1) * 0.7;
        r = shifted(r, balanceRed, shadows, midtones, highlights);
        g = shifted(g, balanceGreen, shadows, midtones, highlights);
        b = shifted(b, balanceBlue, shadows, midtones, highlights);
      }
    }
    if (exposure !== 1) {
      r = clamp(r * exposure, 0, 255);
      g = clamp(g * exposure, 0, 255);
      b = clamp(b * exposure, 0, 255);
    }
    if (yuv) {
      // swscale 的 RGB → YUV（BT.601、有限範圍 16～235），8 位元。
      r /= 255;
      g /= 255;
      b /= 255;
      let y = clamp(Math.round(16 + 219 * (0.299 * r + 0.587 * g + 0.114 * b)), 0, 255);
      let u = clamp(Math.round(128 + 224 * (-0.168736 * r - 0.331264 * g + 0.5 * b)), 0, 255);
      let v = clamp(Math.round(128 + 224 * (0.5 * r - 0.418688 * g - 0.081312 * b)), 0, 255);
      if (luma) y = luma(y);
      if (chroma) {
        u = chroma(u);
        v = chroma(v);
      }
      if (hueOn) {
        // ffmpeg hue（vf_hue.c）：16 位元定點數旋轉 UV。
        const du = u - 128;
        const dv = v - 128;
        u = clamp(Math.floor((hueCos * du - hueSin * dv + (1 << 15) + (128 << 16)) / 65536), 0, 255);
        v = clamp(Math.floor((hueSin * du + hueCos * dv + (1 << 15) + (128 << 16)) / 65536), 0, 255);
      }
      const yy = (y - 16) / 219;
      const uu = (u - 128) / 224;
      const vv = (v - 128) / 224;
      r = clamp(yy + 1.402 * vv, 0, 1) * 255;
      g = clamp(yy - 0.344136 * uu - 0.714136 * vv, 0, 1) * 255;
      b = clamp(yy + 1.772 * uu, 0, 1) * 255;
    }
    return [r, g, b];
  };
}

/**
 * 3D 色彩表：LUT_SIZE³ 個 RGBA（紅色變化最快、再來綠、最後藍），格點 i 代表色階 i×5。
 * WebGL 的 3D 材質與 CPU 備援（applyLut）共用同一份。
 */
export function buildLut(grade: ColorValues): Uint8Array {
  const compute = createGrade(grade);
  const lut = new Uint8Array(LUT_SIZE * LUT_SIZE * LUT_SIZE * 4);
  let offset = 0;
  for (let b = 0; b < LUT_SIZE; b += 1) {
    for (let g = 0; g < LUT_SIZE; g += 1) {
      for (let r = 0; r < LUT_SIZE; r += 1) {
        const [red, green, blue] = compute(Math.round(r * LUT_STEP), Math.round(g * LUT_STEP), Math.round(b * LUT_STEP));
        lut[offset] = Math.round(red);
        lut[offset + 1] = Math.round(green);
        lut[offset + 2] = Math.round(blue);
        lut[offset + 3] = 255;
        offset += 4;
      }
    }
  }
  return lut;
}

/**
 * CPU 版的查表（三線性內插），就地改 RGBA 像素：WebGL 不能用時的備援，也讓單元測試能驗證 GPU 用的同一份表。
 * 透明度不動。
 */
export function applyLut(pixels: Uint8ClampedArray, lut: Uint8Array): void {
  const base = new Uint8Array(256);
  const fraction = new Float32Array(256);
  for (let value = 0; value < 256; value += 1) {
    const position = value / LUT_STEP;
    const index = Math.min(LUT_SIZE - 2, Math.floor(position));
    base[value] = index;
    fraction[value] = position - index;
  }
  const row = LUT_SIZE * 4;
  const slice = LUT_SIZE * LUT_SIZE * 4;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    const r = pixels[offset]!;
    const g = pixels[offset + 1]!;
    const b = pixels[offset + 2]!;
    const fr = fraction[r]!;
    const fg = fraction[g]!;
    const fb = fraction[b]!;
    const corner = base[r]! * 4 + base[g]! * row + base[b]! * slice;
    for (let channel = 0; channel < 3; channel += 1) {
      const at = corner + channel;
      const c00 = lut[at]! + (lut[at + 4]! - lut[at]!) * fr;
      const c10 = lut[at + row]! + (lut[at + row + 4]! - lut[at + row]!) * fr;
      const c01 = lut[at + slice]! + (lut[at + slice + 4]! - lut[at + slice]!) * fr;
      const c11 = lut[at + slice + row]! + (lut[at + slice + row + 4]! - lut[at + slice + row]!) * fr;
      const c0 = c00 + (c10 - c00) * fg;
      const c1 = c01 + (c11 - c01) * fg;
      pixels[offset + channel] = c0 + (c1 - c0) * fb;
    }
  }
}

/** 濾鏡會設定的值：切換濾鏡時這些一起重設，才不會留下上一個濾鏡的陰影、黑色等設定。白平衡是電腦版的校色，不動。 */
export const FILTER_KEYS: readonly ColorKey[] = ["brightness", "contrast", "saturation", "hue", "exposure", "temperature", "tint", "pivot", "shadows", "highlights", "blacks", "whites"];

export interface FilterPreset {
  id: string;
  label: string;
  color: ColorPatch;
}

/** 手機自己的濾鏡：存成 Editkin 的調色值（電腦版打開看到的是一樣的數值，可以接著微調）。 */
export const FILTER_PRESETS: readonly FilterPreset[] = [
  { id: "vivid", label: "鮮豔", color: { saturation: 1.35, contrast: 1.08 } },
  { id: "warm", label: "暖色", color: { temperature: 0.45, saturation: 1.08, brightness: 0.02 } },
  { id: "cool", label: "冷色", color: { temperature: -0.45, saturation: 0.95 } },
  { id: "mono", label: "黑白", color: { saturation: 0, contrast: 1.15 } },
  { id: "vintage", label: "復古", color: { saturation: 0.75, temperature: 0.3, contrast: 0.9, blacks: 0.5, highlights: -0.25 } },
  { id: "punchy", label: "高對比", color: { contrast: 1.3, shadows: -0.25, highlights: 0.2 } },
  { id: "soft", label: "柔和", color: { contrast: 0.85, saturation: 0.9, blacks: 0.35, whites: -0.2 } },
  { id: "bright", label: "明亮", color: { exposure: 0.35, shadows: 0.25 } },
];

/** 套用某個濾鏡（null = 原色）要送出的修改：濾鏡用到的每個值都寫，沒用到的回到預設。 */
export function filterPatch(preset: FilterPreset | null): ColorPatch {
  const patch: ColorPatch = {};
  for (const key of FILTER_KEYS) patch[key] = preset?.color[key] ?? NEUTRAL_COLOR[key];
  return patch;
}

/** 片段目前是哪個濾鏡：""＝原色、"custom"＝微調過（不是任何一個濾鏡）。只看濾鏡會設定的值。 */
export function filterOf(color: Readonly<Record<string, number>> | null | undefined): string {
  const value = (key: ColorKey) => color?.[key] ?? NEUTRAL_COLOR[key];
  const matches = (patch: ColorPatch) => FILTER_KEYS.every((key) => Math.abs(value(key) - (patch[key] ?? NEUTRAL_COLOR[key])) < 1e-9);
  if (matches({})) return "";
  return FILTER_PRESETS.find((preset) => matches(preset.color))?.id ?? "custom";
}

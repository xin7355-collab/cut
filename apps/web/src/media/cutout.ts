import { hexRgb, isScreenColor, type ChromaKey, type KeyScreen } from "@cut/project-adapter";

/**
 * 去背：綠幕（藍幕）照 Editkin 0.15 輸出的公式；人像用 AI 給的 256×256 遮罩，再照原本畫面的顏色修邊。
 * 平常由顯示晶片算（colorGl.ts 的著色程式）；不能用顯示晶片時用這裡的 CPU 版。兩邊共用這裡的數字，
 * 綠幕和真的 ffmpeg 比對過（tests/fixtures/chroma-reference.json）。
 */

/** AI 遮罩的邊長。 */
export const MASK_SIZE = 256;

/** 畫面裡的一塊，0～1。 */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const WHOLE: Region = { x: 0, y: 0, width: 1, height: 1 };

/** 一格畫面裡，人在哪。 */
export interface PersonMask {
  /** MASK_SIZE × MASK_SIZE 點，每點四個數字：那一點畫面的顏色、有多像人（0～255）。修邊時要拿顏色來比。 */
  pixels: Uint8ClampedArray<ArrayBuffer>;
  /** 蓋住原本畫面的哪一塊；外面都沒有人。 */
  region: Region;
}

/** 從畫布上的位置換成原本畫面裡的位置（都是 0～1）：x' = a·x + c·y + e、y' = b·x + d·y + f。 */
export interface Mapping {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const SAME_PLACE: Mapping = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** 一格要怎麼去背。綠幕和人像可以同時用：兩邊都說要留才留。 */
export interface Cut {
  key: ChromaKey | null;
  person: PersonMask | null;
  /** 畫布和原本畫面的對應（遮罩要對準）。 */
  toPicture: Mapping;
  /** 閃白的轉場：留下來的部分加亮多少（0～1）；去掉的部分不能跟著變白。 */
  flash: number;
}

/** 綠幕公式用的數字。tone：布幕的顏色佔比（紅、綠、藍加起來是 1）。 */
export interface KeyNumbers {
  tone: readonly [number, number, number];
  /** 布幕是哪個顏色：1 綠、2 藍。 */
  channel: 1 | 2;
  start: number;
  soft: number;
  despill: number;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const smooth = (value: number) => value * value * (3 - 2 * value);

export function keyNumbers(key: ChromaKey): KeyNumbers {
  const rgb = hexRgb(key.screenColor);
  const sum = rgb[0] + rgb[1] + rgb[2];
  return {
    tone: [rgb[0] / sum, rgb[1] / sum, rgb[2] / sum],
    channel: key.screen === "green" ? 1 : 2,
    start: clamp(key.similarity + key.edgeBias, 0, 0.49),
    soft: Math.max(0.005, key.softness),
    despill: key.despill,
  };
}

/** 避免除以 0：純黑的點算「離布幕很遠」，會留著。 */
export const TONE_EPSILON = 1e-6 / 255;

/**
 * 修邊：遮罩只有 256×256，直接放大的話邊緣會糊、帶一圈背景的顏色。每一點看遮罩上附近 REFINE_REACH 格，
 * 顏色和自己像的那幾格說的比較算數（joint bilateral upsampling），邊緣就會貼著原本畫面的邊走。
 * 這幾個數字是拿真人照片比過好幾組挑的（docs/DECISIONS.md「去背」）。
 */
export const REFINE_REACH = 2;
export const REFINE_COLOR = 150;
/**
 * 附近沒有一格顏色像自己的時候（背景的門框、窗邊，兩種顏色的中間色），改聽最近那幾格的：
 * 沒有這個底線，肩膀旁邊會冒出一條細線——被當成最像它的那一格（剛好在人的邊上）的一部分。
 */
export const REFINE_FLOOR = 0.005;
/** 修過的程度要到多少才開始留、多少算完全留下。 */
export const REFINE_LEVELS = [0.35, 0.75] as const;
/** 半透明的邊緣混著背景的顏色：換成旁邊「確定是人」的顏色，換掉這麼多。 */
export const REFINE_CLEAN = 0.8;
/** 確定是人：遮罩的值在這之間慢慢開始算數。 */
export const REFINE_SURE = [0.85, 1] as const;
export const REFINE_SPREAD = 0.5 * REFINE_REACH * REFINE_REACH + 0.6;
/** 附近全部沒有人（全部是人）就不用一格一格算。 */
const FLAT = { empty: 1, full: 254 };

/** 每一格附近是不是全都沒有人（0）、全都是人（1）；其他（2）要細算。整張畫面絕大部分都不用細算。 */
function flatness(mask: PersonMask): Uint8Array {
  const { pixels } = mask;
  const low = new Uint8Array(MASK_SIZE * MASK_SIZE);
  const high = new Uint8Array(MASK_SIZE * MASK_SIZE);
  const across = (read: (x: number, y: number) => [number, number], write: (x: number, y: number, min: number, max: number) => void) => {
    for (let y = 0; y < MASK_SIZE; y += 1) {
      for (let x = 0; x < MASK_SIZE; x += 1) {
        let min = 255;
        let max = 0;
        for (let step = -REFINE_REACH; step <= REFINE_REACH + 1; step += 1) {
          const [a, b] = read(clamp(x + step, 0, MASK_SIZE - 1), y);
          if (a < min) min = a;
          if (b > max) max = b;
        }
        write(x, y, min, max);
      }
    }
  };
  across((x, y) => {
    const value = pixels[(y * MASK_SIZE + x) * 4 + 3]!;
    return [value, value];
  }, (x, y, min, max) => {
    // 轉 90 度存：下一輪同樣橫著掃，就等於直的方向。
    low[x * MASK_SIZE + y] = min;
    high[x * MASK_SIZE + y] = max;
  });
  const kind = new Uint8Array(MASK_SIZE * MASK_SIZE);
  across((x, y) => [low[y * MASK_SIZE + x]!, high[y * MASK_SIZE + x]!], (x, y, min, max) => {
    kind[x * MASK_SIZE + y] = max <= FLAT.empty ? 0 : min >= FLAT.full ? 1 : 2;
  });
  return kind;
}

/** CPU 版去背：直接改 pixels（RGBA，顏色沒有先乘透明度）。閃白不在這裡加（要等調色之後）。 */
export function cutPixels(pixels: Uint8ClampedArray, width: number, height: number, cut: Pick<Cut, "key" | "person" | "toPicture">): void {
  const key = cut.key && keyNumbers(cut.key);
  const { person, toPicture } = cut;
  const flat = person && flatness(person);
  const guide = person?.pixels;
  const main = key?.channel ?? 1;
  const other = main === 1 ? 2 : 1;
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const at = (row * width + column) * 4;
      if (!pixels[at + 3]) continue;
      let r = pixels[at]! / 255;
      let g = pixels[at + 1]! / 255;
      let b = pixels[at + 2]! / 255;
      let keep = 1;

      if (person && guide && flat) {
        const u = (column + 0.5) / width;
        const v = (row + 0.5) / height;
        const x = ((toPicture.a * u + toPicture.c * v + toPicture.e - person.region.x) / person.region.width) * MASK_SIZE - 0.5;
        const y = ((toPicture.b * u + toPicture.d * v + toPicture.f - person.region.y) / person.region.height) * MASK_SIZE - 0.5;
        const cellX = Math.floor(x);
        const cellY = Math.floor(y);
        const outside = x < -0.5 || y < -0.5 || x > MASK_SIZE - 0.5 || y > MASK_SIZE - 0.5;
        const kind = outside ? 0 : flat[clamp(cellY, 0, MASK_SIZE - 1) * MASK_SIZE + clamp(cellX, 0, MASK_SIZE - 1)]!;
        if (kind === 0) {
          pixels[at + 3] = 0;
          continue;
        }
        if (kind === 2) {
          let total = 0;
          let sum = 0;
          let sure = 0;
          const near = [0, 0, 0];
          for (let dy = -REFINE_REACH; dy <= REFINE_REACH + 1; dy += 1) {
            const sampleY = clamp(cellY + dy, 0, MASK_SIZE - 1);
            for (let dx = -REFINE_REACH; dx <= REFINE_REACH + 1; dx += 1) {
              const sample = (sampleY * MASK_SIZE + clamp(cellX + dx, 0, MASK_SIZE - 1)) * 4;
              const sr = guide[sample]! / 255;
              const sg = guide[sample + 1]! / 255;
              const sb = guide[sample + 2]! / 255;
              const inside = guide[sample + 3]! / 255;
              const away = (cellX + dx - x) ** 2 + (cellY + dy - y) ** 2;
              const weight = Math.exp(-away / REFINE_SPREAD);
              const alike = weight * (Math.exp(-((sr - r) ** 2 + (sg - g) ** 2 + (sb - b) ** 2) * REFINE_COLOR) + REFINE_FLOOR);
              total += alike;
              sum += alike * inside;
              const certain = weight * smooth(clamp((inside - REFINE_SURE[0]) / (REFINE_SURE[1] - REFINE_SURE[0]), 0, 1));
              near[0]! += certain * sr;
              near[1]! += certain * sg;
              near[2]! += certain * sb;
              sure += certain;
            }
          }
          keep = smooth(clamp((sum / total - REFINE_LEVELS[0]) / (REFINE_LEVELS[1] - REFINE_LEVELS[0]), 0, 1));
          if (keep <= 0) {
            pixels[at + 3] = 0;
            continue;
          }
          if (sure > 0.02) {
            const own = 1 - REFINE_CLEAN + REFINE_CLEAN * keep;
            r = near[0]! / sure + (r - near[0]! / sure) * own;
            g = near[1]! / sure + (g - near[1]! / sure) * own;
            b = near[2]! / sure + (b - near[2]! / sure) * own;
          }
        }
      }

      if (key) {
        const rgb = [r, g, b];
        const sum = r + g + b + TONE_EPSILON;
        const away = Math.hypot(r / sum - key.tone[0], g / sum - key.tone[1], b / sum - key.tone[2]);
        const matte = smooth(clamp((away - key.start) / key.soft, 0, 1));
        const spill = Math.max(0, rgb[main]! - Math.max(rgb[0]!, rgb[other]!)) * key.despill * (1 - matte);
        rgb[main]! -= spill;
        rgb[0]! += spill / 2;
        rgb[other]! += spill / 2;
        [r, g, b] = rgb as [number, number, number];
        keep *= matte;
      }
      pixels[at] = r * 255;
      pixels[at + 1] = g * 255;
      pixels[at + 2] = b * 255;
      pixels[at + 3] = pixels[at + 3]! * keep;
    }
  }
}

/** 閃白：把顏色加上去（不是蓋一層白），和輸出時其他片段的加亮一樣。 */
export function brighten(pixels: Uint8ClampedArray, amount: number): void {
  const add = amount * 255;
  for (let at = 0; at < pixels.length; at += 4) {
    pixels[at]! += add;
    pixels[at + 1]! += add;
    pixels[at + 2]! += add;
  }
}

/** 細看的範圍取整張的幾分之一：人動一點點時範圍不變，邊緣才不會跟著抖。 */
const LOOK_STEP = 1 / 16;
/** 人的四周多留多少：人那一塊的 12%，至少整張的 4%（手、頭髮常常被第一眼漏掉）。 */
const LOOK_MARGIN = { share: 0.12, least: 0.04 };
/** 細看的範圍已經快要整張：再算一次也不會更清楚。 */
const LOOK_SKIP = 0.8;
/** 範圍太扁、太長的話，壓成正方形給 AI 看會變形到認不出人。 */
const LOOK_RATIO = 16 / 9;

/**
 * 第一眼看整張找到人之後，要不要把人那一塊放大再看一次：人只佔畫面一小塊時，256×256 裡只剩幾十個點，
 * 小腿、手指常常不見；放大再看就找得回來。null：沒有人，或人已經夠大。ratio 是畫面的寬 ÷ 高。
 */
export function closerLook({ pixels }: PersonMask, ratio: number): Region | null {
  const columns = new Uint16Array(MASK_SIZE);
  const rows = new Uint16Array(MASK_SIZE);
  for (let index = 0; index < MASK_SIZE * MASK_SIZE; index += 1) {
    if (pixels[index * 4 + 3]! <= 127) continue;
    columns[index % MASK_SIZE]! += 1;
    rows[Math.floor(index / MASK_SIZE)]! += 1;
  }
  // 一兩個點的雜訊不算，不然範圍會被拉到整張。
  const span = (counts: Uint16Array): [number, number] | null => {
    const first = counts.findIndex((count) => count > 2);
    return first < 0 ? null : [first / MASK_SIZE, (counts.findLastIndex((count) => count > 2) + 1) / MASK_SIZE];
  };
  const across = span(columns);
  const down = span(rows);
  if (!across || !down) return null;
  const grow = ([from, to]: [number, number], least: number): [number, number] => {
    const margin = Math.max((to - from) * LOOK_MARGIN.share, LOOK_MARGIN.least, (least - (to - from)) / 2);
    const start = Math.max(0, Math.floor((from - margin) / LOOK_STEP) * LOOK_STEP);
    return [start, Math.min(1, Math.ceil((to + margin) / LOOK_STEP) * LOOK_STEP)];
  };
  let x = grow(across, 0);
  let y = grow(down, 0);
  const shape = ((x[1] - x[0]) / (y[1] - y[0])) * ratio;
  if (shape < 1 / LOOK_RATIO) x = grow(across, ((y[1] - y[0]) / LOOK_RATIO) / ratio);
  else if (shape > LOOK_RATIO) y = grow(down, ((x[1] - x[0]) * ratio) / LOOK_RATIO);
  const region = { x: x[0], y: y[0], width: x[1] - x[0], height: y[1] - y[0] };
  return region.width * region.height >= LOOK_SKIP ? null : region;
}

/** 並排：每一格分開看好的遮罩，拼回整張的一份。遮罩都比整張細，落在同一點的取平均，細的地方才不會剛好漏掉。 */
export function joinMasks(looks: readonly PersonMask[]): PersonMask {
  const sum = new Float32Array(MASK_SIZE * MASK_SIZE * 4);
  const count = new Uint16Array(MASK_SIZE * MASK_SIZE);
  const place = (from: number, length: number, index: number) => Math.min(MASK_SIZE - 1, Math.floor((from + ((index + 0.5) / MASK_SIZE) * length) * MASK_SIZE));
  for (const { pixels, region } of looks) {
    for (let row = 0; row < MASK_SIZE; row += 1) {
      const y = place(region.y, region.height, row);
      for (let column = 0; column < MASK_SIZE; column += 1) {
        const to = y * MASK_SIZE + place(region.x, region.width, column);
        const from = (row * MASK_SIZE + column) * 4;
        count[to]! += 1;
        for (let channel = 0; channel < 4; channel += 1) sum[to * 4 + channel]! += pixels[from + channel]!;
      }
    }
  }
  // 沒看過的地方沒有人（0）。
  return { pixels: Uint8ClampedArray.from(sum, (value, index) => value / (count[index >> 2]! || 1)), region: WHOLE };
}

/**
 * 模糊背景要先把人拿掉（不然人的顏色會暈到旁邊，看起來像發光）：要擦掉的範圍，畫成一張「越不透明擦越多」的圖。
 * 邊緣多擦一點，寧可少一圈背景，也不要留下人的顏色。
 */
export function eraserPixels(mask: PersonMask, into: Uint8ClampedArray): void {
  for (let index = 3; index < mask.pixels.length; index += 4) into[index] = smooth(clamp(mask.pixels[index]! / 255 / 0.2, 0, 1)) * 255;
}

/** 布幕通常在畫面邊上：看四周這麼寬的一圈。 */
const BORDER = 0.15;
/** 一圈裡至少這麼多是布幕的顏色才算數；不然改看整張（人站太前面，布幕只露一塊），要有這麼多。 */
const BORDER_SHARE = 0.3;
const WHOLE_SHARE = 0.05;

/** 從一格畫面（RGBA）看出布幕是什麼顏色；看不出來（沒有布幕、太暗）是 null。 */
export function screenColorOf(pixels: Uint8ClampedArray, width: number, height: number, screen: KeyScreen): string | null {
  const edge = { x: Math.max(1, Math.round(width * BORDER)), y: Math.max(1, Math.round(height * BORDER)) };
  const border: number[] = [];
  const whole: number[] = [];
  let borderTotal = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 4;
      const near = x < edge.x || y < edge.y || x >= width - edge.x || y >= height - edge.y;
      if (near) borderTotal += 1;
      if (!isScreenColor(screen, [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!])) continue;
      whole.push(at);
      if (near) border.push(at);
    }
  }
  const found = border.length >= borderTotal * BORDER_SHARE ? border : whole.length >= width * height * WHOLE_SHARE ? whole : null;
  if (!found) return null;
  // 取中間的那個值：布幕有亮有暗，平均會被皺褶、陰影拉走。
  const middle = (channel: number) => found.map((at) => pixels[at + channel]!).sort((a, b) => a - b)[Math.floor(found.length / 2)]!;
  const rgb: [number, number, number] = [middle(0), middle(1), middle(2)];
  return isScreenColor(screen, rgb) ? `#${rgb.map((value) => value.toString(16).padStart(2, "0")).join("").toUpperCase()}` : null;
}

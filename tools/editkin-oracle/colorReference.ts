// 濾鏡／調色的標準答案（由 run.mjs --color-reference 啟動）：用 Editkin 0.15 自己組濾鏡字串的函式，
// 照它輸出影片時的順序（render/ffmpegComposite.ts compositorVideoFilters）組出調色濾鏡鏈，交給真的 ffmpeg 算一張色票，
// 存成 tests/fixtures/color-reference.json。單元測試（apps/web/src/media/color.test.ts）拿手機的公式和它比，離線也能跑。
// 只存 ffmpeg 算出來的顏色數字，不含 Editkin 的程式碼。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { NEUTRAL_COLOR, type ColorPatch, type ColorValues } from "@cut/editor-core";
import { FILTER_PRESETS } from "../../apps/web/src/media/color";

const editkinDir = process.env.ORACLE_EDITKIN_DIR;
if (!editkinDir) throw new Error("請用 `npm run color:reference` 執行（它會先準備好 Editkin 原始碼）");
const commit = (process.env.ORACLE_EDITKIN_COMMIT ?? "").slice(0, 7);
const load = async <T>(relative: string): Promise<T> => (await import(pathToFileURL(join(editkinDir, relative)).href)) as T;

const { primaryToneFilters, primaryExposureFilter } = await load<{
  primaryToneFilters: (color: ColorValues) => string[];
  primaryExposureFilter: (exposure: number) => string;
}>("src/color/primaryGrade.ts");
const { finite, escapeExpression, hasPrimaryToneAdjustment } = await load<{
  finite: (value: number) => string;
  escapeExpression: (expression: string) => string;
  hasPrimaryToneAdjustment: (color: ColorValues) => boolean;
}>("src/render/ffmpegExpressions.ts");
const { compositorSourceColorPlan } = await load<{
  compositorSourceColorPlan: (asset: unknown, width: number, height: number, rgba: string, grayMaximum: number, management: unknown, colorRoot: string | undefined, exposure: number, color: ColorValues) => { filters: string[]; exposureConsumed: boolean };
}>("src/render/sourceColorFilters.ts");
const { DEFAULT_COLOR_MANAGEMENT } = await load<{ DEFAULT_COLOR_MANAGEMENT: unknown }>("src/domain/types.ts");

/** 色票：每個通道 9 階，共 729 色，每色 4×4 格（避免任何色度縮減把相鄰顏色混在一起），排成 27×27。 */
const LEVELS = [0, 32, 64, 96, 128, 159, 191, 223, 255];
const BLOCK = 4;
const SIDE = 27;
const SIZE = SIDE * BLOCK;
const colors: [number, number, number][] = [];
for (const red of LEVELS) for (const green of LEVELS) for (const blue of LEVELS) colors.push([red, green, blue]);

/** 一般 SDR 影片（Rec.709 標記）：白平衡的線性路徑要有明確的 Rec.709 標記才肯算。 */
const ASSET = { id: "reference", name: "reference.mp4", kind: "video", uri: "reference.mp4", duration: 1, width: SIZE, height: SIZE, color: { transfer: "bt709", primaries: "bt709", matrix: "bt709", range: "tv" } };

/** 照 compositorVideoFilters 的順序：來源（含白平衡）→ 色調曲線＋色溫色調 → 曝光 → eq → hue。沒有濾鏡樣式、轉場、動畫。 */
function chain(color: ColorValues): string {
  const source = compositorSourceColorPlan(ASSET, SIZE, SIZE, "rgba", 255, DEFAULT_COLOR_MANAGEMENT, undefined, color.exposure, color);
  const eqNeeded = color.brightness !== 0 || color.contrast !== 1 || color.saturation !== 1;
  const filters = [
    ...source.filters,
    ...(hasPrimaryToneAdjustment(color) ? primaryToneFilters(color) : []),
    ...(!source.exposureConsumed && color.exposure !== 0 ? [primaryExposureFilter(color.exposure)] : []),
    ...(eqNeeded ? [`eq=brightness='${escapeExpression(`(${finite(color.brightness)})+(0)+(0)`)}':contrast='${escapeExpression(`(${finite(color.contrast)})*(1)`)}':saturation='${escapeExpression(`(${finite(color.saturation)})*(1)`)}':eval=frame`] : []),
    ...(color.hue !== 0 ? [`hue=h='${escapeExpression(`(${finite(color.hue)})+(0)`)}'`] : []),
    "format=rgba",
  ];
  return filters.join(",");
}

const GRADES: { name: string; color: ColorPatch }[] = [
  ...FILTER_PRESETS.map((preset) => ({ name: preset.label, color: preset.color })),
  { name: "曝光加亮再加對比", color: { exposure: 1, contrast: 1.1 } },
  { name: "曝光減暗、亮度、色相", color: { exposure: -0.5, brightness: 0.05, hue: 15 } },
  { name: "色調、色相、白色、對比中心", color: { tint: 0.5, hue: -30, whites: -0.4, pivot: 0.4 } },
  { name: "極端：低對比、高飽和、色相反轉", color: { contrast: 0.3, saturation: 2.8, hue: 170, brightness: -0.1 } },
  { name: "極端：曲線拉滿", color: { shadows: -1, highlights: 1, blacks: 1, whites: -1, temperature: -1, tint: -1 } },
  { name: "白平衡（電腦版校色）", color: { whiteBalanceRed: 0.4, whiteBalanceBlue: -0.3 } },
  { name: "白平衡加飽和", color: { whiteBalanceGreen: -0.5, saturation: 1.4 } },
  { name: "亮度 0.02（ffmpeg 以 float 存參數）", color: { brightness: 0.02 } },
];

const work = mkdtempSync(join(tmpdir(), "cut-color-"));
try {
  const grid = new Uint8Array(SIZE * SIZE * 4);
  colors.forEach(([red, green, blue], index) => {
    const top = Math.floor(index / SIDE) * BLOCK;
    const left = (index % SIDE) * BLOCK;
    for (let y = top; y < top + BLOCK; y += 1) {
      for (let x = left; x < left + BLOCK; x += 1) grid.set([red, green, blue, 255], (y * SIZE + x) * 4);
    }
  });
  const input = join(work, "grid.rgba");
  writeFileSync(input, grid);
  const version = execFileSync("ffmpeg", ["-hide_banner", "-version"], { encoding: "utf8" }).split("\n")[0]!.replace(/ Copyright.*$/, "");

  const grades = GRADES.map(({ name, color }) => {
    const full: ColorValues = { ...NEUTRAL_COLOR, ...color };
    const filters = chain(full);
    const output = execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${SIZE}x${SIZE}`, "-i", input, "-vf", filters, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { maxBuffer: 64 * 1024 * 1024 });
    // 取每一格中間的點（不在格子邊上）。
    const rgb = Buffer.alloc(colors.length * 3);
    colors.forEach((_, index) => {
      const at = ((Math.floor(index / SIDE) * BLOCK + 1) * SIZE + (index % SIDE) * BLOCK + 1) * 4;
      rgb.set(output.subarray(at, at + 3), index * 3);
    });
    console.log(`${name}：${filters.length} 字元的濾鏡鏈`);
    // 只存顏色數字：濾鏡字串是 Editkin 程式產生的，不放進本 repo。
    return { name, color, rgb: rgb.toString("base64") };
  });

  const target = join(process.cwd(), "tests", "fixtures", "color-reference.json");
  const fixture = {
    note: "由 npm run color:reference 產生：Editkin 0.15 輸出用的調色濾鏡鏈交給 ffmpeg 算的色票（rgb 是 levels³ 個顏色的 RGB，紅色變化最慢）。不要手改。",
    editkinCommit: commit,
    ffmpeg: version,
    levels: LEVELS,
    grades,
  };
  writeFileSync(target, `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`寫好 ${target}（${grades.length} 組，${(readFileSync(target).length / 1024).toFixed(0)} KB）`);
} finally {
  rmSync(work, { recursive: true, force: true });
}

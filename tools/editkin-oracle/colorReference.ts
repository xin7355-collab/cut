// 濾鏡／調色的標準答案（由 run.mjs --color-reference 啟動）：用 Editkin 0.15 自己組濾鏡字串的函式，
// 照它輸出影片時的順序（render/ffmpegComposite.ts compositorVideoFilters）組出調色濾鏡鏈，交給真的 ffmpeg 算一張色票，
// 存成 tests/fixtures/color-reference.json。單元測試（apps/web/src/media/color.test.ts）拿手機的公式和它比，離線也能跑。
// 只存 ffmpeg 算出來的顏色數字，不含 Editkin 的程式碼。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { NEUTRAL_COLOR, type ColorPatch, type ColorValues } from "@cut/editor-core";
import { FILTER_PRESETS } from "../../apps/web/src/media/color";
import { ffmpegVersion, LEVELS, SIZE, withGrid } from "./referenceGrid";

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

withGrid((apply) => {
  const grades = GRADES.map(({ name, color }) => {
    const filters = chain({ ...NEUTRAL_COLOR, ...color });
    const rgba = apply(filters);
    console.log(`${name}：${filters.length} 字元的濾鏡鏈`);
    // 只存顏色數字：濾鏡字串是 Editkin 程式產生的，不放進本 repo。
    return { name, color, rgb: Buffer.from(rgba.filter((_, index) => index % 4 !== 3)).toString("base64") };
  });
  const target = join(process.cwd(), "tests", "fixtures", "color-reference.json");
  const fixture = {
    note: "由 npm run color:reference 產生：Editkin 0.15 輸出用的調色濾鏡鏈交給 ffmpeg 算的色票（rgb 是 levels³ 個顏色的 RGB，紅色變化最慢）。不要手改。",
    editkinCommit: commit,
    ffmpeg: ffmpegVersion(),
    levels: LEVELS,
    grades,
  };
  writeFileSync(target, `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`寫好 ${target}（${grades.length} 組，${(readFileSync(target).length / 1024).toFixed(0)} KB）`);
});

// 綠幕去背的標準答案（由 run.mjs --chroma-reference 啟動）：用 Editkin 0.15 自己組的去背濾鏡，交給真的 ffmpeg 算一張色票，
// 存成 tests/fixtures/chroma-reference.json。單元測試（apps/web/src/media/cutout.test.ts）拿手機的公式和它比，離線也能跑。
// 只存 ffmpeg 算出來的顏色數字，不含 Editkin 的程式碼。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromaKeyJson, DEFAULT_KEYS, type ChromaKey, type JsonObject } from "@cut/project-adapter";
import { ffmpegVersion, LEVELS, withGrid } from "./referenceGrid";

const editkinDir = process.env.ORACLE_EDITKIN_DIR;
if (!editkinDir) throw new Error("請用 `npm run chroma:reference` 執行（它會先準備好 Editkin 原始碼）");
const { chromaKeyFfmpegFilter } = (await import(pathToFileURL(join(editkinDir, "src/domain/chromaKey.ts")).href)) as {
  chromaKeyFfmpegFilter: (settings: JsonObject) => string | undefined;
};

const KEYS: { name: string; key: ChromaKey }[] = [
  { name: "綠幕預設", key: DEFAULT_KEYS.green },
  { name: "藍幕預設", key: DEFAULT_KEYS.blue },
  { name: "暗綠、去得多、邊緣柔", key: { screen: "green", screenColor: "#1A7F3B", similarity: 0.2, softness: 0.3, edgeBias: 0.05, despill: 1 } },
  { name: "邊緣最硬、不洗反光", key: { screen: "green", screenColor: "#00FF00", similarity: 0.1, softness: 0.005, edgeBias: -0.1, despill: 0 } },
  { name: "亮藍、最大範圍", key: { screen: "blue", screenColor: "#4080FF", similarity: 0.5, softness: 0.5, edgeBias: 0.1, despill: 0.5 } },
];

withGrid((apply) => {
  const keys = KEYS.map(({ name, key }) => {
    const rgba = apply(chromaKeyFfmpegFilter(chromaKeyJson(key))!);
    console.log(`${name}：完全去掉 ${rgba.filter((value, index) => index % 4 === 3 && value === 0).length} 色`);
    return { name, key, rgba: Buffer.from(rgba).toString("base64") };
  });
  const target = join(process.cwd(), "tests", "fixtures", "chroma-reference.json");
  writeFileSync(target, `${JSON.stringify({
    note: "由 npm run chroma:reference 產生：Editkin 0.15 輸出用的綠幕去背濾鏡交給 ffmpeg 算的色票（rgba 是 levels³ 個顏色去背後的 RGBA，紅色變化最慢）。不要手改。",
    editkinCommit: (process.env.ORACLE_EDITKIN_COMMIT ?? "").slice(0, 7),
    ffmpeg: ffmpegVersion(),
    levels: LEVELS,
    keys,
  }, null, 2)}\n`);
  console.log(`寫好 ${target}（${keys.length} 組，${(readFileSync(target).length / 1024).toFixed(0)} KB）`);
});

#!/usr/bin/env node
// 對照測試啟動器：把 Editkin 0.15（GPL-3.0）原始碼下載到 .oracle/（已 gitignore，絕不 commit、不散布），
// 再用 tsx 同時執行 Editkin 的 applyCommand 與我們的 applyEdit，比對結果。
// 為什麼固定 commit：0.16 起 Editkin 閉源，公開原始碼凍結在這個 commit；版本一漂移，比對就沒有意義。
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 可以比對的 Editkin 版本，全部是公開 repo 裡的 GPL 原始碼（不是 0.16 起的閉源程式，也不碰安裝檔）。
 * - 0.15：正式凍結的 0.15.0-preview.20261029（schemaVersion 8），預設。
 * - dev：同一個 repo 的開發分支 feat/latest-agent-engine-20261001 最後一個 commit（2026-11-05，LICENSE 仍是 GPL-3.0）。
 *   它的格式已經升到 schemaVersion 9／10，是「0.15 之後格式往哪走」唯一合法看得到的原始碼。
 *   為什麼要比：0.34 寫出的版本號沒公布；先確認手機存的 8 版檔新版打得開、新版的 9 版檔手機改了也不會被拒。
 *   它不等於 0.34，結果只能當參考（見 docs/editkin-compatibility/REPORT.md）。
 */
const SNAPSHOTS = {
  "0.15": { commit: "51b1e3172142fffcf8da1d7110377caa3b42f9f4", folder: "editkin", label: "Editkin 0.15.0-preview" },
  dev: { commit: "33e19087fce471d612b8a612d92bb4e67c119288", folder: "editkin-dev", label: "Editkin GPL 開發快照（feat/latest-agent-engine-20261001）" },
};
const snapshotArg = process.argv.find((arg) => arg.startsWith("--snapshot="));
const snapshotName = snapshotArg ? snapshotArg.slice("--snapshot=".length) : "0.15";
const snapshot = SNAPSHOTS[snapshotName];
if (!snapshot) throw new Error(`--snapshot 只能是 ${Object.keys(SNAPSHOTS).join(" 或 ")}，收到「${snapshotName}」`);
const EDITKIN_COMMIT = snapshot.commit;
const EDITKIN_REPO = "https://github.com/Hao0321/Editkin.git";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const oracleRoot = join(root, ".oracle");
const editkinDir = join(oracleRoot, snapshot.folder);

function git(args, options = {}) {
  return execFileSync("git", args, { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8", ...options }).trim();
}

function retry(label, run) {
  // 網路失敗時指數退避重試（2/4/8/16 秒），避免 CI 偶發斷線就整個紅燈。
  for (let attempt = 0; ; attempt += 1) {
    try {
      return run();
    } catch (error) {
      if (attempt >= 4) throw new Error(`${label} 失敗（已重試 4 次）：${error.message}`);
      const seconds = 2 ** (attempt + 1);
      console.warn(`${label} 失敗，${seconds} 秒後重試…`);
      execFileSync("sleep", [String(seconds)]);
    }
  }
}

mkdirSync(oracleRoot, { recursive: true });
if (!existsSync(join(editkinDir, ".git"))) {
  // EDITKIN_SRC 可以指向本機已有的 clone（離線或省流量時用）。
  const source = process.env.EDITKIN_SRC || EDITKIN_REPO;
  console.log(`下載 Editkin 原始碼：${source}`);
  // 中途斷線會留下不完整的資料夾，下一次 clone 會因「資料夾已存在」失敗：每次重試前先清掉。
  retry("git clone", () => {
    rmSync(editkinDir, { recursive: true, force: true });
    return git(["clone", "--quiet", "--filter=blob:none", "--no-checkout", source, editkinDir]);
  });
}
if (git(["rev-parse", "HEAD"], { cwd: editkinDir }) !== EDITKIN_COMMIT) {
  retry("git fetch", () => git(["fetch", "--quiet", "origin", EDITKIN_COMMIT], { cwd: editkinDir }));
}
// 一定要 checkout：clone 用 --no-checkout，上游最新 commit 剛好就是固定的這個時，HEAD 已經對了、
// 工作目錄卻是空的（第一次在 CI 跑就因此找不到 package.json）。已經取出時這步幾乎不花時間；
// blob:none 會在這時才下載檔案內容，所以也要重試。
retry("git checkout", () => git(["checkout", "--quiet", "--force", EDITKIN_COMMIT], { cwd: editkinDir }));
const head = git(["rev-parse", "HEAD"], { cwd: editkinDir });
if (head !== EDITKIN_COMMIT) throw new Error(`Editkin 版本不對：${head}，預期 ${EDITKIN_COMMIT}`);
if (!existsSync(join(editkinDir, "package.json"))) {
  throw new Error(`Editkin 原始碼沒有取出到 ${editkinDir}。請刪掉 .oracle/ 資料夾後重跑。`);
}

// Editkin 剪輯核心唯一的外部套件是 zod；版本照 Editkin 自己的 package.json，只裝這一個（不跑任何安裝腳本）。
const zodVersion = JSON.parse(readFileSync(join(editkinDir, "package.json"), "utf8")).dependencies.zod;
const zodManifest = join(oracleRoot, "node_modules", "zod", "package.json");
const installed = existsSync(zodManifest) ? JSON.parse(readFileSync(zodManifest, "utf8")).version : null;
if (installed !== zodVersion) {
  writeFileSync(join(oracleRoot, "package.json"), `${JSON.stringify({ private: true, description: "Editkin 對照測試暫存（不 commit）" }, null, 2)}\n`);
  retry("npm install zod", () => execFileSync("npm", ["install", "--prefix", oracleRoot, "--no-save", "--no-package-lock", "--ignore-scripts", "--no-audit", "--no-fund", `zod@${zodVersion}`], { stdio: "inherit" }));
}

// 改跑標準答案產生器（要有 ffmpeg），結果寫進 tests/fixtures：濾鏡是 color-reference.json、綠幕去背是 chroma-reference.json。
const REFERENCES = { "--color-reference": "colorReference.ts", "--chroma-reference": "chromaReference.ts" };
const reference = Object.keys(REFERENCES).find((option) => process.argv.includes(option));
// 色票是拿 0.15 的濾鏡鏈算的標準答案，換版本產生會默默改掉基準。
if (reference && snapshotName !== "0.15") throw new Error(`${reference} 只能用 0.15 產生（色票綁定 0.15 的公式）`);
const script = reference ? REFERENCES[reference] : "compare.ts";
const args = process.argv.slice(2).filter((arg) => arg !== reference && !arg.startsWith("--snapshot="));
const result = spawnSync(process.execPath, ["--import", "tsx", join(root, "tools", "editkin-oracle", script), ...args], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    ORACLE_EDITKIN_DIR: editkinDir,
    ORACLE_EDITKIN_COMMIT: EDITKIN_COMMIT,
    ORACLE_EDITKIN_LABEL: snapshot.label,
    // Editkin 的程式碼要用它自己的 tsconfig 編譯（我們的 verbatimModuleSyntax 會讓它的純型別 import 在執行期出錯）。
    TSX_TSCONFIG_PATH: join(editkinDir, "tsconfig.json"),
    NODE_NO_WARNINGS: "1",
  },
});
process.exit(result.status ?? 1);

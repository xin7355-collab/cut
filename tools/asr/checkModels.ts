/**
 * 檢查自動字幕要下載的 Whisper 模型檔，在 Hugging Face 上還在不在、各多大。
 *
 * 為什麼：模型放在別人的 repo（onnx-community），隨時可能改名、下架或換檔名；等使用者在手機上按下去
 * 才看到「模型檔找不到」就太晚了。CI 每週跑一次（.github/workflows/asr-smoke.yml），缺檔就紅燈。
 * 只送 HEAD、不下載；一個接一個送（不併發），遇到 429／5xx／網路錯誤用指數退避重試。
 *
 * 用法：npm run asr:check（結果也寫進 GitHub Actions 的摘要頁）。
 */
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ASR_MODELS, asrDtypes, asrModelFiles, type AsrDevice, type AsrModel } from "../../apps/web/src/media/speech";

/**
 * transformers.js 建立 Whisper 辨識器時一定會抓的設定檔。generation_config.json 在 transformers.js 裡算選用，
 * 但 Whisper 指定語言、時間戳記要靠它（lang_to_id、no_timestamps_token_id），少了就不能用，所以也當必要檔。
 */
export const MODEL_JSON_FILES = ["config.json", "generation_config.json", "preprocessor_config.json", "tokenizer.json", "tokenizer_config.json"] as const;

export interface Variant {
  device: AsrDevice;
  fp16: boolean;
  label: string;
}

/** 手機上會走到的三種組合（speechWorker.ts 依顯示晶片支不支援 fp16 決定）。 */
export const VARIANTS: readonly Variant[] = [
  { device: "webgpu", fp16: false, label: "WebGPU" },
  { device: "webgpu", fp16: true, label: "WebGPU（支援 fp16）" },
  { device: "wasm", fp16: false, label: "CPU（wasm）" },
];

export interface CheckDeps {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  /** 失敗後最多再試幾次（間隔 1、2、4、8 秒…，伺服器有給 Retry-After 就照它，最多等 60 秒）。 */
  retries?: number;
}

export interface HeadResult {
  status: number;
  /** 檔案大小（位元組）；伺服器沒說就是 null。 */
  bytes: number | null;
}

const RETRYABLE = (status: number) => status === 429 || status >= 500;

function fileUrl(repo: string, file: string): string {
  return `https://huggingface.co/${repo}/resolve/main/${file}`;
}

/**
 * HEAD 一個檔案。大檔（LFS／Xet）會 302 轉到下載網址，大小在 x-linked-size；
 * 小檔可能 307 轉到同網站的快取網址（repo 改名時也是同網站轉址），跟著轉最多 3 次拿 content-length。
 */
export async function headFile(url: string, deps: CheckDeps): Promise<HeadResult> {
  const retries = deps.retries ?? 4;
  for (let attempt = 0; ; attempt += 1) {
    let waitMs = 1000 * 2 ** attempt;
    let problem: string;
    try {
      let current = url;
      for (let hop = 0; ; hop += 1) {
        const response = await deps.fetch(current, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(20_000) });
        const linked = response.headers.get("x-linked-size");
        if (linked) return { status: response.status, bytes: Number(linked) };
        const location = response.headers.get("location");
        if (response.status >= 300 && response.status < 400 && location?.startsWith("/") && hop < 3) {
          current = new URL(location, current).href;
          continue;
        }
        if (RETRYABLE(response.status)) {
          const retryAfter = Number(response.headers.get("retry-after"));
          if (retryAfter > 0) waitMs = Math.min(retryAfter, 60) * 1000;
          problem = `HTTP ${response.status}`;
          break;
        }
        const length = response.status === 200 ? response.headers.get("content-length") : null;
        return { status: response.status, bytes: length ? Number(length) : null };
      }
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    if (attempt >= retries) {
      throw new Error(`連不到 Hugging Face（${url}，重試 ${retries} 次仍失敗：${problem}）。多半是對方暫時故障：過一陣子到 Actions 頁面按「Re-run jobs」。`);
    }
    await deps.sleep(waitMs);
  }
}

export interface VariantRow {
  model: AsrModel;
  variant: Variant;
  dtypes: string;
  files: string[];
  bytes: number;
  /** 有些檔案伺服器沒給大小：總量會偏小。 */
  unknownSize: boolean;
  /** 程式裡寫的大約下載量（MB）與它在 approxMB 裡的欄位名；沒寫的（例如 tiny 沒有 fp16 專用的數字）不比較。 */
  approxMB: number | null;
  approxKey: keyof AsrModel["approxMB"];
}

export interface MissingFile {
  repo: string;
  file: string;
  status: number;
}

export interface CheckResult {
  rows: VariantRow[];
  missing: MissingFile[];
  requests: number;
}

function approxOf(model: AsrModel, variant: Variant): Pick<VariantRow, "approxMB" | "approxKey"> {
  const approxKey = variant.fp16 ? "webgpuFp16" : variant.device;
  return { approxKey, approxMB: model.approxMB[approxKey] ?? null };
}

/** 照手機實際會下載的組合逐一檢查；同一個檔案只問一次，檔案一樣的組合（tiny、base 的 fp16）只列一次。 */
export async function checkModels(deps: CheckDeps, models: readonly AsrModel[] = ASR_MODELS): Promise<CheckResult> {
  const seen = new Map<string, HeadResult>();
  const rows: VariantRow[] = [];
  const missing: MissingFile[] = [];
  for (const model of models) {
    const listed = new Set<string>();
    for (const variant of VARIANTS) {
      const dtypes = asrDtypes(model.id, variant.device, variant.fp16);
      const files = [...MODEL_JSON_FILES, ...asrModelFiles(dtypes)];
      const key = files.join("|");
      if (listed.has(key)) continue;
      listed.add(key);
      let bytes = 0;
      let unknownSize = false;
      for (const file of files) {
        const url = fileUrl(model.repo, file);
        let result = seen.get(url);
        if (!result) {
          result = await headFile(url, deps);
          seen.set(url, result);
          if (result.status >= 400 && !missing.some((item) => item.repo === model.repo && item.file === file)) {
            missing.push({ repo: model.repo, file, status: result.status });
          }
        }
        if (result.bytes === null) unknownSize = true;
        else bytes += result.bytes;
      }
      rows.push({
        model,
        variant,
        dtypes: `${dtypes.encoder_model}／${dtypes.decoder_model_merged}`,
        files,
        bytes,
        unknownSize,
        ...approxOf(model, variant),
      });
    }
  }
  return { rows, missing, requests: seen.size };
}

const MB = 1024 * 1024;

/** 程式裡寫的大小和實際差超過三成就提醒改（只用來事先告訴使用者要下載多少，不影響功能，不算失敗）。 */
export function sizeAdvice(row: VariantRow): string {
  if (row.approxMB === null || row.unknownSize) return "";
  const actual = row.bytes / MB;
  const ratio = actual / row.approxMB;
  return ratio < 0.75 || ratio > 1.33 ? `⚠️ 差超過三成：把 approxMB.${row.approxKey} 改成 ${Math.round(actual)}` : "✅";
}

export function report(result: CheckResult): string {
  const lines = [
    "## 自動字幕模型檔（Hugging Face）",
    "",
    "| 模型 | 運算方式 | 精度（編碼器／解碼器） | 實際下載量 | 程式裡寫的 | |",
    "|---|---|---|---|---|---|",
  ];
  for (const row of result.rows) {
    const size = `${(row.bytes / MB).toFixed(1)} MB${row.unknownSize ? "（有檔案沒給大小）" : ""}`;
    lines.push(`| ${row.model.id} | ${row.variant.label} | ${row.dtypes} | ${size} | ${row.approxMB === null ? "—" : `${row.approxMB} MB`} | ${sizeAdvice(row)} |`);
  }
  lines.push("");
  if (result.missing.length) {
    lines.push(`❌ 缺 ${result.missing.length} 個檔案：手機上選到這些組合會出現「模型檔找不到」。`);
    for (const item of result.missing) lines.push(`- ${item.repo}：${item.file}（HTTP ${item.status}）`);
    lines.push(
      "",
      "怎麼修：到 https://huggingface.co/<repo>/tree/main/onnx 看現在的檔名；repo 改名就改 apps/web/src/media/speech.ts 的 ASR_MODELS，" +
        "檔名規則變了就改同一個檔案的 asrDtypes／asrModelFiles，再跑一次這個檢查。",
    );
  } else {
    lines.push(`✅ 全部檔案都在（共查 ${result.requests} 個網址，只送 HEAD、沒有下載）。`);
  }
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  try {
    const result = await checkModels({ fetch, sleep: (ms) => new Promise((done) => setTimeout(done, ms)) });
    const text = report(result);
    process.stdout.write(text);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
    if (result.missing.length) process.exitCode = 1;
  } catch (error) {
    const message = `❌ ${error instanceof Error ? error.message : String(error)}\n`;
    process.stderr.write(message);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) void main();

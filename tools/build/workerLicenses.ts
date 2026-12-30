/**
 * 把背景執行緒（Web Worker）打包進去的套件，補進 Vite 產生的第三方授權清單。
 *
 * 為什麼要自己做：Vite 內建的授權清單（build.license）只看主程式的打包結果；背景執行緒是另外打包的，
 * 自動字幕用的 transformers.js（Apache-2.0）、ONNX Runtime（MIT）都在那裡面，清單會整個漏掉。
 * 這兩種授權都要求散布時附上授權全文，所以另外收集再合併進同一個檔案。
 *
 * 另外兩種「看起來有、其實漏掉」的情況也一併處理：
 * - 套件的 dist 已經把別的套件打包在裡面（transformers.js 內含 tokenizers、jinja），只看模組路徑看不出來；
 *   esbuild 打包時會留下 `// node_modules/<套件>/…` 的註解，照這個找。
 * - npm 套件沒附 LICENSE 檔（ONNX Runtime 的 npm 套件就沒有）：用 FALLBACK_LICENSES 補；
 *   沒有補的就讓建置失敗，不默默交出少了授權全文的清單。
 * - 直接放進網站的 wasm 檔（人聲降噪的 RNNoise）：不是 JS 模組，套件的 LICENSE 只管包裝它的 JS，
 *   wasm 本身的授權（BSD）要另外附：ASSET_NOTICES 依輸出的檔名補上。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Plugin, Rollup } from "vite";

export interface LicenseEntry {
  name: string;
  version: string;
  identifier?: string;
  text?: string;
}

const LICENSE_FILE = /^(?:license|licence|copying)/i;
const SCANNED_SOURCE = /\.(?:m?js|cjs)$/;

const MIT_BODY = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const MIT_MICROSOFT = `MIT License\n\nCopyright (c) Microsoft Corporation\n\n${MIT_BODY}`;

/** google-ai-edge/LiteRT 的 LICENSE 原文（標準的 Apache 2.0 全文）。 */
const APACHE_2 = readFileSync(new URL("./apache-2.0.txt", import.meta.url), "utf8").trim();
/** 著作權行照上游原始碼的檔頭；模型檔本身沒有寫，只附授權全文。 */
const LITERT_LICENSE = `Copyright 2025 Google LLC\n\n${APACHE_2}`;

/**
 * npm 套件裡沒附 LICENSE 檔的套件：授權條文照上游 repo 的 LICENSE（microsoft/onnxruntime、google-ai-edge/LiteRT），
 * 著作權人照套件檔頭的「Copyright (c) Microsoft Corporation」「Copyright 2025 Google LLC」。
 * 這兩個的 npm 套件都沒附它們 wasm 裡其他元件的授權，只能附上游的網址。
 */
export const FALLBACK_LICENSES: Readonly<Record<string, { identifier: string; text: string }>> = {
  "onnxruntime-web": {
    identifier: "MIT",
    text: `${MIT_MICROSOFT}\n\nThe bundled WebAssembly binary contains third-party components; see\nhttps://github.com/microsoft/onnxruntime/blob/main/ThirdPartyNotices.txt`,
  },
  "onnxruntime-common": { identifier: "MIT", text: MIT_MICROSOFT },
  "@litertjs/core": { identifier: "Apache-2.0", text: LITERT_LICENSE },
  "@litertjs/wasm-utils": { identifier: "Apache-2.0", text: LITERT_LICENSE },
};

/** RNNoise 原始碼每個檔頭的著作權人與條款（rnnoise-sys 0.1.3 收錄的 xiph/rnnoise 原始碼，條款一字不改）。 */
const RNNOISE_NOTICE = `Copyright (c) 2017 Mozilla
Copyright (c) 2017 Jean-Marc Valin
Copyright (c) 2018 Gregor Richards
Copyright (c) 2003-2008 Jean-Marc Valin
Copyright (c) 2005-2007, Xiph.Org Foundation
Copyright (c) 2007-2009 Xiph.Org Foundation
Copyright (c) 2009-2010 Xiph.Org Foundation
Copyright (c) 2007-2008 CSIRO
Copyright (c) 2008, Xiph.Org Foundation, CSIRO
Copyright (c) 2008-2011 Octasic Inc.
Copyright (c) 2003-2004, Mark Borgerding

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

- Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.

- Redistributions in binary form must reproduce the above copyright
notice, this list of conditions and the following disclaimer in the
documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
\`\`AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE FOUNDATION OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

The WebAssembly binary (rnnoise_simd.wasm) was built by @shiguredo/rnnoise-wasm 2022.2.0
and is distributed in @sapphi-red/web-noise-suppressor 0.4.2 (MIT). It also contains
Emscripten runtime and libc code; see https://github.com/emscripten-core/emscripten/blob/main/LICENSE`;

/** 輸出的檔名 → 這個檔案本身的授權（Vite 打包時加了內容雜湊：rnnoise_simd-<雜湊>.wasm）。 */
export const ASSET_NOTICES: ReadonlyArray<{ asset: RegExp; entry: LicenseEntry }> = [
  {
    asset: /(?:^|\/)rnnoise_simd-[\w-]+\.wasm$/,
    entry: { name: "rnnoise (WebAssembly build)", version: "2022.2.0", identifier: "BSD", text: RNNOISE_NOTICE },
  },
  {
    asset: /(?:^|\/)litert_wasm_compat_internal-[\w-]+\.wasm$/,
    entry: {
      name: "LiteRT (WebAssembly build)",
      version: "2.6.0",
      identifier: "Apache-2.0",
      text: `Distributed in @litertjs/core 2.6.0, built from https://github.com/google-ai-edge/LiteRT\nIt also contains third-party components (TensorFlow Lite, XNNPACK, Eigen and others); their licenses are listed in\nhttps://github.com/google-ai-edge/LiteRT/tree/main/third_party and\nhttps://github.com/tensorflow/tensorflow/tree/master/third_party\n\n${LITERT_LICENSE}`,
    },
  },
  {
    asset: /(?:^|\/)selfie_segmenter-[\w-]+\.tflite$/,
    entry: {
      name: "MediaPipe Selfie Segmentation (model)",
      version: "float16",
      identifier: "Apache-2.0",
      text: `Unmodified model file by Google, licensed under the Apache License 2.0 as stated in its model card.\n\n${APACHE_2}`,
    },
  },
  {
    asset: /(?:^|\/)efficientdet_lite0_int8-[\w-]+\.tflite$/,
    entry: {
      name: "EfficientDet-Lite0 (model)",
      version: "int8",
      identifier: "Apache-2.0",
      text: `Unmodified model file by Google (https://github.com/google/automl/tree/master/efficientdet).\nCopyright 2020 Google Research. All Rights Reserved.\n\n${APACHE_2}`,
    },
  },
  {
    asset: /(?:^|\/)blaze_face_full_range-[\w-]+\.tflite$/,
    entry: {
      name: "MediaPipe BlazeFace full range (model)",
      version: "float16",
      identifier: "Apache-2.0",
      text: `Unmodified model file by Google, licensed under the Apache License 2.0 as stated in its model card.\n\n${APACHE_2}`,
    },
  },
];

/** 這次建置輸出了哪些需要另外附授權的二進位檔。 */
export function assetNotices(fileNames: Iterable<string>): LicenseEntry[] {
  const found = new Map<string, LicenseEntry>();
  for (const fileName of fileNames) {
    for (const notice of ASSET_NOTICES) {
      if (notice.asset.test(fileName)) found.set(`${notice.entry.name}@${notice.entry.version}`, notice.entry);
    }
  }
  return [...found.values()];
}

/** 模組路徑 → 它所屬套件的根目錄與名稱（取最後一個 node_modules 之後的那一層，scope 套件取兩層）。 */
export function packageOf(moduleId: string): { dir: string; name: string } | null {
  const path = moduleId.replace(/[?#].*$/, "").replace(/\\/g, "/");
  const at = path.lastIndexOf("/node_modules/");
  if (at < 0) return null;
  const parts = path.slice(at + "/node_modules/".length).split("/");
  const name = parts[0]?.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  if (!name || name.endsWith("/")) return null;
  return { dir: `${path.slice(0, at)}/node_modules/${name}`, name };
}

/**
 * 從 esbuild 打包好的 dist 裡找出內嵌的其他套件：esbuild 會在每段模組前留下來源路徑註解，
 * 例如 `// ../../node_modules/.pnpm/@huggingface+jinja@0.5.10/node_modules/@huggingface/jinja/dist/index.js`。
 * pnpm 路徑裡有版本號（內嵌的版本可能和這裡裝的不同），就用那個版本。壓縮過的檔案沒有這種註解，找不到就是沒有。
 */
export function embeddedPackages(source: string): Array<{ name: string; version?: string }> {
  const found = new Map<string, { name: string; version?: string }>();
  const marker = /^\/\/ (?:\.\.\/)*(?:[\w.-]+\/)*?node_modules\/(?:\.pnpm\/([^/\s]+)\/node_modules\/)?((?:@[^/\s]+\/)?[^/\s@]+)\//gm;
  for (const match of source.matchAll(marker)) {
    const name = match[2]!;
    const version = match[1]?.match(/@(\d[^@_()]*)(?:[_(].*)?$/)?.[1];
    const key = `${name}@${version ?? ""}`;
    if (!found.has(key)) found.set(key, version ? { name, version } : { name });
  }
  return [...found.values()];
}

/** 往上層找已安裝的套件（照 Node 解析 node_modules 的順序）。 */
function installedDir(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    if (dirname(dir) === dir) return null;
  }
}

/** 套件根目錄 → 授權資料。沒附 LICENSE 檔又沒有補的就丟錯：清單少了全文等於沒附授權。 */
export function licenseEntryFor(dir: string, options: { version?: string; fallbacks?: typeof FALLBACK_LICENSES } = {}): LicenseEntry {
  const fallbacks = options.fallbacks ?? FALLBACK_LICENSES;
  const data = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string; version?: string; license?: string };
  const name = data.name ?? dir.split("/").slice(-1)[0]!;
  const entry: LicenseEntry = { name, version: options.version ?? data.version ?? "0.0.0" };
  const licenseFile = readdirSync(dir).find((file) => LICENSE_FILE.test(file));
  const fallback = fallbacks[name];
  if (data.license?.trim()) entry.identifier = data.license.trim();
  else if (fallback) entry.identifier = fallback.identifier;
  if (licenseFile) entry.text = readFileSync(join(dir, licenseFile), "utf8").trim();
  else if (fallback) entry.text = fallback.text;
  else {
    throw new Error(
      `背景執行緒打包了 ${name}，但它的 npm 套件沒附授權全文：請到它的原始碼 repo 查 LICENSE，` +
        `補進 tools/build/workerLicenses.ts 的 FALLBACK_LICENSES 再建置。`,
    );
  }
  return entry;
}

function heading(entry: LicenseEntry): string {
  return `## ${entry.name} - ${entry.version}${entry.identifier ? ` (${entry.identifier})` : ""}`;
}

function sectionKey(section: string): string {
  const title = section.slice(3, section.indexOf("\n") < 0 ? undefined : section.indexOf("\n"));
  const match = title.match(/^(.*) - (\S+?)(?: \(.*\))?$/);
  return match ? `${match[1]}@${match[2]}` : title;
}

/**
 * 把新的套件插進 Vite 產生的授權清單：格式和排序（套件名@版本）照 Vite 的，已經有的不重複加；
 * 已經有、但沒有全文的（套件沒附 LICENSE 檔，主程式又直接用到它）換成有全文的。沒有要改的就原樣回傳，不改動 Vite 的輸出。
 */
export function mergeLicenseMarkdown(existing: string, entries: readonly LicenseEntry[]): string {
  const first = existing.search(/^## /m);
  const intro = first < 0 ? existing : existing.slice(0, first);
  const sections = first < 0 ? [] : existing.slice(first).split(/^(?=## )/m);
  let changed = false;
  for (const entry of entries) {
    const known = sections.findIndex((section) => sectionKey(section) === `${entry.name}@${entry.version}`);
    if (known >= 0 && (!entry.text || sections[known]!.trim().includes("\n"))) continue;
    changed = true;
    sections.splice(known >= 0 ? known : sections.length, known >= 0 ? 1 : 0, `${heading(entry)}\n${entry.text ? `\n${entry.text}\n` : ""}\n`);
  }
  if (!changed) return existing;
  // Vite 的清單「沒有任何套件」時是另一句開頭，有套件以後要換成一般的說法。
  const header = intro.includes("does not bundle any dependencies")
    ? "# Licenses\n\nThe app bundles dependencies which contain the following licenses:\n\n"
    : intro;
  const sorted = sections.map((section) => (section.endsWith("\n\n") ? section : `${section.replace(/\n*$/, "")}\n\n`));
  sorted.sort((a, b) => (sectionKey(a) < sectionKey(b) ? -1 : sectionKey(a) > sectionKey(b) ? 1 : 0));
  return `${header}${sorted.join("").replace(/\n+$/, "\n")}`;
}

/** 一次打包的結果 → 用到的套件與它們 dist 裡內嵌的套件，記進 entries。 */
function collectBundle(bundle: Rollup.OutputBundle, entries: Map<string, LicenseEntry>, fail: (message: string) => never): void {
  for (const output of Object.values(bundle)) {
    if (output.type !== "chunk") continue;
    for (const moduleId of output.moduleIds) {
      if (moduleId.startsWith("\0")) continue;
      const pkg = packageOf(moduleId);
      if (!pkg) continue;
      const own = licenseEntryFor(pkg.dir);
      entries.set(`${own.name}@${own.version}`, own);
      const file = moduleId.replace(/[?#].*$/, "");
      if (!SCANNED_SOURCE.test(file) || !existsSync(file)) continue;
      for (const inner of embeddedPackages(readFileSync(file, "utf8"))) {
        if (inner.name === pkg.name) continue;
        const dir = installedDir(inner.name, pkg.dir);
        if (!dir) fail(`${pkg.name} 內含 ${inner.name}，但找不到它安裝的位置，讀不到授權：請執行 npm ci 後再建置。`);
        const embedded = licenseEntryFor(dir, inner.version ? { version: inner.version } : {});
        entries.set(`${embedded.name}@${embedded.version}`, embedded);
      }
    }
  }
}

/**
 * collect 放進 `worker.plugins`（收集背景執行緒用到的套件），merge 放進主程式的 plugins（合併進授權清單）。
 * Vite 在主程式 transform 階段就把背景執行緒打包完，所以主程式 generateBundle 時已經收集好了。
 *
 * serviceWorker 放進 vite-plugin-pwa 的 `injectManifest.buildPlugins.vite`：背景程式（sw.ts，內含 Workbox 與 idb）
 * 是主程式寫完檔案之後才另外打包的，來不及在 merge 時合併，所以等它寫完檔，再把它用到的套件補進已經寫好的清單。
 */
export function workerLicenses(fileName: string): { collect: Plugin; merge: Plugin; serviceWorker: Plugin } {
  const entries = new Map<string, LicenseEntry>();
  const workerEntries = new Map<string, LicenseEntry>();

  const collect: Plugin = {
    name: "cut:collect-worker-licenses",
    generateBundle(_options, bundle) {
      collectBundle(bundle, entries, (message) => this.error(message));
    },
  };

  const merge: Plugin = {
    name: "cut:merge-worker-licenses",
    apply: "build",
    buildStart() {
      entries.clear();
    },
    generateBundle: {
      // 等 Vite 內建的授權清單產生之後才合併。
      order: "post",
      handler(_options, bundle) {
        const all = [...entries.values(), ...assetNotices(Object.keys(bundle))];
        if (!all.length) return;
        const asset = bundle[fileName];
        if (!asset || asset.type !== "asset") {
          this.error(`找不到 Vite 產生的 ${fileName}：請確認 vite.config.ts 的 build.license.fileName 和這裡一致。`);
        }
        const text = typeof asset.source === "string" ? asset.source : new TextDecoder().decode(asset.source);
        asset.source = mergeLicenseMarkdown(text, all);
      },
    },
  };

  const serviceWorker: Plugin = {
    name: "cut:service-worker-licenses",
    apply: "build",
    buildStart() {
      workerEntries.clear();
    },
    generateBundle(_options, bundle) {
      collectBundle(bundle, workerEntries, (message) => this.error(message));
    },
    writeBundle(options) {
      if (!workerEntries.size) return;
      const path = options.dir ? join(options.dir, fileName) : null;
      if (!path || !existsSync(path)) {
        this.error(`背景程式打包完了，但找不到主程式寫好的 ${fileName}（${path ?? "沒有輸出資料夾"}）：授權清單會少了 Workbox，建置停止。`);
      }
      const text = readFileSync(path, "utf8");
      const merged = mergeLicenseMarkdown(text, [...workerEntries.values()]);
      if (merged !== text) writeFileSync(path, merged);
    },
  };

  return { collect, merge, serviceWorker };
}

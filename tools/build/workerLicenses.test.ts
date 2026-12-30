import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { assetNotices, FALLBACK_LICENSES, embeddedPackages, licenseEntryFor, mergeLicenseMarkdown, packageOf } from "./workerLicenses";

const root = new URL("../../", import.meta.url).pathname;
const temp = mkdtempSync(join(tmpdir(), "cut-licenses-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

function fakePackage(name: string, files: Record<string, string>): string {
  const dir = join(temp, "node_modules", name);
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  return dir;
}

describe("packageOf", () => {
  it("取最後一個 node_modules 後面的套件，scope 套件取兩層", () => {
    expect(packageOf("/a/node_modules/react/index.js")).toEqual({ dir: "/a/node_modules/react", name: "react" });
    expect(packageOf("/a/node_modules/@huggingface/transformers/dist/x.js")).toEqual({
      dir: "/a/node_modules/@huggingface/transformers",
      name: "@huggingface/transformers",
    });
    expect(packageOf("/a/node_modules/x/node_modules/@s/y/lib/z.mjs")?.name).toBe("@s/y");
  });

  it("去掉 ?url 之類的查詢字串；Windows 路徑也認得；不在 node_modules 的回傳 null", () => {
    expect(packageOf("/a/node_modules/onnxruntime-web/dist/ort.wasm?url")?.name).toBe("onnxruntime-web");
    expect(packageOf("C:\\a\\node_modules\\dexie\\dist\\dexie.mjs")?.name).toBe("dexie");
    expect(packageOf("/home/user/cut/apps/web/src/media/speech.ts")).toBeNull();
  });
});

describe("embeddedPackages", () => {
  it("從 esbuild 留下的來源註解找出內嵌的套件，pnpm 路徑帶版本", () => {
    const source = [
      "// src/env.js",
      "var a = 1;",
      "// ../../node_modules/.pnpm/@huggingface+jinja@0.5.10/node_modules/@huggingface/jinja/dist/index.js",
      "// ../../node_modules/.pnpm/@huggingface+jinja@0.5.10/node_modules/@huggingface/jinja/dist/lexer.js",
      "// node_modules/.pnpm/long@5.2.3_peer@1.0.0/node_modules/long/index.js",
      "// node_modules/flatbuffers/js/index.mjs",
      "  // node_modules/not-a-marker/index.js",
      "const s = '// node_modules/also-not/index.js';",
    ].join("\n");
    expect(embeddedPackages(source)).toEqual([
      { name: "@huggingface/jinja", version: "0.5.10" },
      { name: "long", version: "5.2.3" },
      { name: "flatbuffers" },
    ]);
  });

  it("真的 transformers.js 檔案：內含 tokenizers 與 jinja", () => {
    const source = readFileSync(join(root, "node_modules/@huggingface/transformers/dist/transformers.web.js"), "utf8");
    const names = embeddedPackages(source).map((item) => item.name);
    expect(names).toContain("@huggingface/tokenizers");
    expect(names).toContain("@huggingface/jinja");
  });

  it("壓縮過、沒有來源註解的檔案：找不到就是沒有", () => {
    expect(embeddedPackages("var a=1;function b(){return a}")).toEqual([]);
  });
});

describe("licenseEntryFor", () => {
  it("有 LICENSE 檔就附全文，授權名稱照 package.json", () => {
    const entry = licenseEntryFor(join(root, "node_modules/@huggingface/transformers"));
    expect(entry.name).toBe("@huggingface/transformers");
    expect(entry.identifier).toBe("Apache-2.0");
    expect(entry.text).toContain("Apache License");
  });

  it("ONNX Runtime 的 npm 套件沒附 LICENSE：用補上的 MIT 全文，並指向 wasm 內其他元件的授權清單", () => {
    const entry = licenseEntryFor(join(root, "node_modules/onnxruntime-web"));
    expect(entry.identifier).toBe("MIT");
    expect(entry.text).toContain("Copyright (c) Microsoft Corporation");
    expect(entry.text).toContain("ThirdPartyNotices.txt");
  });

  it("補上的 MIT 條文和標準 MIT 一字不差（拿 React 附的 LICENSE 對照，避免打錯字）", () => {
    const reference = readFileSync(join(root, "node_modules/react/LICENSE"), "utf8");
    const body = (text: string) => text.slice(text.indexOf("Permission is hereby granted")).trim();
    expect(body(FALLBACK_LICENSES["onnxruntime-common"]!.text)).toBe(body(reference));
  });

  it("沒附 LICENSE 又沒有補：建置要失敗，訊息說要補在哪裡", () => {
    const dir = fakePackage("no-license", { "package.json": JSON.stringify({ name: "no-license", version: "1.0.0", license: "MIT" }) });
    expect(() => licenseEntryFor(dir)).toThrow(/no-license.*FALLBACK_LICENSES/);
  });

  it("內嵌的版本和安裝的不同時，用內嵌的版本號；COPYING 檔也算授權檔", () => {
    const dir = fakePackage("copying-pkg", {
      "package.json": JSON.stringify({ name: "copying-pkg", version: "2.0.0", license: "BSD-3-Clause" }),
      COPYING: "  BSD text  \n",
    });
    expect(licenseEntryFor(dir, { version: "1.9.0" })).toEqual({ name: "copying-pkg", version: "1.9.0", identifier: "BSD-3-Clause", text: "BSD text" });
  });
});

describe("mergeLicenseMarkdown", () => {
  // 照 Vite 產生的格式：標題、說明句，每個套件「空行＋## 名稱 - 版本 (授權)＋空行＋全文」。
  const vite = "# Licenses\n\nThe app bundles dependencies which contain the following licenses:\n\n## alpha - 1.0.0 (MIT)\n\nAlpha text\n\n## zeta - 2.0.0 (ISC)\n\nZeta text\n";

  it("照套件名排序插進去，格式和 Vite 一樣", () => {
    const merged = mergeLicenseMarkdown(vite, [
      { name: "middle", version: "3.0.0", identifier: "Apache-2.0", text: "Middle text" },
      { name: "@scope/first", version: "0.1.0", identifier: "MIT", text: "First text" },
    ]);
    expect(merged).toBe(
      "# Licenses\n\nThe app bundles dependencies which contain the following licenses:\n\n" +
        "## @scope/first - 0.1.0 (MIT)\n\nFirst text\n\n" +
        "## alpha - 1.0.0 (MIT)\n\nAlpha text\n\n" +
        "## middle - 3.0.0 (Apache-2.0)\n\nMiddle text\n\n" +
        "## zeta - 2.0.0 (ISC)\n\nZeta text\n",
    );
  });

  it("已經有的套件（同名同版本）不重複加；沒有新的就原樣回傳", () => {
    expect(mergeLicenseMarkdown(vite, [{ name: "alpha", version: "1.0.0", identifier: "MIT", text: "Alpha text" }])).toBe(vite);
    expect(mergeLicenseMarkdown(vite, [])).toBe(vite);
  });

  it("主程式也用到、但套件沒附 LICENSE 檔的（Vite 只列了標題）：換成有全文的", () => {
    const bare = "# Licenses\n\nThe app bundles dependencies which contain the following licenses:\n\n## @litertjs/core - 2.6.0 (Apache-2.0)\n\n## zeta - 2.0.0 (ISC)\n\nZeta text\n";
    expect(mergeLicenseMarkdown(bare, [{ name: "@litertjs/core", version: "2.6.0", identifier: "Apache-2.0", text: "Full text" }])).toBe(
      "# Licenses\n\nThe app bundles dependencies which contain the following licenses:\n\n## @litertjs/core - 2.6.0 (Apache-2.0)\n\nFull text\n\n## zeta - 2.0.0 (ISC)\n\nZeta text\n",
    );
    expect(mergeLicenseMarkdown(bare, [{ name: "@litertjs/core", version: "2.6.0", identifier: "Apache-2.0" }])).toBe(bare);
  });

  it("沒有全文、沒有授權名稱的套件只列標題（和 Vite 一樣）", () => {
    expect(mergeLicenseMarkdown(vite, [{ name: "zz", version: "1.0.0" }])).toBe(`${vite}\n## zz - 1.0.0\n`);
  });

  it("Vite 原本說「沒有任何套件」時，換成一般的開頭", () => {
    const empty = "# Licenses\n\nThe app does not bundle any dependencies with licenses.\n";
    expect(mergeLicenseMarkdown(empty, [{ name: "only", version: "1.0.0", identifier: "MIT", text: "Only text" }])).toBe(
      "# Licenses\n\nThe app bundles dependencies which contain the following licenses:\n\n## only - 1.0.0 (MIT)\n\nOnly text\n",
    );
  });
});

describe("assetNotices", () => {
  it("輸出了 RNNoise 的 wasm（帶雜湊的檔名）就附上它的 BSD 條款與著作權人；沒有就不附", () => {
    const [entry, ...rest] = assetNotices(["index.html", "assets/rnnoise_simd-B1x_9aZ.wasm", "assets/index-abc.js"]);
    expect(rest).toEqual([]);
    expect(entry!.name).toBe("rnnoise (WebAssembly build)");
    expect(entry!.text).toContain("Copyright (c) 2017 Mozilla");
    expect(entry!.text).toContain("Redistributions in binary form must reproduce the above copyright");
    expect(entry!.text).toContain("EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.");
    expect(assetNotices(["assets/rnnoise-abc.wasm", "assets/index.js", "assets/ort-wasm-simd-threaded-x.wasm"])).toEqual([]);
  });

  it("去背、找人、找臉的引擎和三個模型：各附上 Apache 2.0 全文", () => {
    const entries = assetNotices(["assets/litert_wasm_compat_internal-BJU12aNS.wasm", "assets/selfie_segmenter-DF05sdL4.tflite", "assets/efficientdet_lite0_int8-M4pFEo6X.tflite", "assets/blaze_face_full_range-Cx_1a-9Z.tflite"]);
    expect(entries.map((entry) => entry.name)).toEqual(["LiteRT (WebAssembly build)", "MediaPipe Selfie Segmentation (model)", "EfficientDet-Lite0 (model)", "MediaPipe BlazeFace full range (model)"]);
    for (const entry of entries) {
      expect(entry.identifier).toBe("Apache-2.0");
      expect(entry.text).toContain("TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION");
    }
  });
});

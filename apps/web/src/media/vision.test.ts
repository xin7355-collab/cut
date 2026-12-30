import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ASSET_NOTICES } from "../../../../tools/build/workerLicenses";
import { VISION_FILES } from "./vision";

const root = new URL("../../../../", import.meta.url).pathname;
const FILES = {
  engine: "node_modules/@litertjs/core/wasm/litert_wasm_compat_internal.wasm",
  segment: "apps/web/src/media/models/selfie_segmenter.tflite",
  detect: "apps/web/src/media/models/efficientdet_lite0_int8.tflite",
  face: "apps/web/src/media/models/blaze_face_full_range.tflite",
} satisfies Record<keyof typeof VISION_FILES, string>;

describe("去背、找人、找臉要下載的檔案", () => {
  it("寫在程式裡的大小和真的檔案一樣：不一樣的話，每次下載都會被當成不完整", () => {
    for (const [name, path] of Object.entries(FILES)) {
      expect([name, VISION_FILES[name as keyof typeof FILES].size]).toEqual([name, statSync(root + path).size]);
    }
  });

  it("授權清單寫的引擎版本就是裝著的版本", () => {
    const { version } = JSON.parse(readFileSync(`${root}node_modules/@litertjs/core/package.json`, "utf8")) as { version: string };
    const notice = ASSET_NOTICES.find(({ entry }) => entry.name.startsWith("LiteRT"))!;
    expect(notice.entry.version).toBe(version);
    expect(notice.entry.text).toContain(`@litertjs/core ${version}`);
  });
});

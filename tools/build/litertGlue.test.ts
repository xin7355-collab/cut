import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { esModule } from "./litertGlue";

const glue = readFileSync(new URL("../../node_modules/@litertjs/core/wasm/litert_wasm_compat_internal.js", import.meta.url), "utf8");

describe("litertGlue（LiteRT 引擎的載入程式改成 ES 模組）", () => {
  it("裝著的這一版認得出來：匯出換成 ES 模組的寫法，其他一字不改", () => {
    const converted = esModule(glue)!;
    expect(converted.endsWith("export default ModuleFactory;\n")).toBe(true);
    expect(converted).not.toContain("module.exports");
    const kept = converted.slice(0, -"export default ModuleFactory;\n".length);
    expect(glue.startsWith(kept)).toBe(true);
    expect(glue.length - kept.length).toBeLessThan(600);
  });

  it("換了寫法就說認不得，不默默打包一個不能用的", () => {
    expect(esModule("export default 1;")).toBeNull();
    expect(esModule("var ModuleFactory = 1;")).toBeNull();
  });
});

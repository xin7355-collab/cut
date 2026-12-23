import type { Plugin } from "vite";

const GLUE = /\/@litertjs\/core\/wasm\/litert_wasm_compat_internal\.js(?:\?.*)?$/;
const FACTORY = /^var ModuleFactory = /m;
/** 檔案最後一段：看看有沒有 module.exports、define 可以用。 */
const TAIL = /^if \(typeof exports === 'object' && typeof module === 'object'\)[\s\S]*$/m;

/**
 * LiteRT 引擎的載入程式（Emscripten 產生的 JS）是給 <script>、importScripts 用的：只宣告一個全域變數 ModuleFactory，
 * 背景執行緒（ES 模組）引用不到。把最後那段匯出換成 ES 模組的寫法，就能和其他程式一起打包，不必另外下載一個檔再執行它。
 * 開發伺服器與打包都要用（vite.config.ts 的 plugins 與 worker.plugins）。
 */
export function litertGlue(): Plugin {
  return {
    name: "cut:litert-glue",
    transform(code, id) {
      if (!GLUE.test(id)) return null;
      const converted = esModule(code);
      if (!converted) this.error("LiteRT 的載入程式改了寫法，認不出來：升級 @litertjs/core 之後要重新確認 tools/build/litertGlue.ts。");
      return { code: converted, map: null };
    },
  };
}

/** 認不出來是 null。 */
export function esModule(code: string): string | null {
  return FACTORY.test(code) && TAIL.test(code) ? code.replace(TAIL, "export default ModuleFactory;\n") : null;
}

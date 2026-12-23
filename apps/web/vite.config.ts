import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
import { litertGlue } from "../../tools/build/litertGlue";
import { workerLicenses } from "../../tools/build/workerLicenses";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

function gitSha(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "dev";
  }
}

// GitHub Pages 的網址是 /cut/；E2E 與本機預覽用同一個路徑，避免「本機好好的、上線後資源 404」。
const base = process.env.BASE_PATH ?? "/cut/";
const appVersion = process.env.APP_VERSION ?? `${pkg.version}+${gitSha()}`;
const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" };
// 打包進網頁的套件授權全文（Mediabunny 是 MPL-2.0、Dexie 是 Apache-2.0，散布時都要附上）。
// 用 .txt：iPhone 的 Safari 會直接顯示，.md 可能變成下載。
const LICENSE_FILE = "third-party-licenses.txt";
// Vite 內建的清單只看主程式；背景執行緒（自動字幕的 transformers.js、ONNX Runtime，去背的 LiteRT）另外收集再合併進去。
const licenses = workerLicenses(LICENSE_FILE);

export default defineConfig({
  base,
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  build: {
    target: ["es2022", "safari16"],
    sourcemap: false,
    // 字幕字型的小切片不要內嵌成 base64：內嵌會讓字型模組（每次更新都要重新下載）變大，
    // 也會繞過字型的離線快取；全部當成獨立檔案，用到才下載。
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
    license: { fileName: LICENSE_FILE },
  },
  worker: { plugins: () => [litertGlue(), licenses.collect] },
  // 開發伺服器會先把套件重新打包一次，litertGlue 就認不出載入程式的檔名。
  optimizeDeps: { exclude: ["@litertjs/core"] },
  plugins: [
    {
      // 版本號也寫進 index.html：部署後的檢查用 curl 就能確認正式網址已經換成新版，
      // 不會在 CDN 還給舊頁面時，就對舊版跑測試而誤判通過。
      name: "app-version-meta",
      transformIndexHtml: (html) => html.replace("%APP_VERSION%", appVersion.replace(/[&"<>]/g, (char) => HTML_ESCAPES[char] ?? char)),
    },
    litertGlue(),
    licenses.merge,
    react(),
    tailwindcss(),
    VitePWA({
      // 自己寫背景程式（src/sw.ts）：除了預先快取，還要回應預覽影片的網址（理由見 src/media/mediaRange.ts）。
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      // prompt：新版先等著，由 src/lib/pwa.ts 決定何時重載（不在打字時重載）。
      registerType: "prompt",
      injectRegister: false,
      includeAssets: ["favicon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "掌鏡",
        short_name: "掌鏡",
        description: "在手機上剪影片、請 AI 挑段落、輸出 MP4，也能接著改 Editkin 專案",
        lang: "zh-Hant-TW",
        start_url: base,
        scope: base,
        display: "standalone",
        orientation: "portrait",
        background_color: "#020617",
        theme_color: "#020617",
        icons: [
          { src: "pwa-192.png", sizes: "192x192", type: "image/png" },
          { src: "pwa-512.png", sizes: "512x512", type: "image/png" },
          { src: "pwa-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      injectManifest: {
        // 人聲降噪的 RNNoise（157 KB）一起預先下載：沒網路時輸出也能降噪。
        globPatterns: ["**/*.{js,css,html,svg,png,webmanifest}", "**/rnnoise_simd-*.wasm"],
        // 自動字幕的程式（約 0.5 MB）、繁中字典（約 1 MB）、去背和找人的程式不預先下載：沒用到的人不必多下載，
        // 用過一次就由 sw.ts 的快取規則留在手機上。
        globIgnores: ["**/speechWorker-*.js", "**/zhConvert-*.js", "**/visionWorker-*.js"],
        // 打包成一般的 script（不是 ES module）：註冊時用的是 classic 背景程式，舊一點的 iPhone 也能跑。
        rollupFormat: "iife",
        buildPlugins: { vite: [licenses.serviceWorker] },
      },
    }),
  ],
});

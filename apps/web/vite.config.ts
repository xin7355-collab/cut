import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";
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
// Vite 內建的清單只看主程式；自動字幕的背景執行緒（transformers.js、ONNX Runtime）另外收集再合併進去。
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
  worker: { plugins: () => [licenses.collect] },
  plugins: [
    {
      // 版本號也寫進 index.html：部署後的檢查用 curl 就能確認正式網址已經換成新版，
      // 不會在 CDN 還給舊頁面時，就對舊版跑測試而誤判通過。
      name: "app-version-meta",
      transformIndexHtml: (html) => html.replace("%APP_VERSION%", appVersion.replace(/[&"<>]/g, (char) => HTML_ESCAPES[char] ?? char)),
    },
    licenses.merge,
    react(),
    tailwindcss(),
    VitePWA({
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
      workbox: {
        // 人聲降噪的 RNNoise（157 KB）一起預先下載：沒網路時輸出也能降噪。
        globPatterns: ["**/*.{js,css,html,svg,png,webmanifest}", "**/rnnoise_simd-*.wasm"],
        // 自動字幕的程式（約 0.5 MB）與繁中字典（約 1 MB）不預先下載：沒用自動字幕的人不必多下載，
        // 用過一次就由下面的 runtimeCaching 留在手機上。
        globIgnores: ["**/speechWorker-*.js", "**/zhConvert-*.js"],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            // 自動字幕：背景執行緒、繁中字典、ONNX Runtime 的 wasm（約 27 MB）。檔名帶內容雜湊，下載過就一直用快取；
            // 每個版本 3 個檔，留最近兩版，舊的自動刪掉。模型本身由 transformers.js 自己存在另一個快取。
            urlPattern: /\/assets\/(?:(?:speechWorker|zhConvert)-[^/]+\.js|ort-wasm-[^/]+\.wasm)$/,
            handler: "CacheFirst",
            options: {
              cacheName: "auto-captions",
              expiration: { maxEntries: 6, purgeOnQuotaError: true },
              cacheableResponse: { statuses: [200] },
            },
          },
          {
            // 字幕字型切成上百片、全部約 16 MB，不能預先全部快取；用到哪片才下載，下載過就留在手機上，
            // 沒網路時同樣的字照樣能預覽、輸出。檔名帶內容雜湊，內容不會變，先用快取最省流量。
            urlPattern: /\/assets\/noto-(?:sans|serif)-tc-[^/]+\.woff2$/,
            handler: "CacheFirst",
            options: {
              cacheName: "caption-fonts",
              // 四組字型（黑體／明體 × 一般／粗體）各 108 片；超過就先刪最久沒用的，空間不夠時整個快取可以被清掉。
              expiration: { maxEntries: 500, purgeOnQuotaError: true },
              cacheableResponse: { statuses: [200] },
            },
          },
        ],
      },
    }),
  ],
});

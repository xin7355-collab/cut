import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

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

export default defineConfig({
  base,
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  build: {
    target: ["es2022", "safari16"],
    sourcemap: false,
    // 字幕字型的小切片不要內嵌成 base64：內嵌會讓字型模組（每次更新都要重新下載）變大，
    // 也會繞過字型的離線快取；全部當成獨立檔案，用到才下載。
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
    // 打包進網頁的套件授權全文（Mediabunny 是 MPL-2.0、Dexie 是 Apache-2.0，散布時都要附上）。
    // 用 .txt：iPhone 的 Safari 會直接顯示，.md 可能變成下載。
    license: { fileName: "third-party-licenses.txt" },
  },
  plugins: [
    {
      // 版本號也寫進 index.html：部署後的檢查用 curl 就能確認正式網址已經換成新版，
      // 不會在 CDN 還給舊頁面時，就對舊版跑測試而誤判通過。
      name: "app-version-meta",
      transformIndexHtml: (html) => html.replace("%APP_VERSION%", appVersion.replace(/[&"<>]/g, (char) => HTML_ESCAPES[char] ?? char)),
    },
    react(),
    tailwindcss(),
    VitePWA({
      // prompt：新版先等著，由 src/lib/pwa.ts 決定何時重載（不在打字時重載）。
      registerType: "prompt",
      injectRegister: false,
      includeAssets: ["favicon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "接力剪",
        short_name: "接力剪",
        description: "在手機上剪影片、輸出 MP4，也能接著改 Editkin 專案",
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
        globPatterns: ["**/*.{js,css,html,svg,png,webmanifest}"],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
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

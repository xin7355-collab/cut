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

export default defineConfig({
  base,
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  build: { target: ["es2022", "safari16"], sourcemap: false },
  plugins: [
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
        description: "在手機上接著改 Editkin 專案的字幕與片段",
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
      },
    }),
  ],
});

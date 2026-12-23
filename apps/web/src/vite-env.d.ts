/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

/** 建置時注入：package.json 版本 + git commit，畫面上顯示，用來確認手機上跑的是不是最新版。 */
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** AI 服務（剪輯導演、翻譯）的網址：部署網頁時由 Actions 向 Cloudflare 查出來（docs/AI_SETUP.md）；空的＝還沒設定。 */
  readonly VITE_AI_SERVICE_URL?: string;
}

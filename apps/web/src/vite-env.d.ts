/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

/** 建置時注入：package.json 版本 + git commit，畫面上顯示，用來確認手機上跑的是不是最新版。 */
declare const __APP_VERSION__: string;

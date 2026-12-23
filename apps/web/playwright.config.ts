import { defineConfig, devices } from "@playwright/test";

const PORT = 4173;
// 部署後檢查正式網址時才設（pages.yml 的上線檢查）；平常測本機建置。
const liveBaseUrl = process.env.E2E_BASE_URL;
// Linux 上的 Chromium 在非 UTF-8 語系（例如精簡容器）會把中文下載檔名換成「download」；真的手機不會。
// 固定成 UTF-8，測試結果才不會因為跑在哪台機器而不同。
const browserEnv = Object.fromEntries(
  Object.entries({ ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" }).filter((entry): entry is [string, string] => entry[1] !== undefined),
);

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // 正式網址走真的網路，偶發斷線多給一次機會；本機不重試，免得藏住不穩定的測試。
  retries: liveBaseUrl ? 2 : process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    baseURL: liveBaseUrl ?? `http://localhost:${PORT}/cut/`,
    // 預設不錄 trace（很吃 CPU）；要除錯時加 --trace on。
    trace: "off",
    // 找不到要點的東西時 30 秒就失敗：預設會一直等到整個測試逾時（有的要 4 分鐘），一個小錯就拖很久。
    actionTimeout: 30_000,
    // 大部分測試擋掉 Service Worker，避免快取讓測試互相影響；PWA 測試自己再打開。
    serviceWorkers: "block",
    acceptDownloads: true,
    launchOptions: { env: browserEnv },
  },
  projects: [
    {
      name: "iphone",
      // 這台機器只有 Chromium：用 iPhone 的尺寸、觸控與 UA 模擬手機版面。
      use: { ...devices["iPhone 13"], browserName: "chromium" },
    },
  ],
  webServer: liveBaseUrl ? undefined : {
    command: "npm run build && npm run preview",
    url: `http://localhost:${PORT}/cut/`,
    // 不沿用已在跑的伺服器：沿用時可能測到舊的建置結果，測試會默默通過或默默失敗。
    reuseExistingServer: false,
    timeout: 120_000,
  },
});

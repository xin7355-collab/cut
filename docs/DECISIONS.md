# 決策紀錄

同一個點子先查這裡，不重查。標示方式同 [PROJECT_AUDIT.md](PROJECT_AUDIT.md)。

## 外部參考評估：手機獨立剪輯 → 編輯器「參考後自己做小的」、影片輸出「直接用 Mediabunny」（2026-12-05）

需求：只用 iPhone，不經過電腦：從相簿選影片 → 剪（分割、修剪、刪除、移動、字幕、音量）→ 在手機上輸出 MP4 → 存回相簿。
限制：GitHub Pages 靜態網站、沒有後端、影片不上傳。

### 為什麼要做

- 原本的流程是「手機改專案檔、電腦用 Editkin 輸出」，但使用者**沒有電腦**（CLAUDE.md §1），這條路走不完。
- iMovie、CapCut 這類 App 也能在手機上剪（iMovie 是 Apple 免費的）。這個 App 的價值在於：
  - 不用帳號、影片不離開手機；
  - 專案仍是 Editkin 相容格式，之後有電腦時可以接著用。

### 現成方案（看過程式碼，不只看 README）

| 名稱 | 星數 | 最近更新 | 授權 | 從程式看 | 合不合用 |
|---|---|---|---|---|---|
| [OpenReel Video](https://github.com/Augani/openreel-video) | 6.7k | 2026-11-30 | MIT | 桌機級剪輯器；`packages/core` 依賴 ffmpeg.wasm、mediabunny、onnxruntime、three.js | 不合：README 建議 8 GB 以上記憶體，「Mobile optimization」還在 Planned |
| [FreeCut](https://github.com/walterlow/freecut) | 2.4k | 2026-10-29 | MIT | 多軌剪輯器，用 mediabunny 1.54 解碼、編碼、封裝 | 不合：官方文件寫 Safari「Not yet supported for the full workflow」 |
| [Mediabunny](https://github.com/Vanilagy/mediabunny) | — | npm 1.66.5（2026-11-26） | MPL-2.0 | 純 TypeScript 的影音讀寫函式庫，零相依；上面兩個剪輯器都用它 | **合用**：讀 MP4／MOV、用 WebCodecs 解碼與編碼、逐格處理、寫 MP4 |
| [mp4-muxer](https://github.com/Vanilagy/mp4-muxer) | 620 | 2025-09-21 | MIT | 只負責封裝 MP4 | 不用：同作者已改做 Mediabunny |
| ffmpeg.wasm 系列 | — | — | GPL／LGPL | 把整個 FFmpeg 編成 WebAssembly | 不合：手機上慢、吃記憶體，GPL 版本會牽動本 repo 授權 |

### 結論

1. **編輯器：參考後自己做小的。**
   - 我們已經有剪輯核心（`packages/editor-core`）、復原紀錄和手機介面。
   - 現成剪輯器都是桌機優先，iPhone 上不能用或很吃記憶體。
   - 我們要做、它們沒有的：手機優先的操作、Editkin 相容專案、繁中字幕樣式。
2. **影片輸出：直接用 Mediabunny，不自己寫 MP4 封裝。**
   - MPL-2.0 是「以檔案為單位」的開源授權：原封使用 npm 套件、不改它的原始碼，就不會牽動本 repo 的 MIT 授權。
   - 鎖定版本，寫進 `apps/web/package.json`。
   - 它的 AAC 擴充套件 `@mediabunny/aac-encoder` 內含 libavcodec（LGPL）。**目前不用**：iOS 26 起 Safari 內建 AAC 編碼。

### iPhone Safari 支援度【已確認，Apple 官方 Safari 26 版本說明】

來源：[Safari 26 Release Notes](https://developer.apple.com/documentation/safari-release-notes/safari-26-release-notes)。

- Safari 26（iOS 26）：「Added support for WebCodec's AudioEncoder and AudioDecoder」——聲音可以在手機上編碼。
- Safari 26（iOS 26）：「Added support for the File System WritableStream API」——輸出檔可以邊做邊寫進手機暫存空間，不用整個放在記憶體。
- iOS 16.4～18：只有影像的 WebCodecs，沒有聲音編碼。這些版本只能輸出沒有聲音的影片，App 會明講原因，請使用者更新 iOS。
- 【尚待驗證】實機的編碼速度、HEVC（iPhone 預設錄影格式）在 WebCodecs 的解碼、長影片的記憶體上限：只能在真的 iPhone 上量。

### 開發環境實測（Playwright 1.63 的 Chromium 158，Linux）

- 支援：H.264 編碼與解碼、VP9 編碼、Opus 編碼、AAC 解碼。
- 不支援：AAC 編碼、HEVC。
- 所以輸出聲音時依序試 AAC → Opus：iPhone 用 AAC，CI 用 Opus，聲音流程在 CI 也測得到。

### 被否決的做法

- **影片上傳到 GitHub Actions 用 ffmpeg 輸出**（skl 的 auto-video-edit）：
  - 要把私人影片傳上網，上傳又需要 Token；
  - 前端不能放 Token（CLAUDE.md §4）。
- **MediaRecorder 錄播放畫面**：輸出要花和影片一樣長的時間；畫質與聲音同步無法控制。

## 介面把關：手機剪輯的新畫面（design-qa＋Apple HIG，2026-12-05）

### 怎麼查

- 11 個畫面狀態，各在 390 寬（iPhone 13）與 320 寬拍一次，在真的瀏覽器裡量：
  - 首頁、讀檔失敗；
  - 時間軸、片段面板、字幕；
  - 匯出：待命、輸出中、完成、舊版 iOS 完成；
  - 手機專案、重新整理後重選影片。
- 每個狀態都用鍵盤 Tab 走一輪：看焦點框在不在，有沒有被蓋住。
- 每個操作的狀態（預設、聚焦、停用、忙碌、失敗、窄螢幕）逐項附證據：截圖、E2E 或程式位置。

### 找到並修好

| 問題 | 修法 |
|---|---|
| 灰字對比不足：slate-500 在深色底只有 3.74:1，要 4.5:1 | 改 slate-400（時間尺刻度、記錄時間、儲存空間說明、「播放頭位置沒有字幕」） |
| 鍵盤焦點被上方標題列、下方分頁列蓋住（WCAG 2.4.11） | `scroll-padding`；E2E 按 30 次 Tab，逐一檢查焦點沒被蓋住 |
| 換分頁時沿用上一頁的捲動位置：320 寬時「選擇手機裡的影片」被標題列蓋住 | 換分頁回到頂端；E2E 檢查按鈕沒被蓋住（拿掉修正，測試會失敗） |
| 開始、完成、取消輸出後，焦點掉回頁首 | 焦點移到進度或完成訊息（VoiceOver 會唸出來）；回到待命時移回「開始輸出影片」 |
| 通知只能點叉叉關 | Esc 也能關；叉叉放大到 44×44 |
| 點按範圍小於 44 pt（Apple HIG） | 下拉選單、輸入框、顏色、粗體／斜體、說明摺疊、滑桿：都改成至少 44 px 高 |

### 還沒修

只在 320 寬時發生：iPhone SE 第 1 代，或 mini、SE 開「放大顯示」。

- 播放控制鈕約 40×44、縮放鈕 39×44、字幕「±1 格」約 40×45。
- 時間軸上的片段 39 px 高。
- 原因：播放控制一排 6 顆鈕，320 寬時每顆只分得到約 40 px。要合格得改成兩排，或拿掉按鈕；等真機回饋再決定。
- 390 寬（一般 iPhone）全部合格。

### 判讀

- 誤報：
  - 收合中的 `<details>` 內容；
  - `<video>` 內建的控制列。
- 豁免 1 項：讀檔失敗的通知會暫時蓋住下方按鈕。
  - 理由：通知是使用者自己的動作造成的，7 秒自動消失，按 Esc 也能關（E2E 涵蓋）。
- 工具限制（範圍外，沒改）：design-qa 的擷取程式不認得 Tailwind 4 的 oklch 顏色，對比檢查會默默跳過。
  - 這次改用暫時修改過的副本量。
  - 要根治應該改 skl 的 design-qa。

## 套件與上線前稽核（2026-12-05）

### npm audit

- 正式打包進網頁的套件：0 個漏洞。
- 只在建置時用的套件：4 個中度，全部來自 `vite-plugin-pwa` 2.0.0 → `workbox-build` → `glob`、`minimatch`。
  - 內容：
    - glob 的 AbortSignal 取消後仍繼續走訪；
    - 路徑含大括號時 ignore 失效；
    - minimatch 的樣式放大造成阻斷服務、`escape()` 結果不精確。
  - 判斷：**接受，暫不處理。**
    - 只在 GitHub Actions 建置時執行；
    - 比對樣式寫死在設定裡，沒有外部輸入；
    - npm 建議的「修法」是降級到 vite-plugin-pwa 1.1.0，反而更舊。
  - 下次 `workbox-build` 更新相依版本時再升。

### 授權

- 新增的執行期套件只有 Mediabunny（MPL-2.0）。
  - 以檔案為單位的開源授權：原封使用 npm 套件、不改它的原始碼，不牽動本 repo 的 MIT。
  - 散布時要附授權全文：建置時用 Vite 的 `build.license` 產生 `third-party-licenses.txt`，「專案」頁底有連結，E2E 檢查打得開。
- 打包進網頁的其他套件：
  - React、React DOM、scheduler、workbox-window 是 MIT；
  - Dexie、dexie-react-hooks 是 Apache-2.0。

### 低資源防禦健檢（app-guardrails-audit）

- 本專案自己的程式：必修 0、建議修 0。
- 提醒 1 項：E2E 讀 manifest 的請求沒有重試。
  - 接受：測正式網址時，Playwright 本身會重試 2 次。
- 其餘項目都在 `.oracle/`：對照測試下載的 Editkin 原始碼，不進 git、不部署。

### ship-gate 判讀

- 工具的結論是「DO NOT SHIP」，但每一個重大項目都是誤報，或不適用：
  - 命中的位置是工具自己的原始碼、`.oracle/`、`.claude/skills/` 裡的技能腳本；
  - 「sha256 不能拿來存密碼」：我們的 sha256 是檔案指紋，不是密碼；
  - 登入、備份、SSL、環境變數、監控：目前網站是 GitHub Pages 靜態頁，沒有後端，HTTPS 由 GitHub 提供；
  - TypeScript strict：有開，寫在 `tsconfig.base.json`；工具只看 `tsconfig.json`；
  - robots.txt：不用，改用 `noindex, nofollow` 標籤（CLAUDE.md §4）。
- 工具限制（範圍外，沒改）：兩支掃描工具都沒有略過不進 git 的資料夾，以及 `.claude/skills/` 裡複製來的技能。

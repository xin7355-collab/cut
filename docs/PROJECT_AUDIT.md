# 專案審計（Phase 0）

- 調查日：2026-12-05
- 調查對象：
  - Editkin 公開原始碼：`Hao0321/Editkin` commit `51b1e31`（2026-11-05），版本 0.15.0-preview.20261029
  - Editkin 正式版：v0.16.0、v0.17.0、v0.30.0～v0.34.0 的官方 Release 頁面，以及附件 `EULA.txt`
  - 本 repo（掌鏡，2026-12-06 前叫「接力剪」）目前的程式碼
- 2026-12-06 更新：規格書 V2.0 的 Phase 0 另寫在 [editkin-compatibility/](editkin-compatibility/REPORT.md)。
  新增的事實：標籤多了 v0.34.1～v0.34.3（同樣指向 `51b1e31`）；同一個 repo 有一個 GPL 開發快照分支，格式已升到 schemaVersion 9／10。

> **標示說明**
> - 【已確認】有原始碼行號、官方頁面或實際執行結果為證。
> - 【尚待驗證】有根據的推論，但要用 v0.34 的實際檔案或真機才能確認。
> - 【無法取得】公開資料沒有，也不能用合法方式取得。
> - 【建議替代方案】拿不到時改走的路。
>
> 原始碼行號都指 commit `51b1e31`。本文件是工程判斷，不是法律意見。

## 結論（先看這段）

1. 【已確認】v0.34 沒有原始碼。
   - tag v0.17.0、v0.30.0～v0.34.0 全部指向同一個 commit `51b1e31`，也就是 0.15 預覽版。
   - README.md 第 3 行公告：0.16.0 起改為免費的專有軟體。
2. 【已確認】Editkin 唯一的專案交換物，就是 `.editkin.json` 專案檔本身（純 JSON）。
   - 0.15 沒有 XML、EDL、OTIO 之類的匯出。
   - v0.33 Release Notes 裡「找回的舊版」檔名仍是 `.editkin.json`。
3. 【尚待驗證】v0.34 專案檔的內容結構。
   - Release Notes 證實 0.31 起格式有變：多了第二字幕軌、去背、MV 標題、3D 掃描。
   - 但沒有公布欄位。**要你提供一份 v0.34 專案檔，或 App 產生的「格式報告」，才能確認。**
4. 【已確認】Editkin 有官方的程式化介面：MCP 伺服器。
   - 0.15 的 `apply_edit_commands`，是讓 Editkin 自己套用剪輯指令、自己寫檔。
   - 0.34 有「Agent API v5」，但工具清單沒公開【尚待驗證】。
   - 這比「我們自己改檔」更安全，建議當成 Phase 6（電腦端）的首選管道。
5. 【已確認】0.16 起的 EULA 有兩條限制直接影響設計。
   - 禁止反組譯。
   - 禁止用 Editkin 的程式或內建素材，做與 Editkin 競爭的軟體。
   - 同一份 EULA 也寫明專案檔屬於使用者（第 2 條）。
   - 所以本專案只讀寫「你自己的專案檔」，不碰 Editkin 程式本體與內建素材。
6. **整合尚未完成。**
   - 手機→電腦這條路，只對 0.15 的規則與自製樣本驗證過。
   - v0.34 能不能直接打開我們存出的檔，要在你的電腦上實測一次（步驟見 [editkin-compatibility/IMPORT-EXPORT.md](editkin-compatibility/IMPORT-EXPORT.md) §6）。

---

## 規格要求的 10 項檢查

### 1. GitHub Editkin 專案結構

- 【已確認】最後一個 commit 是 `51b1e31`（2026-11-05）。訊息是「0.16.0+ 免費閉源；GPL 原始碼凍結在 0.15.0-preview.20261029」。
- 【已確認】和本專案有關的資料夾：

  | 資料夾 | 內容 |
  |---|---|
  | `src/domain/` | 專案資料模型（schema.ts、types.ts）、剪輯指令 |
  | `src/application/` | 存檔（projectFiles.ts）、匯出（exportGraph.ts）、代理檔快取 |
  | `src/mcp/` | 給 AI 用的 MCP 工具（server.ts、storage.ts） |
  | `src/remote/` | Editkin Remote（手機遙控電腦） |
  | `src-tauri/` | 桌面版外殼（Rust） |

- 【無法取得】0.16～0.34 的原始碼（閉源）。

### 2. package.json

- 【已確認】`name: editkin`、`version: 0.15.0`、`license: GPL-3.0-or-later`。
- 【已確認】執行期相依只有 7 個：
  - `@modelcontextprotocol/client`、`@modelcontextprotocol/server`
  - `@tauri-apps/api`、`qrcode`
  - `react`、`react-dom`、`zod`
- 【已確認】需要 Node.js 22.13 以上（README.md:25）。本專案 `engines` 也設 `>=22.13`。

### 3. README.md　／　4. README.zh-TW.md

- 【已確認】瀏覽器版能匯入素材、預覽、編輯時間軸（README.md:21、README.zh-TW.md:19），但：
  - 不能輸出影片；
  - 「匯出專案」只會下載 EditGraph JSON；
  - 不會自動儲存，重新整理就遺失。
- 【已確認】語音轉字幕、媒體分析等需要 Whisper 或 FFmpeg 的功能，只在桌面版。
- 【已確認】完整桌面版需要 Rust 與各平台的媒體依賴（README.zh-TW.md:32）。

### 5. EditGraph 資料模型

- 【已確認】「EditGraph」就是專案 JSON（程式裡叫 `EditProject`），不是另一種格式。
  - 瀏覽器版「匯出專案」下載的檔名是 `${專案名}.editkin.json`（src/application/exportGraph.ts:13）。
- 【已確認】`schemaVersion` 固定是 8（src/domain/schema.ts:441）。
  - 1～7 是舊版，開檔時會自動升級。
- 【已確認】0.15 用 zod 解析專案。
  - 沒列在 schema 的欄位，讀進來時會被**丟掉**（zod 物件預設行為）。
  - 部分子物件設成 strict（schema.ts:308-329）：多出欄位會直接拒絕。
  - 換句話說：**舊版 Editkin 打開新版專案，會靜默丟資料。**
  - v0.32 Release Notes 也證實：0.31 以前的版本存檔時，會無警告丟掉第二字幕軌、去背、MV 標題、3D 掃描。
- 【已確認】專案頂層有 22 個欄位，完整清單在 `packages/project-adapter/src/known.ts`。
  - 與手機有關的是：`fps`、`assets`、`tracks`、`captions`、`captionStyle`、`revision`、`updatedAt`。
- 【已確認】時間單位是「秒」的浮點數。
  - 對齊影格的寫法是 `Math.round(秒 × fps) / fps`（src/domain/fastCommands.ts 的 `alignTime`）。
  - fps 可能是 `23.976023976023978` 這種非整數。
- 【已確認】存檔方式（src/application/projectFiles.ts）：
  - 寫入內容是 `JSON.stringify(專案, null, 2) + "\n"`；
  - 先寫暫存檔再改名，並保留一份 `.previous` 備份（:25）；
  - 用 `revision` 做樂觀鎖，不符就丟 `ProjectRevisionConflictError`（:139-161）；
  - 檔案上限 64 MiB（:32）。
- 【尚待驗證】v0.34 的 `schemaVersion` 還是不是 8。格式確定有變，但版本號沒公布。
- 【無法取得】v0.34 的 schema 定義（閉源；EULA 4(a) 禁止反組譯，不做）。
- 【建議替代方案】用你自己的 v0.34 專案檔產生「格式報告」，依報告更新欄位清單。
  - 報告只有欄位名稱、型別、數量，沒有任何內容。
  - App 的「專案」分頁已經有「複製格式報告」按鈕。

### 6. 時間軸資料結構

- 【已確認】軌道是 `tracks[]`，每條軌道是 `{ id, name, kind, locked, muted, clips[] }`。
- 【已確認】片段（clip）的主要欄位：
  - 時間：`timelineStart`、`sourceStart`、`duration`（都是秒）；
  - 其他：`assetId`、`volume`、`transform`、`keyframes`、`masks`、`layer`、`expressions`、`creative`（特效、轉場）……共 18 個（src/domain/types.ts）。
- 【已確認】字幕不在軌道裡，而是頂層的 `captions[]`：`{ id, text, start, duration, templateOwner, translation }`。
  - 樣式是整份專案共用一組 `captionStyle`。
- 【已確認】在主視訊軌做「波紋刪除」，會連帶移動字幕、動態圖卡與導演台註記（0.15 的 `ripple_delete_clip`）。本專案照做。
- 【尚待驗證】0.31 起的「第二字幕軌」存在哪個欄位。
  - 目前手機看不到、也改不到第二字幕軌。
  - 但它會原封保留，不會被刪掉。

### 7. 素材管理方式

- 【已確認】`assets[]` 只存電腦上的**絕對路徑**（`uri`，例如 `D:\…\IMG_0001.MOV`），不存影片本身。
  - 專案檔裡沒有任何影音資料。
- 【已確認】代理檔、縮圖、波形由 Editkin 產生在自己的快取資料夾，用 sha256 清單管理，不寫進專案檔。
  - 出處：src/application/mediaDerivatives.ts，`CACHE_SCHEMA = 8`。
- 【已確認】v0.31 Release Notes：
  - Windows 存的專案在 Mac 上打開，會提示素材遺失，可以重新連結；
  - 舊專案沒有指紋時，用名稱、長度、畫面尺寸比對。
- 【尚待驗證】v0.34 素材指紋的欄位名稱與算法。
- 【已確認】EULA 第 3 條：Editkin 內建的模板、音樂、音效、字型可以用在作品裡，但不能抽出來另做素材庫或重新散布。對設計的影響：
  - 雲端（R2）只放**你自己的**素材，內建素材一律不上傳。
  - 手機遇到內建特效、模板，只顯示名稱，不渲染。
- 【建議替代方案】手機預覽不依賴 Editkin 的快取。
  - Phase 2 由電腦端自己用 FFmpeg 做低解析代理檔，上傳 R2。
  - 原始素材只有在「另一台電腦要接手」時才需要上傳。

### 8. 專案匯入與匯出方式

- 【已確認】0.15 的「匯出專案」就是下載 `.editkin.json`。
  - 原始碼裡沒有 FCPXML、OTIO、EDL 等其他交換格式（全文搜尋 0 筆）。
- 【已確認】0.15 有官方 MCP 伺服器（stdio）：
  - 工具 `apply_edit_commands(projectPath, commands[1～100])`，用 Editkin 自己的程式原子套用一批剪輯指令並寫檔（src/mcp/server.ts）；
  - 可帶 `expectedRevision` 做衝突檢查（src/mcp/storage.ts:117）；
  - 還有 `get_project_summary`、`get_timeline_window`、`validate_project`、`create_project`、`render_project` 等工具。
- 【已確認】Release Notes 裡 MCP 的演變：
  - v0.30：「Agent API v5」；
  - v0.33：`make_video` 改成背景工作；
  - v0.34：AI 開新剪輯必須用 `make_video`；**直接編輯既有專案仍允許**；「先建空專案再一段段加片段」的腳本會被拒絕。
- 【尚待驗證】v0.34 MCP 的工具名稱與參數。
  - 不需要反組譯：在你的電腦上用任何 MCP 用戶端連上 Editkin，列出工具清單即可（這是 MCP 的正常用法）。
- 【已確認】0.15 原始碼有 Editkin Remote（docs/REMOTE_RELAY_REVIEW.md）：
  - 手機經區網或雲端中繼遙控電腦；
  - 只能送自由文字指令進佇列，電腦必須開著；
  - 中繼服務（Cloudflare Worker）不在公開原始碼裡（:7）。
- 【尚待驗證】v0.34 還有沒有 Remote：0.16～0.34 的 Release Notes 都沒提到手機、Remote、中繼或同步。
- 【已確認】版本相容的官方行為（Release Notes）：
  - v0.32 起，看不懂的新版內容用替身顯示，存檔時保留；
  - v0.33 打開較新版本的專案會提示，並建議「另存新檔」；
  - v0.34：0.32 以前的版本不保證能開 0.34 的專案；
  - v0.33 把找回的舊版命名為「名稱（找回的舊版 年月日-時分）.editkin.json」。我們存出的檔沿用同樣括號格式：「名稱（接力 年月日-時分）.editkin.json」。

### 9. 瀏覽器版本限制

- 【已確認】Editkin 自己的瀏覽器版限制，見第 3 項。
- 【已確認】iPhone Safari 的儲存限制（[WebKit：Tracking Prevention](https://webkit.org/tracking-prevention/)）：
  - 一般網頁 7 天沒有互動，IndexedDB 與快取會被清掉；
  - **加到主畫面**的網頁 App 不受這條限制，天數另外計算。
- 【已確認】`navigator.storage.persist()` 可以讓資料在空間不足時不被清（[Safari 17 新功能](https://webkit.org/blog/14445/webkit-features-in-safari-17-0/)）。
  - 但有 [WebKit bug 209563](https://bugs.webkit.org/show_bug.cgi?id=209563) 回報：桌面 Safari 的追蹤防護仍會刪掉已設 persist 的資料。
- 本專案的對策：
  - 手機上的資料只當暫存；
  - 真正的資料以「存出的檔案」（現在）或「雲端版本」（Phase 5）為準；
  - App 顯示儲存狀態，並提醒加到主畫面。

### 10. GPL-3.0 授權及商標

- 【已確認】0.15 原始碼是 GPL-3.0-or-later（README.md:42）。
  - EULA 第 8 條：2026-10-29 以前以 GPL 公開的版本，繼續適用 GPL。
- 【已確認】0.16 起適用 EULA 1.0（2026-11-05）。
  - 出處：v0.34.0 Release 附件 `EULA.txt`，sha256 前 16 碼 `e9603af9e434cf23`；和 v0.30.0 的附件完全相同。
  - 第 1 條：免費、永久、可商用。
  - 第 2 條：你用 Editkin 做的影片、字幕、**專案檔都屬於你**。
  - 第 4 條，除法律允許外不得：
    - (a) 反組譯、反編譯；
    - (b) 修改後散布；
    - (c) 出售、出租；
    - (d) 用 Editkin 的程式或內建素材，製作與 Editkin 競爭的軟體或服務。
  - 第 9 條：準據法是中華民國法律。
- 【已確認】TRADEMARKS.md:3：GPL 不包含 Editkin 的名稱與商標。
  - 衍生作品可以說「與 Editkin 相容」，但要用自己的名稱、圖示與下載站。
- 本專案的做法：
  - 名稱用自己的（「掌鏡」，原「接力剪」）、自製圖示，介面寫「與 Editkin 相容（非官方）」，符合 TRADEMARKS.md。
  - 【已確認】程式碼全部自行撰寫，採 MIT 授權。
    - 沒有複製 Editkin 的程式碼。
    - 欄位名稱、指令名稱和 Editkin 一致，是為了相容而對齊介面，不是複製程式。
  - 【已確認】對照測試只在執行時下載 0.15 的 GPL 原始碼，放進不進 git 的 `.oracle/`，不散布。
    - GPL 的義務在「散布」時才發生，所以不影響本專案的 MIT 授權。
  - 【已確認】EULA 4(d) 的前提是「使用 Editkin 的程式或內建素材」，本專案兩者都沒用到。
    - 本專案只讀寫你自己的專案檔，屬於第 2 條的範圍。
    - 【尚待驗證】若之後要公開給別人用，建議先寫信向 Hao0321 Studio 確認，避免爭議。
  - 不反組譯 v0.34。v0.34 的格式資訊只從三個地方取得：
    1. 0.15 的 GPL 原始碼；
    2. 官方 Release Notes；
    3. 你自己的專案檔。

---

## 本 repo 目前狀態

| 項目 | 狀態 | 怎麼驗證的 |
|---|---|---|
| `packages/project-adapter` 讀檔、保留未知欄位、格式報告 | 完成 | 單元測試 |
| `packages/editor-core` 18 種剪輯動作（含自動剪空白用的 `smart_cut_clip`、加素材的 `import_asset`／`add_clip`、轉場的 `set_clip_creative`、調色的 `set_clip_color`、位置的 `update_clip_transform`、畫面比例的 `set_project_resolution`）、100 步復原 | 完成 | 單元測試；和 Editkin 0.15 對照 |
| `apps/web` 手機網頁（接力模式） | 完成、已上線 | Playwright 模擬 iPhone 13（Chromium）E2E；每次部署完對正式網址再跑一次 |
| `apps/web` 手機剪輯模式（不需要電腦，手機輸出 MP4） | 完成；真 iPhone 未實測 | 同上；輸出的 MP4 用 ffprobe 檢查畫面、字幕、聲音；濾鏡顏色和真的 ffmpeg 算的 Editkin 輸出比對 |
| `supabase/` 資料表、權限、編輯鎖、版本衝突 | 完成（未部署） | 真的 PostgreSQL 16、12 台同時搶鎖與存檔 |
| `tools/editkin-oracle` 和 Editkin 0.15 對照 | 完成：91 個固定情境＋22,500 步隨機（含手機建立的專案），不一致 0 | GitHub Actions 手動工作流程、本機 |
| 雲端素材（R2）、登入、同步、電腦端 | 未開始 | — |

測試數量與結果見 [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) §1。

### 跟規格「先不要大量建立程式碼」的關係

規格 §13 寫明：沒有正式版的匯入／匯出管道時，先做「相容性研究與獨立測試工具」。這次寫的程式都在這個範圍，或不依賴 v0.34 的格式：

- adapter 與對照測試：屬於「相容性研究與獨立測試工具」。
- 本機模式手機網頁：可以單獨使用。
  - 讀你給的檔、存成**另一個新檔**，不改原檔；
  - 看不懂的地方一律不改。
- 手機剪輯模式：自己建立 Editkin 0.15 格式的新專案，不讀也不假設 v0.34 的格式。
- 資料庫：版本內容存原始文字，不解析格式，所以不會被 Phase 0 的結論卡住。

沒有做任何「假設 v0.34 格式」的整合。

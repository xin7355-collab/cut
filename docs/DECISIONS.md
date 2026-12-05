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

## 外部參考評估：手機剪輯進階功能（2026-12-05）

使用者覺得手機剪輯功能很一般，要求先記下缺的功能（[IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) §7），再去 GitHub 找可以用的開源方案。

### 共同條件

- 要在 iPhone Safari 裡跑、影片不上傳、前端不放金鑰。
- GitHub Pages 不能設 HTTP 標頭，所以沒有 SharedArrayBuffer。下面推薦的方案都不需要它。
- 授權：MIT／Apache／BSD／CC0／OFL（字型）可用；MPL 原封使用可用；LGPL 有疑慮；GPL／AGPL 不能用。
- 星數、最近更新、授權：2026-12-05 用 GitHub 搜尋 API 與 LICENSE 檔查的，主要推薦項目都抽查過。
- **全部還沒在 iPhone 實機測過**：速度、記憶體都【尚待驗證】。

### 總表

| 功能 | 結論 | 用什麼 | 費用／第一次下載 |
|---|---|---|---|
| 自動字幕 | 參考後自己做小的 | 原型用 transformers.js＋Whisper（授權最乾淨）；輸出用 opencc-js 轉成台灣繁體 | 0 元；第一次下載模型約 200 MB 以上 |
| 自動翻譯（第二行） | 參考後自己做小的，建議延後 | Mozilla 的翻譯模型，引擎要自己編；中翻日、韓要先經過英文 | 0 元；每個方向 44～60 MB |
| 轉場 | 直接用 | 淡入淡出、交叉溶接、滑動用現有 canvas 2D 自己做；更多花樣用 gl-transitions 的著色器 | 0 元 |
| 濾鏡／調色 | 參考後自己做小的 | 自己寫 WebGL2 LUT（約 60 行）；LUT 用公式產生，避開素材授權 | 0 元 |
| 直式 9:16 智慧裁切 | 參考後自己做小的 | MediaPipe 臉部偵測＋自己寫「鏡頭跟著人移動」的平滑 | 0 元；WASM 約 15 MB（壓縮後約 4 MB） |
| 人像去背 | 直接用 | MediaPipe 人像分割（模型 250 KB，和上面共用 WASM） | 0 元 |
| 背景音樂 | 參考後自己做小的 | 從「檔案」App 選自己的音樂；可內建幾首 CC0 曲子 | 0 元 |
| 淡入淡出 | 放心做 | 現有混音器加音量斜坡 | 0 元 |
| 變速保留音高 | 直接用 | Signalsmith Stretch（114 KB） | 0 元 |
| 人聲降噪 | 直接用 | web-noise-suppressor 裡的 RNNoise（153 KB） | 0 元 |
| 音量自動拉平 | 參考後自己做小的 | 照 BS.1770 自己寫串流版響度量測 | 0 元 |
| 自動剪掉空白 | 放心做 | 自己寫（演算法參考 auto-editor） | 0 元 |
| 繁中字型（修缺陷） | 直接用（0.2.1 已採用） | Fontsource 切片版 Noto Sans TC／Noto Serif TC，只載入用到的字 | 0 元；300 個字約 361 KB |

### 自動字幕、翻譯

| 名稱 | 星數 | 最近更新 | 授權 | 從程式看 | 判斷 |
|---|---|---|---|---|---|
| [transformers.js](https://github.com/huggingface/transformers.js)＋Whisper | 16,473 | 2026-12-03 | Apache-2.0；Whisper 權重 MIT | 回傳帶時間的段落；iOS 26 用 WebGPU，沒有 SharedArrayBuffer 時自動改單執行緒 WASM | 原型首選：授權最乾淨、裝一個套件就好；base 模型約 206 MB |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)＋SenseVoice-Small | 16,452 | 2026-12-04 | 程式 Apache-2.0；模型是 FunASR 自訂授權 | 先切出講話的段落再辨識；中英日韓、自動標點 | 中文可能比較準，但模型授權有疑慮（見下）、WASM 要自己編、官方範例只有麥克風版；模型 228 MB |
| [opencc-js](https://github.com/nk2028/opencc-js) | 369 | 2026-09-21 | MIT（字典 Apache-2.0） | 簡轉繁；`cn→twp` 連用詞一起換（自行車→腳踏車） | 直接用：兩種辨識都輸出簡體，一定要接；壓縮後約 450 KB |
| [mozilla/translations](https://github.com/mozilla/translations) | 388 | 2026-11-27 | MPL-2.0（程式和模型） | 繁中→英、英→日、英→韓都有正式模型 | 翻譯首選，但沒有維護中的 npm 套件，引擎要自己編 |
| [Breeze-ASR-25](https://github.com/mtkresearch/Breeze-ASR-25)（聯發科） | 234 | 2025-07-01 | MIT（LICENSE 檔） | Whisper-large-v2 針對台灣華語、中英夾雜微調；官方數字台灣華語 WER 7.97（原版 9.84） | 手機跑不動（ONNX 版約 1.5 GB），只能當雲端選項；超過一年沒更新 |

要注意：

- **Safari 的語音辨識 API 不能辨識影片檔**：WebKit 原始碼裡只吃麥克風。
- **SenseVoice 的模型授權不是標準開源授權**（2026-12-05 讀過 FunASR 的 MODEL_LICENSE）：
  - 可以使用、修改、分享，但要標出處、保留模型名稱；
  - 條款可以單方面修改、自動生效；
  - 有「不得無理詆毀」的行為條款，違反就終止授權。
- 模型 200 MB 以上：
  - 第一次要下載（建議只在 Wi-Fi），存在手機上，iOS 可能清掉網頁資料；
  - 單檔超過 100 MB 不能放進 GitHub repo，要從 Hugging Face 下載。
- 記憶體【都尚待驗證】：有開發者回報 iOS 26 分頁約 2 GB 會被砍；iOS 26.2 有 ONNX Runtime 記憶體洩漏的回報。辨識不要和輸出 MP4 同時跑。
- 台灣口音、中英夾雜準不準【尚待驗證】。可以先用 iPhone 打開 sherpa-onnx 官方範例講話試（網址出自它的 README）：
  https://huggingface.co/spaces/k2-fsa/web-assembly-vad-asr-sherpa-onnx-zh-en-ja-ko-cantonese-sense-voice
- 中翻日、中翻韓沒有直接的小模型，要先翻成英文再翻一次，錯誤會疊加。
- 雲端備選：Cloudflare Workers AI 的 Whisper 約每分鐘 US$0.0005、每天有免費額度【摘自搜尋結果，未讀官方頁】，Worker 本身能當放金鑰的代理。
  - 但聲音要上傳，違反「不上傳」原則：要你同意才做，並設預算上限。

### 轉場、濾鏡、直式裁切、去背

| 名稱 | 星數 | 最近更新 | 授權 | 從程式看 | 判斷 |
|---|---|---|---|---|---|
| [gl-transitions](https://github.com/gl-transitions/gl-transitions) | 2,283 | 2026-12-04 | MIT（LICENSE 檔；少數轉場檔是 BSD，用到的要逐一確認） | 467 個轉場，每個是不到 1 KB 的 GLSL 著色器，另附 WGSL 版 | 直接用：只匯入要用的那幾個，渲染器自己寫（約 100 行 WebGL2） |
| [MediaPipe](https://github.com/google-ai-edge/mediapipe) Tasks Vision | 38,032 | 2026-12-05 | Apache-2.0（npm 1.3.0，模型卡也是） | 臉部偵測回傳臉框與特徵點；人像分割回傳遮罩；輸入可以是 canvas | 直接用：WASM＋WebGL2 或 CPU，不需要 SharedArrayBuffer |
| [smartcrop.js](https://github.com/jwagner/smartcrop.js) | 12,962 | 2024-03-16 | MIT | 用邊緣、膚色、飽和度挑最佳裁切框 | 只當沒偵測到臉時的備案（超過一年沒更新） |
| [pixijs/filters](https://github.com/pixijs/filters) | 1,165 | 2026-12-04 | MIT | 多種濾鏡，LUT 要條狀圖、要整個 pixi.js | 只參考著色器寫法 |

要注意：

- 交叉溶接時兩段影片要同時解碼，iPhone 記憶體夠不夠【尚待驗證】。
- MediaPipe 在 iPhone 的已知問題：反覆建立偵測器記憶體會一直漲（issue #5036）、切到背景後 WebGL 失效（#5122）。每次輸出只建立一次。
- 直式裁切分兩段做：先用低解析度（320 px、每秒 3～5 張）分析出平滑的鏡頭路徑，輸出時再逐格裁切。
- 臉部模型只適合 2 公尺內的正面臉；遠景要改用物體偵測找「人」（模型 4.6 MB）。
- 接法：在現有「畫格 → 2D canvas → 字幕 → 編碼」中間插一個 WebGL2 canvas，字幕和編碼都不用改。
- 動工前先做一頁真機測試：1080p 解碼 → 套 LUT → 編碼 300 格，量每格幾毫秒。

### 聲音

| 名稱 | 星數 | 最近更新 | 授權 | 從程式看 | 判斷 |
|---|---|---|---|---|---|
| [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) | 610 | 2026-10-22 | MIT | WASM＋AudioWorklet，可以整段處理、設定速度 | 直接用：0.75～1.5 倍效果最好；npm 網頁版 1.3.2 是 2025-06 發佈，C++ 本體持續更新 |
| [web-noise-suppressor](https://github.com/sapphi-red/web-noise-suppressor) | 99 | 2026-12-04 | MIT（內含 RNNoise 的 BSD） | AudioWorklet 降噪，可選 RNNoise、Speex、GTCRN | 直接用：只處理人聲片段，而且要在混入音樂之前做 |
| [auto-editor](https://github.com/WyattBlue/auto-editor) | 6,301 | 2026-12-05 | Unlicense（公有領域） | 每格取最大音量，低於門檻算空白，前後各留 0.2 秒；是命令列程式 | 只照抄演算法；剪完產生剪輯指令，可以復原 |
| [loudness-worklet](https://github.com/lcweden/loudness-worklet) | 14 | 2026-10-17 | MIT | BS.1770 響度量測的 AudioWorklet 版 | 參考：改寫成配合現有「每次處理 1 秒」的做法 |
| [soundza/soundkit](https://github.com/soundza/soundkit) | 23 | 2026-11-26 | 程式 MIT、聲音 CC0（LICENSE-AUDIO 檔） | 25 首配樂、225 個音效 | 可以挑幾首放進 repo 當內建音樂 |

要注意：

- **Apple Music 的歌有 DRM，網頁拿不到**（連 iMovie 都不能用）。只能用使用者自己的音樂檔，從「檔案」App 選。
- OfflineAudioContext 會把結果整段放在記憶體（48 kHz 立體聲每分鐘約 23 MB），要分段做。
- 音量拉平要分兩遍：先量響度，再乘增益並加限幅防破音。

### 繁中字型

- 查證：Apple 官方的 iOS 系統字型清單裡沒有 Noto Sans TC／Noto Serif TC。WebKit 也只讓網頁用系統字型和網頁自帶的字型，所以一定要自己帶。
- [Fontsource](https://github.com/fontsource/fontsource)（MIT，6,318 星，2026-12-03 更新）的 `@fontsource/noto-sans-tc` 5.3.1（OFL-1.1）：每種粗細切成約 104 片，只載入用到的字。
  - 實測：字幕 300 個不同的字要載 10 片，共 361 KB；800 個字約 797 KB。
  - repo 每種粗細多 3～4 MB；只放一般和粗體兩種。
- 也可以考慮台灣的開源字型（都是 OFL-1.1）：jf open 粉圓、霞鶩文楷 TC、源泉圓體。粉圓要用 Google 版（原版的保留名稱不能用在切片版）。
- 要注意：
  - OFL 要附版權聲明與授權全文：Vite 產生的 `third-party-licenses.txt` 已包含兩套字型的 OFL 全文（E2E 有檢查）。
  - canvas 畫字不會等字型：輸出前要 `await document.fonts.load(字型, 全部字幕文字)`。第二個參數不給的話只會載入英文那一片。
  - 切片約涵蓋 1.1 萬個漢字，罕用字會退回蘋方。

#### 採用後的做法（0.2.1，`apps/web/src/media/fonts.ts`）

- 黑體／明體各一般、粗體兩種字重，每種 108 片（含拉丁等 4 片），四組切法完全相同，共用一份 `unicode.json`。
  部署的網站多約 12 MB（432 個 woff2），手機只下載用到的那幾片。
- 不用 Fontsource 附的 CSS，改用 `FontFace` 自己登記：
  - CSS 一個字重 116 KB，四組近 0.5 MB 會塞進首頁；自己登記的字型模組壓縮後約 47 KB，用到字幕才載入。
  - CSS 會連帶打包用不到的 woff 備援檔（多十幾 MB）。
  - CSS 登記的字型下載失敗一次就永遠失敗，要重新整理頁面（iPhone 上等於要重選影片）；自己登記的可以換新的再試。
- 輸出時字型等最多 20 秒；沒下載到的字型整支片都改用系統字型（不然下載到一半完成，後面的畫面會突然換字型），並在完成畫面說明。
- 備援字型清單只放系統字型（蘋方等），理由同上。
- Service Worker 對字型檔用「先找快取」：檔名帶雜湊、內容不變，下載過的字離線也能用。

### 評估過、不能用的

| 名稱 | 原因 |
|---|---|
| IMG.LY background-removal-js | AGPL-3.0 |
| RobustVideoMatting | GPL-3.0 |
| rubberband-wasm | GPL-2.0 |
| SoundTouchJS | 維護者自己從 LGPL 改成 MPL，這樣改在法律上成不成立不確定 |
| DeepFilterNet 網頁版 | 第三方移植，WASM 34 MB，太大 |
| Pixabay 音樂 | 條款禁止原封不動單獨散布，不能放進公開 repo |
| SoundSafari/CC0-1.0-Music | 超過一年沒更新、來源可疑 |
| Apple Music／MusicKit JS | DRM；要付費開發者會員，而且只能播放、拿不到聲音資料 |
| RawTherapee 底片 LUT | 查不到授權 |
| Google AutoFlip | 只有 C++ 桌面版，網頁不能用（只參考做法） |
| NLLB-200 翻譯模型 | CC-BY-NC-4.0，不能商用 |
| whisper.cpp 網頁版 | 需要多執行緒（SharedArrayBuffer），GitHub Pages 不能設定 |
| vosk-browser | 中文辨識不準 |
| Moonshine 舊的中文 Base 模型 | 不能商用（新的中文 Tiny Streaming 是 MIT，但 npm 版需要 SharedArrayBuffer） |

## 自動字幕原型：transformers.js＋Whisper 在手機上辨識（0.3.0，2026-12-05）

目的：讓你在 iPhone 上實測速度與準確度，再決定要不要正式做、用哪個模型。介面在「字幕」分頁的「自動字幕（實驗）」。

### 做法

- 辨識：transformers.js 4.3.2（Apache-2.0）＋ONNX Runtime Web（MIT），在背景執行緒跑 Whisper（權重 MIT）。
  - 模型三選一（`apps/web/src/media/speech.ts` 的 `ASR_MODELS`，改名或下架只改這裡）：
    onnx-community/whisper-tiny、base（預設）、small。
  - 精度照 transformers.js 官方 Whisper 範例：WebGPU 編碼器 fp32、解碼器 q4；CPU 全部 q8；
    顯示晶片支援 fp16 時編碼器改用 fp16（0.3.x 只有 small 這樣做；0.4.0 起三個模型都是，見下一節）。
  - 先試 WebGPU，失敗（記憶體、驅動、不支援的運算）就放掉模型、改用 CPU 重來，原因寫進結果。
  - 長片照官方作法切 30 秒視窗、前後重疊 5 秒，每做完一個視窗更新進度。
- 聲音：和輸出影片同一套混音（剪掉的、靜音的不辨識），1 秒一段降頻成 16 kHz 單聲道（95 階 Blackman 窗低通濾波）。
- 中文：opencc-js 的 cn→twp（連用詞一起換成台灣用法）。
- 斷句：每句最多 18 個字寬（中文 1、英數 0.5），在標點、空白處切，切成最少句、且最長的那句最短；
  時間照字數分配、對齊影格、不重疊。
- 已知的 Whisper 幻覺句（「字幕由 Amara.org 社群提供」「請不吝點贊訂閱」等）直接略過，畫面上會說略過幾句。
- 加進字幕是一個批次動作：按一次「復原」整批拿掉。也可以選「取代現有字幕」。
- 「複製測試結果」：版本、瀏覽器識別字串、模型與精度、用 GPU 還是 CPU（沒用 GPU 的原因）、下載量、各階段花的時間、辨識出的文字。

### 為什麼這樣選

- 模型從 Hugging Face 下載、不放進 repo：單檔超過 100 MB 不能進 GitHub。
  - 這打破了「本機模式不連任何伺服器」：例外只有下載模型，聲音不上傳；畫面上的說明有寫。
- ONNX Runtime 的 wasm 放在自己的網站（約 27 MB，壓縮後約 7 MB），不用 transformers.js 預設的 jsDelivr：
  少一個外部相依，版本也一定和打包的程式一致。
- 自動字幕的程式（約 0.5 MB）、繁中字典（約 1 MB）、wasm 不預先快取：沒用的人不必多下載；用過一次就留在手機上。
- transformers.js 的 package.json 列了只有 Node 才用的 onnxruntime-node（約 300 MB、有安裝腳本）與 sharp：
  用 npm overrides 換成 `tools/stubs/` 裡的空殼套件（被呼叫就丟出中文錯誤）；網頁版本來就不會載入它們。
- 第三方授權：背景執行緒是另外打包的，Vite 內建的授權清單會漏掉 transformers.js、ONNX Runtime，
  以及 transformers.js 內嵌的 tokenizers、jinja；由 `tools/build/workerLicenses.ts` 補進同一個檔（E2E 有檢查）。
  ONNX Runtime 的 npm 套件沒附 LICENSE：用上游 repo 的 MIT 條文補，並附它 wasm 內其他元件的授權清單網址。

### 驗證

- 【已驗證，本機 Chromium／Linux】假辨識器的 E2E 6 項：簡轉繁、斷句、略過幻覺句、加入／取代／復原、取消、中斷提示、
  錯誤訊息、連不到 Hugging Face 時的說明。
- 【已驗證，本機】真的 whisper-tiny（q8，CPU）辨識 ffmpeg flite 合成的英文：整個測試（含開網頁、建專案）8 秒跑完，文字正確。
  這個開發環境連不到 Hugging Face，模型檔取自 npm 上的另一個套件，只在本機測試用（沒進 repo）。
- 【已驗證，CI，2026-12-05】`Auto captions smoke test` 工作流：Hugging Face 上 28 個模型檔都在；
  真的下載 whisper-tiny 辨識英文，5.9 秒跑完、文字正確。之後每週一自動重跑，壞了就紅燈。實際下載量（MB）：

  | 模型 | 顯示晶片 | 顯示晶片（支援 fp16） | 只用 CPU |
  |---|---|---|---|
  | tiny | 117 | 同左 | 42 |
  | base | 199 | 同左 | 76 |
  | small | 561 | 393 | 240 |

  - 用顯示晶片的組合比較大，主要是編碼器照官方範例用沒壓縮的 fp32（CPU 版全部壓成 q8）。
- 【尚待真機驗證】iPhone 上背景執行緒能不能用 WebGPU、記憶體夠不夠（base、small）、速度、中文與台灣口音、中英夾雜的準確度。

### 測完要決定的事

1. 準確度夠不夠：不夠就考慮雲端備選（聲音要上傳，要你同意並設預算上限）。
2. 預設模型：base 還是 small（看速度，以及會不會被系統砍掉重新載入）。
3. 要不要正式做：超過 10 分鐘分段辨識、逐句修改辨識結果、辨識前先切掉沒講話的段落。

## 自動字幕「下載到一半就跳掉」：原因與修法（0.4.0，2026-12-05）

你回報：下載字幕（模型）到一半，網頁就跳掉（重新載入）。

### 重現與量測【已驗證，本機 Chromium／Linux；iPhone 沒測】

用 Playwright 開真的網頁、真的 whisper-tiny（CPU，q8），每 50 毫秒量一次瀏覽器各程序的記憶體：

| 階段（畫面上顯示的） | 0.3.1 | 0.4.0 |
|---|---|---|
| 下載模型 | 720 MB（其實已經在載入，見下面） | 348 MB |
| 載入模型到記憶體 | （0.3.1 沒有這個階段，算在上一列） | 625 MB |
| 辨識 | 1,053 MB | 998 MB |
| 瀏覽器全部程序合計增加 | +998 MB | +950 MB |
| 對 Hugging Face 的連線 | 13 次（6 次只問檔案大小） | 7 次 |

表中是網頁程序（裝網頁的那個程序）的最高記憶體，開始前約 160 MB。

### 原因（推論，iPhone 上沒量到）

- 0.3.1 的進度條把「載入模型到記憶體」也顯示成「下載模型 X／X MB」，停在 50% 左右：
  你看到「下載到一半」，實際上多半已經下載完、正在把模型載入記憶體。
- 這一步是記憶體最高的時候之一。transformers.js 4.3.2 的做法讓它更高（看過它的原始碼）：
  - 編碼器、解碼器同時下載，先下載完的那個馬上開始載入，另一個還在下載；
  - 有進度回報時，先配好整個檔案大小的陣列，存進快取時又多複製一份。
- iPhone 的網頁用太多記憶體時，系統會直接把網頁關掉、Safari 重新載入，網頁自己來不及說什麼。
  確切的上限 Apple 沒公布，各機型不同。

### 修法

1. 先下載、再載入，分開做：
   - 一個檔接一個檔，邊收邊存進手機（一次只拿一小塊），不同時載入；
   - 斷線、伺服器忙（429、5xx）依序等 1、2、4、8 秒重試（有 Retry-After 照它）；收到的比宣告的少，刪掉重下；
   - 已經下載完的檔留在手機上，重試或下次都不用重下；
   - 載入時從手機的快取讀，不再走「先配整個陣列再複製」那條路。
2. 畫面上分成「下載模型 → 載入模型到記憶體 → 準備顯示晶片 → 辨識」，下載顯示第幾個檔。
3. 聲音等模型準備好才交給背景執行緒，記憶體最高的時候不必同時抱著聲音。
4. 顯示晶片那條路失敗，整個背景執行緒關掉、開新的改用 CPU（舊的記憶體還不回來）。
5. 顯示晶片支援 fp16 時，三個模型的編碼器都用 fp16：下載量與記憶體都比 fp32 小
   （【已驗證，CI 2026-12-05】`asr:check` 實測 tiny 101 MB、base 160 MB，和程式裡寫的差不到 2%）。
6. 被系統關掉後重新打開：
   - 說明停在哪一步、當時的模型與運算方式；
   - 自動換省記憶體的設定：base、small 改 tiny；tiny 用顯示晶片改成只用 CPU；都試過就直說這支手機跑不動；
   - 「複製中斷資訊」可以貼給我；
   - 切到別的 App 被關掉的不改設定（那不是記憶體的問題）；
   - 記住上次的模型、語言、運算方式。

### 還是做不到的

- 用 CPU 辨識時，連 tiny 都要約 1 GB（Whisper 一次看 30 秒的聲音，這是模型本身的計算量）。
  省不下來，除非換辨識引擎。所以 iPhone 預設用顯示晶片（iOS 26 起有 WebGPU）。
- 顯示晶片那條路：CI 用 Chromium 內建、以 CPU 模擬的 SwiftShader 跑真模型（`autocaptions-webgpu.spec.ts`）。
  - 【已驗證，CI 2026-12-05】真的走顯示晶片辨識完成、英文文字正確（模擬很慢：整個測試 2.3 分鐘，CPU 那條 8 秒）。
  - 這只能證明程式路徑通，不代表 iPhone 的記憶體夠用。
- 【尚待真機驗證】iPhone 上每一步的實際記憶體、會不會被關掉、速度。

## 影片副本：選過的影片存在手機的網站空間，重新整理不用重選（0.4.0，2026-12-05）

你回報：每次打開網頁，都要重新選一次影片。

### 為什麼以前要重選

iPhone 的網頁拿不到相簿檔案的長期存取權。選檔得到的檔案只在網頁這次開著時有效，重新整理就沒了。
電腦版 Chrome 可以記住檔案（showOpenFilePicker），iOS Safari 沒有這個功能。

### 做法

- 選好影片後，在背景存一份到網站自己的檔案空間（OPFS）。
  - 一次只抄一小塊，幾 GB 的影片也不會整支讀進記憶體；
  - 在背景執行緒寫：Safari 26 以前，網頁只能在背景執行緒寫 OPFS（createSyncAccessHandle）。
- 打開專案時，自動把副本連結回素材；畫面上看得到「正在存／已存（多大）／沒存成（為什麼）」。
- 同一支影片（檔名＋大小相同）用在好幾個專案只存一份。
- 移除專案時副本一起刪；也可以只刪副本、專案留著。專案清單會寫每個專案的副本多大。
- 存不了時照舊要重選，並說明原因：
  - 私密瀏覽：沒有網站檔案空間；
  - 空間不夠：先估算，存完至少要留 256 MB 給輸出影片用（輸出也先寫在網站空間）。
- 不會留下壞掉的副本：
  - 寫之前先記「寫入中」，寫的時候每 5 秒更新一次；寫完、大小對過才標成完成；
  - 只用標成完成的副本；
  - 打開 App 時收掉：寫到一半被關掉的（30 秒沒更新）、沒有專案在用的、資料庫沒記到的檔。

### 被否決的做法

- 照舊每次重選：就是你回報的問題。
- 把影片存進 IndexedDB：
  - 程式比較簡單，存一半被關掉也不會留下半個檔；
  - 但看不到進度；也查不到 Safari 存大檔時，會不會整支讀進記憶體。
  - OPFS 一塊一塊寫，可以確定記憶體只用一小塊。

### 代價

- 影片佔兩份空間：相簿一份、網站一份。畫面上寫出多大，也可以刪。
- 網站資料可能被系統清掉：手機空間很緊時 Safari 會清網站資料。
  - 已經請瀏覽器把資料標成「保留」（persist）；加到主畫面的 App 比較不會被清；
  - 被清掉時就回到要重選，不會出錯。

### 驗證

- 【已驗證，本機 Chromium】單元測試 20 項（副本規則 18 項、檔案大小的顯示 2 項）：
  - 同一支只存一份、一次只寫一支；
  - 失敗與空間不夠的說明（寫出要留多少給輸出影片）、寫一半的收拾、刪除時剛好在寫、改選別支影片；
  - 讀回時檔案不見；
  - 開 App 時收拾。
  - 另外故意拿掉兩個保護措施，確認測試會失敗。
- 【已驗證，本機 Chromium】E2E 5 項：
  - 重新整理後不用重選、直接從副本輸出 MP4，逐秒檢查畫面顏色；移除專案時副本一起刪；
  - 兩個專案共用一份、只刪其中一個的副本；
  - 空間不夠；
  - 上次寫一半的殘檔自動清掉；
  - 私密瀏覽照舊重選。
- 【尚待真機驗證】iPhone Safari 上存大影片的速度、空間估算準不準、系統會不會清掉網站資料。

## 自動剪掉沒講話的空白（0.5.0，2026-12-05）

你問「有沒有自動剪輯功能」，你也說「可以補的功能都加進來」。這次先做這個：「時間軸」→「自動剪掉沒講話的空白」。

### 做法

- 判斷規則照 auto-editor（Unlicense）的做法，程式自己寫（`apps/web/src/media/silence.ts`）：
  - 每一格（1/30 秒）取聲音的最大振幅，低於門檻算安靜。門檻預設 0.04（auto-editor 的預設），選單另有 0.02、0.08；
  - 不到 0.1 秒的聲音（碰到手機、咔嗒聲）不算講話；
  - 講話前後各留 0.2 秒（選單另有 0.1、0.4），字的開頭和尾音才不會被吃掉；
  - 扣掉保留的部分後，不到 0.3 秒的停頓不剪：剪太碎畫面會一直跳，片段也會多到很難再改。
- 量聲音（`silenceLevels.ts`）：和輸出影片同一套解碼＋混音，只開聲音解碼器，1 秒一段。
  - 只量主畫面軌，音量一律當 100%：門檻是對原始錄音說的；
  - 記憶體只多「每格一個數字」（1 小時約 430 KB）。
- 先在時間軸上用紅色斜線標出會剪掉的地方（不只靠顏色，色弱也看得出來），寫出共幾段、幾秒、剪完多長。
  - 改設定時不用重新量，畫面立刻重算；
  - 量完之後專案又改過，就要重新量（位置對不上了）。
- 剪的動作用 Editkin 0.15 的 `smart_cut_clip`（自己實作，和真程式對照過）：一個片段一個指令，包成一筆可以復原的批次。
  - 存出的專案檔沒有新欄位，Editkin 打得開；
  - 剪掉的長度讓「所有軌道」上後面的片段往前補，字幕照保留的部分重新對應：落在剪掉範圍的縮短，短於一格的刪掉。

### 哪些片段不剪（都會列出幾個、為什麼，不默默略過）

- 整段都很安靜：多半是沒講話的風景畫面。auto-editor 會整段刪掉，這裡交給你自己決定。
- 同一段時間有背景音樂或其他片段：Editkin 的 `smart_cut_clip` 本身就拒絕（剪了音樂會對不上畫面）。
- 有轉場：Editkin 會把原片段的轉場複製到每一小段（共用同一個物件），結果每一刀都有轉場，所以先擋下（對照測試裡歸在「手機刻意更保守」）。
  等轉場功能做好，改成「先拿掉轉場、剪完再加回頭尾」。
- 靜音或音量 0、在電腦上加了動畫或軌道鎖定、影片還沒連結、影片沒有聲音、瀏覽器解不開聲音（iOS 26 以前的 Safari）。
- 動態圖卡、導演台註記不會跟著往前移：Editkin 0.15 的自動剪也是這樣（讀過 `smartCut.ts`，只動片段和字幕）。
  手機專案沒有這兩種東西；電腦專案有的話，剪之前會先提醒你剪完到電腦上檢查。

### 驗證

- 【已驗證，本機】和 Editkin 0.15 真程式對照：固定情境 30 個（自動剪 6 個：字幕重新對應、單一範圍、背景音樂衝突、範圍超出、第一個 id 不對、範圍重疊）全部符合預期；隨機 2,250 步（含自動剪），不一致 0。
- 【已驗證，本機】單元測試：剪輯核心 3 項（剪的位置與字幕、各種拒絕、看不懂的時間元素）；靜音判斷 13 項（含 29.97 fps 的每格邊界、保留範圍、整條主畫面軌、套用後的片段位置、設定存讀）。
- 【已驗證，本機 Chromium】E2E 3 項：
  - 用 ffmpeg 做「講一句、停一下、再講一句」的影片：紅色標記 2 段、改設定立刻重算、剪完 6.0 秒 → 4.1 秒、復原／重做；
    輸出 MP4 後逐段檢查聲音（兩句都在、中間只剩前後各 0.2 秒的停頓）；
  - 影片沒有聲音軌時說明原因；
  - 整段都很安靜的片段不剪，並說明原因。
- 【尚待真機驗證】iPhone 上真實錄音（環境音、風聲、背景音樂）預設門檻準不準；長影片量聲音要多久。


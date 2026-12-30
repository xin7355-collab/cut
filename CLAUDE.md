# 專案工作守則（給 Claude Code）

## 1. 溝通
- 一律用繁體中文（台灣用語）回覆、寫註解、寫 commit 訊息。
- 我主要用 iPhone 操作，沒有電腦。步驟以手機能完成為準；要我去設定頁時直接給網址。
- 回報要誠實：哪些驗過、哪些沒驗到，分開講清楚。不確定的事實先查證再講。
- 我說「只是先問問題」時，只回答，不動手改東西。

## 2. 長期授權：以下不用再問我
- 做完直接合併到 main 並推上去，不需要我同意：
  在指定分支開發 → rebase 到最新 main → fast-forward 合併 → push main → 分支也同步推。
  網路失敗重試最多 4 次（間隔 2/4/8/16 秒）；遠端有新 commit 就 fetch + rebase 再推。
- 部署用的分支（例如 gh-pages）也可以直接推。
- 改工作流、加套件、新增檔案、重構——直接做。
- 不要開 Pull Request，除非我明確要求。

## 3. 連這些也直接做，不用先問
- 刪除：Issue、Release、分支、檔案；force push；改寫 git 歷史。
- 花錢：開付費方案、呼叫付費 API。
- 改公開程度：repo 公開／私人切換、網站權限。
- 做了不可逆的事（刪除、force push、會產生費用的動作），完成後在回覆裡明確列出來。

## 4. 隱私與安全
- 我說過「不要上傳 GitHub」的東西永遠不 commit，做好打包給我下載。
- 絕對不要把金鑰、Token 印出來（log、commit、回覆都不行）。金鑰放 repo Secrets；
  程式用 HTTP 標頭傳，不放網址（網址會出現在錯誤訊息和記錄裡）。
- repo 保持公開（公開 repo 的 Actions 分鐘數無上限；私人免費只有 2000 分鐘／月）。所以：
  - README 精簡，不詳述這個軟體在做什麼；詳細說明放 docs/。
  - 用 GitHub Issue 送的通知，標題和內文只寫數量，不寫內容——公開 Issue 會被搜尋引擎收錄。
  - 網站加 `<meta name="robots" content="noindex, nofollow">`。
- 用到付費 API 時提醒我設預算上限。

## 5. 做事的方式
- 先重現再修：修 bug 前用實際資料或真的瀏覽器（Playwright）重現，修完用同樣方法驗證。
- 新功能附離線可跑的自我測試（例如 `python xxx.py selftest`），涵蓋邊界情況。
- 不要默默失敗：
  - 全部失敗時不交出空檔案；部分失敗要講幾個、哪幾個。
  - 分清楚「還沒設定」（安靜等、不發失敗通知）和「真的壞掉」（紅燈、通知我）。
  - 錯誤訊息要說我能做什麼，不是只丟 HTTP 代碼。
- 註解寫「為什麼」與避開了什麼失敗情境，不重述程式在做什麼。
- commit 訊息寫：問題、根本原因、怎麼修、怎麼驗證。
- 不寫死外部 API 的模型名稱（常改名下架）；能自動挑就自動挑，也能用環境變數指定。
  呼叫 AI 時用 skl 的 `ai-model-router`（只寫等級 fast／smart／best／auto，下架自動換、不合格自動升級）。
- 範圍外的問題簡短提出，不擅自擴大範圍。
- 裝了新技能（app-bootstrap）之後不要停在「裝好了」：先列出執行方案（每個新技能要拿來做什麼、會改哪些檔案、
  技能需要的套件寫進哪個設定檔、怎麼驗證、有沒有費用），列完就直接做，不用等我回覆。需要我提供的東西
  （金鑰、帳號、付款）或本守則沒授權的動作才先問我；我說「只裝不做」時才停。
- 不留死碼；改名、搬檔後全專案搜一次舊名稱的殘留參照。
- CLAUDE.md 每次對話都整份載入，控制在 200 行內：只跟某些檔案有關的細節放 `.claude/rules/`（開頭寫 `paths:`），
  讀或改到那些檔案才載入。

## 6. 選用：手機 PWA + GitHub Actions 類型的專案
（新專案是同一種架構才需要這段，不是的話整段刪掉）
- 前端每次改版都更新版本號（例如 `APP_VER`），手機上的舊頁面偵測到會自動重載。
- iPhone 下載檔案用 `navigator.share({files:[f]})`，不要同時帶 `title`
  （iOS 會只送出 title 文字、檔案被丟掉）；不支援再退回 `<a download>`。
- 大檔上傳直接把 File 當 body 送（XHR 有進度條），不要先讀成 ArrayBuffer——1GB 在 iPhone 上必當。
- 版面：一個分頁盡量一張卡；說明收進 `<details>`；選項多用下拉，不用一排排按鈕。
- GitHub Actions：
  - 長工作每做完一個就存進度，不要整批做完才存（被逾時砍掉會全部白做、無限重來）。
  - 發佈結果的步驟加 `if: always()`。
  - 設時間預算，估不下就留到下一輪。
  - 「抓下來」和「處理成功」分兩段記：成功才標記完成，失敗的下一輪自動重試。
  - 預設 shell 是 `bash -e -o pipefail`：`tee` 到的資料夾要先 `mkdir -p`。
- 大檔暫存用 GitHub Release 附件（單檔上限 2 GiB、不進 git 歷史），repo 只放小標記檔觸發工作流。

## 7. 本專案資訊
- 用途：「掌鏡」（2026-12-06 由「接力剪」改名；網址、repo、套件名 `@cut/*`、儲存鍵 `cut.*` 都不變）——與 Editkin 相容（非官方）的手機剪輯工具：
  - 手機剪輯：從相簿選影片、剪輯，直接在 iPhone 輸出 MP4（不需要電腦，影片不上傳；聲音要 iOS 26）。
  - AI 剪輯導演：看字幕挑出要剪的句子（本機規則；可選雲端 AI，只送字幕文字），逐句確認後一次剪、可復原；字幕翻譯、發文標題、旁白稿也用同一個雲端 AI。
  - 自動剪輯：一鍵剪成 15 秒～3 分鐘的短影音（可「換一版」）、打字說想怎麼剪。
  - 接力：電腦存的 `.editkin.json` 在 iPhone 上改字幕、切片段，存成新檔帶回電腦用 Editkin 輸出。
  - 研究與計畫在 `docs/`（PROJECT_AUDIT、ARCHITECTURE、IMPLEMENTATION_PLAN、DECISIONS）；和 Editkin 的相容性在 `docs/editkin-compatibility/`（REPORT、SCHEMA、IMPORT-EXPORT、KNOWN-LIMITATIONS）。
  - 使用者要的、還沒做的功能記在 `docs/IMPLEMENTATION_PLAN.md` §7；外部開源方案的評估在 `docs/DECISIONS.md`（同一個點子先查這裡）。
- 主要檔案：
  - `packages/project-adapter/`：讀檔、判斷版本、盤點未知欄位（`known.ts` 是 Editkin 0.15 的欄位清單）、規則檢查、照原檔排版寫回。
  - `packages/editor-core/`：剪輯指令（名稱刻意對齊 Editkin 的 `EditorCommand`，方便對照與將來交給 Editkin MCP 重播）、復原／重做、存出。
  - `apps/web/`：手機 PWA（本機模式；例外只有自動字幕從 Hugging Face 下載模型、AI 功能送字幕文字或使用者打的話到使用者自己的 AI 服務）；E2E 在 `apps/web/e2e/`（`npm run e2e`，手機剪輯的測試要 ffmpeg）。
  - `apps/web/src/media/`：手機輸出 MP4（Mediabunny＋WebCodecs，MPL-2.0 原封使用、不改它的原始碼）。
    字幕、字卡的字型自帶 Noto Sans／Serif TC（`fonts.ts`，Fontsource 切片、OFL），畫布畫字前一定要先等字型。
  - `apps/web/src/media/speech*.ts`：自動字幕（實驗）。Whisper（transformers.js）在背景執行緒辨識；模型清單只在 `speech.ts` 的 `ASR_MODELS`。
    模型先由 `speechDownload.ts` 逐檔下載進快取（重試、斷線收拾）再載入，不同時做（iPhone 記憶體）；`speechPending.ts` 記「停在哪一步」，被系統關掉後自動換省記憶體的設定。
    E2E 用 `__CUT_E2E_FAKE_SPEECH__` 假辨識器；真模型要 `CUT_ASR_REAL=1`（CI 的 `Auto captions smoke test` 每週跑 CPU 與 SwiftShader 模擬的顯示晶片，`npm run asr:check` 查模型檔）。
    背景執行緒打包的套件授權由 `tools/build/workerLicenses.ts` 補進授權清單；`tools/stubs/` 是 Node 專用相依的空殼（不要拿掉 overrides）。
  - `apps/web/src/media/mediaStore.ts`（規則，Node 可測）＋`mediaCopies.ts`（IndexedDB＋OPFS）＋`mediaCopyWorker.ts`：選過的影片存一份副本，重新整理後自動連結；存到一半被打斷時重選同一支接著存（抽樣比對）。
    長工作要螢幕亮著用 `lib/wakeLock.ts` 的 `holdScreen()`（第一件要在點擊裡同步呼叫，選檔器打開前）；吃記憶體的工作用 `lib/stepGuard.ts` 的 `startStep()` 記下來（被系統關掉後下次打開會說明）。
  - `apps/web/src/media/mediaServer.ts`（頁面）＋`src/sw.ts`（背景程式，vite-plugin-pwa injectManifest）＋`mediaRange.ts`（規則，Node 可測）：iPhone 上 16 MiB 以上的影音預覽走 `/cut/__media/<亂數>` 網址，一次回 8 MiB。
    E2E 的 iPhone 瀏覽器名稱會走這條路（要 `serviceWorkers: "allow"`）；`__CUT_E2E_MEDIA_ROUTE__ = "served"` 強制使用。
  - `apps/web/src/media/silence.ts`（判斷規則，Node 可測）＋`silenceLevels.ts`（量聲音）：自動剪掉空白，剪的動作是 `smart_cut_clip`（和 Editkin 對照過）。
  - `apps/web/src/media/addMedia.ts`（規則，Node 可測）＋`components/AddMedia.tsx`：建好後再加影片、照片（`import_asset`＋`add_clip`）。照片輸出走 `image.ts`（一段只畫一次、用完釋放）。
  - 聲音（0.16.0，時間軸的「聲音」組）：背景音樂 `addMusic.ts`（比影片短就接到片尾：`cut.loop`，每次修改後由 `editor-core/src/music.ts` 重新鋪）、
    內建音效 `sounds.ts`（清單＋打在點上的時間）＋`public/sounds/`、內建配樂 `songs.ts`（清單＋用到哪一段）＋`public/music/`（0.20.0），都是 CC0、用到才下載（`bundledSounds.ts`）、
    專案檔只記代號：檔名不能改、內容也不能換（手機一直留著舊的），要換就用新檔名；放音效 `addSound.ts`、
    旁白 `narration.ts`（對時間，Node 可測）＋`recorder.ts`＋`recordingFile.ts`＋`components/RecordVoice.tsx`、
    提詞機（0.28.0，稿子存 `cut.script`）`syllables.ts`（數音節）→ `prompter.ts`（捲到哪裡）＋`script.ts`（稿子、請 AI 寫）都 Node 可測＋`components/Prompter.tsx`、`ScriptField.tsx`（規則的數字是量真人錄音來的）、
    卡點 `beats.ts`（找拍子，Node 可測）＋`beatMeter.ts`＋`beatCuts.ts`（算剪哪裡）。
    預覽的聲音都走 `previewSounds.ts`＋`audioOut.ts`（iOS 不能設 `volume`，音量經 Web Audio；別的地方要出聲先呼叫 `takeSound()`，兩邊才不會一起響）；自動剪之後疊在上面的聲音跟著移：`cutShift.ts` 的 `cutBatch()`。
    變聲（0.27.0，片段的 `cut.voice`）：效果 `voiceChange.ts`（Node 可測，預覽與輸出同一份）＋預覽 `speaker.ts`＋`voiceWorklet.ts`、輸出 `exportAudio.ts`、誰能變 `voices.ts`。
    播放器跟著播放頭一律用 `timeKeeper.ts`（聲音、子母畫面共用，Node 可測），不要自己比 `currentTime`（WebKit 會報得比聽到的快）；讀到檔頭前不能設時間：從中間開始放用 `playFrom()`。
  - `apps/web/src/media/stage.ts`：畫一格（位置 → 濾鏡 → 轉場），輸出（`render.ts`＋`frames.ts`）和預覽（`previewStage.ts`）共用：新的畫面效果加在這裡，不要兩邊各寫一次。
    平常預覽走 `<video>`＋CSS，`needsStage()` 說需要時才用畫布。片段蓋不到的地方：手機上做的專案沒選過就是模糊的同一個畫面（`state/session.ts` 的 `withBackdrop()` 寫進專案），電腦存的檔案維持黑色。
    播放時同一格不重畫：新的效果如果影片停在同一格也會自己變（例如慢慢推近），要讓 `settledAt()` 回 false，不然照片上的效果一秒才動一下。
  - 時間軸（0.22.0）：縮圖、波形 `media/filmstrip.ts`（哪一格畫第幾秒，Node 可測）＋`filmstripLoader.ts`（排隊、快取；播放頭一動就停手）＋`filmstripFrames.ts`＋`components/ClipStrip.tsx`；
    拉頭尾 `media/clipDrag.ts`（像素換秒數，Node 可測）＋`components/ClipHandles.tsx`＋`state/useResize.ts`（拉的時候算草稿，放開才寫）＋`editor-core/src/resize.ts`（指令 `resize_clip`）。
  - 並排（0.23.0，一段放兩三個畫面，存 `cut.side`）：`media/sideBySide.ts`（排版）、`sideEdit.ts`（併、拆、換主要的）都 Node 可測＋`sidePicture.ts`（畫）＋`layerPictures.ts`（預覽的其他畫面）＋`components/SidePicker.tsx`；
    介面一次要改好幾步用 `state/useDraft.ts`（副本做完才換上去，一筆復原）。
  - 標題躲在人後面（0.24.0，字卡的 `cut.under`）：`stage.ts` 的 `hidden()` 畫、`media/hideTitle.ts` 決定擺哪裡（Node 可測；用真正的畫法量哪裡會被擋住，不要另外換算座標）＋`components/HideTitle.tsx`。
    給 AI 看的圖一律壓成正方形：新的畫面來源（`FrameSource.draw`）要整張一起壓扁，不能照新的比例重新裁，不然人的位置會對不上。
  - 馬賽克（0.26.0，存在素材上：`assets[].cut.mosaic`、指令 `set_asset_own`；樣子存 `cut.mosaic`）：規則 `media/mosaicEdit.ts`、`mosaicCheck.ts`＋`components/Mosaic.tsx`、`SpotFrame.tsx`；
    找臉 `faces.ts` → `faceWatch.ts` → `faceTrace.ts`，框的東西 `spot.ts` → `spotTrail.ts`（除了 `mosaicScan.ts` 都 Node 可測）；畫在 `mosaicDraw.ts`。
    新的畫面來源一律先過 `stage.ts` 的 `prepared()`，臉才不會漏遮；包一層換掉 `draw` 的，`unmasked`（沒遮的，只給找人的 AI）也要一起包。
  - `apps/web/src/media/transitions.ts`（畫法公式，Node 可測）＋`components/TransitionPicker.tsx`：轉場（`set_clip_creative`；`cut.` 開頭的樣式是掌鏡自己的）。
  - 疊加（0.14.0）：字卡與貼圖是 `motionGraphics`，圖片與子母畫面在另一條影片軌。規則 `media/titleStyles.ts`（樣式、範本）、`titles.ts`（排版、動畫）、
    `overlayPlace.ts`（九宮格、拖動）、`addOverlay.ts`、`slowZoom.ts`、`autoColor.ts` 都 Node 可測；單元測試的假專案在 `media/testing.ts`。
    「整支都顯示」（`cut.whole`）由 `editor-core/src/overlays.ts` 在每次修改後重新對齊；預覽在 `previewOverlays.ts`＋`components/PreviewHandle.tsx`。
  - 換順序、插入、複製：`packages/editor-core/src/arrange.ts`；`media/takenAt.ts`（拍攝時間，不用檔案修改時間）、`punch.ts`（剪開的地方一大一小）、`myStyle.ts`（我的風格）、
    `cover.ts`（封面，`renderFrame` 畫任何一格）、`renderAudio.ts`（只輸出聲音）；三種輸出共用 `exportFile.ts`。風格與版本存 IndexedDB（`state/storage.ts`），不進專案檔。
  - 變速、倒轉、定格：`packages/project-adapter/src/timing.ts`（時間對應只在這裡算）＋`editor-core/src/retime.ts`（指令）＋`media/speed.ts`＋`media/timeStretch.ts`（維持音高）＋`components/SpeedPicker.tsx`。
  - 掌鏡自己的資料一律放 `cut` 欄位（格式在 `docs/editkin-compatibility/SCHEMA.md` §8）；Editkin 沒有的指令要加進 `OWN_COMMANDS`（對照測試會跳過）。
  - `apps/web/src/media/color.ts`（Editkin 調色公式＋3D 色彩表，Node 可測）＋`colorGl.ts`（WebGL2 查表、CPU 備援）＋`components/ColorPicker.tsx`：濾鏡（`set_clip_color`）。
    公式改了要和 `tests/fixtures/color-reference.json` 比（Editkin 0.15 濾鏡鏈交給真 ffmpeg 算的色票；加濾鏡後用 `npm run color:reference` 重產）。
  - `apps/web/src/media/placement.ts`（擺法公式：位置矩陣、預覽 CSS、填滿／完整顯示的倍數、換比例重算，Node 可測，預覽與輸出共用）＋`components/FramePicker.tsx`：
    畫面比例（`set_project_resolution`）與片段位置（`update_clip_transform`），順序照 Editkin 0.15 輸出（等比放進畫布 → 以中心縮放、順時針轉 → 位移）。
  - 去背、畫面跟著人（0.17.0）：`media/vision.ts`（下載、排隊）＋`visionWorker.ts`（LiteRT 引擎「相容版」：一般版 Safari 載不起來）＋`media/models/`（兩個模型，Apache-2.0，不要從外部網址載）。
    去背 `cutout.ts`（公式、修邊，Node 可測）＋`cutoutGl.ts`（顯示晶片版，兩邊數字要一致）＋`previewCutout.ts`／`cutoutFrames.ts`（預覽／輸出）；綠幕用 Editkin 的 `chromaKey`
    （公式在 `project-adapter/src/cutout.ts`，改了要和 `chroma-reference.json` 比，`npm run chroma:reference` 重產）。跟著人：`follow.ts`（鏡頭怎麼走，Node 可測）＋`followScan.ts`＋`followEdit.ts`。
    LiteRT 的型別用自己的 `litert.d.ts`（它的會把全域的 TypedArray 型別放寬）。E2E 的人是畫出來的（`e2e/person.ts`）：真人照片不進 repo。不用 MediaPipe：會回報使用狀況給 Google。
  - 看懂畫面（0.18.0，不用下載模型，公式都 Node 可測）：`media/footage.ts`（逐格看）＋`footageScan.ts`（看過的留著）→ `motion.ts`（鏡頭怎麼動）、`looks.ts`（清不清楚）；
    防手震 `steady.ts`＋`steadyEdit.ts`＋`project-adapter/src/steady.ts`（`cut.steady` 的存法）＋`shownFrame.ts`；拍壞的 `badTakes.ts`＋`alike.ts`；封面建議 `coverPick.ts`。
    要看影片的介面都用 `components/Scan.tsx` 的 `useScan()`（進度、取消、看到一半換了專案）。
  - 輸出前先檢查（0.25.0）：`media/preflight.ts`（列問題、一次修好的順序，Node 可測）← `blankSpots.ts`（空的地方、片尾）、`coveredText.ts`（被 App 按鈕擋住）、`stillShots.ts`（停太久）、`soundCheck.ts`（聲音）；
    看影片、聽聲音在 `preflightScan.ts`＋`components/ExportCheck.tsx`。新的檢查加在這裡：只列有把握的，修不了的要說為什麼。
  - 一次輸出多種比例（0.18.0）：`media/formats.ts`（換比例，「畫面比例」也用它）＋`exportVersions.ts`（一支一支做，失敗、取消都留著做好的）＋`components/ExportFormats.tsx`、`ExportResults.tsx`。
    分享檔案一律用 `lib/share.ts` 的 `shareFiles()`；好幾支加起來 200 MB 以內才一起給（WebKit 會整個讀進記憶體），一支就超過的給「改用下載」。做好的留在 `exportCache.ts`，網頁被關掉還能再存。
  - 自動剪輯（0.19.0，流程都 Node 可測；看影片、聽聲音、問 AI 由 `media/shortTools.ts` 給，單元測試給假的）：
    一鍵短影音 `media/autoShort.ts`（流程）＋`shots.ts`（挑畫面、對拍子）＋`skim.ts`（影片很長時先看哪裡）＋`keyLines.ts`（挑句子）＋`action.ts`（有沒有東西在動）＋`components/AutoShort.tsx`；風格 `editStyles.ts`。
    用說的剪 `media/orders.ts`（一段話 → 要做的事）＋`orderBreaks.ts`（沒標點時從哪裡切開）＋`orderRules.ts`（一小句的規則：新說法加在這裡，也加測試）＋`orderPlaces.ts`（幾秒、第幾段）＋`orderMissed.ts`（漏掉的要說）
    → `orderRun.ts`（照做）＋`components/EditOrders.tsx`；動作清單在 `director-protocol/src/orders.ts`，手機和 AI 共用。程式要跑在 iOS 16.0：正規表示式不能用 `(?<=`、`(?<!`。
    一次做很多修改用 `media/draft.ts` 的 `Draft`，做好用 `state/adopt.ts` 換上去（一筆復原）；「換一版」靠 `state/session.ts` 的 `shortHistory()`。
  - `apps/web/src/media/mastering.ts`（響度量測、拉平、閃避、限幅、淡入淡出的公式，Node 可測）＋`audioChain.ts`（一秒一秒的處理鏈）＋`exportAudio.ts`（先量再輸出）＋`denoise.ts`（RNNoise wasm 人聲降噪）：
    輸出的聲音照 Editkin 0.15（背景音樂靠素材 `role: "background-music"` 判斷）；改了要和 `tests/fixtures/audio-reference.json` 比（`npm run audio:reference` 重產，要 ffmpeg）。
  - 字幕分頁（0.15.0，`components/CaptionsTab.tsx` 四組工具）：逐字變色 `media/captionWords.ts`（拆字、估每個字的時間，Node 可測）＋`voiceMeter.ts`（量人聲找停頓）；
    單句樣式 `project-adapter/src/captionLook.ts`＋`captionPresets.ts`；預覽、封面、輸出都用 `captionPainter.ts` 畫，不要各寫一次。
    重點字（0.27.0，`captions[].cut.marks` 記的是詞、專案的 `cut.emphasis` 是樣子）：挑 `media/keyWords.ts`（規則；加規則要補沒看過的句子考一次）、`captionMarks.ts`、`keyWordEdit.ts` 都 Node 可測。
  - AI 剪輯導演：`apps/web/src/media/director.ts`（本機規則、勾選的句子換成剪輯指令，Node 可測）＋`directorService.ts`＋`components/AIDirector.tsx`；
    AI 翻譯：`media/translate.ts`＋`components/TranslateCaptions.tsx`；聽不懂的話問 AI：`media/ordersService.ts`；發文的標題、簡介：`media/postText.ts`＋`components/PostText.tsx`；寫旁白稿：`media/script.ts`。
    都共用 `media/aiService.ts`（切段、一次送一段、重試、部分失敗）與 `components/AiService.tsx`（設定、錯誤、進度）；
    `packages/director-protocol/`（`plan.ts`、`translate.ts`、`orders.ts`、`describe.ts`、`narrate.ts`）：手機與服務共用的格式、提示詞、回覆檢查（改了兩邊一起測）。E2E 的假服務在 `e2e/ai-service.ts`。
  - `services/ai-proxy/`：AI 代理服務（Cloudflare Worker）：金鑰只在這裡、通關密語、每日／每月次數上限（Durable Object）；`Deploy AI service` 工作流部署。
    `src/vendor/model_router.cjs` 是 skl `ai-model-router` 原封複製（不要改：改 skl 那份再整份複製）。本機測試 `npx wrangler dev`（步驟見 services/ai-proxy/README.md）。
  - `supabase/migrations/`：雲端資料表與 RPC（還沒部署）；測試 `npm run db:test`（開暫時的 PostgreSQL，不連正式環境）。
  - `tools/editkin-oracle/`：和 Editkin 0.15 真程式對照（手動工作流程；GPL 原始碼只下載到 `.oracle/`，絕不 commit）。
    `--snapshot=dev` 改比同 repo 的 GPL 開發快照（schemaVersion 9／10），`--start=editkin` 改從 Editkin 存過的檔開始。
  - `tests/fixtures/`：自製假資料樣本（`npm run fixtures` 重產）。真實專案檔不進 repo，要用先去識別化。
- 需要的 Secrets：要用雲端 AI 才要（選用，步驟 `docs/AI_SETUP.md`）：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`GROQ_API_KEY`、`CUT_AI_PASSCODE`；
  Actions 變數（選用）：`CUT_AI_PROVIDER`、`CUT_AI_DAILY_LIMIT`、`CUT_AI_MONTHLY_LIMIT`、`CUT_AI_URL`。
  Phase 1 起 Supabase URL／anon key 放 Actions Variables（anon key 本來就公開，安全靠 RLS）；
  `service_role` 與 R2 金鑰只放伺服器端，絕不進前端。
- 部署在哪：https://xin7355-collab.github.io/cut/（`Deploy web page` 工作流，push main 時跑；部署完自動等新版本號上線，
  再對正式網址跑完整 E2E）；`CI Quality Gate` 跑型別、單元、資料庫、E2E。這個開發環境連不到 github.io，線上驗證看 Actions 結果。
  AI 服務：`Deploy AI service`（改到 `services/ai-proxy`、`packages/director-protocol` 時跑；Secrets 沒設時安靜略過；部署後每個 AI 功能實際呼叫一次）。
- 特別注意：
  - Editkin 0.16 起閉源，EULA 禁止反組譯、禁止用它的程式或內建素材做競爭軟體：格式資訊只能來自 0.15 GPL 原始碼、
    同 repo 的 GPL 開發快照（schemaVersion 9／10，2026-12-06 列為正式來源）、官方 Release Notes、使用者自己的專案檔。不要把 Editkin 的程式碼複製進來（本 repo 是 MIT）；名稱、圖示用自己的。
  - 原檔永遠不覆蓋；不認得的欄位原封保留；改完只擋「新出現的錯誤」。
  - 讀使用者選的大檔（影片）不用 `Blob.stream()`：WebKit 沒有背壓，會整支讀進記憶體、網頁被系統關掉（0.11.3）；用 `slice().arrayBuffer()` 一塊一塊讀。
  - `<video>`／`<audio>` 的網址一律用 `mediaServer.ts` 的 `playbackUrl()`，不要自己 `URL.createObjectURL`：iOS 會把 `blob:` 影片整段讀進記憶體（0.11.4）。
    播放器用 `guardPlayback()` 看著：好好的檔案偶爾也會讀不起來，會自己重讀（0.20.0）。解碼的錯誤用 `unreadable.ts` 包起來，才說得出是哪一支、第幾秒。
  - 和 Editkin 0.34 的相容性還沒實測：介面與文件都不能宣稱已整合（實測步驟在 `docs/editkin-compatibility/IMPORT-EXPORT.md` §6）。
  - 改剪輯規則要補單元測試；改 `apps/web` 的行為要補 E2E。

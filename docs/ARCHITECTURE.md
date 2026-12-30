# 系統架構

標示方式同 [PROJECT_AUDIT.md](PROJECT_AUDIT.md)：【已確認】【尚待驗證】【無法取得】【建議替代方案】。

## 1. 核心原則

- 兩種用法，共用同一套剪輯規則：
  - **手機剪輯**：影片在 iPhone 上，剪完直接在手機輸出 MP4。不需要電腦，影片不上傳。
  - **接力**：電腦 Editkin 的專案檔帶到手機改字幕、剪片段，存成新檔帶回電腦輸出。
- 專案一律是 Editkin 0.15 格式：手機建立的專案，之後有電腦時也能用 Editkin 打開。
- 直接修改 Editkin 原生的專案檔，不轉成另一種格式再轉回來（理由見 §5 的 D2）。
- 原檔永遠不覆蓋。每次交回電腦都是新檔，或雲端的新版本。
- 看不懂就不改。不認得的欄位原封保留；會被它影響的動作直接擋下。
- AI 只給建議、不直接改：AI 剪輯導演只回「剪掉第幾句」，手機換算成剪輯指令，使用者逐句確認才套用，可以復原。
  字幕翻譯只回每一句的文字，時間和位置都不動，整批一筆復原。影片不離開手機，AI 只拿到字幕文字。

## 2. 資料怎麼流動

### 手機剪輯模式（不需要電腦）

1. 「專案」→「選擇手機裡的影片」：從相簿一次選好幾支，照選的順序排。
2. 逐支讀取，只讀檔頭和索引，不把整支影片讀進記憶體。
   - 不能用的影片（壞檔、解不開的格式、長度是 0）要講出是哪一支、為什麼；好的照樣加入。
3. 建立 Editkin 0.15 格式的新專案（`createPhoneProject`），片段對齊整數格（30 fps）。
4. 剪輯：和接力模式同一套動作。
   - 預覽用 `<video>` 播手機上的影片。iPhone 上 16 MiB 以上的影音不用 `blob:` 網址（iOS 的 WebKit 會把 `blob:` 影片整段讀進記憶體），
     改用背景程式的網址 `/cut/__media/<亂數>.<副檔名>`（0.11.4）：
     背景程式（`src/sw.ts`）不記任何東西，把每個 Range 請求轉給頁面；頁面（`media/mediaServer.ts`）用 `slice().arrayBuffer()` 讀那一段，
     一次最多回 8 MiB，播放器自己再要下一段。連檔頭都讀不到，那支就改回 `blob:`；iPhone 上 256 MiB 以上不退，先不預覽並說明，剪輯和輸出照常；
   - 播到一半出錯：自己重讀一次、從同一秒接著播（`guardPlayback()`）；同一個地方又壞掉就停下來說明（0.20.0）；
   - 字幕用和輸出相同的排版程式畫在畫面上。
5. 「匯出」→「開始輸出影片」：
   - 影像：逐格解碼 → 畫到畫布（黑底、等比縮放、字幕）→ H.264 編碼；
   - 聲音：解碼 → 重新取樣成 48 kHz 立體聲 → 混音 → AAC（iPhone）或 Opus 編碼；
   - 兩者封裝成 MP4；
   - 檔案有一段壞掉、解不開：說得出是哪一支、第幾秒（`unreadable.ts`，看影片、聽聲音的工具共用），剪掉那一段就能輸出（0.20.0）。
6. 「存到相簿／分享」：交給 iPhone 分享選單，選「儲存影片」。
7. 剪輯內容存在 IndexedDB；選的影片在網站自己的檔案空間（OPFS）存一份副本（0.4.0）。
   - 背景執行緒一塊一塊抄（一次讀 8 MB、寫完才讀下一塊），不把整支影片讀進記憶體；同一支影片用在好幾個專案只存一份。
     不用 `Blob.stream()`：WebKit 的不等人消化，會一直讀進記憶體（0.11.3，3.2 GB 的影片因此被系統關掉）。
   - 存到一半被打斷（關掉 App、讀不到原檔、空間滿了）時留著確定寫好的部分；重選同一支先抽樣比對，一樣就從中斷的地方接著存（0.11.2）。
   - 打開專案時自動連結回來；移除專案時一起刪，也可以只刪副本。
   - 預覽大影片、存副本、輸出、把影片交給分享選單、分析聲音、看畫面時在 localStorage 記一筆（`lib/stepGuard.ts`），做完、切到背景、離開網頁都拿掉（0.11.4）：
     下次打開還在，就是做這件事時被系統關掉的，說明當時在做什麼、附不含檔名的診斷資訊；
     是預覽時被關掉的，差不多大的影音先不自動預覽（同一版內，按「再試一次預覽」才載入），免得一打開專案又跳掉。
   - 存不了（私密瀏覽、空間不夠）時，重新整理後要重選，照檔名（其次照長度）自動配回。
8. 「字幕」→「自動字幕（實驗）」（0.3.0）：
   - 把主畫面軌會出聲的片段混成 16 kHz 單聲道（和輸出影片同一套混音，1 秒一段）；
     聲音軌（背景音樂、旁白）預設不混：音樂會讓辨識亂掉，放旁白的專案勾選才一起辨識（0.6.0）；
   - 背景執行緒用 Whisper 辨識（模型第一次從 Hugging Face 下載，之後留在手機上）；
     0.4.0 起先一個檔接一個檔下載完，再載入記憶體（兩件事不同時做，記憶體高峰比較低）；
   - 中文轉成台灣繁體、切成一句一句，預覽後整批加進字幕（可復原）。聲音不離開手機。
9. 「時間軸」→「自動剪掉沒講話的空白」（0.5.0）：
   - 用同一套混音量主畫面軌每一格的最大音量（1 秒一段），找出夠長的安靜段落；
   - 先在時間軸上用紅色標出來，改設定立刻重算；確認後用 Editkin 的 `smart_cut_clip` 一次剪（一筆可以復原）。
10. 「時間軸」→「加入」影片、照片（0.6.0；背景音樂 0.16.0 移到「聲音」，見第 20 項）：
   - 影片、照片照選的順序接在主畫面軌最後面，或插在播放頭（0.13.0：切開那一段、`insert_gap` 空出位置、放進去，同一筆復原）；
   - 用 Editkin 的 `import_asset`＋`add_clip`，一次加入算一筆（可以復原）；檔案和建立專案時一樣存一份副本；
   - 照片只讀尺寸；輸出時每段只畫一次到輸出尺寸的畫布（等比），換段馬上釋放；
   - 預覽：照片用 `<img>`。
11. 「時間軸」→ 選一段 →「轉場」（0.7.0，0.12.0 加到 19 種）：
   - 一次改兩邊（這段的 `transitionOut`＋下一段的 `transitionIn`，Editkin 的 `set_clip_creative`），0.2～1 秒；可以一次套到所有接點；
   - 和 Editkin 0.15 一樣，轉場在各自片段的時間裡（不重疊），總長度不變。推、擦除、溶解這類「前後兩段同時出現」的，
     是在下一段開頭那幾格，把前一段停住的最後一格和正在播的下一段合在一起；
   - 預覽和輸出用同一套公式（`transitions.ts`）與同一支畫法（`stage.ts`）；只動自己的簡單轉場，預覽用 CSS 就好（省電）；
   - 電腦版另外裝的轉場樣式手機畫不出來：原封保留，輸出前提醒那裡會直接切換；
   - 自動剪空白遇到有轉場的片段：先拿掉轉場、剪完再放回第一段的開頭與最後一段的結尾（同一筆復原）。
12. 「時間軸」→ 選一段 →「濾鏡」（0.8.0）：
   - 8 個濾鏡＋「微調」8 項（曝光、亮度、對比、飽和度、色溫、色調、陰影、亮部），存成 Editkin 的片段調色值（`set_clip_color`，合併、不整組換）；
   - 顏色照 Editkin 0.15 輸出時的 ffmpeg 濾鏡鏈算成 3D 色彩表（`color.ts`），預覽與輸出共用；
     顯示晶片（WebGL2，`colorGl.ts`）查表，不能用時改用 CPU 查表（顏色一樣、比較慢，輸出完成時說明）；
   - 只套在畫面內容上，旁邊放黑色、白色時不會變色（放模糊的同一個畫面時一起套）；轉場套在調好色的畫面上；有動畫的片段不調色（輸出前提醒）。
13. 「時間軸」→「畫面比例（直式、方形）」與選一段 →「這段的畫面」（0.9.0）：
   - 改專案寬高（`set_project_resolution`，動態圖卡跟著等比例縮放）與片段位置（`update_clip_transform`：位置、縮放、旋轉、不透明度）；
   - 「完整顯示」「填滿畫面」是算出來的縮放倍數（含轉了角度），換比例、轉 90° 時維持同一種擺法（`placement.ts`）；
   - 預覽（CSS `transform`）和輸出（畫布 `setTransform`）用同一套公式，和轉場的縮放、位移合在一起；父子圖層只照自己的位置畫（輸出前提醒）。
14. 「匯出」→「聲音」「開頭與結尾」（0.10.0，只影響輸出的影片，不存進專案）：
   - 聲音照 Editkin 0.15 輸出的做法：背景音樂（素材 `role: "background-music"`）頭尾淡入淡出、有人聲時被壓低（閃避），整支拉平到 −18 LUFS、真實峰值 −3 dBTP；
     也可以選「原音」（只防爆音）或加「人聲降噪」（RNNoise wasm，只處理人聲那一路）；
   - 一秒一秒串流處理（`audioChain.ts`），拉平要先量：先跑一遍只量（「分析音量中」），再開一條一模一樣的新鏈輸出（`exportAudio.ts`）；
   - 開頭結尾淡入淡出：畫面蓋一層黑、聲音乘同一條直線（`mastering.ts` 的公式，畫面和聲音共用）。
15. 「時間軸」→「AI 剪輯導演」（0.11.0）：
   - 字幕當逐字稿，本機規則挑只有語助詞、重講的句子（`director.ts`，不上網）；
   - 選了 AI 時：切段（一段最多 160 句、2,400 字），一段一段送到使用者自己的 AI 服務（`services/ai-proxy`，Cloudflare Worker）。
     服務檢查通關密語、格式、次數後交給 AI（skl 的 `ai-model-router`），AI 只回句子編號，服務與手機各檢查一次（`packages/director-protocol`）；
   - 列出建議（時間軸標紅）、逐句確認，換成 `smart_cut_clip`（整個片段剪掉時 `delete_caption`＋`ripple_delete_clip`），整批一筆復原。

16. 「時間軸」→ 選一段 →「速度」（0.12.0）：
   - 固定 0.25～4 倍、曲線（五個位置各設一個速度）、倒轉、定格、照片停留幾秒；後面的片段、字幕跟著移；
   - 速度存在片段的 `cut.time`（掌鏡自己的欄位，Editkin 沒有這個功能，格式見 [SCHEMA.md](editkin-compatibility/SCHEMA.md) §8）；
     `timelineStart`、`duration` 照 Editkin 的意思存（時間軸上的位置與長度），所以原本的剪輯規則都不用改；
   - 「輸出的第幾秒 → 素材的第幾秒」只在 `project-adapter/timing.ts` 算一次，畫面、聲音、字幕、剪空白都用它；
   - 聲音：維持音高（`timeStretch.ts`，WSOLA）、跟著變快變慢、靜音三選一；倒轉和定格沒有聲音。
17. 整支影片的操作（0.13.0；沒選片段時，時間軸下面分成幾組，一次看一組）：
   - 換順序：`reorder_clips` 重排主畫面軌、補滿空隙，字幕和圖卡跟著自己那一段走；聲音軌不動（配樂是整支片的）。
     拍攝時間（`takenAt.ts`）：影片讀檔頭、照片讀 EXIF，沒有就說沒有，不拿檔案的修改時間充數（重新整理後用的副本，修改時間是存的那一刻）；
   - 一大一小（`punch.ts`）：自動剪空白、AI 剪輯導演剪開的接點，後一段放大 1.15 倍，和剪是同一筆；只動這次剪到的接點；
   - 我的風格（`myStyle.ts`）：字幕樣式、濾鏡、轉場存成一組，可以套到別的專案；
   - 版本：把目前內容整份存起來（最多 20 個），換回去是一筆可以復原的修改；
   - 封面照片（`cover.ts`）：用和輸出同一套畫法畫一格，1080p JPEG；
   - 只輸出聲音（`renderAudio.ts`）：M4A，手機不能壓 AAC 時改存 WAV 並說明。檔案寫入、量聲音、錯誤訊息和輸出影片共用 `exportFile.ts`。
18. 疊在畫面上的東西與背景（0.14.0；「疊加」「整支」兩組，和片段的「畫面」「濾鏡」）：
   - 字卡、貼圖、文字浮水印＝Editkin 的動態圖卡；圖片、Logo、子母畫面＝另一條影片軌上的片段。範本、九宮格位置、在預覽上按住拖動（`PreviewHandle.tsx`，放開手指才存成一筆）；
   - 「整支都顯示」（`cut.whole`）：每次修改後由剪輯核心重新對齊主畫面的長度；
   - 片段蓋不到的地方放什麼（`cut.backdrop`）：手機上做的專案自動放模糊的同一個畫面（0.21.0，`state/session.ts` 的 `withBackdrop()` 寫進專案），
     可以換成黑色、白色、自己選的顏色；片段慢慢推近、拉遠（`cut.motion`）；
   - 自動亮度與色彩（`autoColor.ts`）：平均挑幾格算出三個白平衡數值，和濾鏡分開存；
   - 自動剪（剪空白、AI 剪輯導演）之後，字卡跟著內容往前移（`cutShift.ts`；Editkin 的 `smart_cut_clip` 不會移動它）。
19. 「字幕」分頁（0.15.0 改成四組：逐句／自動字幕／翻譯／樣式，上面直接看得到影片）：
   - 逐字變色：把一句拆成一個一個字（`captionWords.ts`），照長短分配時間，再用素材的大小聲找出停頓（`voiceMeter.ts`，一次解 10 秒聲音）；
     只存「哪一種做法、什麼顏色」（`cut.karaoke`），時間每次現算，所以剪接、搬動、變速、改字之後都不用重新對；
   - 單句樣式：只存和整部片不一樣的地方（`cut.style`），4 種現成的或自己調；
   - AI 翻譯：一段最多 40 句、900 字，一段一段送到使用者自己的 AI 服務，每一句都要有翻譯，少一句整段不收；
     某一段失敗時其他段照樣加上、說是哪一段，再按一次只翻剩下的；
   - 預覽、封面、輸出用同一支 `captionPainter.ts` 畫。
20. 「時間軸」→「聲音」（0.16.0：背景音樂、卡點、音效、錄旁白；0.20.0 加上內建配樂）：
   - 內建配樂 12 首（`songs.ts`，檔案在 `public/music/`，CC0）：和音效一樣用到才下載、專案檔只記代號；`from`～`to` 是用到的那一段，
     重複時接在拍子上。清單裡有每一首的大小，下載下來不一樣就重抓。試聽（`AddMusic.tsx`）和預覽共用 `audioOut.ts` 的 `takeSound()`，不會同時出聲；
   - 背景音樂比影片短就從頭再放、一路接到片尾（`cut.loop`，`editor-core/music.ts`）：第一段是使用者放的，後面幾段每次修改後重新鋪，
     所以影片剪短、加長、換順序都不用自己調；接的地方重疊、交叉淡化。同一個時間加第二首就是換掉；
   - 音效 49 個放在 `public/sounds/`（CC0），用到才下載、下載過就留在手機（`sw.ts`），專案檔只記代號；
     可以一次放在每個轉場、每張字卡出現的地方，對齊的是「打在點上」那一刻（`sounds.ts` 的 `hit`），不是檔案開頭；
   - 錄旁白：倒數的最後一秒就開始錄，邊錄邊記「錄到幾秒、畫面播到幾秒」，停了之後用中間值對齊（`narration.ts`）；
     錄好的檔案換一個外殼（不重新壓縮）才讀得出長度、跳得到中間（`recordingFile.ts`）；講話時影片原聲變小（`cut.duck`）；
   - 卡點：找出音樂的拍子（`beats.ts`），把片段剪短到拍子上（`beatCuts.ts`），音樂不動。拍子標在時間尺上；
   - 自動剪（剪空白、AI 剪輯導演、卡點）後，音效、旁白、子母畫面跟著它對到的畫面移動；AI 剪輯導演剪掉一句話時，旁白也剪在同一個地方（`cutShift.ts`）；
   - 預覽（`previewSounds.ts`）：3 個 `<audio>` 輪流放音樂和旁白，音效用 Web Audio 排時間；音量都經 Web Audio（iOS 不能用 JavaScript 設 `volume`）。
     跟著播放頭由 `timeKeeper.ts` 負責（子母畫面共用）：不全信播放器回報的 `currentTime`，也量跳一次要多久；一直對不上就隔久一點再跳，
     不會斷斷續續（0.20.0，見 DECISIONS.md）。讀不出來的隔 2 秒再試（`setSource()`）。

21. 選一段 →「去背」，和「整支」→「畫面自動跟著人」（0.17.0；都在手機上算，畫面不上傳）：
   - 引擎（LiteRT，約 11 MB）與兩個模型在網站自己的檔案裡，用到才下載（`vision.ts`：進度、重試、檢查大小），之後留在手機（`sw.ts`）。
     計算在背景執行緒（`visionWorker.ts`），一次只算一格；一分鐘沒用到就整個關掉，記憶體才會還給手機；
   - 只留下人：每一格算一張 256×256 的「人在哪」，照原本畫面的顏色修邊（`cutout.ts` 的公式，`cutoutGl.ts` 是顯示晶片版）；不存結果，預覽與輸出都是現算。
     預覽畫的是「送去看的那一格＋它自己的遮罩」（`previewCutout.ts`），輸出會等算完（`cutoutFrames.ts`）；
   - 綠幕、藍幕：Editkin 的 `chromaKey`，選的時候自動從畫面抓布幕的顏色；
   - 後面放：模糊原本的背景、一個顏色、一張照片；疊加的畫面可以不放，直接看到下面的影片（`cut.behind`）；
   - 跟著人：一秒看 3 格找出人（`followScan.ts`），連成一個一個人、挑主角、算出平順的鏡頭路徑（`follow.ts`），存成 `cut.follow`；
     畫的時候照素材的時間查「現在對準哪裡」，和片段自己的縮放、轉場合在一起（`placement.ts` 的 `followed()`），不會露出邊緣。

22. 看懂畫面的工具（0.18.0；都在手機上算，畫面不上傳、不用下載東西）：
   - 看影片：把每一格解開、縮成長邊 320 像素的小圖（`footage.ts`），同時記兩份：鏡頭怎麼動（`motion.ts`＋`cameraLog.ts`）、清不清楚多亮（`looks.ts`）。
     看過的留在記憶體（`footageScan.ts`）：找過拍壞的再開防手震，不用重看；
   - 防手震（「整支」與選一段 →「畫面」）：算出每一格要往回移多少（`steady.ts`），存成 `cut.steady`；
     畫的時候排在「縮放、跟著人」之前，預覽與輸出同一份公式（`stage.ts`、`trackFrames.ts`）；
   - 找出拍壞的畫面（「自動」組）：`badTakes.ts` 列出太暗、晃得很厲害、模糊、拍重複的地方（`alike.ts` 比像不像），勾選後整批剪掉、一筆復原；
   - 封面建議（「整支」→「封面照片」）：`coverPick.ts` 平均看最多 30 格、給 6 張，選一張就把播放頭移過去。
23. 「匯出」→「畫面比例」可以一次勾好幾種（0.18.0）：
   - `formats.ts` 在專案的副本上換比例（裁掉、對著人、模糊背景三選一），`exportVersions.ts` 一支一支輸出：失敗或取消時，做好的留著；
   - 找人只做一次、音量只量一次，每一支共用；暫存檔一支一個（`cut-export.mp4`、`cut-export-2.mp4`…），下次輸出前清掉；
   - `ExportResults.tsx`：一次只播一支。全部加起來 200 MB 以內才能一起交給分享選單（WebKit 分享時會把檔案整個讀進記憶體）；
   - 每做好一支就記一筆（`exportCache.ts`，0.19.0）：存檔時網頁被關掉、切去別的分頁再回來，「匯出」都還能打開來再存；只留最近一次的。
     一支就超過 200 MB 時先提醒；在 Safari 裡可以改用下載（一塊一塊寫，不吃網頁的記憶體），從主畫面打開的不行。
24. 「自動」→「一鍵剪成短影音」（0.19.0；都在手機上算，影片不上傳）：
   - 順序（`autoShort.ts` 的 `makeShort`）：配樂（0.20.0 起，專案裡還沒有音樂就照風格配一首內建的；`shortPrefs.ts` 的 `musicChoice()` 決定選單是哪一個）→ 照拍攝時間排 → 挑畫面或挑句子 → 剪 → 換比例 → 套風格 → 標題。
     全部在專案的副本上做（`draft.ts`），做完才整份換上去（`state/adopt.ts`）：一筆復原，中途取消或出錯，原本的專案一點都沒動；
   - 照畫面（`shots.ts`）：每 0.1 秒打一次分數＝清楚亮度 ×（有沒有東西在動、多大聲），扣掉拍壞的（`badTakes.ts`），
     一次挑一個最值得的，換畫面對到配樂的拍子；字幕整句留或整句不留。看影片用第 22 項的紀錄，多記一份「有沒有東西在動」（`action.ts`）；
   - 影片加起來超過 3 分鐘（0.19.1，`skim.ts`）：不每一格都看，切成約 4 秒一塊，平均分散、先看大聲的，看夠了就停，並說看了多少；沒看到的不會被挑；
   - 照講的話（`keyLines.ts`）：先拿掉語助詞、重講的（和 AI 剪輯導演同一套），再挑主題句；也可以改請 AI 服務挑（`/plan`）；
   - 換一版：`state/session.ts` 的 `shortHistory()` 從復原紀錄找出「剪之前」和剪過的每一版，從剪之前的重挑、避開用過的畫面；
   - 剪之前自動存一個版本；對拍子、找人、AI 任何一樣失敗都照樣剪好，並說少了什麼；
   - 剪輯風格（`editStyles.ts`，10 種）：節奏、濾鏡、轉場、字幕、標題、現場聲音的組合，全用原本就有的零件；也能只套樣子（「整支」→「剪輯風格」）。
25. 「自動」→「用說的剪」（0.19.0）：
   - 規則把一句話變成一件一件的事（`director-protocol/src/orders.ts` 的清單），不上網：`orders.ts` 切成一小句一小句、挑聽懂最多的切法
     （哪裡切得開在 `orderBreaks.ts`，用講的常常沒有標點），`orderRules.ts` 聽懂一小句，`orderPlaces.ts` 換算「前面三秒」「最後兩段」，
     `orderMissed.ts` 找出提到了、卻沒有照做的；
   - 聽不懂的、漏掉的原句留著照實說（「沒照做「…」」）；設定過 AI 服務才能按「請 AI 來看這句話」（`ordersService.ts`，AI 只能從同一張清單選）；
   - 先列出來讓使用者勾，按了才做（`orderRun.ts`）：先剪、再套樣子、最後字幕和標題；說的「第 3 段」先在片段上做記號，剪開、換順序都還認得，做完拿掉；
   - 一件一件試，做不成的記下原因、其他照做；全部算一筆復原。
26. 「匯出」→「發文的標題、簡介、Hashtag」（0.19.0，`postText.ts`＋`PostText.tsx`）：字幕太長就平均挑幾句送到使用者自己的 AI 服務，
    回 3 個標題、簡介、Hashtag 的草稿；存在手機（只留最近一支影片的），切到別的 App 貼上、網頁被關掉再回來也還在。

27. 時間軸的縮圖、波形、拉頭尾（0.22.0）：
   - 哪個位置畫素材的第幾秒：`filmstrip.ts` 的 `stripMarks()`。格子對齊「素材的時間」：拉開頭時畫面留在原地，放大一倍時有一半的縮圖不用重解；
   - 解畫面、量聲音：`filmstripLoader.ts`（排隊、快取）＋`filmstripFrames.ts`（解影片）；波形用逐字變色的量法（`voiceMeter.ts`），量過的共用。
     只做播放頭附近的，播放、捲動、拉片段、輸出、存副本、分析時都先停；縮圖全部放在一張固定大小的畫布上（最多 255 張）；
   - 拉頭尾：手勢在 `ClipHandles.tsx`，手指移幾個像素＝幾秒在 `clipDrag.ts`（靠近播放頭會吸過去），能拉到哪裡、後面怎麼移在 `editor-core/src/resize.ts`。
     拉的時候每一格畫面都用真的剪輯規則算一份草稿給時間軸和預覽看（`state/useResize.ts`），放開才寫進專案，一筆復原；
   - 停在影片最尾端時，預覽顯示最後一格（以前是黑的）。
28. 並排（0.23.0）：一段裡放兩三個畫面。
   - 還是一個片段：時間、聲音、濾鏡、轉場都照「主要的那一格」，其他格記在 `cut.side`（`project-adapter/src/side.ts`），跟著它的時間走；
   - 每一格佔哪裡、露出哪裡、自動挑排法在 `sideBySide.ts`，畫在 `sidePicture.ts`（把好幾格排成一張畫面，後面的位置、濾鏡、轉場和一般片段走同一條路）；
   - 影格來源：輸出時每一格各讀各的（`trackFrames.ts`），預覽時主要的那格用播放器、其他格用 `layerPictures.ts`（和子母畫面共用）；
   - 怎麼併、怎麼拆、換主要的：`sideEdit.ts`（連著的照片兩兩並排、從手機加一個到旁邊也在這裡）；一次改好幾步的介面共用 `state/useDraft.ts`；
   - 換主要的那一格用新的剪輯指令 `replace_clip_source`（換掉一段的素材，位置、長度、濾鏡都不變）。
29. 標題躲在人後面（0.24.0）：字卡的 `cut.under`。
   - 字和主畫面一起畫：`stage.ts` 的 `hidden()` 先把字畫在透明的畫布上，再把人蓋在有字的地方。預覽、輸出、封面都傳一個「畫字」的函式進去（`DrawUnder`）；
   - 人在哪：和去背同一個 AI（`vision.ts` 的 `personIn()`），只有看得到這種字的那幾格才找（`plan.ts` 的 `needsPerson()`）；並排的一格一格看，再拼回去（`cutout.ts` 的 `joinMasks()`）；
   - 擺在哪裡：`hideTitle.ts`。用真正的畫法、把字換成塗滿的顏色量哪裡會被擋住，再算字的位置；介面在 `components/HideTitle.tsx`（找人的進度、找不到人的說明）。
30. 輸出前先檢查（0.25.0）：「匯出」頁的 `components/ExportCheck.tsx`。
   - 規則全部是純計算（`preflight.ts` 的 `problemsOf()`）：空的地方與片尾 `blankSpots.ts`、停太久 `stillShots.ts`、被按鈕擋住的字 `coveredText.ts`、聲音 `soundCheck.ts`；
     幾乎全黑、拍重複的用「找出拍壞的畫面」同一套（`badTakes.ts`）；
   - 要看影片、聽聲音的在 `preflightScan.ts`：看的部分和「找出拍壞的畫面」共用，聽的部分和輸出走同一條聲音（`exportAudio.ts` 的 `measureSound()`），前景和音樂分開量；
   - 修：每個問題帶著「怎麼修」，`repair()` 照順序在草稿上做完才換上去（`state/useDraft.ts`），一筆復原。
31. 馬賽克（0.26.0）：「整支」的 `components/Mosaic.tsx`，框東西是 `SpotFrame.tsx`。
   - 存在素材上（`project-adapter/src/mosaic.ts`，指令 `set_asset_own`），樣子是整個專案一組；要看哪幾段、誰要遮、哪裡沒把握都在 `mosaicEdit.ts`，輸出前的提醒在 `mosaicCheck.ts`；
   - 找臉：`faces.ts`（一格切成哪幾塊看、疊在一起的只留一個）→ `faceWatch.ts`（一秒看幾次、AI 太慢時等它）→ `faceTrace.ts`（把看到的連成一條一條，中間每一格用畫面的移動補）；
   - 框起來的東西：`spot.ts`（記住樣子、下一格在哪裡）→ `spotTrail.ts`（往前、往後各跟一次再接起來）；兩種都用 `motion.ts` 找得到的角落往哪裡移。
     解畫面、AI 在 `mosaicScan.ts`，其他都是純計算；
   - 畫：`mosaicDraw.ts` 的 `masked()` 把一張畫面換成遮好的，`stage.ts` 的 `prepared()` 第一件事就做，所以每一種效果拿到的都是遮好的。
     `FrameSource.unmasked` 是沒遮的同一張，只給找人的 AI 看：自己包一層換掉 `draw` 的地方，也要把它一起包。
32. 變聲（0.27.0）：片段的 `cut.voice`，「聲音」的「變聲」和每一段的「剪接」都能選。
   - 效果在 `voiceChange.ts`（低沉、可愛是改音高、機器人是用固定的音高重新發聲、電話是只留中間的聲音；`fft.ts` 是傅立葉轉換），一次吃 128 點，預覽和輸出用同一份；
   - 預覽：`speaker.ts` 在播放器後面接一個 `voiceWorklet.ts`（聲音專用的執行緒）。載不到就放原本的聲音並說明，輸出還是有變聲；
   - 輸出：`exportAudio.ts` 把要變成同一種聲音的混在一起再變。有開人聲降噪時，每一種聲音各自降噪，但判斷哪裡是雜音要聽全部的聲音，
     不然剛開始講話的那半秒，降噪的程式還沒學會，會漏出雜音；
   - 誰能變、整支一起變：`voices.ts`。變聲會慢幾十毫秒，輸出時往前補齊，嘴型對得上。
33. 重點字（0.27.0）：字幕的 `cut.marks`（哪幾個詞）、專案的 `cut.emphasis`（什麼顏色、多大）。
   - 挑：`keyWords.ts`（只用規則，斷詞用瀏覽器內建的 `Intl.Segmenter`）；詞和這一句的字怎麼對、點一下加減：`captionMarks.ts`；一次挑全部、全部拿掉：`keyWordEdit.ts`；
   - 畫：`captions.ts` 的 `layoutCaptions()` 把一行切成一段一段（`CaptionRun`），大小、顏色各自不同、底線對齊，換行時盡量不把重點字拆成兩行；預覽、封面、輸出都經過它；
   - 顏色自動：`keyColorOf()` 照每一句的字和底色挑看得清楚的；自己選了就照選的，除非和底色一樣、字會不見。
34. 提詞機（0.28.0）：稿子存在專案的 `cut.script`，「聲音」的「錄旁白、提詞機」。
   - 捲到哪裡：`recorder.ts` 的 `heard()` 每 80 毫秒交出剛聽到的聲音 → `syllables.ts` 每 10 毫秒算一次力道、數音節 → `prompter.ts` 的 `Prompter` 數到幾下就往下走幾個字，
     停下來時對回標點（同時留著好幾種可能，多聽一口氣才分得出是哪個逗號）。不聽內容、不用語音辨識；量不到麥克風時照一般速度一直捲；
   - 畫面：`components/Prompter.tsx`，正在唸的那一行固定在框的三分之一高；用手指捲過就 3 秒不自己捲，點哪一句就從那一句接著唸；
   - 稿子：`ScriptField.tsx`（打字、請 AI 寫）＋`script.ts`（要唸多久、分幾次錄時從哪一句開始）；AI 的格式在 `director-protocol/src/narrate.ts`，走 `/narrate`；
   - 錄音本身還是 `RecordVoice.tsx` 的 `useNarration()`：沒有稿子的時候和以前完全一樣。

### 畫面怎麼畫（0.12.0 起預覽與輸出共用）

- `stage.ts` 的 `Stage`：一格 = 塗黑（或模糊背景）→ 每張畫面先打馬賽克（`mosaicDraw.ts`）→ 並排的先排成一張（`sidePicture.ts`）→ 等比放進畫面 → 防手震（`steady.ts`）→ 位置（`placement.ts`）→ 去背（先畫後面放的東西）→ 濾鏡（`colorGl.ts`）→ 躲在人後面的字 → 轉場；
  再疊上其他影片軌（後面的在上面）→ 字幕 → 字卡（`titles.ts`）。
  輸出時來源是解碼的影格（`frames.ts`），預覽時是 `<video>` 目前的畫面（`previewStage.ts`）。
- 濾鏡在「擺好位置之後」才套，照輸出的大小算。0.9.0～0.11.4 是先縮到完整顯示的大小、調色、再放大，填滿畫面時會變糊（0.12.0 修）。
- 預覽平常用 `<video>`＋CSS（最省電）；專案裡有「兩段同時出現」、模糊、故障感的轉場，有片段蓋不滿畫面、旁邊要放模糊的畫面或顏色，有去背、防手震、並排、馬賽克的片段，或有字躲在人後面時才改用畫布
  （`needsStage()`；只是跟著人走的話用 CSS 就好）。照片、定格的模糊背景整段只做一次，不是每一格重做。疊加的畫面和字卡各有一層畫布（`previewOverlays.ts`）。
  播放時同一格不重畫（0.21.1）：影片照它自己的格數畫，照片一秒畫一次；`settledAt()` 說這一刻的畫面會不會自己變（正在轉場、慢慢推近、跟著人、去背都會）。
  旁邊放模糊的畫面時，影片一格只取一次圖，背景和前面共用（`Stage.once()`）。
- 影格來源（`frames.ts`）：往前播一格接一格；倒轉一次解一小批（64 MB，1080p 是 8 格）再反過來給，不把整段解進記憶體；定格、照片只畫一次。

### 接力模式（本機，不需要帳號）

1. 電腦：Editkin 存檔 → `.editkin.json`。
2. 用 iCloud 雲碟、AirDrop 或通訊軟體，把檔案傳到 iPhone。
3. iPhone：掌鏡讀檔。資料只存在手機（IndexedDB），不上傳。
4. iPhone：剪輯。每個動作都可以復原；重新整理或關掉 App 也能接著改。
5. iPhone：「匯出」存成新檔：「名稱（接力 年月日-時分）.editkin.json」。
6. 把新檔傳回電腦，用 Editkin 打開、輸出 MP4。

### 之後：雲端模式（Phase 1～6，資料庫已寫好）

1. 電腦端把專案檔上傳成第 1 版（`create_project`）。
2. 手機登入 → 專案列表 → 取得編輯鎖（`acquire_editor_lock`）。拿不到就進唯讀模式。
3. 手機剪輯，同時做兩件事：
   - 停手 2 秒就存進 IndexedDB；
   - 每 30 秒延長一次鎖（`heartbeat_editor_lock`）。
4. 手機存版（`save_version`），要帶「我是根據第幾版改的」。
   - 雲端已經有更新的版本 → 回 `VERSION_CONFLICT`，一個字都不寫，不覆蓋。
5. 手機釋放編輯鎖（`release_editor_lock`）。
6. 電腦端取最新版，二擇一：
   - 寫成新檔，放在原檔旁邊；
   - 或用「指令重播」交給 Editkin 自己套用（[IMPORT-EXPORT.md](editkin-compatibility/IMPORT-EXPORT.md) §2-B）。
7. 電腦用 Editkin 輸出 MP4。

## 3. 模組

| 路徑 | 負責什麼 |
|---|---|
| `packages/project-adapter` | 讀檔、判斷版本、盤點欄位、規則檢查、唯讀檢視、照原檔排版寫回；用手機影片建立新專案（`create.ts`） |
| `packages/editor-core` | 37 種剪輯動作（24 種名稱對齊 Editkin，另外 13 種是掌鏡自己的：變速、定格、停留時間、拉長短、換順序、空出位置、補起空的地方、複製、換掉畫面、片段的畫面效果、背景與逐字變色、單句字幕樣式、素材的馬賽克；含自動剪用的 `smart_cut_clip`、加素材的 `import_asset`／`add_clip`、轉場的 `set_clip_creative`、調色的 `set_clip_color`、位置的 `update_clip_transform`、畫面比例的 `set_project_resolution`、字卡的 `add_motion_graphic`、綠幕的 `set_clip_chroma_key` 等）、復原／重做、準備存出 |
| `apps/web` | 手機網頁（PWA）：React 19、Vite 8、Tailwind 4、Dexie |
| `packages/director-protocol` | AI 功能（挑句子 `plan.ts`、字幕翻譯 `translate.ts`、看懂一句話 `orders.ts`、寫標題簡介 `describe.ts`、寫旁白稿 `narrate.ts`）手機與服務共用的約定：請求格式與上限、提示詞、AI 回覆檢查、通關密語的字元規則 |
| `services/ai-proxy` | AI 服務（Cloudflare Worker）：金鑰只在這裡；Origin 與通關密語檢查、每天／每月次數（Durable Object）、用 ai-model-router 選模型（[README](../services/ai-proxy/README.md)） |
| `apps/web/src/media` | 手機剪輯：讀影片（probe）、配對影片（library）、輸出計畫（plan）、混音（audio）、解碼（decode，輸出與自動字幕共用）、字幕排版（captions）、字幕內建字型（fonts，Noto Sans／Serif TC 切片，用到才下載）、輸出 MP4（render，用 Mediabunny）、只輸出聲音（renderAudio）、封面照片（cover）、三種輸出共用的寫檔與聲音（exportFile）、自動字幕（speech 純計算、speechAudio 取聲音、speechWorker 背景辨識、speechRecognizer 管背景執行緒、zhConvert 轉台灣繁體）、自動剪空白（silence 判斷規則、silenceLevels 量聲音）、加影片／照片（addMedia 規則、image 把照片畫成輸出尺寸）、聲音（addMusic 背景音樂、songs 內建配樂清單、sounds 內建音效清單、bundledSounds 下載、addSound 放音效、narration 旁白對時間、prompter 提詞機捲到哪裡、syllables 數音節、script 旁白稿、recorder 錄音、recordingFile 整理錄音檔、beats 找拍子、beatMeter 解碼量拍子、beatCuts 算剪哪裡、audioOut 出聲設定、previewSounds 預覽）、轉場（transitions：樣式對應與每格的效果公式，預覽與輸出共用）、畫一格畫面（stage：位置、濾鏡、轉場；frames：影格來源，往前／倒轉／定格；previewStage：預覽用的畫布）、變速（speed：選單與曲線；timeStretch：維持音高的變速）、濾鏡（color：Editkin 調色公式與 3D 色彩表；colorGl：WebGL2 查表＋CPU 備援，預覽與輸出共用）、畫面比例與擺法（placement：位置矩陣、預覽 CSS、填滿／完整顯示的倍數、換比例重算）、輸出的聲音（mastering：響度量測、拉平、閃避、限幅、淡入淡出的公式；audioChain：一秒一秒的處理鏈；exportAudio：先量再輸出；denoise：RNNoise 人聲降噪）、一次好幾種比例（formats 換比例、exportVersions 一支一支做、exportCache 記住做好的）、看懂畫面（footage 逐格看、footageScan 看過的留著、samples 看幾個時間點、motion 鏡頭怎麼動、cameraLog、looks 清不清楚、steady 防手震的路徑、steadyEdit 存什麼、alike 像不像、badTakes 拍壞的、badTakesScan、coverPick 封面建議、shownFrame 預覽時畫面上是哪一格）、換順序與風格（takenAt 拍攝時間、punch 剪開的地方一大一小、myStyle 我的風格）、疊加（titles 字卡排版與動畫、titleStyles 樣式與範本、overlayPlace 九宮格與拖動、addOverlay 圖片與子母畫面、previewOverlays 預覽、cutShift 自動剪後字卡往前移、slowZoom 慢慢推近、autoColor 自動亮度與色彩）、去背（cutout 公式與修邊；cutoutGl 顯示晶片版；cutoutFrames 輸出、previewCutout 預覽；cutoutChoice 選單）、看畫面的 AI（vision 下載與排隊、visionWorker 背景執行緒、people 把模型輸出換成框）、畫面跟著人（follow 鏡頭怎麼走、followScan 看影片、followEdit 存什麼）、AI 剪輯導演（director：本機規則、換算剪輯指令；directorService）、AI 翻譯（translate）、AI 服務（aiService：切段、一段一段呼叫、重試、部分失敗，五個 AI 功能共用）、自動剪輯（draft 在副本上一次做很多修改、autoShort 一鍵短影音的流程、shots 挑畫面、keyLines 挑句子、action 有沒有東西在動、shortTools 看影片聽聲音問 AI、shortPrefs 記住上次的設定、editStyles 剪輯風格、removeParts 剪掉指定的幾段）、用說的剪（orders 聽懂一段話、orderBreaks 從哪裡切開、orderRules 一小句的規則、orderPlaces 時間與第幾段、orderMissed 漏掉的、ordersService 問 AI、orderRun 照做）、發文的標題簡介（postText）、逐字變色與單句樣式（captionWords 拆字與估時間、voiceMeter 量人聲大小聲、captionPainter 畫這一刻的字幕、captionPresets 選項） |
| `tools/build` | 建置外掛：把背景執行緒打包的套件補進第三方授權清單（Vite 內建的只看主程式） |
| `tools/asr` | 檢查自動字幕的模型檔在 Hugging Face 還在不在、各多大（CI 每週跑） |
| `supabase/migrations` | 雲端資料表、權限、資料庫函式（RPC） |
| `supabase/tests` | 在暫時的 PostgreSQL 上測權限、鎖、衝突、併發 |
| `tools/editkin-oracle` | 和 Editkin 0.15 的真程式對照；`npm run color:reference` 產生調色的標準色票、`npm run chroma:reference` 產生綠幕的標準色票、`npm run audio:reference` 產生聲音後製（閃避、拉平）的標準答案（都是真的 ffmpeg 算） |
| `tools/fixtures` | 產生測試用的範例專案（全部是自製的假資料） |

`packages/` 底下的套件都沒有外部相依。將來電腦端（Node）直接共用同一套程式，不會有兩份規則；
AI 服務（Worker）也直接用 `packages/director-protocol`，格式檢查和手機是同一份。

### 規格 §7.3 的 Adapter 介面對照

| 規格 | 本專案 |
|---|---|
| `detectFormat` | `parseEditkinText`：檢查大小、JSON、必要欄位，判定版本 |
| `importProject` → `NormalizedProject` | 不轉換。`buildView` 產生畫面用的唯讀檢視（見 D2） |
| `exportProject(project, targetVersion)` | `prepareExport` + `serializeEditkin`。只寫回原本的版本，不做版本轉換 |
| `validateProject` | `validateEditable` + `newErrors`：只擋「改完才出現的錯誤」 |
| `getCapabilities` | `editabilityOf`（整份）、`analyzeClip`（每個片段能做哪些動作） |

## 4. 資料庫（Phase 1，已寫好、未部署）

檔案：`supabase/migrations/20261205000000_relay_foundation.sql`

### 資料表

| 表 | 內容 |
|---|---|
| `projects` | 專案：擁有者、名稱、目前版本號、回收桶時間 |
| `project_versions` | 每一版的**原文**、sha256、大小、來源（電腦／手機／還原）、根據哪一版 |
| `editor_locks` | 每個專案最多一把編輯鎖：誰、哪個工作階段、何時到期 |

- App 對三張表都只能「讀自己的」（RLS）。
- 寫入一律走下面的函式，不能直接改表。

### 函式（App 透過 Supabase 的 RPC 呼叫）

| 函式 | 做什麼 |
|---|---|
| `create_project` | 上傳專案檔成為第 1 版 |
| `acquire_editor_lock` | 取得編輯鎖（90 秒）；被占用時回傳是哪台裝置拿著 |
| `heartbeat_editor_lock` | 延長鎖 |
| `release_editor_lock` | 釋放鎖 |
| `save_version` | 存新版：檢查鎖與版本號、同內容不重複存、斷線重送不會存兩次 |
| `trash_project`／`restore_project` | 丟進回收桶／從回收桶還原 |
| `purge_project` | 永久刪除（只能刪回收桶裡的） |

- 鎖與版本號在**同一個交易**裡檢查，並先鎖住專案那一列（`for update`）。
  - 測試：12 台同時用同一版存檔，剛好 1 台成功、11 台收到衝突。
  - 拿掉 `for update` 時，這個測試會失敗。
- 「還原到某一版」＝ 把舊版內容存成新的一版（`save_version`，來源填 `restore`），不改寫歷史。
  - Phase 5 再加伺服器端的 `restore_version`，手機就不必先下載、再上傳整份內容。

### 錯誤代碼（使用者看得到「可以怎麼做」）

PostgREST 會把 `PTxyz` 轉成 HTTP 狀態碼 xyz。每個錯誤都帶 `hint`，說明使用者可以怎麼做。

| 代碼 | HTTP | 意思 | 使用者該做什麼 |
|---|---|---|---|
| `NOT_SIGNED_IN` | 401 | 沒登入 | 重新登入 |
| `INVALID_INPUT` | 400 | 參數錯 | 更新 App |
| `NOT_FOUND` | 404 | 專案不存在或不是你的 | 重新整理列表 |
| `VERSION_CONFLICT` | 409 | 雲端已有更新的版本 | 載入雲端版；自己的修改另存一份 |
| `NOT_IN_TRASH` | 409 | 只能永久刪除回收桶裡的專案 | 先丟進回收桶 |
| `PROJECT_TRASHED` | 410 | 專案在回收桶 | 先還原 |
| `BODY_TOO_LARGE` | 413 | 超過 64 MiB | 確認選的是專案檔 |
| `INVALID_BODY` | 422 | 不是 JSON 物件 | 確認選的是專案檔 |
| `LOCK_LOST` | 423 | 編輯鎖過期且被別台拿走 | 重新取得鎖；先載入新版 |
| `QUOTA_EXCEEDED` | 507 | 超過個人容量 | 清回收桶或刪舊專案 |

規格 §6.4 的代碼對照：

- `UNAUTHORIZED` 對應 `NOT_SIGNED_IN`。
- `FORBIDDEN` 和 `PROJECT_NOT_FOUND` 合併成 `NOT_FOUND`，刻意不讓別人知道某個專案「存在但不是你的」。
- `LOCKED_BY_OTHER_DEVICE` 不是錯誤：`acquire_editor_lock` 回傳 `acquired = false` 和拿鎖的裝置名稱。
- `ASSET_NOT_READY`、`HASH_MISMATCH`、`STORAGE_UNAVAILABLE` 屬於素材，Phase 2 再加。

### 容量與保留政策

- 每個專案永遠保留：
  - 第 1 版；
  - 目前版本；
  - 30 天內從電腦上傳的版本。
- 其他版本只留最近 50 版，而且合計不超過 128 MiB。
- 每位使用者的原文合計上限 300 MiB，超過就拒存（`QUOTA_EXCEEDED`）。
  - 原因：Supabase 免費資料庫只有 500 MB，滿了整個資料庫會變唯讀。
- 實際佔用會比較小：PostgreSQL 會自動壓縮大段文字（TOAST），JSON 通常壓得很小。
  - 300 MiB 是用「未壓縮大小」算的，是保守值。
- 【尚待驗證】真實 v0.34 專案檔有多大。如果每份動輒數 MB，版本原文應該改放 R2（10 GB 免費），資料庫只留索引。
- 回收桶滿 30 天自動永久刪除。部署時要排程（[Supabase Cron](https://supabase.com/docs/guides/cron/install)）：

  ```sql
  create extension if not exists pg_cron with schema pg_catalog;
  select cron.schedule('cut-purge-trash', '23 3 * * *', $$select private.purge_trashed_projects()$$);
  ```

## 5. 和規格不同的決定（CTO 判斷）

### D1：版本內容存「原文」，不存 jsonb

- jsonb 會重排欄位、去掉重複鍵、改寫數字格式。這會破壞兩件事：
  - 檔案「逐位元組不變」；
  - 未知欄位的順序與寫法。
- 也省下手機和伺服器解析 64 MiB JSON 的成本。
- 代價：沒辦法在資料庫裡查詢專案內部的欄位。需要的摘要（名稱、版本號、Editkin revision）在存檔時另外抽出來存。

### D2：直接修改原生格式，不轉成規格 §7.1 的「共用專案資料格式」

- 規格 §7.1 的格式用整數影格和自訂欄位。Editkin 實際用浮點秒，還有幾十種我們不認得的欄位。
- 轉過去再轉回來，必定會漂移：
  - 23.976 fps 的秒數換算有誤差；
  - 不認得的欄位放不進新格式。
- 所以只在畫面上產生「唯讀檢視」，真正的修改直接作用在原生文件上，只改必要的路徑。
- 規格 §7.1 視為示意，不照做。

### D3：資料表先只做 3 張

規格列了 projects、versions、devices、members、assets、sync_events 等表。

- `devices`：用「工作階段 id ＋ 裝置名稱」代替，不需要先註冊裝置。
- `project_members`：你是唯一使用者，先不做；要多人時再加。
- `assets`：Phase 2 和 R2 一起設計。
- `sync_events`：版本表本身就是同步紀錄。

### D4：用資料庫函式（RPC）代替自己寫 REST API

- 規格 §6 要 `/api/v1/...` 的 REST ＋ Edge Functions。
- 改用 Supabase 自動提供的 RPC，好處有三個：
  - 鎖和版本檢查在同一個資料庫交易裡完成，不會有「兩台都以為沒人鎖」的空隙；
  - 少一層要維護、要計費的伺服器；
  - 權限由資料庫統一把關。
- Edge Functions 只留給「R2 上傳網址簽名」：R2 金鑰不能放前端。

### D5：單一編輯鎖 ＋ 版本號，不做即時多人協作

- 和規格 §8.1 相同。
- 鎖 90 秒、每 30 秒延長、逾時可被別台接手。
- 鎖被接手後，原本那台存檔會收到 `LOCK_LOST`，不會蓋掉。

### D6：電腦端先不做「需要安裝的同步程式」

規格 §10 要 Node.js 的桌面同步代理。

- 問題一：Windows 安裝檔沒有程式碼簽章時，SmartScreen 會擋。Editkin 自己的安裝檔也沒簽章（Release Notes）。
- 問題二：你沒有電腦開發環境，難以維護一支常駐程式。
- 建議順序：
  1. 檔案接力（現在可用）。
  2. 【建議替代方案】同一個網頁 App 在電腦的 Chrome／Edge 開啟，用瀏覽器的資料夾存取功能（File System Access API）直接讀寫工作資料夾。免安裝、免簽章。【尚待驗證】Safari 和 Firefox 目前不支援選資料夾，實作前再查一次 MDN 相容表。
  3. 指令重播：交給 Editkin 的 MCP（[IMPORT-EXPORT.md](editkin-compatibility/IMPORT-EXPORT.md) §2-B）。
  4. 以上都不行，才做 Node.js 同步程式。

### D7：手機網頁先只有本機模式

- 雲端模式需要你的 Supabase 帳號（和之後的 Cloudflare 帳號）。
- 本機模式先讓你現在就能用。
- 雲端模式上線後，本機模式保留為備案（例如 Supabase 被暫停時）。

### D8：手機上要有同樣的影片，才有預覽和手機輸出

- 手機建立的專案：影片就在手機上，可以預覽、輸出。
- 電腦專案：同樣的影片也在手機上時，照檔名連結後就能預覽、在手機上輸出。
- 影片只在電腦上時仍然沒有畫面：
  - 專案檔裡只有路徑；Editkin 的代理檔在它自己的快取裡，格式沒公開。
  - Phase 2 由電腦端另做低解析代理檔上傳 R2。

### D9：手機輸出 MP4 用 Mediabunny＋瀏覽器內建編碼（WebCodecs）

- 評估過的方案與理由見 [DECISIONS.md](DECISIONS.md)。
- 輸出主畫面軌、聲音（主畫面片段的原音＋聲音軌）、字幕。
  - 轉場（0.7.0）、調色（0.8.0）、位置（0.9.0）、疊加的畫面軌與字卡（0.14.0）會輸出；
  - 電腦版的特效、遮罩、圖層混合、關鍵影格動畫不輸出，輸出前會列出來告訴使用者。
- 暫存：
  - 瀏覽器能寫檔（iOS 26 起）：邊做邊寫進手機暫存空間；
  - 不能：整支放記憶體，上限 200 MB。估得超過就先擋下，建議改 720p 或剪短。
- 聲音要 iOS 26。之前的版本沒有聲音編碼，只能輸出沒有聲音的影片，並說明原因。
- 字幕字型：網頁自帶 Noto Sans TC／Noto Serif TC（iPhone 沒有），輸出前先下載字幕用到的字；
  下載不到就整支片改用系統字型並說明（做法與理由見 DECISIONS.md「繁中字型」）。
- 輸出時保持螢幕不鎖定（Wake Lock，`lib/wakeLock.ts`；選檔、存影片副本、自動字幕等長工作共用，0.11.2）。
  - 切到別的 App 時，iPhone 可能停掉網頁的編碼；
  - 輸出失敗時如果中途切走過，就講明原因，請使用者留在畫面上再輸出一次。

### D10：自動字幕在手機上辨識（實驗，0.3.0）

- 評估與理由見 [DECISIONS.md](DECISIONS.md)「自動字幕原型」。
- Whisper（transformers.js＋ONNX Runtime Web）在背景執行緒（Web Worker）跑：
  - 辨識時畫面照樣能操作、能取消；取消或做完就關掉整個執行緒，模型佔的記憶體一次還給手機；
  - 先試 WebGPU（顯示晶片），失敗就放掉模型、改用 CPU（WASM）重來，並在結果裡寫原因。
- 模型從 Hugging Face 下載（tiny／base／small），存在瀏覽器快取；這是本機模式唯一的對外連線，只下載、不上傳。
- ONNX Runtime 的 wasm（約 27 MB，壓縮後約 7 MB）放在自己的網站，不從 CDN 抓；
  自動字幕的程式與字典不預先快取，第一次用才下載（沒用的人不必多下載 1.6 MB）。
- 實驗版一次最多 10 分鐘；更長的片要等正式版改成分段辨識。
- 辨識中網頁被系統重新載入（多半是記憶體不夠），下次打開會說明並建議改小模型。

### D11：AI 功能：AI 只回編號、文字或清單裡的動作，金鑰放在使用者自己的 Cloudflare Worker（0.11.0、0.15.0、0.19.0）

- 評估與理由見 [DECISIONS.md](DECISIONS.md)「AI 剪輯導演最小可用版」；設定步驟見 [AI_SETUP.md](AI_SETUP.md)。
- 規格書 V2.0 讓 AI 產生剪輯計畫（EditGraph）；這裡更保守：AI 只回句子編號，時間由手機用字幕算，剪的動作仍是 Editkin 指令。
  AI 回錯也剪不到別的地方，回覆格式不對整段不收。0.19.0 的「聽不懂時問 AI」也一樣：AI 只能從手機那張動作清單裡選，選了什麼一律先列出來讓使用者按。
- 金鑰不能放在 GitHub Pages（公開）。代理放 Cloudflare Worker 免費方案：從 GitHub Actions 部署，設定全程手機能做；
  不選 GAS（不能分段回應保活、UrlFetch 配額）、Supabase Edge Function（免費專案閒置會暫停，資料庫也還沒部署）。
- 次數上限放在 Durable Object（SQLite），同時到的請求也不會少算；只有一組通關密語，給一個人用。要給別人用時改成帳號登入（Phase 1）。

## 6. 安全

- 前端不放任何密鑰。
  - 雲端模式的前端只會有 Supabase 的 anon key。它本來就設計成公開，安全靠 RLS。
  - R2 金鑰只放在 Edge Function 的環境變數。
  - AI 金鑰只在 Cloudflare Worker 的 Secret（部署時從 GitHub Secrets 帶進去）；網頁只有使用者自己輸入的通關密語（存在那支手機）。
- 資料庫：
  - 三張表都開 RLS，只能讀自己的；
  - 寫入只能走函式，函式都設 `search_path = ''`，防止被換掉同名物件；
  - 函式只開放給已登入的使用者，`anon` 和 `public` 都收回了執行權限。
- 網頁：
  - 加 `noindex, nofollow`；
  - 本機模式不連任何外部伺服器。例外只有兩種，畫面上都有寫：
    自動字幕下載模型（Hugging Face，只下載、不上傳）；使用者選了 AI、按了送出時，把文字送到使用者自己的 AI 服務
    （挑句子是編號、秒數、文字；翻譯只有編號和文字；聽不懂的話是那句話和影片多長、幾段、有沒有字幕音樂；寫標題是字幕文字和使用者自己打的說明）；
  - 手機剪輯的影片只在手機上處理，不上傳。做好的影片留在手機的暫存空間（只留最近一次的），重新輸出、按「刪掉」時刪除；做到一半取消或失敗的當下就刪。
- AI 服務（`services/ai-proxy`）：
  - 只回應允許的網址（Origin）；通關密語至少 12 個字，先算 SHA-256 再逐位元比對（比對時間不洩漏）；
  - 請求邊讀邊數，超過 64 KB 不讀；格式不對不送 AI、不扣次數；每天、每月次數上限；
  - 不寫 log、關掉 Workers 的記錄保存；回應 `no-store`；
  - 部署工作流：金鑰寫進只有自己能讀的暫存檔交給 wrangler，用完刪掉；檢查服務時通關密語放在標頭檔給 curl 讀，不出現在指令列。
- 第三方授權：建置時產生 `third-party-licenses.txt`，頁尾有連結（Mediabunny 是 MPL-2.0，散布時要附）。
  - 背景執行緒另外打包的套件（transformers.js、ONNX Runtime）由 `tools/build/workerLicenses.ts` 補進同一個檔；
    npm 套件沒附授權全文又沒補的，建置直接失敗。
- CI：
  - 安裝套件時不執行套件自帶的腳本（`--ignore-scripts`）；
  - checkout 不保留 token；
  - 工作流程權限預設只有讀取（AI 服務部署要在手動部署後重建網頁，那一個 job 多 `actions: write`）。
- 格式報告只有欄位名稱、型別、數量，**不含**字幕、檔名、路徑或數值。有 E2E 測試確認。

## 7. 低資源防禦準則對照

| 準則 | 做法 |
|---|---|
| 記憶體（OOM） | 讀檔前先看大小，超過 64 MiB 不讀；用字元數先擋，不額外複製大字串；復原紀錄用結構共享（100 步只多存改到的路徑） |
| 影片（手機剪輯） | 影片只讀需要的片段，不整支載入；要把影片從頭看過的工作（跟著人、防手震、找拍壞的、一鍵短影音、用說的剪）一次只能做一件；存影片副本一次讀 8 MB、寫完才讀下一塊（不用 `Blob.stream()`：WebKit 沒有背壓）；iPhone 預覽 16 MiB 以上的影音走背景程式的網址，一次最多 8 MiB、同時最多讀 2 段（`blob:` 會整段進記憶體）；影像和聲音每 1 秒交錯處理；能寫檔就邊做邊寫（每塊 4 MiB），不能才放記憶體並限 200 MB；取消、失敗都刪暫存檔 |
| 自動字幕 | 聲音 1 秒一段混音、降頻成 16 kHz 單聲道（10 分鐘約 38 MB），不整段解碼；辨識在背景執行緒，做完或取消就整個關掉；模型下載用瀏覽器快取，下載中斷可重試 |
| 資料庫併發 | PostgreSQL 交易內 `for update`；斷線重送冪等（同一版內容、同作者不會存兩次）；衝突回明確代碼 |
| API 限流 | 雲端同步（Phase 5）用佇列＋指數退避；對照測試下載原始碼時用 2／4／8／16 秒退避重試；AI 功能（挑句子、翻譯、看懂一句話、寫標題）一段一段送（不同時送），斷線或 5xx 等 2／4 秒重試，服務端有每天／每月次數上限，ai-model-router 遇到限流會冷卻、換模型 |
| 金鑰 | 不進前端、不進 repo；放 Supabase／GitHub Secrets；AI 金鑰只在 Cloudflare Worker 的 Secret |
| iPhone 儲存 | 7 天未使用會被清：提醒加到主畫面，並申請 `persist()`；以存出的檔或雲端版本為準 |
| 螢幕與中斷 | 選檔等手機準備、讀檔、存影片副本、輸出、自動字幕時螢幕保持亮著（`lib/wakeLock.ts`：計數、點擊裡先要、回到前景再要）；存副本每 32 MB flush 一次，中斷後重選同一支從最後一次確定寫好的地方接著存（`mediaStore.ts`） |
| 換新版（PWA） | 選檔、讀檔、存影片副本、輸出、自動字幕、打字時都不重載（`lib/updateGate.ts`）；被擋過的新版等使用者離開 App 才換；選檔或讀檔到一半網頁被重開，打開時提醒重選（`lib/pickGuard.ts`） |

## 8. 免費額度（2026-12 查證）

### Supabase 免費方案

| 項目 | 內容 |
|---|---|
| 資料庫容量 | 每個專案 500 MB |
| 免費專案數 | 最多 2 個 |
| 閒置暫停 | 一週沒有活動會被暫停 |
| 恢復條件 | 資料庫 ≤ 1 GB 才能自行恢復 |

- 對策：被暫停時，App 要顯示「雲端已暫停，到 Supabase 後台恢復」，本機模式照常可用。不用排程硬打 API 的方式規避暫停。
- 出處：
  - [Pricing](https://supabase.com/pricing)
  - [Database size](https://supabase.com/docs/guides/platform/database-size)
  - [Free project pausing](https://supabase.com/kb/faqs/platform/free-project-pausing)
  - [Billing](https://supabase.com/docs/guides/platform/billing-on-supabase)
  - [0.5 GB per project](https://supabase.com/changelog/33121-relaxing-database-size-limit-on-free-plan-0-5-gb-database-size-per-project)

### Cloudflare R2

| 項目 | 免費額度 | 超過後 |
|---|---|---|
| 標準儲存 | 每月 10 GB | 每 GB 每月 US$0.015 |
| Class A 操作（寫入類） | 每月 100 萬次 | 每百萬次 US$4.50 |
| Class B 操作（讀取類） | 每月 1000 萬次 | 每百萬次 US$0.36 |
| 下載流量 | 免費 | 免費 |

- 出處：[R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- 【尚待驗證】開通 R2 可能要先綁定付款方式。綁了就要設帳單通知，或預算上限。

### AI 功能（Groq、Cloudflare Workers）

- Groq 免費方案、Cloudflare Workers 免費方案（含 SQLite 版 Durable Object）：不用綁信用卡，超過額度只會被拒絕。
- 數字與資料政策（含出處、哪些沒有直接核對）見 [DECISIONS.md](DECISIONS.md)「AI 剪輯導演最小可用版」的「免費額度與資料政策」；
  2026-12-14 起免費方案據說變小（每個模型每天 100 次，二手資料），見同一份的「Groq 免費方案變小了」。
- 服務自己再設每天 40 次、每月 400 次（Actions 變數可改）。換成付費供應商前，先到供應商後台設每月花費上限。

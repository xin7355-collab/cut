# Editkin 專案檔結構（SCHEMA）

- 出處：
  - 0.15：`Hao0321/Editkin` commit `51b1e31` 的 `src/domain/schema.ts`、`types.ts`、`editGraph.ts`、`src/application/projectFiles.ts`；
  - 開發快照：同一個 repo 的分支 `feat/latest-agent-engine-20261001`，commit `33e1908`（[REPORT.md](REPORT.md) §4）。
- 手機端認得的欄位清單在 `packages/project-adapter/src/known.ts`（照 0.15 列）。
- 標示方式同 [PROJECT_AUDIT.md](../PROJECT_AUDIT.md)。**v0.34 的欄位一律【尚待驗證】**，下面沒特別註明的都是 0.15 的事實。

## 1. 檔案

- 【已確認】副檔名 `.editkin.json`，UTF-8 的 JSON。
- 【已確認】Editkin 存檔的寫法（`writeProjectFileAtomic`）：
  - 先用開檔的檢查（`parseProject`）驗一次；
  - 兩格縮排、結尾換行；
  - 先寫暫存檔再換名（原子寫入），舊檔留一份備份；
  - `revision` 加 1、`updatedAt` 更新。
- 【已確認】大小上限 64 MiB（`PROJECT_MAX_BYTES`）。
- 【已確認】衝突保護：MCP 存檔可以帶「預期的 revision」，和檔案上的不符就拒存。
- 【已確認】影片、聲音、照片**不內嵌**在專案檔裡，只記路徑（§3）。

## 2. 頂層欄位與版本

### 2-1 頂層欄位（schemaVersion 8）

| 欄位 | 型別 | 說明 |
|---|---|---|
| `schemaVersion` | 數字 8 | 格式版本 |
| `revision` | 整數 ≥ 0 | 每存一次加 1 |
| `id`、`name` | 文字 | 專案識別與名稱 |
| `width`、`height` | 數字 | 畫布大小（直式 1080×1920） |
| `fps` | 數字（浮點） | 影格率；23.976 存成 `23.976023976023978`（24000/1001） |
| `editorialProfile` | 列舉 | `auto`、`gaming`、`food`、`travel`、`podcast_on_camera`、`podcast_no_face` |
| `aestheticSystem` | 物件，可省略 | 美感標準；開檔時 Editkin 會補預設值 |
| `colorManagement` | 物件，可省略 | Rec.709 或 ACES 2 工作流程 |
| `scene25d`、`particleSimulation` | 物件，可省略 | 2.5D 場景、粒子 |
| `assets` | 陣列 | 素材（§3） |
| `compositions` | 陣列 | 巢狀時間軸（裡面也有自己的軌道） |
| `tracks` | 陣列 | 軌道：`id`、`name`、`kind`（`video`／`audio`／`caption`）、`locked`、`muted`、`clips` |
| `captions`、`captionStyle` | 陣列、物件 | 字幕與全片共用的字幕樣式（§5） |
| `motionTracks` | 陣列 | 物體追蹤結果 |
| `motionGraphics` | 陣列 | 動態圖卡（§6） |
| `director` | 物件 | 導演台：註記點（markers）等 |
| `templateApplication` | 物件，可省略 | 套用模板的紀錄 |
| `updatedAt` | ISO 時間文字 | 最後修改時間 |

### 2-2 開發快照（9／10 版）多的東西

- 【已確認】8 版檔開啟時自動升成 9；新建專案是 9。
- 【已確認】頂層多了：
  - `motionScenes`（最多 16 個，9 與 10 版都有）；
  - `scene3d`；
  - `referenceMotionInstances`（**只有 10 版**；9 版帶這個欄位會被拒）。
- 【已確認】`editorialProfile` 多了 `music_mv`。
- 【已確認】素材多了 `displayAspectRatio`；動態圖卡多了 `compositeLayer`、`paintV1`、`vectorV2`；巢狀時間軸也多了 `motionScenes`、`scene3d`。
- 【已確認】片段、字幕、字幕樣式、轉場、圖層的欄位清單沒有變。
- 【尚待驗證】0.34 是不是這一版、有沒有更多欄位。

### 2-3 手機怎麼處理各個版本

| `schemaVersion` | 判定 | 手機怎麼處理 |
|---|---|---|
| 1～7 | 舊版 | 可改看得懂的部分；建議先用 Editkin 開一次另存（它會自動升級） |
| 8 | 與 0.15 相同 | 完整支援 |
| 9 以上 | 比 0.15 新 | 只改看得懂的欄位，其他原封保留；有新版欄位的片段不給切、不給修剪 |
| 沒有數字 | 看不出版本 | 只能檢視，不能修改；可複製格式報告 |

- 判斷是看「欄位認不認得」，不只看版本號。
- 【已確認】開發快照存的 9 版檔、加了 10 版欄位的檔，手機實際改過、開發快照都收（[IMPORT-EXPORT.md](IMPORT-EXPORT.md) §5）。

## 3. 素材與引用方式

- 【已確認】素材（`assets[]`）的欄位：

| 欄位 | 說明 |
|---|---|
| `id`、`name` | 識別與顯示名稱 |
| `kind` | `video`、`audio`、`image` |
| `uri` | **電腦上的檔案路徑**（絕對路徑或 `file:` 網址）；內建創意素材是 `creative://…`、巢狀時間軸是 `editkin-composition://…` |
| `duration` | 長度（秒） |
| `width`、`height` | 尺寸，可省略 |
| `role` | 用途，可省略；`background-music` 會被當成背景音樂（輸出時淡入淡出、被人聲壓低） |
| `bpm`、`license`、`provenance`、`redistributable`、`rightsBasis`、`distributionScope` | 節拍與授權來源資訊 |
| `alphaMode`、`imageSequence`、`color` | 透明度、OpenEXR 圖片序列、色彩空間（含 Apple Log、S-Log3 等） |
| `derivatives` | 衍生檔：代理檔、疊圖代理檔、縮圖、聲波圖的路徑 |
| `compositionId` | 這個素材其實是一個巢狀時間軸 |

- 【已確認】片段用 `assetId` 指向素材；同一個素材可以被很多片段用。
- 【已確認】MCP 存檔時，把一般檔案的 `uri` 解析成工作資料夾裡的實際路徑；`creative://`、`editkin-composition://` 不動（`src/mcp/storage.ts` 的 `writeProject`）。
- 【已確認】`creative://` 是 Editkin 內建素材：手機不畫，也不能從正式版抽出來用（EULA）。
- 【已確認】跨平台：Windows 存、Mac 開時路徑對不上；0.31 起 Editkin 會提示重新連結（Release Notes）。
- 【已確認】手機建立的專案：
  - `uri` 只放檔名（網頁拿不到手機上的完整路徑），之後在電腦上用 Editkin 開時再重新連結；
  - 手機自己的影片副本存在網站空間（OPFS），用「檔名＋檔案大小」對回同一支影片。

## 4. 時間軸、片段與時間單位

- 【已確認】**時間單位是秒（浮點數），不是影格。**
  - 每次剪輯後對齊到影格：`Math.round(秒 × fps) / fps`（`editGraph.ts` 的 `alignTime`）；
  - 比較時的容差是 1e-6 秒。
- 【已確認】片段（`clips[]`）的欄位：

| 欄位 | 說明 |
|---|---|
| `id`、`assetId`、`trackId` | 識別、用哪個素材、在哪條軌道 |
| `timelineStart` | 在時間軸上從第幾秒開始 |
| `sourceStart` | 從素材的第幾秒開始用 |
| `duration` | 長度（秒）；素材的出點 = `sourceStart + duration`，沒有另外存 |
| `volume` | 音量 |
| `transform` | `x`、`y`、`scale`、`rotation`、`opacity` |
| `transform3d`、`floatingFrame` | 3D 變形、浮動畫框，可省略 |
| `color` | 調色（§6） |
| `keyframes` | 關鍵影格（§6） |
| `creative` | 風格、特效、轉場（§6），可省略 |
| `layout` | 裁切與顯示範圍，可省略 |
| `masks`、`chromaKey` | 遮罩、去背，可省略 |
| `layer` | 圖層：`enabled`、`blendMode`、`role`、`parentClipId`（父子連動）、`trackMatte` |
| `expressions` | 表達式，可省略 |

- 【已確認】同一條軌道的片段不能重疊；Editkin 依 `timelineStart` 排序。
- 【已確認】波紋刪除主畫面軌（`video-main`）的片段時，其他沒鎖定的軌道、字幕、動態圖卡、導演台註記都會一起往前移。
- 【已確認】手機建立的專案固定 30 fps；電腦建立的專案照原本的 fps 計算（23.976 不會被簡化成 24，只有畫面顯示用 24）。

## 5. 字幕

- 【已確認】字幕放在頂層的 `captions[]`，**不是片段**：

| 欄位 | 說明 |
|---|---|
| `id`、`text` | 識別、文字 |
| `start`、`duration` | **時間軸上**的開始秒與長度（不是素材時間） |
| `templateOwner` | 這句是模板產生的，可省略 |
| `translation` | 第二語言：`text`、`language`，可省略 |

- 【已確認】`captionStyle` 全片一套：字型、大小、顏色、外框顏色與粗細、位置（`alignment` 1～9，數字鍵盤的方位）、上下邊距、粗體、斜體、陰影、底色、字距，以及第二語言的字型、大小、顏色、粗斜體。
- 【已確認】軌道清單裡通常有一條 `kind: "caption"` 的軌道（樣本裡是 `caption-main`，沒有片段）；字幕內容存在 `captions[]`。
- 【已確認】0.34 能單獨匯出 SRT 字幕檔（Release Notes）。
- 【尚待驗證】0.31 的「第二字幕軌」存在哪裡。開發快照的字幕欄位沒變；可能就是 `translation`，也可能是別的欄位。手機碰到看不懂的時間內容時，會擋下會移動時間的動作（[IMPORT-EXPORT.md](IMPORT-EXPORT.md) §3）。

## 6. 轉場、特效、調色、動畫

| 類別 | 存在哪裡 | 手機 |
|---|---|---|
| 轉場 | 片段的 `creative.transitionIn`／`transitionOut`：`presetId`、`duration`（秒） | 認得 16 個 `presetId`，分成淡入淡出、推近、甩鏡、閃白 4 種畫法（照 0.15 公式自己實作）；另外有 15 個掌鏡自己的（`cut.` 開頭，§8）；其他的保留但不畫 |
| 風格與特效 | `creative.lookPresetId`、`effectPresetIds[]`、`nativeEffectInstances[]`（外掛特效：外掛 id、版本、檔案雜湊、參數） | 不畫、不改，原封保留 |
| 調色 | 片段的 `color`：亮度、對比、飽和、色相、曝光、色溫、色調、支點、陰影、亮部、黑色、白色，加上白平衡紅綠藍 | 8 個濾鏡＋8 項微調，公式和 0.15 的濾鏡鏈比對過 |
| 位置 | `transform`、`layout` | 位置、縮放、旋轉、畫面比例 |
| 去背 | `chromaKey`（`editkin.chroma-key/v1`，綠幕或藍幕；欄位見 §8 後面） | 0.17.0 起會畫，也能設定、拿掉；公式和 0.15 的濾鏡鏈比對過（每個顏色最多差 1 階）。有 ACES 色彩管理、2.5D 場景、浮動視窗、非內容圖層的片段照 0.15 的規則不能設 |
| 遮罩 | `masks[]`（逐格的路徑點與追蹤狀態） | 不畫、不改 |
| 關鍵影格 | `keyframes[]`：`id`、`time`（**片段內**的秒）、`transform`、`color`、`easing`（`linear`、`hold`、`ease_in`、`ease_out`、`ease_in_out`、`spring_soft`） | 不畫、不改 |
| 表達式 | `expressions` | 不畫、不改 |
| 動態圖卡 | 頂層 `motionGraphics[]`：`kind`（標題、卡片、標籤、計數器）、文字、時間、位置大小、字型顏色、`animation`（`fade`、`slide_up`、`pop`、`spring_soft`），可跟著追蹤點走 | 0.14.0 起會畫，也能在手機上加、改、刪（逐字動畫、跟著追蹤點走的標籤手機不畫，只能刪）；波紋刪除時跟著時間軸移動 |
| 追蹤、2.5D、粒子 | `motionTracks[]`、`scene25d`、`particleSimulation` | 不畫、不改 |

- 有關鍵影格、遮罩、表達式、追蹤資料，或被其他元素參照的片段，手機會擋下會改時間的動作（[IMPORT-EXPORT.md](IMPORT-EXPORT.md) §3 的表）。

## 7. 規格書 EditGraph V2.0 和 Editkin 的對照

規格書 6.1 的 EditGraph V2.0，逐欄對照 Editkin：

| V2.0 欄位 | Editkin | 問題 |
|---|---|---|
| `schema_version: "2.0"` | `schemaVersion: 8`（數字） | 兩套版本號，容易混淆 |
| `project_id` | `id` | — |
| `source_fps {num, den}` | 沒有 | 專案檔不存素材的影格率 |
| `timeline.fps {num, den}` | `fps`（浮點數） | 換算回去要用原本的數字，不能用 num／den 重算 |
| `tracks[].type`：`video`／`subtitle`／`audio` | `kind`：`video`／`audio`／`caption` | Editkin 的字幕是頂層 `captions[]`，不是軌道上的片段 |
| `source_in_frame`、`source_out_frame` | `sourceStart`、`sourceStart + duration`（秒） | 沒說用哪個 fps 換算 |
| `timeline_start_frame` | `timelineStart`（秒） | 同上 |
| `action`：`keep`／`remove`／`trim`／`move` | 沒有 | Editkin 存「結果」，不存「動作」；動作對應的是指令（下表） |
| `ai_reason`、`confidence` | 沒有 | 放附檔 |
| `ai_director {plan_id, target_duration_seconds, style, approved}` | 沒有 | 放附檔 |
| （V2.0 沒有） | `transform`、`color`、`keyframes`、`creative`、`masks`、`chromaKey`、`layer`、`captionStyle`、`motionGraphics`、`compositions`、`director`…… | 轉成 V2.0 就丟掉 |

V2.0 的動作，Editkin 本來就有對應的指令（手機的剪輯核心也用同樣的名稱）：

| V2.0 動作 | Editkin 指令 |
|---|---|
| keep／remove（留下幾段、其餘剪掉） | `smart_cut_clip`（`keepRanges` 是片段內的秒數，剪掉的部分後面往前補） |
| trim | `trim_clip_start`、`trim_clip_end` |
| move | `move_clip` |
| remove（整段） | `delete_clip`、`ripple_delete_clip` |

### 建議：主檔不變，AI 的決定另存附檔（草案，Phase 0 不實作）

```json
{
  "kind": "cut.ai-edit-plan",
  "version": 1,
  "projectId": "專案 id",
  "baseRevision": 12,
  "target": { "durationSeconds": 60, "style": "engaging" },
  "steps": [
    {
      "id": "s1",
      "command": { "type": "smart_cut_clip", "clipId": "clip-1", "keepRanges": [{ "start": 10, "end": 15 }] },
      "reason": "具有重要內容且畫面完整",
      "confidence": 0.95,
      "approved": null
    }
  ]
}
```

- 主檔永遠是 Editkin 專案，所以特效、轉場、未知欄位不會因為 AI 而遺失（規格 6.2 要求的）。
- 每一步都交給現有的剪輯核心套用：同一套規則檢查、可以復原；將來也能交給 Editkin 的 MCP `apply_edit_commands` 重播。
- `baseRevision` 和專案目前的 `revision` 不符就不套用（等於規格書的 `base_version_id`）。
- 畫面顯示和交給 AI 時可以用影格（`round(秒 × fps)`）；寫回一律用 Editkin 的秒。

## 8. 掌鏡自己的欄位（`cut`）

Editkin 0.15 沒有的功能（變速、倒轉、定格、慢慢推近、模糊背景…）存在 `cut` 這個欄位，
規則在 `packages/project-adapter/src/timing.ts`（變速）與 `own.ts`（其他）。壞掉的值一律當作沒有設定，不讓整份專案打不開。

- 【已確認，0.15 與開發快照都實測】Editkin 打得開有 `cut` 的檔，但不認得、存檔時會把它丟掉；`cut.` 開頭的轉場樣式會保留、但不會畫（直接切換）。
  所以用了這些功能的專案，請直接在手機輸出影片。
- 【已確認】Editkin 0.15 規定「素材起點＋片段長度不能超過素材長度」：放慢或定格後比原片長的片段，**會讓 Editkin 打不開整個檔**。
  手機在「匯出」會先提醒有幾段（`clipsEditkinRejects`）。
- 【尚待驗證】0.34 有沒有自己的變速欄位、會不會拒絕不認得的欄位。

片段的 `cut.time`（沒有這個欄位＝原速）：

| 欄位 | 說明 |
|---|---|
| `source` | 用了素材的幾秒（從 `sourceStart` 起）；0 = 定格 |
| `rate` | 固定倍率 0.1～10；1 就省略 |
| `curve` | 曲線：`[[位置, 倍率], …]`，位置是片段長度的比例（0～1），中間直線內插；和 `rate` 二選一 |
| `reverse` | `true` = 倒著播 |
| `sound` | `tape`（跟著變快變慢）、`mute`（靜音）；維持音高是預設，省略 |

```json
{ "timelineStart": 0, "sourceStart": 1, "duration": 2, "cut": { "time": { "source": 4, "rate": 2, "sound": "tape" } } }
```

片段、專案、字卡、字幕的其他設定（0.14.0；字幕的兩項是 0.15.0，聲音的兩項是 0.16.0，去背與跟著人的三項是 0.17.0，防手震是 0.18.0，並排是 0.23.0，躲在人後面是 0.24.0，馬賽克是 0.26.0，變聲與重點字是 0.27.0）：

| 位置 | 欄位 | 說明 |
|---|---|---|
| 片段 | `cut.motion` | `{ "from": 1, "to": 1.15 }`：鏡頭慢慢推近、拉遠，乘在片段原本的大小上（1～3 倍、等比變化） |
| 片段 | `cut.shape` | 疊加的畫面剪成 `rounded`（圓角）或 `circle`（中間的圓）；長方形不存 |
| 片段、字卡 | `cut.whole` | `true` = 整支都顯示：每次修改後開頭和長度都跟著主畫面對齊（Logo、浮水印） |
| 聲音軌的片段 | `cut.loop` | `{ "song": "song-…", "part": 1 }`：這首音樂比影片短就從頭再放、一路接到片尾。同一首的每一段 `song` 相同、`part` 是第幾段；只有第一段是使用者放的，後面幾段每次修改後由剪輯核心重新鋪好（接的地方重疊、交叉淡化）。`song` 不能和片段 `id` 相同 |
| 聲音軌的片段 | `cut.duck` | 0～1：這段（旁白）講話時，影片本身的聲音剩多少；沒有就是照舊 |
| 影片、旁白 | `cut.voice` | 變聲：`deep`（低沉）、`cute`（可愛，變高）、`phone`（電話）、`robot`（機器人）；沒有就是原本的聲音。照片、背景音樂、音效不能設 |
| 片段 | `cut.cutout` | `person` = 只留下人，其他變透明。每一格人在哪由手機現算，不存 |
| 片段 | `cut.behind` | 去背（`cut.cutout` 或 `chromaKey`）之後，後面放什麼：`blur`（模糊原本的背景，只用在只留下人）、`#RRGGBB`、`{ "asset": "素材 id" }`（專案裡的照片）；沒有就是透明，看得到下面的影片軌或黑色 |
| 主畫面的片段 | `cut.follow` | `{ "path": [[素材的第幾秒, x, y], …] }`：畫面對準哪裡（0～1，佔原本畫面的比例），點和點之間直線走，頭尾之外停在頭尾。時間越來越大，最多一萬點；時間差 0.001 秒的兩點是影片本來換鏡頭的地方。切開後每一段只留自己用到的部分（前後各多 5 秒） |
| 影片片段 | `cut.steady` | `{ "zoom": 1.1, "from": 12.5, "path": "base64…" }`：防手震。`zoom` 是畫面放大幾倍（1～1.5），`from` 是第一格在素材的第幾秒，`path` 是一格一筆的紀錄（格式見下面）。片段前後各多存 1～2 秒，拉長一點也還是穩的 |
| 主畫面的片段 | `cut.side` | 並排：同一段裡放兩三個畫面（格式見下面）。片段自己的素材是其中一格，聲音只用它的 |
| 專案（最上層） | `cut.backdrop` | 片段蓋不到的地方放什麼：`blur`（同一個畫面放大弄模糊）或 `#RRGGBB`；沒有這個欄位、`#000000` 都是黑色。手機上做的專案沒選過時自動寫 `blur`（0.21.0），自己選的黑色存成 `#000000`；電腦存的檔案不會自動加 |
| 素材（`assets[]`） | `cut.mosaic` | 馬賽克：找過臉的範圍、每一張臉和框起來的東西在哪裡（格式見下面）。存在素材上，用素材的時間：片段怎麼剪都還是遮著 |
| 專案（最上層） | `cut.mosaic` | `{ "face": "blocks", "spot": "solid", "grow": 1 }`：臉、框起來的東西遮成什麼樣子（`blocks` 馬賽克、`blur` 模糊、`solid` 塗滿），比找到的位置再大幾倍（0.8～2.5）。沒有就是這組預設值 |
| 字卡 | `cut.align` | 多行字對齊：`left`、`center`、`right`；也用來分辨「手機加的」和「電腦加的」（電腦的照 Editkin 的排法） |
| 字卡 | `cut.panel` | `true` = `backgroundColor` 是文字後面的底色；沒有就是描邊的顏色（Editkin 的意思） |
| 字卡 | `cut.rotation`、`cut.still` | 順時針幾度；`true` = 不要進場、退場動畫 |
| 字卡 | `cut.under` | `person` = 字躲在人後面：畫在背景和人中間（主畫面的人；綠幕的片段是留下來的東西）。每一格人在哪由手機現算，不存 |
| 專案（最上層） | `cut.karaoke` | `{ "mode": "word", "color": "#FFE14D" }`：講到哪個字，哪個字變色。`word` 唸到的字變色、`fill` 唸過的字都變色、`box` 唸到的字加底色（`color` 是底色）、`reveal` 唸到才出現 |
| 字幕 | `cut.style` | 這一句和整部片不一樣的地方：`color`、`outlineColor`、`outlineWidth`、`backgroundColor`、`fontFamily`、`alignment`、`marginV`、`bold`、`italic`（意思和 `captionStyle` 一樣），加上 `scale`（字是整部片的幾倍大，0.3～4） |
| 字幕 | `cut.marks` | 重點字：這一句裡要放大、變色的詞，例如 `["三十五塊", "免費"]`。記的是詞、不是第幾個字：改了字、詞不見了就不放大。最多 20 個，一個最多 60 個字 |
| 專案（最上層） | `cut.emphasis` | 重點字的樣子：`{ "color": null, "scale": 1.35 }`。`color` 是 `#RRGGBB`，`null` 是自動（照每一句的字和底色挑看得清楚的）；`scale` 是旁邊的字的幾倍大（1～2）。沒有就是這組預設值 |
| 專案（最上層） | `cut.script` | 要唸的旁白稿（文字，換行照留），最多 3,000 個字。只在錄旁白時給提詞機用，不會出現在影片裡；沒有稿子就沒有這個欄位（0.28.0） |

素材（`assets[]`）多用到的值（0.16.0，都是 Editkin 本來就有的欄位）：

| 欄位 | 值 | 說明 |
|---|---|---|
| `role` | `narration` | 手機錄的旁白：輸出時當成人聲（背景音樂會讓它） |
| `role` | `sound-effect` | 內建音效：不當成人聲，音樂不會因為它變小聲 |
| `uri` | `cut-sounds/<代號>.mp3` | 掌鏡內建的聲音（CC0）：音效在 `https://xin7355-collab.github.io/cut/sounds/<代號>.mp3`，配樂（0.20.0，`role` 是 `background-music`）在 `https://xin7355-collab.github.io/cut/music/<代號>.mp3`。打開專案時自動抓回來，不存進影片副本 |

- `cut.steady.path` 解開 base64 之後，一格 8 個位元組，是 4 個 16 位元的小端序整數：
  離上一格多久（無號，萬分之一秒；第一格是 0）、往右移多少、往下移多少、順時針轉多少（有號，十萬分之一；移動以畫面**寬度**為單位，上下也是，角度是弧度）。
  畫的時候以畫面中心為準：先轉、再移、再放大 `zoom` 倍。最多 144,000 格。

- 素材的 `cut.mosaic`（0.26.0）：

  ```json
  {
    "seen": [[0, 12.5]],
    "tracks": [
      { "id": "face-1", "kind": "face", "best": 3.2, "from": 0, "path": "base64…", "unsure": [[5.1, 6.4]] },
      { "id": "spot-1", "kind": "spot", "best": 2, "from": 0.5, "path": "base64…", "off": true }
    ]
  }
  ```

  `seen` 是找過臉的範圍（素材的第幾秒到第幾秒；照片是 `[[0, 0]]`）；`tracks` 是要遮的東西：`face` 是 AI 找到的臉、`spot` 是自己框的，
  `best` 是看得最清楚的那一秒，`off` 是不用遮，`unsure` 是沒把握、要自己看的範圍。
  `path` 解開 base64 之後一點 12 個位元組，都是 16 位元的小端序整數：離上一點多久（無號，萬分之一秒；第一點是 0，從 `from` 算起）、
  中心往右、往下（有號，除以 16,000 是佔畫面寬、高的比例，可以超出畫面）、寬、高（無號，除以 32,000）、順時針轉多少（有號，萬分之一弧度）。
  點和點之間直線走；第一點之前、最後一點之後都不遮。

- 並排的 `cut.side`（0.23.0）：

  ```json
  {
    "at": 0, "layout": "rows", "crop": { "x": 0.5, "y": 0.4, "zoom": 1.2 },
    "others": [{ "asset": "asset-2", "shift": 3.5, "crop": { "x": 0, "y": 0.5, "zoom": 1 } }],
    "line": "#FFFFFF", "labels": ["之前", "之後"]
  }
  ```

  - `at`：片段自己的畫面放在第幾格（0 是第一格）；`others`：其他格照順序，一到兩個。
  - `shift`：那一格的影片時間比片段自己的素材時間多幾秒（照片是 0）。所以分割、變速之後不用改。放完了停在最後一格、還沒開始的停在第一格。
  - `crop`：放大到蓋滿格子之後露出哪裡（`x`、`y` 0～1，0 是留左邊、上面），再放大 `zoom`（1～4）倍；沒寫是 `{ 0.5, 0.4, 1 }`。
  - `layout`：`columns`（左右）、`rows`（上下）、`feature`（一大兩小）；沒寫是自動，照每個畫面的長相挑裁掉最少的。
  - `line` 是格子中間的線；`labels` 是每一格左上角標的字，一格一個（最多 20 個字，空字串不標）。
  - 不能和 `cut.cutout`、`chromaKey`、`cut.follow` 一起用；`others` 的素材要在專案裡，而且是影片或照片。
- 字卡、疊加的圖片、子母畫面本身都是 Editkin 0.15 的格式（`motionGraphics[]`、另一條 `video` 軌上的片段）：電腦打開看得到，只是少了 `cut` 裡的效果。
- 字幕的 `cut.style` 只寫不一樣的欄位；大小存倍數、不存字級：整部片之後改大、改小，重點那幾句才會一直比較大。
- 翻譯照 Editkin 0.15 的格式存（字幕的 `translation: { text, language }`，樣式在 `captionStyle.translationFontSize`／`translationColor`）：電腦上看得到。
- 自動亮度與色彩存在 Editkin 的 `color.whiteBalanceRed／Green／Blue`（曝光級數），和濾鏡用的欄位分開，兩邊都看得到。
- 綠幕、藍幕是 Editkin 0.15 本來就有的 `chromaKey`，電腦打開照樣去背（看不到的是 `cut.behind` 放在後面的東西）：

  ```json
  {
    "schema": "editkin.chroma-key/v1", "engine": "editkin-chroma-distance-keyer/v1", "enabled": true,
    "screen": "green", "screenColor": "#00B140", "similarity": 0.075, "softness": 0.12, "edgeBias": 0, "despill": 0.72
  }
  ```

  範圍：`similarity` 0～0.5（去掉多少）、`softness` 0.005～0.5（邊緣柔和）、`edgeBias` −0.1～0.1（正的往內縮）、`despill` 0～1（去掉反光）。`screen` 是 `green` 或 `blue`。

- `sourceStart` 一律是用到的素材裡「最早」的那一秒（倒轉也是），`duration` 一律是時間軸上的長度：Editkin 的重疊、補位、對齊規則不用改。

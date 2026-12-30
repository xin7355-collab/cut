# AI 功能：設定步驟（手機就能做、免費、約 15 分鐘）

- 五個功能共用同一個服務，設定一次就好：
  - 挑句子：「AI 剪輯導演」挑離題、太長的句子；「一鍵剪成短影音」照講的話剪時也能請它挑。
    不設定也能用：本機整理只找語助詞、重講，一鍵短影音由手機自己挑主題句，都不上網；
  - 字幕翻譯：翻成英文、日文、韓文等，畫面上變成雙語字幕；
  - 用說的剪：手機聽不懂的那句話，可以請 AI 來看。常見的說法手機本來就聽得懂，不用設定；
  - 發文的標題、簡介、Hashtag：看字幕寫草稿；
  - 旁白稿：「錄旁白、提詞機」照你寫的說明、影片長度寫一份要唸的稿子。自己打稿子不用設定。
- 會用到：Groq（AI，免費）、Cloudflare（放金鑰的小服務，免費）、這個 repo 的 GitHub Secrets。
- 費用 0 元：Groq、Cloudflare 的免費方案都不用綁信用卡，超過額度只會被拒絕、不會收費。
- 金鑰只放在 GitHub Secrets 與 Cloudflare，**不要**貼到聊天、備忘錄或程式裡；每把金鑰都只會顯示一次，複製後直接貼到 GitHub。

GitHub「新增 Secret」的頁面（第 1～4 步都會用到，先開在另一個分頁）：
https://github.com/xin7355-collab/cut/settings/secrets/actions/new

## 1. Groq 金鑰

1. Safari 打開 https://console.groq.com ，用 Google 或 GitHub 帳號登入。
2. 打開 https://console.groq.com/keys →「Create API Key」→ 名稱打 `cut` → 複製金鑰。
3. 到 GitHub 新增 Secret：Name 打 `GROQ_API_KEY`，Secret 貼上金鑰 →「Add secret」。
4. （建議）在 Groq 後台的 Settings → Data Controls 打開 **Zero Data Retention**：
   Groq 本來就不拿 API 資料訓練，但預設會保留最多 30 天的記錄（排查問題、防濫用）；打開後就不保留。
   找不到這個選項也可以先跳過，之後再開。

## 2. Cloudflare 帳號與帳號 ID

1. 打開 https://dash.cloudflare.com/sign-up 註冊（email＋密碼），收信點驗證連結。
2. 打開 https://dash.cloudflare.com/?to=/:account/workers-and-pages （Workers & Pages）。
   - 第一次進去如果要你取 **workers.dev 子網域**，取一個英文小寫的名字。服務網址會是 `https://cut-ai.子網域.workers.dev`。
   - 不用在這裡建立任何東西，部署交給 GitHub。
3. 帳號 ID：這時網址列是 `dash.cloudflare.com/一串32個英數字/workers-and-pages`，中間那串就是帳號 ID
   （頁面右側或下方的 Account ID 也有「複製」）。
4. 到 GitHub 新增 Secret：Name 打 `CLOUDFLARE_ACCOUNT_ID`，貼上帳號 ID。

## 3. Cloudflare API Token（讓 GitHub 能幫你部署）

1. 打開 https://dash.cloudflare.com/profile/api-tokens →「Create Token」。
2. 找「Edit Cloudflare Workers」範本 →「Use template」。
3. Account Resources 選 Include → 你的帳號；Zone Resources 選 Include → All zones（沒有自己的網域也沒關係）。
4. 往下按「Continue to summary」→「Create Token」→ 複製 Token。
5. 到 GitHub 新增 Secret：Name 打 `CLOUDFLARE_API_TOKEN`，貼上 Token。

## 4. 通關密語

自己想一組，手機上的 App 要輸入同一組，用來擋住別人用掉你的 AI 次數。

- 至少 12 個字，**只用英文字母、數字和符號**：不要中文、全形字。
  iPhone 鍵盤打的 `'` `"` 會自動變成彎引號 `’` `“`，最好不要用引號。
- 例如四個不相關的英文單字加數字，用 `-` 連起來。**不要照抄任何文件裡的例子**（這個 repo 是公開的）。
- 到 GitHub 新增 Secret：Name 打 `CUT_AI_PASSCODE`，貼上通關密語。

四個 Secret 的名稱要一字不差（全大寫、底線）：`GROQ_API_KEY`、`CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_API_TOKEN`、`CUT_AI_PASSCODE`。

## 5. （選用）調整次數上限、換 AI 供應商

不設就用預設值。在 https://github.com/xin7355-collab/cut/settings/variables/actions/new 新增（這裡是 Variables，不是 Secrets）：

| Name | 預設 | 說明 |
|---|---|---|
| `CUT_AI_DAILY_LIMIT` | 40 | 每天最多幾次（台灣時間 0 點重算）；填 0＝暫停 AI |
| `CUT_AI_MONTHLY_LIMIT` | 400 | 每月最多幾次 |
| `CUT_AI_PROVIDER` | groq | 也可以填 openrouter、gemini、anthropic（金鑰的 Secret 名稱分別是 `OPENROUTER_API_KEY`、`GEMINI_API_KEY`、`ANTHROPIC_API_KEY`） |
| `CUT_AI_URL` | 自動算 | 只有服務不在 `cut-ai.子網域.workers.dev` 時才填 |

- 一次算幾次：挑句子大約每 160 句（約 2,400 字）算 1 次；翻譯每 40 句（或 900 字）算 1 次，長影片會切成好幾段；
  「請 AI 來看這句話」「請 AI 寫標題和簡介」按一次算 1 次。一鍵短影音「換一版」不會再問，不另外算。
- 每日上限不要調到 100 以上：2026 年 12 月的幾篇文章說，Groq 免費方案已經改成每個模型每天 100 次（我沒辦法直接核對 Groq 官網），調高也只會被 Groq 擋下來。
- ⚠️ **換成付費供應商（例如 anthropic）之前，先到那家的後台設每月花費上限**，超過就停，不會一直扣錢。
- gemini 的免費方案會把送出的內容拿去改進 Google 的產品（可能有人看）；字幕內容私密時用 groq。

## 6. 部署

1. 打開 https://github.com/xin7355-collab/cut/actions/workflows/ai-service.yml →「Run workflow」→ 綠色的「Run workflow」。
2. 等 1～2 分鐘，點進去看結果：
   - ✅ 綠勾：部署好了，五個功能也各實際請 AI 做過一次（用掉 5 次額度）；摘要裡有服務網址。
   - ⚠️ 黃色「實際請 AI …沒成功」：部署是好的，只是 AI 那邊暫時忙，或那一個功能沒回答好；過幾分鐘在 App 裡試。
   - ❌ 紅叉：點進去看中文錯誤訊息（寫了要改哪裡），改好再按一次「Run workflow」。
3. 成功後會自動重新部署網頁（「Deploy web page」，約 5～10 分鐘），網頁就知道服務網址了。

改了 Secret 或上限之後，都要再跑一次這一步才會生效。

## 7. 在 App 裡連上

1. 打開 https://xin7355-collab.github.io/cut/ （加到主畫面的就從主畫面開；網頁會自動更新到新版）。
2. 打開一個有字幕的專案 →「時間軸」→「自動」→「AI 剪輯導演」→ 展開「AI 服務設定」（用到 AI 的地方都有這一塊，是同一份設定）。
3. 通關密語輸入第 4 步那組；服務網址留空 →「儲存並測試連線」。
4. 看到「連線成功：groq，可用模型 N 個」就好了。
   - 挑句子：「誰來挑」選「AI＋本機規則」→「產生剪輯建議」。
   - 翻譯：「字幕」→「翻譯」→ 選語言 →「翻譯 N 句」。
   - 用說的剪：「時間軸」→「自動」→「用說的剪」打一句話；手機聽不懂時會多一個「請 AI 來看這句話」。
   - 標題、簡介：「匯出」→「發文的標題、簡介、Hashtag」→「請 AI 寫標題和簡介」。

## 送出去的是什麼

- 只有文字，影片、聲音、檔名、專案名稱都不送：
  - 挑句子：每句字幕的編號、秒數、文字（例如「3｜2.5 秒｜今天去澎湖」）；翻譯：編號和文字；
  - 用說的剪：你打的那句話，和影片多長、幾段、有沒有字幕和音樂；
  - 標題、簡介：字幕的文字（太長會平均挑幾句）和你自己打的那句說明。
- 路線：手機 → 你自己的 Cloudflare 服務（不記錄內容）→ Groq（不拿來訓練；開了 Zero Data Retention 就不保留）。
- 通關密語存在這支手機的瀏覽器裡；換手機、清除網站資料後要重新輸入。
- 別人拿到通關密語只能用掉你的 AI 次數，看不到你的影片或字幕。懷疑外流：改 `CUT_AI_PASSCODE`，重跑第 6 步，手機重新輸入。

## 看到這些訊息時

| 訊息 | 怎麼辦 |
|---|---|
| 還沒設定 AI 服務 | 第 6 步還沒成功，或網頁還沒重新部署完：等「Deploy web page」跑完再重新整理；或把 Actions 摘要裡的服務網址貼到「服務網址」 |
| 通關密語不對 | 要和 `CUT_AI_PASSCODE` 一字不差（大小寫也算） |
| 通關密語只能用英文字母、數字和符號 | 換一組（見第 4 步），GitHub Secret 和手機都要改，再跑第 6 步 |
| 今天（這個月）的 AI 次數用完了 | 等台灣時間隔天 0 點（下個月 1 號）恢復；或調高上限（第 5 步）再跑第 6 步。本機整理照樣能用 |
| AI 這次沒有回覆可用的結果 | 過幾分鐘再按；一直這樣就先用「本機整理」 |
| AI 服務是舊版，還沒有這個功能 | 重跑第 6 步（部署新版服務），約 2 分鐘後再試 |
| 部署紅燈：還沒有 workers.dev 子網域 | 照第 2 步打開 Workers & Pages 設定子網域，再跑第 6 步 |
| 部署紅燈：Cloudflare 拒絕了 CLOUDFLARE_API_TOKEN | 重做第 3 步（範本要選 Edit Cloudflare Workers）；帳號 ID 要是同一個帳號 |
| 部署紅燈：取不到 groq 的模型清單 | Groq 金鑰不對或被刪了：重做第 1 步，更新 `GROQ_API_KEY` |

## 暫停或移除

- 暫停：Variables 的 `CUT_AI_DAILY_LIMIT` 改成 0，重跑第 6 步。
- 完全移除：Cloudflare 的 Workers & Pages → `cut-ai` → Settings → Delete；Groq 的 API Keys 刪掉 `cut`；GitHub 刪掉上面四個 Secret。

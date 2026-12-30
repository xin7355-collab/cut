# AI 服務（Cloudflare Worker）

五個 AI 功能（挑句子、字幕翻譯、看懂使用者打的一句話、寫發文的標題簡介、寫旁白稿）的代理：AI 金鑰只放在這裡，手機用通關密語呼叫。設定步驟（手機）見 [docs/AI_SETUP.md](../../docs/AI_SETUP.md)；
設計與取捨見 [docs/DECISIONS.md](../../docs/DECISIONS.md)「AI 剪輯導演最小可用版」。

| 路徑 | 做什麼 |
|---|---|
| `GET /health` | 準備好了沒（不用通關密語，只回 true／false） |
| `GET /check` | 供應商、可用模型數、今天與這個月用了幾次（要通關密語，不扣次數） |
| `POST /plan` | 送一段逐字稿，回 AI 建議剪掉的句子編號（要通關密語，扣 1 次） |
| `POST /translate` | 送一段字幕，回每一句的翻譯（要通關密語，扣 1 次） |
| `POST /orders` | 送使用者打的一句話和影片的基本資料，回要做的剪輯動作（只能從清單裡選；要通關密語，扣 1 次） |
| `POST /describe` | 送字幕文字，回 3 個標題、簡介、Hashtag（要通關密語，扣 1 次） |
| `POST /narrate` | 送使用者寫的說明、字幕文字、要講幾秒，回一句一句的旁白稿（要通關密語，扣 1 次） |

加新的 AI 功能：在 `packages/director-protocol` 寫請求檢查、提示詞、回覆檢查，再到 `src/app.ts` 的 `JOBS` 加一筆；
通關密語、次數、保活、錯誤訊息都共用。

## 檔案

- `src/app.ts`：主體（純函式，測試直接呼叫）：Origin、通關密語、大小與格式檢查、次數上限、保活空白、錯誤訊息。
- `src/quota.ts`＋`src/usage.ts`：每天、每月的次數（台灣時間換日），存在 Durable Object 的 SQLite。
- `src/router.ts`：接上 ai-model-router（等級固定 smart、一次最多送 6 次）。
- `src/worker.ts`：Cloudflare 的進入點。
- `src/vendor/model_router.cjs`：skl 的 `xin-toolkit/skills/ai-model-router/assets/model_router.js` **原封複製**
  （skl commit `6b67cc3b4b46ed68679d72e5b232bf8a832af8b5`，MIT）。**不要改這份**：改 skl 那份、跑它的 selftest，再整份複製過來，
  並更新這裡的 commit。`model_router.d.cts` 是手寫的型別。
- 手機和服務共用的格式、提示詞、回覆檢查在 `packages/director-protocol`（改了兩邊一起測）。

## 測試

```bash
npx vitest run services/ai-proxy packages/director-protocol
```

次數上限用真的 SQLite（Node 內建的 `node:sqlite`）測；AI 用假的 Groq，連同真的 ai-model-router 一起測換模型與重試。

## 本機跑真的 Worker（要電腦）

1. 在 `services/ai-proxy/` 建 `.dev.vars`（已在 `.gitignore`，**不要 commit**），一行一個，等號後面換成自己的值
   （通關密語至少 12 個字，只能用英文字母、數字和符號）：

   ```text
   CUT_AI_PASSCODE=...
   GROQ_API_KEY=...
   ALLOWED_ORIGINS=http://localhost:4173
   ```

2. 在 repo 根目錄：`npx wrangler@4.171.0 dev --config services/ai-proxy/wrangler.toml`（服務在 http://localhost:8787）。
3. 另開 `npm run build && npm run preview -w @cut/web`，在「AI 服務設定」的服務網址填 `http://localhost:8787`。

wrangler 的版本和部署工作流（`.github/workflows/ai-service.yml` 的 `WRANGLER_VERSION`）一起改。

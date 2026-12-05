# 接力剪

與 Editkin 相容（非官方）的手機剪輯小工具。

- 網頁：https://xin7355-collab.github.io/cut/
- 說明文件：[docs/](docs/)

## 開發

```bash
npm ci
npm run check     # 型別檢查＋單元測試＋建置
npm run db:test   # 資料庫測試（需要本機 PostgreSQL）
npm run e2e       # 手機網頁 E2E（Playwright；手機剪輯的測試要 ffmpeg）
```

## 授權

MIT。Editkin 是 Hao0321 Studio 的軟體；本專案不是 Editkin 官方產品。

網頁內含的第三方套件授權（例如 Mediabunny 的 MPL-2.0）建置時會產生在 `third-party-licenses.txt`，網頁「專案」頁底有連結。

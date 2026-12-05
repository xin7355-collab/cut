// 這個專案只在瀏覽器跑 transformers.js（用 onnxruntime-web）；真的有程式在 Node 載入這裡，代表打包設定錯了。
throw new Error("onnxruntime-node 在這個專案是空殼套件：自動字幕只在瀏覽器執行，請檢查是不是用了 transformers.js 的 Node 版。");

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { startUpdateWatcher } from "./lib/pwa";
import { hasLastExport } from "./media/exportCache";
import { holdStripsAfterCrash } from "./media/filmstripLoader";
import { holdPreviewAfterCrash, startMediaServer } from "./media/mediaServer";
import { interruptedPickMessage, sessionStore, takeInterruptedPick } from "./lib/pickGuard";
import { copyText } from "./lib/share";
import { crashMessage, startupCrashReport, takeCrashedAtStartup } from "./lib/stepGuard";
import { toast } from "./lib/toast";

// 上次做吃記憶體的事時網頁被 iPhone 關掉了：任何工作開始前先拿出紀錄。是預覽大影片時被關掉的，差不多大的先不自動預覽，
// 不然專案一打開又載入那支、又被關掉，一直重來。
const crashed = takeCrashedAtStartup();
const previewHeld = holdPreviewAfterCrash(crashed);
holdStripsAfterCrash(crashed);
// 先開始和背景程式確認影片網址（只要幾毫秒）：專案一打開就要決定預覽用哪種網址。
startMediaServer();
const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
startUpdateWatcher();
// 上次選檔或讀檔到一半網頁被重開（多半是 iPhone 記憶體不夠）：講清楚選的檔案沒收到、要重選，不要讓人以為按了沒反應。
// 兩個都有時先講選檔（要重選才救得回來）；被關掉的紀錄在專案頁還看得到。
const interrupted = takeInterruptedPick(sessionStore(), Date.now());
const report = startupCrashReport();
if (interrupted) toast(interruptedPickMessage(interrupted), "error");
else if (report) {
  toast(crashMessage(crashed, { previewHeld, exportKept: hasLastExport() }), "error", {
    label: "複製診斷資訊",
    run: () => void copyText(report).then((ok) => toast(ok ? "已複製：回報問題時貼上（不含檔名和影片內容）。" : "這個瀏覽器不允許複製，請到「專案」頁最下面的紀錄手動複製。", ok ? "success" : "error")),
  });
}

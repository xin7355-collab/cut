import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { startUpdateWatcher } from "./lib/pwa";
import { interruptedPickMessage, sessionStore, takeInterruptedPick } from "./lib/pickGuard";
import { toast } from "./lib/toast";

const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
startUpdateWatcher();
// 上次選檔或讀檔到一半網頁被重開（多半是 iPhone 記憶體不夠）：講清楚選的檔案沒收到、要重選，不要讓人以為按了沒反應。
const interrupted = takeInterruptedPick(sessionStore(), Date.now());
if (interrupted) toast(interruptedPickMessage(interrupted), "error");

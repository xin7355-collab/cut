import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { startUpdateWatcher } from "./lib/pwa";

const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
startUpdateWatcher();

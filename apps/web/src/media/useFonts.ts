import { useEffect, useState } from "react";
import type { CaptionView, GraphicView } from "@cut/project-adapter";
import type { TextStyle } from "./captions";

/** 預覽不急：字型到了就重畫，等久一點也沒關係（輸出另外有自己的時間上限與說明）。 */
const PREVIEW_TIMEOUT_MS = 60_000;

type FontStyle = Pick<TextStyle, "fontFamily" | "bold" | "italic"> & { translation?: Pick<TextStyle, "fontFamily" | "bold" | "italic"> };
const NO_TITLES: readonly GraphicView[] = [];

/**
 * 字幕、字卡要用的內建字型（Noto Sans TC／Serif TC）：有字才載入字型模組並下載用到的切片。
 * 回傳的數字在字型下載完成時會變：畫布要把它放進重畫的條件，否則會一直停在「字型還沒到」時畫的備援字型。
 * 網頁文字（CSS）不用這個數字，瀏覽器會自己換上下載好的字型。
 */
export function useFonts(style: FontStyle | null | undefined, captions: ReadonlyArray<Pick<CaptionView, "text" | "translation">>, titles: readonly GraphicView[] = NO_TITLES): number {
  const [epoch, setEpoch] = useState(0);

  // 別處觸發的下載（例如字幕分頁的文字、或逾時後才完成的下載）完成時也要重畫。
  useEffect(() => {
    const fonts = typeof document === "undefined" ? undefined : document.fonts;
    if (!fonts) return;
    const bump = () => setEpoch((value) => value + 1);
    fonts.addEventListener("loadingdone", bump);
    return () => fonts.removeEventListener("loadingdone", bump);
  }, []);

  useEffect(() => {
    const words = style && captions.some((caption) => caption.text.trim() || caption.translation?.text.trim());
    if (!words && !titles.length) return;
    let active = true;
    void import("./fonts")
      .then(({ fontRequests, loadFonts }) => {
        const requests = fontRequests(style ?? null, captions, titles);
        return requests.length ? loadFonts(requests, { timeoutMs: PREVIEW_TIMEOUT_MS }) : null;
      })
      .then((report) => {
        if (active && report) setEpoch((value) => value + 1);
      })
      // 預覽下載不到字型就用系統字型畫，不跳錯誤；輸出時才會在完成畫面說明。
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [style, captions, titles]);

  return epoch;
}

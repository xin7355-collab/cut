export type SaveResult = "shared" | "downloaded" | "cancelled";

/**
 * 把檔案交給 iPhone 的分享選單（可選「儲存到檔案」、AirDrop、雲端硬碟）。
 * 必須在點擊事件裡同步呼叫（中間不能 await），否則 Safari 會因為「不是使用者操作」拒絕分享。
 * 刻意不帶 title：iOS 同時收到 title 與檔案時，常常只送出文字、把檔案丟掉。
 */
export async function saveFile(text: string, fileName: string): Promise<SaveResult> {
  return shareFiles([new File([text], fileName, { type: "application/json" })]);
}

/**
 * 交給分享選單多大還算安全。Safari 打開選單前會把每個檔案整個讀進記憶體、再複製一份（WebKit 的 ShareDataReader.cpp），
 * 太大的話網頁會被系統關掉：好幾個加起來超過就一個一個分享，一個就超過的要先提醒、給別的存法。
 */
export const SHARE_SAFE_BYTES = 200 * 1024 * 1024;

/** 影片也走同一條路：iPhone 分享選單裡選「儲存影片」就存進相簿。 */
export async function shareFiles(files: File[]): Promise<SaveResult> {
  if (typeof navigator.canShare === "function" && navigator.canShare({ files })) {
    try {
      await navigator.share({ files });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
      // 其他錯誤（例如權限）退回下載，不讓使用者卡住。
    }
  }
  downloadFiles(files);
  return "downloaded";
}

/** iPhone 會先問要不要下載：問的時候網址還要有效，不能太早收掉。 */
const LINK_LIFETIME_MS = 10 * 60_000;

/** 用下載的方式存：檔案由系統一塊一塊寫進「檔案」App（WebKit 的 NetworkDataTaskBlob.cpp），不會整個讀進網頁的記憶體。 */
export function downloadFiles(files: readonly File[]): void {
  for (const file of files) {
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), LINK_LIFETIME_MS);
  }
}

/**
 * 能不能用下載的方式存大檔。從主畫面打開的 App 不行：iOS 在那裡常常按了沒反應，或停在關不掉的下載畫面
 * （WebKit bug 275288、290847），只能走分享選單。
 */
export const canDownload = (): boolean => (navigator as { standalone?: boolean }).standalone !== true && !matchMedia("(display-mode: standalone)").matches;

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
